import { maskPhone } from '@intelligo/shared';
import { safeEqual } from '@intelligo/shared/approval';
import {
  FonnteIncoming,
  isWaGroupId,
  normalizeWaNumber,
  parseApprovers,
  parseWaCommand,
  stripBotMention,
} from '@intelligo/shared/whatsapp';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { recordDecision } from '@/lib/approvals/record';
import { sendOwnerWhatsapp } from '@/lib/approvals/whatsapp';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const Open = z.array(
  z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    channel_ref: z.object({ code: z.string() }).passthrough(),
  }),
);

const REPLY: Record<'approve' | 'revise' | 'reject', string> = {
  approve: 'Disetujui',
  revise: 'Dikembalikan untuk revisi',
  reject: 'Ditolak',
};

/**
 * Fonnte incoming-message webhook: "SETUJU K7QX" (or REVISI / TOLAK) decides a WhatsApp
 * approval. Fonnte cannot sign requests, so the URL carries FONNTE_WEBHOOK_SECRET
 * (?secret=...).
 * - In the WA_GROUP_ID group, any member who mentions the bot may decide (owner decision,
 *   SPEC 13, Fase 10); messages without the mention are ignored.
 * - In a private chat only numbers in APPROVER_WA may decide.
 * Everything else is ignored without a reply (the device may be shared with other apps).
 * Answers 200 after the secret check so Fonnte does not retry.
 */
export async function POST(request: NextRequest) {
  const env = readServerEnv();
  const approvers = parseApprovers(env.APPROVER_WA);
  const groupId = env.WA_GROUP_ID?.trim() ?? '';
  if (!env.FONNTE_WEBHOOK_SECRET || !env.FONNTE_TOKEN || (!groupId && approvers.length === 0)) {
    return NextResponse.json({ error: 'WhatsApp belum dikonfigurasi.' }, { status: 503 });
  }
  const secret = request.nextUrl.searchParams.get('secret') ?? '';
  if (!safeEqual(secret, env.FONNTE_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'Secret tidak valid.' }, { status: 401 });
  }
  const ignore = NextResponse.json({ ok: true });
  const body = await readBody(request);
  const incoming = FonnteIncoming.safeParse(body);
  if (!incoming.success) {
    trace({ step: 'unparsed', keys: bodyKeys(body) });
    return ignore;
  }
  const { sender, member, device } = incoming.data;
  let text = incoming.data.message;
  let author: string | null;
  let allowed: boolean;
  if (isWaGroupId(sender)) {
    // Group: only our group, and only when the bot is mentioned; then any member may decide.
    const mentioned = device ? stripBotMention(text, device) !== null : false;
    trace({
      step: 'group',
      ourGroup: sender === groupId,
      member: member ? maskPhone(member) : null,
      device: device ? maskPhone(device) : null,
      mentioned,
    });
    if (!groupId || sender !== groupId || !member || !device) return ignore;
    const stripped = stripBotMention(text, device);
    if (stripped === null) return ignore;
    text = stripped;
    author = normalizeWaNumber(member);
    allowed = author !== null;
  } else {
    trace({ step: 'private', sender: maskPhone(sender) });
    author = normalizeWaNumber(sender);
    allowed = author !== null && approvers.includes(author);
  }
  const command = parseWaCommand(text);
  if (!command || !author) return ignore;
  if (!allowed) {
    await sendOwnerWhatsapp(env, 'Maaf, nomor ini tidak berhak menyetujui konten.');
    return ignore;
  }

  const { data } = await getAdminSupabase()
    .from('approvals')
    .select('id, channel_ref')
    .eq('channel', 'whatsapp')
    .is('decided_at', null)
    .is('closed_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(50);
  const open = Open.safeParse(data ?? []);
  const rows = open.success ? open.data : [];
  const target = command.code
    ? rows.find((row) => row.channel_ref.code === command.code)
    : rows.length === 1
      ? rows[0]
      : undefined;
  if (!target) {
    await sendOwnerWhatsapp(
      env,
      command.code
        ? `Kode ${command.code} tidak berlaku: sudah diputuskan, kedaluwarsa, atau salah ketik.`
        : rows.length === 0
          ? 'Tidak ada konten yang menunggu persetujuan.'
          : `Ada ${rows.length} konten menunggu. Sertakan kodenya, misalnya SETUJU ${rows[0]?.channel_ref.code ?? 'K7QX'}.`,
    );
    return ignore;
  }
  const recorded = await recordDecision(
    { id: target.id, channel: 'whatsapp' },
    command.decision,
    // Stored and shown in the dashboard, so the number is masked.
    `whatsapp:${maskPhone(author)}`,
    command.note,
  );
  await sendOwnerWhatsapp(
    env,
    recorded
      ? `${REPLY[command.decision]} (kode ${target.channel_ref.code}). Keputusan tercatat.`
      : `Kode ${target.channel_ref.code} sudah diputuskan.`,
  );
  return ignore;
}

/** One masked line per webhook call so delivery problems can be diagnosed from the logs. */
function trace(fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ at: 'fonnte-webhook', ...fields }));
}

function bodyKeys(body: unknown): string[] {
  return body && typeof body === 'object' ? Object.keys(body).slice(0, 20) : [];
}

/** Fonnte posts JSON; form-encoded bodies are accepted too. */
async function readBody(request: NextRequest): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    return form ? Object.fromEntries(form.entries()) : null;
  }
  return request.json().catch(() => null);
}

/** Fonnte checks that the webhook URL answers GET as well; nothing is read or changed. */
export function GET() {
  return NextResponse.json({ ok: true });
}
