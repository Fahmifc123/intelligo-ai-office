import 'server-only';

/** Telegram Bot API call from the webhook route (server only; the token never reaches a browser). */
export async function telegramCall(
  apiBase: string,
  token: string,
  method: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${apiBase.replace(/\/+$/, '')}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return response.json().catch(() => null);
}
