import { parseCallbackData, safeEqual } from '@intelligo/shared/approval';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { recordDecision } from '@/lib/approvals/record';
import { telegramCall } from '@/lib/approvals/telegram';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const Chat = z.object({ id: z.union([z.number(), z.string()]).transform(String) });
const Update = z.object({
  callback_query: z
    .object({
      id: z.string(),
      data: z.string().max(64).optional(),
      message: z.object({ chat: Chat }).optional(),
    })
    .optional(),
  message: z
    .object({
      chat: Chat,
      text: z.string().max(1000).optional(),
      reply_to_message: z.object({ message_id: z.number() }).optional(),
    })
    .optional(),
});

const Ref = z.object({ nonce: z.string(), revise_prompt_id: z.number().optional() }).passthrough();

/**
 * Telegram webhook for content approvals (spec section 7). Verified by the secret header that
 * Telegram sends; only TELEGRAM_ALLOWED_CHAT_ID may decide. Always answers 200 to Telegram
 * except for a bad secret, so it does not retry.
 */
export async function POST(request: NextRequest) {
  const env = readServerEnv();
  const secret = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ALLOWED_CHAT_ID) {
    return NextResponse.json({ error: 'Telegram belum dikonfigurasi.' }, { status: 503 });
  }
  if (!safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'Secret tidak valid.' }, { status: 401 });
  }
  const parsed = Update.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: true });
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_ALLOWED_CHAT_ID;
  const tg = (method: string, body: Record<string, unknown>) =>
    telegramCall(env.TELEGRAM_API_BASE, token, method, body);
  const admin = getAdminSupabase();

  const callback = parsed.data.callback_query;
  if (callback) {
    if (callback.message?.chat.id !== chatId) {
      await tg('answerCallbackQuery', { callback_query_id: callback.id, text: 'Tidak diizinkan.' });
      return NextResponse.json({ ok: true });
    }
    const data = callback.data ? parseCallbackData(callback.data) : null;
    const { data: approval } = data
      ? await admin
          .from('approvals')
          .select('id, channel_ref, decided_at, closed_at')
          .eq('id', data.approvalId)
          .eq('channel', 'telegram')
          .maybeSingle()
      : { data: null };
    const ref = Ref.safeParse(approval?.channel_ref);
    if (
      !data ||
      !approval ||
      !ref.success ||
      !safeEqual(ref.data.nonce, data.nonce) ||
      approval.decided_at ||
      approval.closed_at
    ) {
      await tg('answerCallbackQuery', {
        callback_query_id: callback.id,
        text: 'Konten ini sudah diputuskan atau tautannya tidak berlaku.',
      });
      return NextResponse.json({ ok: true });
    }
    if (data.decision === 'revise') {
      const prompt = z.object({ result: z.object({ message_id: z.number() }) }).safeParse(
        await tg('sendMessage', {
          chat_id: chatId,
          text: 'Balas pesan ini dengan catatan revisi.',
          reply_markup: { force_reply: true },
        }),
      );
      if (prompt.success) {
        await admin
          .from('approvals')
          .update({ channel_ref: { ...ref.data, revise_prompt_id: prompt.data.result.message_id } })
          .eq('id', approval.id);
      }
      await tg('answerCallbackQuery', {
        callback_query_id: callback.id,
        text: 'Tulis catatan revisi.',
      });
      return NextResponse.json({ ok: true });
    }
    const recorded = await recordDecision(
      { id: approval.id, channel: 'telegram' },
      data.decision,
      'telegram',
      null,
    );
    await tg('answerCallbackQuery', {
      callback_query_id: callback.id,
      text: recorded ? 'Keputusan tercatat.' : 'Konten ini sudah diputuskan.',
    });
    return NextResponse.json({ ok: true });
  }

  // A reply to the "catatan revisi" prompt records the revision with that note.
  const message = parsed.data.message;
  if (message?.reply_to_message && message.chat.id === chatId && message.text) {
    const { data: rows } = await admin
      .from('approvals')
      .select('id, channel_ref')
      .eq('channel', 'telegram')
      .is('decided_at', null)
      .is('closed_at', null);
    const target = (rows ?? []).find(
      (row) =>
        Ref.safeParse(row.channel_ref).data?.revise_prompt_id ===
        message.reply_to_message?.message_id,
    );
    if (target) {
      const recorded = await recordDecision(
        { id: String(target.id), channel: 'telegram' },
        'revise',
        'telegram',
        message.text.trim().slice(0, 1000),
      );
      await tg('sendMessage', {
        chat_id: chatId,
        text: recorded ? 'Catatan revisi tercatat.' : 'Konten ini sudah diputuskan.',
      });
    }
  }
  return NextResponse.json({ ok: true });
}
