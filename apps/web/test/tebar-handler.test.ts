import { describe, expect, it } from 'vitest';
import { signTebar } from '@intelligo/shared/tebar';
import {
  handleTebar,
  type TebarDeps,
  type TebarItem,
} from '../../../supabase/functions/tebar-webhook/handler';

const SECRET = 'rahasia-tebar-uji';
const NOW = 1_800_000_000;

function harness(item: TebarItem | null) {
  const events = new Set<string>();
  const updates: Record<string, unknown>[] = [];
  const transitions: { to: string; note: string }[] = [];
  const deps: TebarDeps = {
    secret: SECRET,
    now: () => NOW,
    findItem: () => Promise.resolve(item),
    insertEvent: (id) => {
      if (events.has(id)) return Promise.resolve('duplicate');
      events.add(id);
      return Promise.resolve('ok');
    },
    updateItem: (_id, patch) => {
      updates.push(patch);
      return Promise.resolve();
    },
    transition: (_id, to, note) => {
      transitions.push({ to, note });
      return Promise.resolve();
    },
    log: () => undefined,
  };
  const post = (event: unknown, secret = SECRET, t = NOW) => {
    const raw = JSON.stringify(event);
    return handleTebar('POST', raw, signTebar(raw, secret, t), deps);
  };
  return { deps, updates, transitions, post };
}

const item: TebarItem = { id: 'c1', status: 'scheduled', post_ids: { tebar: { post_id: 'p1' } } };

describe('Tebar webhook handler (Supabase Edge Function)', () => {
  it('rejects a wrong secret, an old timestamp and reports missing configuration', async () => {
    const { deps, post } = harness(item);
    const event = { id: 'e1', type: 'post.published', data: { post_id: 'p1' } };
    expect((await post(event, 'salah')).status).toBe(401);
    expect((await post(event, SECRET, NOW - 301)).status).toBe(401);
    deps.secret = '';
    expect((await post(event)).status).toBe(503);
  });

  it('marks a published post as posted once, ignoring duplicates', async () => {
    const { updates, transitions, post } = harness(item);
    const event = {
      id: 'e1',
      type: 'post.published',
      data: { post_id: 'p1', permalink: 'https://instagram.com/p/x' },
    };
    expect((await post(event)).body).toEqual({ ok: true });
    expect((await post(event)).body).toEqual({ ok: true, duplicate: true });
    expect(updates).toEqual([
      {
        post_ids: {
          tebar: { post_id: 'p1', status: 'published', permalink: 'https://instagram.com/p/x' },
        },
      },
    ]);
    expect(transitions).toEqual([{ to: 'posted', note: 'Tayang: https://instagram.com/p/x' }]);
  });

  it('records a failure with its reason', async () => {
    const { updates, transitions, post } = harness(item);
    await post({
      id: 'e2',
      type: 'post.failed',
      data: { post_id: 'p1', platform: 'instagram', error_message: 'token kedaluwarsa' },
    });
    expect(updates[0]?.review_notes).toBe('Tebar gagal (instagram): token kedaluwarsa');
    expect(transitions[0]?.to).toBe('failed');
  });

  it('ignores other events and unknown posts', async () => {
    const { post } = harness(null);
    expect((await post({ id: 'e3', type: 'account.updated', data: {} })).body).toEqual({
      ok: true,
      ignored: true,
    });
    expect(
      (await post({ id: 'e4', type: 'post.published', data: { post_id: 'zz' } })).body,
    ).toEqual({ ok: true, unknown_post: true });
  });
});
