import type { ContentStatus } from '@intelligo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContentRunner, type StageHandler } from '../../src/content/runner';
import { applyApprovalDecision, openUiApproval } from '../../src/content/approval';
import { demoHandlers } from '../../src/content/handlers/demo';
import { designerHandler } from '../../src/content/handlers/designer';
import { ScriptedImageClient } from '../../src/llm/image';
import { testEnv } from '../helpers/worker';
import { gatekeeperHandler } from '../../src/content/handlers/gatekeeper';
import { claimNext, loadContent, transition } from '../../src/content/store';
import { MemoryMediaStore } from '../../src/media/store';
import { createTestLogger } from '../../src/lib/log';
import { createTestDatabase, TEST_ORG_ID, type TestDatabase } from '../helpers/db';
import { hasTestDatabase } from '../helpers/env';

describe.skipIf(!hasTestDatabase)('content pipeline foundation (database)', () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(async () => {
    await t.db.query('delete from public.content_items');
    await t.db.query('update public.settings set content_paused = false');
  });

  const insert = async (title: string, status: ContentStatus = 'idea'): Promise<string> => {
    const result = await t.db.query<{ id: string }>(
      `insert into public.content_items (org_id, title, status) values ($1, $2, $3::content_status) returning id::text`,
      [TEST_ORG_ID, title, status],
    );
    return result.rows[0]?.id ?? '';
  };

  const events = async (id: string) =>
    (
      await t.db.query<{ type: string; actor: string; payload: Record<string, unknown> | null }>(
        'select type, actor, payload from public.content_events where content_id = $1 order by id',
        [id],
      )
    ).rows;

  it('two workers claiming at once never get the same item', async () => {
    const ids = [await insert('Ide A'), await insert('Ide B')];
    const [a, b] = await Promise.all([
      claimNext(t.db, TEST_ORG_ID, 'strategist:1', 'idea'),
      claimNext(t.db, TEST_ORG_ID, 'strategist:2', 'idea'),
    ]);
    expect(a && b).toBeTruthy();
    expect(new Set([a?.id, b?.id])).toEqual(new Set(ids));
    // Both are locked now, so a third claim finds nothing.
    expect(await claimNext(t.db, TEST_ORG_ID, 'strategist:3', 'idea')).toBeUndefined();
  });

  it('validates the state machine and writes a transition event', async () => {
    const id = await insert('Ide C');
    await expect(transition(t.db, id, 'idea', 'posted', 'strategist')).rejects.toThrow(
      /tidak diizinkan/,
    );
    const moved = await transition(t.db, id, 'idea', 'briefed', 'strategist', 'brief siap');
    expect(moved?.status).toBe('briefed');
    // A stale `from` (already moved) changes nothing.
    expect(await transition(t.db, id, 'idea', 'briefed', 'strategist')).toBeUndefined();
    expect(await events(id)).toEqual([
      { type: 'transition', actor: 'strategist', payload: { from: 'idea', to: 'briefed' } },
    ]);
  });

  it('sends an item to needs_human after more than 3 revisions', async () => {
    const id = await insert('Ide D', 'captioned');
    for (let round = 1; round <= 3; round++) {
      const back = await transition(t.db, id, 'captioned', 'revision_requested', 'reviewer');
      expect(back?.status).toBe('revision_requested');
      expect(back?.revision_count).toBe(round);
      await transition(t.db, id, 'revision_requested', 'designed', 'reviewer');
      await transition(t.db, id, 'designed', 'captioned', 'copywriter');
    }
    const fourth = await transition(t.db, id, 'captioned', 'revision_requested', 'reviewer');
    expect(fourth?.status).toBe('needs_human');
  });

  it('claims nothing while the pipeline is paused', async () => {
    await insert('Ide E');
    await t.db.query('update public.settings set content_paused = true');
    expect(await claimNext(t.db, TEST_ORG_ID, 'strategist:1', 'idea')).toBeUndefined();
  });

  it('runs a stage, records claimed/handoff events, and moves the item on', async () => {
    const id = await insert('Ide F');
    const handler: StageHandler = {
      role: 'strategist',
      from: 'idea',
      async process(_item, ctx) {
        await ctx.progress('Brainstorm hook');
        return { to: 'briefed', patch: { brief: { cta: 'Daftar' } }, summary: 'Brief selesai' };
      },
    };
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [handler],
    });
    expect(await runner.tick(handler)).toBe(true);
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('briefed');
    expect(item?.brief).toEqual({ cta: 'Daftar' });
    expect(item?.locked_by).toBeNull();
    expect((await events(id)).map((e) => e.type)).toEqual([
      'claimed',
      'progress',
      'transition',
      'handoff',
    ]);
    const state = await t.db.query<{ status_text: string }>(
      `select status_text from public.agent_states where agent_id = 'socmed'`,
    );
    expect(state.rows[0]?.status_text).toBe('Brief selesai');
  });

  it('retries a failing stage with backoff, then hands the item to Fahmi', async () => {
    const id = await insert('Ide G');
    const handler: StageHandler = {
      role: 'strategist',
      from: 'idea',
      process: () => Promise.reject(new Error('model tidak menjawab')),
    };
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [handler],
    });
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await runner.tick(handler)).toBe(true);
      const item = await loadContent(t.db, id);
      if (attempt < 3) {
        expect(item?.status).toBe('idea');
        expect(item?.attempts).toBe(attempt);
        // Backing off: not claimable until retry_at.
        expect(await runner.tick(handler)).toBe(false);
        await t.db.query('update public.content_items set retry_at = now() where id = $1', [id]);
      } else {
        expect(item?.status).toBe('needs_human');
        expect(item?.review_notes).toContain('model tidak menjawab');
      }
    }
  });

  it('runs the demo pipeline from idea to awaiting approval; the first human decision wins', async () => {
    const media = new MemoryMediaStore();
    const handlers = [
      ...demoHandlers(0),
      designerHandler({
        db: t.db,
        env: testEnv(t.url),
        images: new ScriptedImageClient(),
        media,
      }),
      gatekeeperHandler(async (orgId, contentId) => {
        await openUiApproval(t.db, orgId, contentId);
        return ['ui'];
      }),
    ];
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers,
    });
    const [a, b] = [await insert('Promo Batch 22'), await insert('Tips belajar data')];
    // Every role processes both items; order of roles does not matter for correctness.
    for (let round = 0; round < 6; round++) {
      await Promise.all(handlers.map((h) => runner.tick(h)));
    }
    for (const id of [a, b]) {
      const item = await loadContent(t.db, id);
      expect(item?.status).toBe('awaiting_approval');
      // Cover, at least two content slides, and the call to action.
      expect(item?.asset_urls.length).toBeGreaterThanOrEqual(4);
      expect(
        item?.asset_urls.every((url) => media.files.get(url)?.contentType === 'image/jpeg'),
      ).toBe(true);
      expect(item?.caption).toContain('Rp 7.500.000');
    }

    const approval = async (id: string) =>
      (
        await t.db.query<{ id: string }>(
          `select id::text from public.approvals where content_id = $1 and channel = 'ui' and closed_at is null`,
          [id],
        )
      ).rows[0]?.id ?? '';
    const decide = async (approvalId: string, decision: string, note?: string) => {
      await t.db.query(
        `update public.approvals set decision = $2, note = $3, decided_by = 'fahmi', decided_at = now() where id = $1`,
        [approvalId, decision, note ?? null],
      );
      return applyApprovalDecision(t.db, createTestLogger(), approvalId);
    };

    // A: approved via the UI; a second decision on the same round is ignored.
    const approvalA = await approval(a);
    expect(await decide(approvalA, 'approve')).toBe('approved');
    expect(await decide(approvalA, 'reject')).toBe('ignored');
    const itemA = await loadContent(t.db, a);
    expect(itemA?.status).toBe('approved');
    expect(itemA?.approved_via).toBe('ui');
    expect(itemA?.approved_at).not.toBeNull();

    // B: revision goes back to the brief so design and caption are redone.
    expect(await decide(await approval(b), 'revise', 'Ganti warna latar')).toBe(
      'revision_requested',
    );
    const itemB = await loadContent(t.db, b);
    expect(itemB?.status).toBe('briefed');
    expect(itemB?.revision_count).toBe(1);
    expect(itemB?.review_notes).toBe('Ganti warna latar');
  });
});
