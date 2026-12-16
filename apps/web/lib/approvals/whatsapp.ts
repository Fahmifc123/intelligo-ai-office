import 'server-only';
import { FonnteSendResponse, isWaGroupId, parseApprovers } from '@intelligo/shared/whatsapp';
import type { WebServerEnv } from '@intelligo/shared/env';

/** Where owner notices go: the WhatsApp group when set, otherwise the first approver. */
export function waTarget(env: WebServerEnv): string | null {
  const group = env.WA_GROUP_ID?.trim();
  if (group) return isWaGroupId(group) ? group : null;
  return parseApprovers(env.APPROVER_WA)[0] ?? null;
}

/**
 * Sends a WhatsApp text through Fonnte (server only; the token never reaches a browser).
 * Returns false when WhatsApp is not configured or the send fails.
 */
export async function sendOwnerWhatsapp(env: WebServerEnv, message: string): Promise<boolean> {
  const target = waTarget(env);
  if (!env.FONNTE_TOKEN || !target) return false;
  try {
    const response = await fetch(`${env.FONNTE_API_BASE.replace(/\/+$/, '')}/send`, {
      method: 'POST',
      headers: { authorization: env.FONNTE_TOKEN },
      body: new URLSearchParams({
        target,
        message: message.slice(0, 3500),
        countryCode: isWaGroupId(target) ? '0' : '62',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const parsed = FonnteSendResponse.safeParse(await response.json().catch(() => null));
    return response.ok && parsed.success && parsed.data.status;
  } catch {
    return false;
  }
}
