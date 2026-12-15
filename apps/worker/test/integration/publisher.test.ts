import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startMockN8nServer, type MockN8nServer } from '../../scripts/mock-n8n-server';
import { publisherHandlers } from '../../src/content/handlers/publisher';
import { MetaPublisher } from '../../src/content/publish/meta';
import { TebarClient } from '../../src/content/publish/tebar';
import { ContentRunner } from '../../src/content/runner';
import { loadContent } from '../../src/content/store';
import { createTestLogger } from '../../src/lib/log';
import { createTestDatabase, TEST_ORG_ID, type TestDatabase } from '../helpers/db';
import { hasTestDatabase } from '../helpers/env';
import { testEnv } from '../helpers/worker';

describe.skipIf(!hasTestDatabase)('publisher (database, mock Graph API)', () => {
  let t: TestDatabase;
  let mock: MockN8nServer;

  beforeAll(async () => {
    t = await createTestDatabase();
    mock = await startMockN8nServer('unused');
  });
  afterAll(async () => {
    await mock?.close();
    await t?.drop();
  });
  beforeEach(async () => {
    mock.calls.length = 0;
    await t.db.query('delete from public.content_items');
  });

  const runner = (dryRun: boolean) => {
    const env = testEnv(t.url, {
      DRY_RUN: dryRun ? 'true' : 'false',
      PUBLISH_PROVIDER: 'meta',
    });
    const handlers = publisherHandlers({
      db: t.db,
      env,
      provider: new MetaPublisher({
        igUserId: '1789',
        accessToken: 'token-rahasia',
        graphBase: `${mock.url.replace(/\/webhook$/, '')}/graph`,
        pollIntervalMs: 1,
      }),
      telegram: undefined,
    });
    const [approved, scheduled] = handlers;
    if (!approved || !scheduled) throw new Error('publisher harus punya dua tahap');
    return {
      handlers: [approved, scheduled] as const,
      runner: new ContentRunner({
        db: t.db,
        log: createTestLogger(),
        orgId: TEST_ORG_ID,
        handlers,
      }),
    };
  };

  const insert = async (status: string, approved: boolean, slides = 3): Promise<string> => {
    const urls = Array.from({ length: slides }, (_, i) => `https://cdn.test/${i + 1}.jpg`);
    const result = await t.db.query<{ id: string }>(
      `insert into public.content_items (org_id, title, status, caption, hashtags, asset_urls, approved_at, approved_by)
       values ($1, 'Promo', $2::content_status, 'Caption', '{#data}', $3, $4, $5) returning id::text`,
      [TEST_ORG_ID, status, urls, approved ? new Date() : null, approved ? 'fahmi' : null],
    );
    return result.rows[0]?.id ?? '';
  };

  it('DRY_RUN never calls the publish endpoint and records would_post', async () => {
    const id = await insert('approved', true);
    const { runner: r, handlers } = runner(true);
    await t.db.query('update public.settings set dry_run = false');
    expect(await r.tick(handlers[0])).toBe(true);
    expect(mock.calls).toEqual([]);
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('posted');
    expect(item?.post_ids).toEqual({ instagram: { dry_run: true, provider: 'meta' } });
    const events = await t.db.query<{ type: string }>(
      `select type from public.content_events where content_id = $1 and type = 'would_post'`,
      [id],
    );
    expect(events.rows).toHaveLength(1);
  });

  it('posts a carousel: child containers, carousel container, publish; saves post ids', async () => {
    const id = await insert('approved', true);
    await t.db.query('update public.settings set dry_run = false');
    const { runner: r, handlers } = runner(false);
    expect(await r.tick(handlers[0])).toBe(true);
    const posts = mock.calls.filter((c) => c.workflow.startsWith('graph:POST'));
    expect(posts.map((c) => c.workflow)).toEqual([
      'graph:POST 1789/media',
      'graph:POST 1789/media',
      'graph:POST 1789/media',
      'graph:POST 1789/media',
      'graph:POST 1789/media_publish',
    ]);
    expect(posts[3]?.body).toMatchObject({ media_type: 'CAROUSEL', caption: 'Caption\n\n#data' });
    // The access token never shows up in what the mock recorded.
    expect(JSON.stringify(mock.calls)).not.toContain('token-rahasia');
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('posted');
    expect(item?.post_ids).toMatchObject({
      instagram: { provider: 'meta', permalink: expect.stringContaining('instagram.com') },
    });

    // Idempotent: running again for an already posted item publishes nothing.
    mock.calls.length = 0;
    await t.db.query(`update public.content_items set status = 'approved' where id = $1`, [id]);
    expect(await r.tick(handlers[0])).toBe(true);
    expect(mock.calls).toEqual([]);
    expect((await loadContent(t.db, id))?.status).toBe('posted');
  });

  it('never posts an item without approval, even if its status says approved', async () => {
    const id = await insert('approved', false);
    await t.db.query('update public.settings set dry_run = false');
    const { runner: r, handlers } = runner(false);
    for (let i = 0; i < 3; i++) {
      await r.tick(handlers[0]);
      await t.db.query('update public.content_items set retry_at = null where id = $1', [id]);
    }
    expect(mock.calls).toEqual([]);
    expect((await loadContent(t.db, id))?.status).toBe('failed');
    // Items waiting for approval are never even claimed by the publisher.
    const waiting = await insert('awaiting_approval', false);
    expect(await r.tick(handlers[0])).toBe(false);
    expect((await loadContent(t.db, waiting))?.status).toBe('awaiting_approval');
  });

  it('refuses an item that has approved_at but no recorded approver', async () => {
    const id = await insert('approved', true);
    await t.db.query('update public.content_items set approved_by = null where id = $1', [id]);
    await t.db.query('update public.settings set dry_run = false');
    const { runner: r, handlers } = runner(false);
    await r.tick(handlers[0]);
    expect(mock.calls).toEqual([]);
    const item = await loadContent(t.db, id);
    expect(item?.status).toBe('approved');
    expect(item?.review_notes).toContain('belum disetujui');
  });

  it('holds a scheduled post until its time', async () => {
    const id = await insert('approved', true, 1);
    await t.db.query(
      `update public.content_items set scheduled_at = now() + interval '1 hour' where id = $1`,
      [id],
    );
    await t.db.query('update public.settings set dry_run = false');
    const { runner: r, handlers } = runner(false);
    await r.tick(handlers[0]);
    expect((await loadContent(t.db, id))?.status).toBe('scheduled');
    expect(await r.tick(handlers[1])).toBe(false);
    await t.db.query(
      `update public.content_items set scheduled_at = now(), retry_at = now() where id = $1`,
      [id],
    );
    expect(await r.tick(handlers[1])).toBe(true);
    expect((await loadContent(t.db, id))?.status).toBe('posted');
    expect(mock.calls.map((c) => c.workflow)).toContain('graph:POST 1789/media_publish');
  });

  describe('Tebar', () => {
    const tebarRunner = () => {
      const env = testEnv(t.url, {
        DRY_RUN: 'false',
        PUBLISH_PROVIDER: 'tebar',
        TEBAR_API_KEY: 'tb_test',
        TEBAR_ACCOUNT_IDS: 'acc-ig',
      });
      const handlers = publisherHandlers({
        db: t.db,
        env,
        provider: undefined,
        tebar: new TebarClient({
          apiKey: 'tb_test',
          apiBase: `${mock.url.replace(/\/webhook$/, '')}/tebar/v1`,
        }),
        telegram: undefined,
      });
      return {
        handlers,
        runner: new ContentRunner({
          db: t.db,
          log: createTestLogger(),
          orgId: TEST_ORG_ID,
          handlers,
        }),
      };
    };

    it('hands an approved item to Tebar once, with schedule and idempotency key', async () => {
      await t.db.query('update public.settings set dry_run = false');
      const id = await insert('approved', true);
      const when = new Date(Date.now() + 86_400_000);
      await t.db.query('update public.content_items set scheduled_at = $2 where id = $1', [
        id,
        when,
      ]);
      const { runner: r, handlers } = tebarRunner();
      // With Tebar only the approved stage exists; Tebar keeps the schedule.
      expect(handlers).toHaveLength(1);
      const [approved] = handlers;
      if (!approved) throw new Error('tahap approved hilang');
      expect(await r.tick(approved)).toBe(true);
      const item = await loadContent(t.db, id);
      expect(item?.status).toBe('scheduled');
      expect(item?.post_ids?.tebar).toMatchObject({
        post_id: expect.stringMatching(/^tp\d+$/),
        status: 'scheduled',
      });
      const posts = mock.calls.filter((c) => c.workflow === 'tebar:POST posts');
      expect(posts).toHaveLength(1);
      const call = posts[0]?.body as {
        body: { scheduled_at: string; targets: unknown[]; media_urls: string[]; content: string };
        idempotencyKey: string;
        bearer: boolean;
      };
      expect(call.bearer).toBe(true);
      expect(call.idempotencyKey).toMatch(/^intelligo-[0-9a-f]{40}$/);
      expect(call.body.scheduled_at).toBe(when.toISOString());
      expect(call.body.targets).toEqual([{ account_id: 'acc-ig' }]);
      expect(call.body.media_urls).toHaveLength(3);
      expect(call.body.content).toContain('#data');
    });

    it('a crash after the request replays the same post instead of posting twice', async () => {
      await t.db.query('update public.settings set dry_run = false');
      const id = await insert('approved', true);
      const { runner: r, handlers } = tebarRunner();
      const [approved] = handlers;
      if (!approved) throw new Error('tahap approved hilang');
      expect(await r.tick(approved)).toBe(true);
      // Simulate: Tebar accepted but the answer was never saved, item back to approved.
      const key = (await loadContent(t.db, id))?.post_ids?.tebar as {
        idempotency_key: string;
        post_id: string;
      };
      await t.db.query(
        `update public.content_items set status = 'approved', post_ids = jsonb_build_object('tebar', jsonb_build_object('idempotency_key', $2::text)) where id = $1`,
        [id, key.idempotency_key],
      );
      expect(await r.tick(approved)).toBe(true);
      const posts = mock.calls.filter((c) => c.workflow === 'tebar:POST posts');
      expect(posts).toHaveLength(2);
      expect(
        new Set(posts.map((p) => (p.body as { idempotencyKey: string }).idempotencyKey)).size,
      ).toBe(1);
      expect((await loadContent(t.db, id))?.post_ids?.tebar).toMatchObject({
        post_id: key.post_id,
      });
    });

    it('refuses an item without a recorded approver and never calls Tebar', async () => {
      await t.db.query('update public.settings set dry_run = false');
      const id = await insert('approved', false);
      const { runner: r, handlers } = tebarRunner();
      const [approved] = handlers;
      if (!approved) throw new Error('tahap approved hilang');
      expect(await r.tick(approved)).toBe(true);
      expect(mock.calls.filter((c) => c.workflow.startsWith('tebar:'))).toEqual([]);
      expect((await loadContent(t.db, id))?.status).toBe('approved');
    });
  });
});
