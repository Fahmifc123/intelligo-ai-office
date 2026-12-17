import { hashApprovalToken, parseCallbackData } from '@intelligo/shared/approval';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockN8nServer, type MockN8nServer } from '../../scripts/mock-n8n-server';
import { applyApprovalDecision } from '../../src/content/approval';
import {
  announceDecision,
  openApprovalChannels,
  remindStaleApprovals,
} from '../../src/content/channels';
import { createTestLogger } from '../../src/lib/log';
import { createTestDatabase, TEST_ORG_ID, type TestDatabase } from '../helpers/db';
import { hasTestDatabase } from '../helpers/env';
import { testEnv } from '../helpers/worker';

describe.skipIf(!hasTestDatabase)(
  'content approval channels (database, mock Telegram/Resend)',
  () => {
    let t: TestDatabase;
    let mock: MockN8nServer;
    const secret = 'rahasia-link';

    beforeAll(async () => {
      t = await createTestDatabase();
      mock = await startMockN8nServer('unused');
    });
    afterAll(async () => {
      await mock?.close();
      await t?.drop();
    });

    const deps = () => ({
      db: t.db,
      log: createTestLogger(),
      env: testEnv(t.url, {
        TELEGRAM_BOT_TOKEN: '123:abc',
        TELEGRAM_ALLOWED_CHAT_ID: '777',
        TELEGRAM_API_BASE: `${mock.url.replace(/\/webhook$/, '')}/telegram`,
        RESEND_API_KEY: 're_test',
        RESEND_API_BASE: `${mock.url.replace(/\/webhook$/, '')}/resend`,
        APPROVER_EMAIL: 'fahmi@example.test',
        APPROVAL_LINK_SECRET: secret,
        PUBLIC_SITE_URL: 'https://office.example.test',
      }),
    });

    const insertAwaiting = async (title: string): Promise<string> => {
      const result = await t.db.query<{ id: string }>(
        `insert into public.content_items (org_id, title, status, caption, asset_urls)
       values ($1, $2, 'qa_passed', 'Caption uji', $3) returning id::text`,
        [TEST_ORG_ID, title, ['https://x.test/1.jpg', 'https://x.test/2.jpg']],
      );
      const id = result.rows[0]?.id ?? '';
      return id;
    };

    it('notifies on Telegram (album + buttons) and by email with a one-time link', async () => {
      mock.calls.length = 0;
      const id = await insertAwaiting('Promo uji');
      const channels = await openApprovalChannels(deps(), TEST_ORG_ID, id);
      expect(channels).toEqual(['ui', 'telegram', 'email']);

      const names = mock.calls.map((c) => c.workflow);
      expect(names).toEqual(['telegram:sendMediaGroup', 'telegram:sendMessage', 'resend:emails']);
      const message = mock.calls[1]?.body as {
        chat_id: string;
        reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] };
      };
      expect(message.chat_id).toBe('777');
      const buttons = message.reply_markup.inline_keyboard[0] ?? [];
      expect(buttons.map((b) => b.text)).toEqual(['Approve', 'Revisi', 'Tolak']);
      const callback = parseCallbackData(buttons[0]?.callback_data ?? '');
      expect(callback?.decision).toBe('approve');

      const email = mock.calls[2]?.body as { to: string[]; html: string };
      expect(email.to).toEqual(['fahmi@example.test']);
      const token = /\/approval\/([\w-]+)\?d=approve/.exec(email.html)?.[1] ?? '';
      expect(token.length).toBeGreaterThan(30);
      // Only the hash of the token is stored.
      const stored = await t.db.query<{ token_hash: string; expires_at: Date }>(
        `select token_hash, expires_at from public.approvals where content_id = $1 and channel = 'email'`,
        [id],
      );
      expect(stored.rows[0]?.token_hash).toBe(hashApprovalToken(token, secret));
      expect(stored.rows[0]?.token_hash).not.toContain(token);
      expect((stored.rows[0]?.expires_at.getTime() ?? 0) - Date.now()).toBeGreaterThan(
        23 * 3600_000,
      );
    });

    it('applies the first decision (email), ignores Telegram afterwards, and removes the buttons', async () => {
      mock.calls.length = 0;
      const id = await insertAwaiting('Promo dua kanal');
      await openApprovalChannels(deps(), TEST_ORG_ID, id);
      await t.db.query(
        `update public.content_items set status = 'awaiting_approval' where id = $1`,
        [id],
      );
      const rows = await t.db.query<{ id: string; channel: string }>(
        `select id::text, channel from public.approvals where content_id = $1`,
        [id],
      );
      const byChannel = Object.fromEntries(rows.rows.map((r) => [r.channel, r.id]));
      // Email and Telegram decide almost at the same time; email lands first.
      await t.db.query(
        `update public.approvals set decision = 'approve', decided_by = 'email', decided_at = now() where id = $1`,
        [byChannel.email],
      );
      await t.db.query(
        `update public.approvals set decision = 'reject', decided_by = 'telegram', decided_at = now() where id = $1`,
        [byChannel.telegram],
      );
      const log = createTestLogger();
      const [first, second] = [
        await applyApprovalDecision(t.db, log, byChannel.email ?? ''),
        await applyApprovalDecision(t.db, log, byChannel.telegram ?? ''),
      ];
      expect([first, second]).toEqual(['approved', 'ignored']);
      const item = await t.db.query<{ status: string; approved_via: string }>(
        'select status::text, approved_via from public.content_items where id = $1',
        [id],
      );
      expect(item.rows[0]).toEqual({ status: 'approved', approved_via: 'email' });
      const open = await t.db.query<{ n: number }>(
        `select count(*)::int as n from public.approvals where content_id = $1 and closed_at is null`,
        [id],
      );
      expect(open.rows[0]?.n).toBe(0);

      mock.calls.length = 0;
      await announceDecision(deps(), byChannel.email ?? '', first);
      expect(mock.calls.map((c) => c.workflow)).toEqual([
        'telegram:editMessageReplyMarkup',
        'telegram:sendMessage',
      ]);
      expect(String((mock.calls[1]?.body as { text: string }).text)).toContain(
        'Disetujui lewat email',
      );
    });

    const waDeps = () => ({
      db: t.db,
      log: createTestLogger(),
      env: testEnv(t.url, {
        FONNTE_TOKEN: 'fonnte-test-token',
        FONNTE_API_BASE: `${mock.url.replace(/\/webhook$/, '')}/fonnte`,
        APPROVER_WA: '0812-3456-9950',
        APPROVAL_LINK_SECRET: secret,
        PUBLIC_SITE_URL: 'https://office.example.test',
      }),
    });

    it('notifies on WhatsApp with a signed link and a reply code, then confirms the decision', async () => {
      mock.calls.length = 0;
      const id = await insertAwaiting('Promo WhatsApp');
      expect(await openApprovalChannels(waDeps(), TEST_ORG_ID, id)).toEqual(['ui', 'whatsapp']);
      // The decision text first, then one attachment per designed slide.
      expect(mock.calls.map((c) => c.workflow)).toEqual([
        'fonnte:send',
        'fonnte:send',
        'fonnte:send',
      ]);
      const images = mock.calls.slice(1).map((c) => (c.body as { url?: string }).url);
      expect(images.every((u) => typeof u === 'string' && u.startsWith('http'))).toBe(true);
      const sent = mock.calls[0]?.body as { target: string; message: string; authorized: boolean };
      expect(sent.target).toBe('6281234569950');
      expect(sent.authorized).toBe(true);
      const token = /\/approval\/([\w-]+)/.exec(sent.message)?.[1] ?? '';
      const code = /SETUJU ([A-Z0-9]{4})/.exec(sent.message)?.[1] ?? '';
      expect(code).toHaveLength(4);
      expect(sent.message).toContain('Caption uji');
      const stored = await t.db.query<{
        id: string;
        token_hash: string;
        channel_ref: { code: string };
      }>(
        `select id::text, token_hash, channel_ref from public.approvals where content_id = $1 and channel = 'whatsapp'`,
        [id],
      );
      const row = stored.rows[0];
      expect(row?.token_hash).toBe(hashApprovalToken(token, secret));
      expect(row?.channel_ref.code).toBe(code);

      // The web webhook records "SETUJU <code>"; the worker applies it and confirms on WhatsApp.
      await t.db.query(
        `update public.content_items set status = 'awaiting_approval' where id = $1`,
        [id],
      );
      await t.db.query(
        `update public.approvals set decision = 'approve', decided_by = 'whatsapp', decided_at = now() where id = $1`,
        [row?.id],
      );
      const log = createTestLogger();
      expect(await applyApprovalDecision(t.db, log, row?.id ?? '')).toBe('approved');
      const item = await t.db.query<{ status: string; approved_via: string }>(
        'select status::text, approved_via from public.content_items where id = $1',
        [id],
      );
      expect(item.rows[0]).toEqual({ status: 'approved', approved_via: 'whatsapp' });
      mock.calls.length = 0;
      await announceDecision(waDeps(), row?.id ?? '', 'approved');
      const confirm = mock.calls[0]?.body as { message: string };
      expect(confirm.message).toBe('Disetujui lewat whatsapp: Promo WhatsApp');
    });

    it('sends to the WhatsApp group with a dashboard link instead of a decision link', async () => {
      mock.calls.length = 0;
      const id = await insertAwaiting('Promo grup');
      const env = { ...waDeps().env, WA_GROUP_ID: '120363415200149378@g.us' };
      expect(await openApprovalChannels({ ...waDeps(), env }, TEST_ORG_ID, id)).toEqual([
        'ui',
        'whatsapp',
      ]);
      const sent = mock.calls[0]?.body as { target: string; message: string; countryCode: string };
      expect(sent.target).toBe('120363415200149378@g.us');
      expect(sent.countryCode).toBe('0');
      expect(sent.message).toContain(
        'Pratinjau di dashboard (perlu login): https://office.example.test/',
      );
      expect(sent.message).not.toContain('/approval/');
      expect(sent.message).toContain('@<nomor bot> SETUJU');
      const stored = await t.db.query<{ token_hash: string | null }>(
        `select token_hash from public.approvals where content_id = $1 and channel = 'whatsapp'`,
        [id],
      );
      expect(stored.rows[0]?.token_hash).toBeNull();
    });

    it('skips WhatsApp when the approver number is invalid', async () => {
      mock.calls.length = 0;
      const id = await insertAwaiting('Nomor salah');
      const env = { ...waDeps().env, APPROVER_WA: '021555' };
      expect(await openApprovalChannels({ ...waDeps(), env }, TEST_ORG_ID, id)).toEqual(['ui']);
      expect(mock.calls).toHaveLength(0);
    });

    it('reminds once after 24 hours and never approves on its own', async () => {
      const id = await insertAwaiting('Promo lama');
      await openApprovalChannels(deps(), TEST_ORG_ID, id);
      await t.db.query(
        `update public.content_items set status = 'awaiting_approval' where id = $1`,
        [id],
      );
      await t.db.query(
        `update public.approvals set created_at = now() - interval '25 hours' where content_id = $1`,
        [id],
      );
      mock.calls.length = 0;
      expect(await remindStaleApprovals(deps())).toBe(1);
      expect(mock.calls.map((c) => c.workflow)).toEqual(['telegram:sendMessage', 'resend:emails']);
      expect(await remindStaleApprovals(deps())).toBe(0);
      const item = await t.db.query<{ status: string }>(
        'select status::text from public.content_items where id = $1',
        [id],
      );
      expect(item.rows[0]?.status).toBe('awaiting_approval');
    });
  },
);
