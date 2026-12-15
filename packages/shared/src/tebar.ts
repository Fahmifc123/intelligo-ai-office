import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** Tebar webhook signature: `Tebar-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256("t.body")>`. */
export const TEBAR_SIGNATURE_HEADER = 'tebar-signature';
export const TEBAR_TOLERANCE_SECONDS = 300;

export function signTebar(body: string, secret: string, timestamp: number): string {
  const v1 = createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${v1}`;
}

/** Verifies the raw body; rejects timestamps more than 5 minutes from `now` (replays). */
export function verifyTebarSignature(
  body: string,
  header: string,
  secret: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const parts = new Map(
    header.split(',').map((part) => {
      const [key = '', ...rest] = part.trim().split('=');
      return [key, rest.join('=')] as const;
    }),
  );
  const t = Number(parts.get('t'));
  const v1 = parts.get('v1') ?? '';
  if (!Number.isInteger(t) || Math.abs(now - t) > TEBAR_TOLERANCE_SECONDS) return false;
  if (!/^[0-9a-f]{64}$/.test(v1)) return false;
  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex'),
    'hex',
  );
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}

export const TebarWebhookEvent = z.object({
  id: z.string().min(1).max(100),
  type: z.string().min(1).max(60),
  created_at: z.string().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type TebarWebhookEvent = z.infer<typeof TebarWebhookEvent>;

export const TebarPostEventData = z.object({
  post_id: z.string().min(1),
  target_id: z.string().optional(),
  account_id: z.string().optional(),
  platform: z.string().optional(),
  permalink: z.string().nullable().optional(),
  published_at: z.string().optional(),
  error_code: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
});
