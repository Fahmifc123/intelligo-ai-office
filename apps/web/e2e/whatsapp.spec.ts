import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { closeDb, db, resetOffice } from './helpers/db';
import { E2eEnv } from './helpers/env';
import { clearN8nCalls, n8nCalls } from './helpers/n8n';

const ORG = E2eEnv.ORG_ID;
const APPROVER = '6281234569950';

test.beforeEach(async () => {
  await resetOffice();
  await clearN8nCalls();
});

test.afterAll(async () => {
  await closeDb();
});

const status = async (id: string) =>
  (
    await db().query<{ status: string }>(
      'select status::text from public.content_items where id = $1',
      [id],
    )
  ).rows[0]?.status;

const GROUP = '120363000000000001@g.us';
const BOT = '6285700001111';

const WaSend = z.object({ target: z.string(), message: z.string() });

const waMessages = async () =>
  (await n8nCalls()).filter((c) => c.workflow === 'fonnte:send').map((c) => WaSend.parse(c.body));

/** An item past QA; the worker opens the approval round, including WhatsApp. */
async function awaitingItem(title: string): Promise<{ id: string; code: string; link: string }> {
  const result = await db().query<{ id: string }>(
    `insert into public.content_items (org_id, title, status, caption, asset_urls)
     values ($1, $2, 'qa_passed', 'Caption uji WhatsApp', $3) returning id::text`,
    [ORG, title, ['https://example.test/1.jpg']],
  );
  const id = result.rows[0]?.id ?? '';
  await expect.poll(() => status(id), { timeout: 30_000 }).toBe('awaiting_approval');
  await expect
    .poll(async () => (await waMessages()).some((m) => m.message.includes(title)))
    .toBe(true);
  const message = (await waMessages()).find((m) => m.message.includes(title));
  expect(message?.target).toBe(APPROVER);
  return {
    id,
    code: /SETUJU ([A-Z0-9]{4})/.exec(message?.message ?? '')?.[1] ?? '',
    link: /(https?:\/\/\S+\/approval\/[\w-]+)/.exec(message?.message ?? '')?.[1] ?? '',
  };
}

const webhook = (body: unknown, secret = 'e2e-fonnte-secret') =>
  fetch(`${E2eEnv.BASE_URL}/api/fonnte/webhook?secret=${secret}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('WhatsApp: secret salah ditolak, nomor lain diabaikan, SETUJU dari Fahmi berlaku', async () => {
  test.setTimeout(90_000);
  const { id, code } = await awaitingItem('Promo via WhatsApp');
  expect(code).toHaveLength(4);

  expect((await fetch(`${E2eEnv.BASE_URL}/api/fonnte/webhook`)).status).toBe(200);
  expect((await webhook({ sender: APPROVER, message: `SETUJU ${code}` }, 'salah')).status).toBe(
    401,
  );
  expect((await webhook({ sender: '6289999999999', message: `SETUJU ${code}` })).status).toBe(200);
  expect((await webhook({ sender: APPROVER, message: 'halo, sudah dikirim?' })).status).toBe(200);
  expect((await webhook({ sender: APPROVER, message: 'SETUJU ZZZZ' })).status).toBe(200);
  expect(await status(id)).toBe('awaiting_approval');

  expect((await webhook({ sender: '0812-3456-9950', message: `setuju ${code}` })).status).toBe(200);
  await expect.poll(() => status(id), { timeout: 30_000 }).not.toBe('awaiting_approval');
  const via = await db().query<{ approved_via: string }>(
    'select approved_via from public.content_items where id = $1',
    [id],
  );
  expect(via.rows[0]?.approved_via).toBe('whatsapp');
  const texts = (await waMessages()).map((m) => m.message);
  expect(texts.some((t) => t.includes('ZZZZ tidak berlaku'))).toBe(true);
  expect(texts.some((t) => t.startsWith('Disetujui') && t.includes(code))).toBe(true);
});

test('WhatsApp: REVISI dengan catatan mengembalikan konten', async () => {
  test.setTimeout(90_000);
  const { id, code } = await awaitingItem('Promo revisi WhatsApp');
  await webhook({ sender: APPROVER, message: `REVISI ${code} ganti foto cover` });
  await expect
    .poll(
      async () =>
        (
          await db().query<{ message: string | null }>(
            `select message from public.content_events where content_id = $1 and type = 'revision'`,
            [id],
          )
        ).rows[0]?.message,
      { timeout: 30_000 },
    )
    .toBe('ganti foto cover');
});

test('WhatsApp: tautan di pesan membuka pratinjau dan bisa menyetujui', async ({ page }) => {
  test.setTimeout(90_000);
  const { id, link } = await awaitingItem('Promo tautan WhatsApp');
  const path = new URL(link).pathname;
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Promo tautan WhatsApp' })).toBeVisible();
  expect(await status(id)).toBe('awaiting_approval');
  await page.getByRole('button', { name: 'Ya, approve' }).click();
  await expect(page.getByRole('status')).toContainText('Disetujui');
  await expect.poll(() => status(id), { timeout: 30_000 }).not.toBe('awaiting_approval');
  const via = await db().query<{ approved_via: string }>(
    'select approved_via from public.content_items where id = $1',
    [id],
  );
  expect(via.rows[0]?.approved_via).toBe('whatsapp');
});

test('Grup WA: perlu mention bot, anggota mana pun boleh, tanpa kode bila hanya satu antrean', async () => {
  test.setTimeout(90_000);
  const { id } = await awaitingItem('Promo grup WhatsApp');
  const MEMBER = '6289999999999';
  const group = (member: string, message: string) =>
    webhook({ sender: GROUP, member, device: BOT, message });

  // No mention: ordinary group chatter is ignored.
  await group(MEMBER, 'setuju');
  // Mentioning someone else is not mentioning the bot.
  await group(MEMBER, '@6281299990000 setuju');
  // Another group is ignored.
  await webhook({
    sender: '120363999999999999@g.us',
    member: MEMBER,
    device: BOT,
    message: `@${BOT} setuju`,
  });
  expect(await status(id)).toBe('awaiting_approval');

  // Any member (not in APPROVER_WA) who mentions the bot decides.
  await group(MEMBER, `@${BOT} setuju`);
  await expect.poll(() => status(id), { timeout: 30_000 }).not.toBe('awaiting_approval');
  const decided = await db().query<{ approved_via: string; approved_by: string }>(
    'select approved_via, approved_by from public.content_items where id = $1',
    [id],
  );
  expect(decided.rows[0]?.approved_via).toBe('whatsapp');
  expect(decided.rows[0]?.approved_by).toBe('whatsapp:6289****9999');
  const replies = (await waMessages()).filter((m) => m.target === GROUP);
  expect(replies.some((m) => m.message.startsWith('Disetujui'))).toBe(true);
});
