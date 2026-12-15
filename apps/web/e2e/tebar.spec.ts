import { signTebar } from '@intelligo/shared/tebar';
import { expect, test } from '@playwright/test';
import { closeDb, db, resetOffice } from './helpers/db';
import { E2eEnv } from './helpers/env';

const ORG = E2eEnv.ORG_ID;
const SECRET = 'whsec_e2e';

test.beforeEach(async () => {
  await resetOffice();
});
test.afterAll(async () => {
  await closeDb();
});

async function scheduledItem(postId: string): Promise<string> {
  const result = await db().query<{ id: string }>(
    `insert into public.content_items (org_id, title, status, caption, asset_urls, approved_at, approved_by, post_ids)
     values ($1, $2, 'scheduled', 'Caption', $3, now(), 'fahmi', jsonb_build_object('tebar', jsonb_build_object('post_id', $4::text)))
     returning id::text`,
    [ORG, `Tebar ${postId}`, ['https://example.test/1.jpg'], postId],
  );
  return result.rows[0]?.id ?? '';
}

const item = async (id: string) =>
  (
    await db().query<{
      status: string;
      post_ids: { tebar: { status?: string; permalink?: string } };
    }>('select status::text, post_ids from public.content_items where id = $1', [id])
  ).rows[0];

test('Webhook Tebar: tanda tangan dicek, tayang tercatat, event ganda diabaikan', async ({
  request,
  baseURL,
}) => {
  const postId = `tp-e2e-${Date.now()}`;
  const id = await scheduledItem(postId);
  const body = JSON.stringify({
    id: `evt-${postId}`,
    type: 'post.published',
    created_at: new Date().toISOString(),
    data: { post_id: postId, platform: 'instagram', permalink: 'https://instagram.com/p/abc' },
  });
  const url = `${baseURL}/api/tebar/webhook`;
  const now = Math.floor(Date.now() / 1000);

  const forged = await request.post(url, {
    data: body,
    headers: {
      'content-type': 'application/json',
      'tebar-signature': signTebar(body, 'salah', now),
    },
  });
  expect(forged.status()).toBe(401);
  const stale = await request.post(url, {
    data: body,
    headers: {
      'content-type': 'application/json',
      'tebar-signature': signTebar(body, SECRET, now - 600),
    },
  });
  expect(stale.status()).toBe(401);
  expect((await item(id))?.status).toBe('scheduled');

  const ok = await request.post(url, {
    data: body,
    headers: {
      'content-type': 'application/json',
      'tebar-signature': signTebar(body, SECRET, now),
    },
  });
  expect(ok.status()).toBe(200);
  const after = await item(id);
  expect(after?.status).toBe('posted');
  expect(after?.post_ids.tebar).toMatchObject({
    status: 'published',
    permalink: 'https://instagram.com/p/abc',
  });

  const again = await request.post(url, {
    data: body,
    headers: {
      'content-type': 'application/json',
      'tebar-signature': signTebar(body, SECRET, now),
    },
  });
  expect(await again.json()).toMatchObject({ duplicate: true });
});

test('Webhook Tebar: post gagal memindahkan konten ke Gagal dengan alasannya', async ({
  request,
  baseURL,
}) => {
  const postId = `tp-e2e-fail-${Date.now()}`;
  const id = await scheduledItem(postId);
  const body = JSON.stringify({
    id: `evt-${postId}`,
    type: 'post.failed',
    data: {
      post_id: postId,
      platform: 'instagram',
      error_code: 'token_expired',
      error_message: 'Token kedaluwarsa',
    },
  });
  const response = await request.post(`${baseURL}/api/tebar/webhook`, {
    data: body,
    headers: {
      'content-type': 'application/json',
      'tebar-signature': signTebar(body, SECRET, Math.floor(Date.now() / 1000)),
    },
  });
  expect(response.status()).toBe(200);
  expect((await item(id))?.status).toBe('failed');
  const notes = await db().query<{ review_notes: string }>(
    'select review_notes from public.content_items where id = $1',
    [id],
  );
  expect(notes.rows[0]?.review_notes).toContain('Token kedaluwarsa');
});
