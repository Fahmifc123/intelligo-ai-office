import { maskPhone, type ApprovalStage, type ContentItemRow } from '@intelligo/shared';
import { FonnteSendResponse, isWaGroupId, waReplyHelp } from '@intelligo/shared/whatsapp';
import { briefText } from '../brief-text';

const TIMEOUT_MS = 20_000;
/** WhatsApp allows longer messages, but long ones are hard to read on a phone. */
const MAX_LENGTH = 3500;
/** Instagram carousels hold up to 10 slides. */
const MAX_IMAGES = 10;

export class WhatsappError extends Error {}

/** Minimal Fonnte client: sends text to one approver number or one group. */
export class FonnteClient {
  constructor(
    private readonly token: string,
    readonly target: string,
    private readonly apiBase: string,
  ) {}

  get isGroup(): boolean {
    return isWaGroupId(this.target);
  }

  /** Masked target for logs (SPEC: never log full phone numbers). */
  get maskedTarget(): string {
    return this.isGroup ? 'grup WhatsApp' : maskPhone(this.target);
  }

  async sendText(message: string): Promise<void> {
    await this.send({ message: message.slice(0, MAX_LENGTH) });
  }

  /** One image as an attachment; Fonnte downloads it from the public URL. */
  async sendImage(url: string, caption: string): Promise<void> {
    await this.send({ message: caption.slice(0, 500), url });
  }

  private async send(fields: Record<string, string>): Promise<void> {
    const body = new URLSearchParams({
      target: this.target,
      ...fields,
      // countryCode rewrites numbers; a group id must be sent as-is.
      countryCode: this.isGroup ? '0' : '62',
    });
    const response = await fetch(`${this.apiBase.replace(/\/+$/, '')}/send`, {
      method: 'POST',
      // Fonnte expects the device token as-is, without a "Bearer" prefix.
      headers: { authorization: this.token },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => null);
    const parsed = FonnteSendResponse.safeParse(json);
    if (!response.ok || !parsed.success || !parsed.data.status) {
      const reason = parsed.success ? (parsed.data.reason ?? parsed.data.detail) : undefined;
      // Never include the token or the full number in errors.
      throw new WhatsappError(
        `Fonnte gagal mengirim ke ${this.maskedTarget} (HTTP ${response.status})${reason ? `: ${reason}` : ''}`,
      );
    }
  }
}

/** Approval message: summary, a signed preview link and the reply commands with the code. */
export async function sendWhatsappApproval(
  client: FonnteClient,
  item: ContentItemRow,
  link: string,
  code: string,
  stage: ApprovalStage = 'final',
  /** Slide images sent after the text: the draft at the idea gate, the final slides later. */
  images: readonly string[] = [],
): Promise<number> {
  const body =
    stage === 'brief'
      ? [`*Ide menunggu persetujuan:* ${item.title}`, '', briefText(item)]
      : [
          `*Konten menunggu persetujuan final:* ${item.title}`,
          '',
          item.caption ?? '(tanpa caption)',
          item.hashtags?.length ? `\n${item.hashtags.join(' ')}` : '',
          '',
          `${item.asset_urls.length} slide.`,
        ];
  // The link and the reply commands must survive truncation, so only the summary is cut.
  const tail = [
    '',
    client.isGroup
      ? `Pratinjau di dashboard (perlu login): ${link}`
      : `Pratinjau dan putuskan: ${link}`,
    '',
    waReplyHelp(code, stage, client.isGroup),
  ].join('\n');
  const summary = body.join('\n');
  const room = MAX_LENGTH - tail.length - 4;
  await client.sendText(
    `${summary.length > room ? `${summary.slice(0, room)}...` : summary}\n${tail}`,
  );
  // Attachments are best effort: the decision text above is what matters.
  let sent = 0;
  for (const [i, url] of images.slice(0, MAX_IMAGES).entries()) {
    const label =
      stage === 'brief'
        ? `Draf pratinjau ${i + 1}/${images.length} (tanpa ilustrasi, desain final bisa berbeda)`
        : `Slide ${i + 1}/${images.length}: ${item.title}`;
    try {
      await client.sendImage(url, label);
      sent++;
    } catch {
      break;
    }
  }
  return sent;
}
