/*
 * Tebar webhook, runtime independent (Supabase Edge Function and tests). Mirrors
 * apps/web/app/api/tebar/webhook/route.ts, which Vercel's bot checkpoint blocks for
 * server-to-server calls on the Hobby plan. Verifies Tebar-Signature (HMAC-SHA256 over
 * "<t>.<raw body>", 5 minute tolerance) with Web Crypto, deduplicates on the event id and
 * finishes the item: post.published -> posted, post.failed -> failed.
 */

export const TEBAR_TOLERANCE_SECONDS = 300;

export interface TebarItem {
  id: string;
  status: string;
  post_ids: Record<string, unknown> | null;
}

export interface TebarDeps {
  secret: string;
  now(): number;
  findItem(postId: string): Promise<TebarItem | null>;
  /** 'ok', 'duplicate' (unique violation) or 'error'. */
  insertEvent(
    id: string,
    type: string,
    contentId: string | null,
  ): Promise<'ok' | 'duplicate' | 'error'>;
  updateItem(id: string, patch: Record<string, unknown>): Promise<void>;
  transition(id: string, to: 'posted' | 'failed', note: string): Promise<void>;
  log(fields: Record<string, unknown>): void;
}

export interface TebarResult {
  status: number;
  body: Record<string, unknown>;
}

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(
  body: string,
  header: string,
  secret: string,
  now: number,
): Promise<boolean> {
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
  return safeEqual(await hmacHex(secret, `${t}.${body}`), v1);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, max = 2000): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;

export async function handleTebar(
  method: string,
  raw: string,
  signature: string,
  deps: TebarDeps,
): Promise<TebarResult> {
  if (method === 'GET') return { status: 200, body: { ok: true } };
  if (method !== 'POST') return { status: 405, body: { error: 'Metode tidak didukung.' } };
  if (!deps.secret) return { status: 503, body: { error: 'Webhook Tebar belum dikonfigurasi.' } };
  if (!(await verifySignature(raw, signature, deps.secret, deps.now()))) {
    deps.log({ step: 'bad_signature' });
    return { status: 401, body: { error: 'Tanda tangan tidak valid.' } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const id = isRecord(parsed) ? str(parsed.id, 100) : undefined;
  const type = isRecord(parsed) ? str(parsed.type, 60) : undefined;
  if (!isRecord(parsed) || !id || !type)
    return { status: 400, body: { error: 'Event tidak valid.' } };
  deps.log({ step: 'event', type });
  if (type !== 'post.published' && type !== 'post.failed') {
    return { status: 200, body: { ok: true, ignored: true } };
  }
  const data = isRecord(parsed.data) ? parsed.data : {};
  const postId = str(data.post_id, 200);
  if (!postId) return { status: 400, body: { error: 'Data event tidak valid.' } };
  const platform = str(data.platform, 60);
  const permalink = str(data.permalink);
  const errorText = str(data.error_message) ?? str(data.error_code, 200);

  const item = await deps.findItem(postId);
  const inserted = await deps.insertEvent(id, type, item ? item.id : null);
  if (inserted === 'duplicate') return { status: 200, body: { ok: true, duplicate: true } };
  if (inserted === 'error') return { status: 500, body: { error: 'Gagal mencatat event.' } };
  if (!item) return { status: 200, body: { ok: true, unknown_post: true } };

  const postIds = item.post_ids ?? {};
  const previous = isRecord(postIds.tebar) ? postIds.tebar : {};
  const published = type === 'post.published';
  const failure = `Tebar gagal (${platform ?? '-'}): ${errorText ?? 'tanpa keterangan'}`.slice(
    0,
    1000,
  );
  await deps.updateItem(item.id, {
    post_ids: {
      ...postIds,
      tebar: {
        ...previous,
        status: published ? 'published' : 'failed',
        ...(permalink ? { permalink } : {}),
      },
    },
    ...(published ? {} : { review_notes: failure }),
  });
  if (item.status === 'scheduled') {
    await deps.transition(
      item.id,
      published ? 'posted' : 'failed',
      published ? `Tayang${permalink ? `: ${permalink}` : ''}` : failure,
    );
  }
  deps.log({ step: 'done', published });
  return { status: 200, body: { ok: true } };
}
