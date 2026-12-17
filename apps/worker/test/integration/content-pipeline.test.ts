import { escalateNeedsHuman } from '../../src/content/approval';
import type { ContentStatus } from '@intelligo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContentRunner, type StageHandler } from '../../src/content/runner';
import { applyApprovalDecision, openUiApproval } from '../../src/content/approval';
import { demoHandlers } from '../../src/content/handlers/demo';
import { designerHandler } from '../../src/content/handlers/designer';
import { copywriterHandler } from '../../src/content/handlers/copywriter';
import { reviewerHandler } from '../../src/content/handlers/reviewer';
import type { JsonRequest, LlmClient, LlmMessage } from '../../src/llm/types';
import { ScriptedLlm } from '../../src/llm/scripted';
import { ClaudeCliLlm } from '../../src/llm/claude-cli';
import { join } from 'node:path';
import { ScriptedImageClient } from '../../src/llm/image';
import { testEnv } from '../helpers/worker';
import { gatekeeperHandler } from '../../src/content/handlers/gatekeeper';
import { claimNext, loadContent, transition } from '../../src/content/store';
import { MemoryMediaStore } from '../../src/media/store';
import { maybeGenerateWeeklyIdeas, maybeRunIdeaRequest } from '../../src/content/weekly';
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
    // Gate 1: an idea can never skip the human brief approval.
    await expect(transition(t.db, id, 'idea', 'briefed', 'strategist')).rejects.toThrow(
      /tidak diizinkan/,
    );
    const moved = await transition(
      t.db,
      id,
      'idea',
      'awaiting_brief_approval',
      'strategist',
      'brief siap',
    );
    expect(moved?.status).toBe('awaiting_brief_approval');
    // A stale `from` (already moved) changes nothing.
    expect(
      await transition(t.db, id, 'idea', 'awaiting_brief_approval', 'strategist'),
    ).toBeUndefined();
    expect(await events(id)).toEqual([
      {
        type: 'transition',
        actor: 'strategist',
        payload: { from: 'idea', to: 'awaiting_brief_approval' },
      },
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

  it('sends designed content stuck at needs_human to the final gate', async () => {
    const id = await insert('Ide macet');
    await t.db.query(
      `update public.content_items set status = 'needs_human', asset_urls = '{https://x/1.jpg}',
              review_notes = 'Klaim slide 6 tanpa sumber' where id = $1`,
      [id],
    );
    expect(await escalateNeedsHuman(t.db, createTestLogger(), TEST_ORG_ID)).toBe(1);
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('qa_passed');
    expect(item?.review_notes).toBe('Klaim slide 6 tanpa sumber');
    expect(await escalateNeedsHuman(t.db, createTestLogger(), TEST_ORG_ID)).toBe(0);
  });

  it('claims nothing while the pipeline is paused', async () => {
    await insert('Ide E');
    await t.db.query('update public.settings set content_paused = true');
    expect(await claimNext(t.db, TEST_ORG_ID, 'strategist:1', 'idea')).toBeUndefined();
  });

  it('stops a stage quietly when the owner deletes the item mid-work', async () => {
    const id = await insert('Ide dihapus');
    let reachedAfterDelete = false;
    const handler: StageHandler = {
      role: 'strategist',
      from: 'idea',
      async process(_item, ctx) {
        await t.db.query('delete from public.content_items where id = $1', [id]);
        await ctx.progress('Brainstorm hook');
        reachedAfterDelete = true;
        return { to: 'awaiting_brief_approval', summary: 'tidak sampai sini' };
      },
    };
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [handler],
    });
    expect(await runner.tick(handler)).toBe(true);
    expect(reachedAfterDelete).toBe(false);
    expect(await loadContent(t.db, id)).toBeUndefined();
  });

  it('runs a stage, records claimed/handoff events, and moves the item on', async () => {
    const id = await insert('Ide F');
    const handler: StageHandler = {
      role: 'strategist',
      from: 'idea',
      async process(_item, ctx) {
        await ctx.progress('Brainstorm hook');
        return {
          to: 'awaiting_brief_approval',
          patch: { brief: { cta: 'Daftar' } },
          summary: 'Brief selesai',
        };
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
    expect(item?.status).toBe('awaiting_brief_approval');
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
      reviewerHandler(
        {
          db: t.db,
          env: testEnv(t.url),
          llm: new ScriptedLlm({ turnDelayMs: 0 }),
          log: createTestLogger(),
          prices: {},
          media,
        },
        false,
      ),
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
      onBriefGate: (item) => openUiApproval(t.db, TEST_ORG_ID, item.id, 'brief'),
    });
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
    const rounds = async (n: number): Promise<void> => {
      for (let round = 0; round < n; round++) {
        await Promise.all(handlers.map((h) => runner.tick(h)));
      }
    };

    const [a, b] = [await insert('Promo Batch 22'), await insert('Tips belajar data')];
    // Gate 1: the strategist's brief waits for Fahmi; nothing is designed before approval.
    await rounds(3);
    for (const id of [a, b]) {
      const item = await loadContent(t.db, id);
      expect(item?.status).toBe('awaiting_brief_approval');
      expect(item?.asset_urls).toEqual([]);
      expect(await decide(await approval(id), 'approve')).toBe('approved');
    }
    // Every role processes both items; order of roles does not matter for correctness.
    await rounds(6);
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

    // A: approved via the UI; a second decision on the same round is ignored.
    const approvalA = await approval(a);
    expect(await decide(approvalA, 'approve')).toBe('approved');
    expect(await decide(approvalA, 'reject')).toBe('ignored');
    const itemA = await loadContent(t.db, a);
    expect(itemA?.status).toBe('approved');
    expect(itemA?.approved_via).toBe('ui');
    expect(itemA?.approved_at).not.toBeNull();
    expect(itemA?.approved_by).toBe('fahmi');
    expect(itemA?.human_notes.map((n) => [n.stage, n.decision, n.by])).toEqual([
      ['brief', 'approve', 'fahmi'],
      ['final', 'approve', 'fahmi'],
    ]);

    // B: revision goes back to the brief so design and caption are redone.
    expect(await decide(await approval(b), 'revise', 'Ganti warna latar')).toBe(
      'revision_requested',
    );
    const itemB = await loadContent(t.db, b);
    expect(itemB?.status).toBe('briefed');
    expect(itemB?.revision_count).toBe(1);
    expect(itemB?.review_notes).toBe('Ganti warna latar');
  });

  it('live copywriter and reviewer validate model JSON, record usage, and fail closed', async () => {
    const replies: unknown[] = [];
    const fakeLlm: LlmClient = {
      mode: 'live',
      turn: () => Promise.reject(new Error('tidak dipakai')),
      json: <T>(request: JsonRequest<T>) => {
        const reply = replies.shift();
        const parsed = request.schema.safeParse(reply);
        const message = {
          model: request.model,
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        } as unknown as LlmMessage;
        return Promise.resolve(
          parsed.success
            ? { value: parsed.data, messages: [message] }
            : { value: null, messages: [message], error: 'invalid' },
        );
      },
    };
    const id = await insert('Caption uji', 'designed');
    await t.db.query(
      `update public.content_items set brief = $2::jsonb, class_id = (select id from public.class_schedule limit 1) where id = $1`,
      [
        id,
        JSON.stringify({
          hooks: ['Hook'],
          angle: 'Angle',
          slides: [{ heading: 'A', body: '' }],
          cta: 'Daftar',
        }),
      ],
    );
    const deps = {
      db: t.db,
      env: testEnv(t.url),
      llm: fakeLlm,
      log: createTestLogger(),
      prices: {},
    };
    const copywriter = copywriterHandler(deps);
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [copywriter],
    });

    replies.push({
      caption:
        'Mau pindah karier ke data? Investasi Rp 7.500.000. Daftar di https://intelligo.id/daftar',
      hashtags: ['#datascience', '#belajardata', '#intelligoid', '#bootcamp', '#bandung'],
    });
    expect(await runner.tick(copywriter)).toBe(true);
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('captioned');
    expect(item?.hashtags).toHaveLength(5);
    const usage = await t.db.query<{ n: number }>(
      `select count(*)::int as n from public.llm_usage where agent_id = 'writer' and purpose = 'run' and task_id is null`,
    );
    expect(usage.rows[0]?.n).toBeGreaterThan(0);

    // An invalid review reply never lets the item through.
    const reviewer = reviewerHandler({ ...deps, media: new MemoryMediaStore() }, true);
    replies.push({ passed: 'ya' });
    await t.db.query(
      `update public.content_items set design = null, asset_urls = '{}' where id = $1`,
      [id],
    );
    expect(await runner.tick(reviewer)).toBe(true);
    // The missing design data is already a deterministic QA failure: back to the designer.
    const after = await loadContent(t.db, id);
    expect(after?.status).toBe('briefed');
    expect(after?.review_notes).toContain('Data desain tidak ada');
  });

  it('runs the copywriter through the Claude Code CLI and pauses on an exhausted quota', async () => {
    const fake = join(__dirname, '..', 'fixtures', 'fake-claude.mjs');
    const caption = {
      caption: 'Mau pindah karier ke data? Daftar di https://intelligo.id/daftar',
      hashtags: ['#datascience', '#intelligoid', '#belajardata', '#bootcamp', '#bandung'],
    };
    const setup = async (title: string): Promise<string> => {
      const id = await insert(title, 'designed');
      await t.db.query(`update public.content_items set brief = $2::jsonb where id = $1`, [
        id,
        JSON.stringify({
          hooks: ['Hook'],
          angle: 'A',
          slides: [{ heading: 'A', body: '' }],
          cta: 'Daftar',
        }),
      ]);
      return id;
    };
    const handlerWith = (mode: string) =>
      copywriterHandler({
        db: t.db,
        env: testEnv(t.url),
        llm: new ClaudeCliLlm({
          path: fake,
          timeoutMs: 10_000,
          env: { FAKE_CLAUDE_MODE: mode, FAKE_CLAUDE_OUTPUT: JSON.stringify(caption) },
        }),
        log: createTestLogger(),
        prices: {},
      });
    const ok = handlerWith('ok');
    const id = await setup('Caption lewat CLI');
    const runner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [ok],
    });
    expect(await runner.tick(ok)).toBe(true);
    const done = await loadContent(t.db, id);
    expect(done?.review_notes ?? '').toBe('');
    expect(done?.status).toBe('captioned');
    const usage = await t.db.query<{ cost: string }>(
      `select cost_usd::text as cost from public.llm_usage where model = 'cli:claude-test' limit 1`,
    );
    expect(Number(usage.rows[0]?.cost ?? NaN)).toBe(0);

    const quota = handlerWith('quota');
    const notices: string[] = [];
    const quotaRunner = new ContentRunner({
      db: t.db,
      log: createTestLogger(),
      orgId: TEST_ORG_ID,
      handlers: [quota],
      onQuotaExhausted: (message) => {
        notices.push(message);
        return Promise.resolve();
      },
    });
    const second = await setup('Caption saat kuota habis');
    expect(await quotaRunner.tick(quota)).toBe(true);
    const item = await loadContent(t.db, second);
    expect(item?.status).toBe('designed');
    expect(item?.attempts).toBe(0);
    expect(item?.locked_by).toBeNull();
    const paused = await t.db.query<{ p: boolean }>(
      'select content_paused as p from public.settings where org_id = $1',
      [TEST_ORG_ID],
    );
    expect(paused.rows[0]?.p).toBe(true);
    expect(notices).toHaveLength(1);
    // Paused: nothing else is claimed until a human resumes.
    expect(await quotaRunner.tick(quota)).toBe(false);
  });

  it('creates the weekly calendar once per week, within the promotion limit', async () => {
    const plan = {
      ideas: [
        {
          title: 'Promo Batch 22',
          pillar: 'bootcamp',
          format: 'carousel',
          class_id: 'bukan-kelas',
          day: 0,
        },
        {
          title: 'Jadwal kelas Januari',
          pillar: 'jadwal',
          format: 'poster',
          class_id: null,
          day: 1,
        },
        {
          title: 'Private course SQL',
          pillar: 'private_course',
          format: 'poster',
          class_id: null,
          day: 2,
        },
        {
          title: '5 tips belajar Python',
          pillar: 'tips',
          format: 'carousel',
          class_id: null,
          day: 3,
        },
        { title: 'Cerita alumni', pillar: 'testimoni', format: 'carousel', class_id: null, day: 4 },
      ],
    };
    const calls: string[] = [];
    const llm: LlmClient = {
      mode: 'live',
      turn: () => Promise.reject(new Error('tidak dipakai')),
      json: <T>(request: JsonRequest<T>) => {
        calls.push(request.prompt);
        const parsed = request.schema.safeParse(plan);
        const message = {
          model: request.model,
          usage: {
            input_tokens: 10,
            output_tokens: 10,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        } as unknown as LlmMessage;
        return Promise.resolve({ value: parsed.success ? parsed.data : null, messages: [message] });
      },
    };
    const deps = { db: t.db, env: testEnv(t.url), llm, log: createTestLogger(), prices: {} };
    const tuesday = new Date('2026-12-08T03:00:00Z');
    // Only the top 3 reach the idea gate.
    expect(await maybeGenerateWeeklyIdeas(deps, TEST_ORG_ID, tuesday)).toBe(3);
    expect(await maybeGenerateWeeklyIdeas(deps, TEST_ORG_ID, tuesday)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('<external_data>');
    const rows = await t.db.query<{ pillar: string; class_id: string | null; scheduled_at: Date }>(
      `select pillar, class_id, scheduled_at from public.content_items where idea ->> 'week' = '2026-W50' order by scheduled_at`,
    );
    expect(rows.rows.map((r) => r.pillar)).toEqual(['bootcamp', 'jadwal', 'tips']);
    expect(rows.rows[0]?.class_id).toBeNull();
    expect(rows.rows[0]?.scheduled_at.toISOString()).toBe('2026-12-07T12:00:00.000Z');
    // Before Monday 07:00 WIB of the next week nothing new is planned.
    expect(
      await maybeGenerateWeeklyIdeas(deps, TEST_ORG_ID, new Date('2026-12-13T23:00:00Z')),
    ).toBe(0);
    // Next week, while 3 ideas still wait at the idea gate, no new batch floods the group.
    expect(
      await maybeGenerateWeeklyIdeas(deps, TEST_ORG_ID, new Date('2026-12-15T03:00:00Z')),
    ).toBe(0);

    // "Cari ide baru": runs once per request, ideas start tomorrow, topic stays data.
    expect(await maybeRunIdeaRequest(deps, TEST_ORG_ID, tuesday)).toBe(0);
    await t.db.query(
      `update public.settings set ideas_requested_at = now(), ideas_request_topic = 'karier data',
              ideas_requested_by = 'whatsapp:6289****9999'`,
    );
    expect(await maybeRunIdeaRequest(deps, TEST_ORG_ID, tuesday)).toBe(3);
    expect(await maybeRunIdeaRequest(deps, TEST_ORG_ID, tuesday)).toBe(0);
    expect(calls.at(-1)).toContain('<external_data>karier data</external_data>');
    const requested = await t.db.query<{ status: string; scheduled_at: Date; by: string }>(
      `select status::text, scheduled_at, idea ->> 'requested_by' as by from public.content_items
        where idea ->> 'source' = 'request' order by scheduled_at`,
    );
    expect(requested.rows).toHaveLength(3);
    expect(requested.rows[0]?.status).toBe('idea');
    expect(requested.rows[0]?.by).toBe('whatsapp:6289****9999');
    expect(requested.rows[0]?.scheduled_at.getTime()).toBeGreaterThan(tuesday.getTime());
  });
});
