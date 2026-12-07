import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { closeDb, db, resetOffice } from './helpers/db';
import { E2eEnv } from './helpers/env';
import { clearN8nCalls, n8nCalls } from './helpers/n8n';

const ORG = E2eEnv.ORG_ID;
const SECRET = 'e2e-telegram-secret';
const CHAT = '777';

test.beforeEach(async () => {
  await resetOffice();
  await clearN8nCalls();
});

test.afterAll(async () => {
  await closeDb();
});

/** An item that already passed QA: the worker's Approval Desk opens UI, Telegram and email. */
async function awaitingItem(title: string): Promise<string> {
  const result = await db().query<{ id: string }>(
    `insert into public.content_items (org_id, title, status, caption, asset_urls)
     values ($1, $2, 'qa_passed', 'Caption uji e2e', $3) returning id::text`,
    [ORG, title, ['https://example.test/1.jpg', 'https://example.test/2.jpg']],
  );
  const id = result.rows[0]?.id ?? '';
  await expect.poll(() => status(id), { timeout: 30_000 }).toBe('awaiting_approval');
  return id;
}

const status = async (id: string) =>
  (
    await db().query<{ status: string }>(
      'select status::text from public.content_items where id = $1',
      [id],
    )
  ).rows[0]?.status;

const telegramApproval = async (contentId: string) => {
  const row = (
    await db().query<{ id: string; channel_ref: { nonce: string; revise_prompt_id?: number } }>(
      `select id::text, channel_ref from public.approvals where content_id = $1 and channel = 'telegram' and closed_at is null`,
      [contentId],
    )
  ).rows[0];
  if (!row) throw new Error('approval Telegram tidak ada');
  return row;
};

const webhook = (body: unknown, secret = SECRET) =>
  fetch(`${E2eEnv.BASE_URL}/api/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify(body),
  });

const callback = (data: string, chatId = CHAT) => ({
  update_id: 1,
  callback_query: { id: 'cb-1', data, message: { chat: { id: Number(chatId) }, message_id: 10 } },
});

test('Telegram: secret salah ditolak, chat lain diabaikan, Approve dari chat Fahmi berlaku', async () => {
  test.setTimeout(90_000);
  const id = await awaitingItem('Promo via Telegram');
  const approval = await telegramApproval(id);
  const data = `a:${approval.id}:${approval.channel_ref.nonce}`;

  expect((await webhook(callback(data), 'salah')).status).toBe(401);
  expect((await webhook(callback(data, '999'))).status).toBe(200);
  expect(await status(id)).toBe('awaiting_approval');
  // A forged nonce is refused too.
  await webhook(callback(`a:${approval.id}:palsu123`));
  expect(await status(id)).toBe('awaiting_approval');

  expect((await webhook(callback(data))).status).toBe(200);
  await expect.poll(() => status(id), { timeout: 30_000 }).not.toBe('awaiting_approval');
  const via = await db().query<{ approved_via: string }>(
    'select approved_via from public.content_items where id = $1',
    [id],
  );
  expect(via.rows[0]?.approved_via).toBe('telegram');
  // The buttons are removed and the chat is told who decided.
  await expect
    .poll(async () => (await n8nCalls()).map((c) => c.workflow))
    .toContain('telegram:editMessageReplyMarkup');
});

test('Telegram: Revisi meminta catatan lalu mengembalikan konten ke brief', async () => {
  test.setTimeout(90_000);
  const id = await awaitingItem('Promo revisi Telegram');
  const approval = await telegramApproval(id);
  await webhook(callback(`r:${approval.id}:${approval.channel_ref.nonce}`));
  const promptId = await expect
    .poll(async () => (await telegramApproval(id)).channel_ref.revise_prompt_id ?? 0)
    .toBeGreaterThan(0)
    .then(async () => (await telegramApproval(id)).channel_ref.revise_prompt_id ?? 0);
  expect(await status(id)).toBe('awaiting_approval');

  await webhook({
    update_id: 2,
    message: {
      chat: { id: 777 },
      text: 'Ganti foto cover',
      reply_to_message: { message_id: promptId },
    },
  });
  await expect
    .poll(
      async () => {
        const row = await db().query<{ revision_count: number; review_notes: string | null }>(
          'select revision_count, review_notes from public.content_items where id = $1',
          [id],
        );
        return row.rows[0];
      },
      { timeout: 30_000 },
    )
    .toMatchObject({ revision_count: 1 });
  const notes = await db().query<{ message: string | null }>(
    `select message from public.content_events where content_id = $1 and type = 'revision'`,
    [id],
  );
  expect(notes.rows[0]?.message).toBe('Ganti foto cover');
});

test('Email: membuka tautan tidak memutuskan, konfirmasi POST menyetujui, tautan sekali pakai', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const id = await awaitingItem('Promo via email');
  const email = await expect
    .poll(async () => (await n8nCalls()).find((c) => c.workflow === 'resend:emails'))
    .toBeTruthy()
    .then(async () => (await n8nCalls()).find((c) => c.workflow === 'resend:emails'));
  const html = z.object({ html: z.string() }).parse(email?.body).html;
  const link = /href="([^"]+\/approval\/[\w-]+)\?d=approve"/.exec(html)?.[1] ?? '';
  expect(link).toContain('/approval/');

  // No login needed: the token is the credential. Opening only shows the preview.
  await page.goto(`${link}?d=approve`);
  await expect(page.getByRole('heading', { name: 'Promo via email' })).toBeVisible();
  expect(await status(id)).toBe('awaiting_approval');

  await page.getByRole('button', { name: 'Ya, approve' }).click();
  await expect(page.getByRole('status')).toContainText('Disetujui');
  await expect.poll(() => status(id), { timeout: 30_000 }).not.toBe('awaiting_approval');
  const via = await db().query<{ approved_via: string }>(
    'select approved_via from public.content_items where id = $1',
    [id],
  );
  expect(via.rows[0]?.approved_via).toBe('email');

  await page.goto(`${link}?d=approve`);
  await expect(page.getByTestId('approval-link-invalid')).toBeVisible();
});
