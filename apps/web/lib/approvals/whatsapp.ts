import 'server-only';
import { FonnteSendResponse, normalizeWaNumber } from '@intelligo/shared/whatsapp';
import type { WebServerEnv } from '@intelligo/shared/env';

/**
 * Sends a WhatsApp text to the approver through Fonnte (server only; the token never reaches a
 * browser). Returns false when WhatsApp is not configured or the send fails.
 */
export async function sendOwnerWhatsapp(env: WebServerEnv, message: string): Promise<boolean> {
  const target = env.APPROVER_WA ? normalizeWaNumber(env.APPROVER_WA) : null;
  if (!env.FONNTE_TOKEN || !target) return false;
  try {
    const response = await fetch(`${env.FONNTE_API_BASE.replace(/\/+$/, '')}/send`, {
      method: 'POST',
      headers: { authorization: env.FONNTE_TOKEN },
      body: new URLSearchParams({ target, message: message.slice(0, 3500), countryCode: '62' }),
      signal: AbortSignal.timeout(10_000),
    });
    const parsed = FonnteSendResponse.safeParse(await response.json().catch(() => null));
    return response.ok && parsed.success && parsed.data.status;
  } catch {
    return false;
  }
}
