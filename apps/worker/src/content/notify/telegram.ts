import { buildCallbackData } from '@intelligo/shared/approval';
import type { ApprovalStage, ContentItemRow } from '@intelligo/shared';
import { briefText } from '../brief-text';
import { z } from 'zod';

const TIMEOUT_MS = 20_000;
const TelegramResponse = z.object({ ok: z.boolean(), description: z.string().optional() });
const SentMessage = z.object({ ok: z.literal(true), result: z.object({ message_id: z.number() }) });

export class TelegramError extends Error {}

/** Minimal Telegram Bot API client for the approval channel (one allowed chat only). */
export class TelegramClient {
  constructor(
    private readonly token: string,
    readonly chatId: string,
    private readonly apiBase: string,
  ) {}

  async call(method: string, body: Record<string, unknown>): Promise<unknown> {
    const response = await fetch(`${this.apiBase.replace(/\/+$/, '')}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => null);
    const parsed = TelegramResponse.safeParse(json);
    if (!response.ok || !parsed.success || !parsed.data.ok) {
      // Never include the token (it is part of the URL) in errors or logs.
      throw new TelegramError(
        `Telegram ${method} gagal (HTTP ${response.status})${parsed.success && parsed.data.description ? `: ${parsed.data.description}` : ''}`,
      );
    }
    return json;
  }

  async sendText(text: string, extra: Record<string, unknown> = {}): Promise<number> {
    const sent = SentMessage.parse(
      await this.call('sendMessage', { chat_id: this.chatId, text: text.slice(0, 4096), ...extra }),
    );
    return sent.result.message_id;
  }
}

/** Slides as an album (or one photo), then the caption with Approve / Revisi / Tolak buttons. */
export async function sendTelegramApproval(
  client: TelegramClient,
  item: ContentItemRow,
  approvalId: string,
  nonce: string,
  stage: ApprovalStage = 'final',
): Promise<{ message_id: number }> {
  const photos = stage === 'final' ? item.asset_urls.slice(0, 10) : [];
  if (photos.length === 1) {
    await client.call('sendPhoto', { chat_id: client.chatId, photo: photos[0] });
  } else if (photos.length > 1) {
    await client.call('sendMediaGroup', {
      chat_id: client.chatId,
      media: photos.map((url) => ({ type: 'photo', media: url })),
    });
  }
  const text =
    stage === 'brief'
      ? [
          `Ide menunggu persetujuan: ${item.title}`,
          '',
          briefText(item),
          '',
          'Produksi (desain dan caption) baru dimulai setelah Anda menekan Approve.',
        ].join('\n')
      : [
          `Konten menunggu persetujuan final: ${item.title}`,
          '',
          item.caption ?? '(tanpa caption)',
          item.hashtags?.length ? `\n${item.hashtags.join(' ')}` : '',
          '',
          'Tidak ada yang tayang sebelum Anda menekan Approve.',
        ].join('\n');
  const messageId = await client.sendText(text, {
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Approve', callback_data: buildCallbackData('approve', approvalId, nonce) },
          { text: 'Revisi', callback_data: buildCallbackData('revise', approvalId, nonce) },
          { text: 'Tolak', callback_data: buildCallbackData('reject', approvalId, nonce) },
        ],
      ],
    },
  });
  return { message_id: messageId };
}
