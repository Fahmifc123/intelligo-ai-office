import { safeEqual } from '@intelligo/shared/approval';
import { FonnteIncoming, normalizeWaNumber, parseWaCommand } from '@intelligo/shared/whatsapp';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { recordDecision } from '@/lib/approvals/record';
import { sendOwnerWhatsapp } from '@/lib/approvals/whatsapp';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const Open = z.object({ id: z.union([z.string(), z.number()]).transform(String) });

const REPLY: Record<'approve' | 'revise' | 'reject', string> = {
  approve: 'Disetujui',
  revise: 'Dikembalikan untuk revisi',
  reject: 'Ditolak',
};

/**
 * Fonnte incoming-message webhook: replies like "SETUJU K7QX" decide a WhatsApp approval.
 * Fonnte cannot sign requests, so the URL carries FONNTE_WEBHOOK_SECRET (?secret=...) and only
 * APPROVER_WA may decide. Other messages are ignored without a reply (the device may be shared
 * with other apps). Always answers 200 after the secret check so Fonnte does not retry.
 */
export async function POST(request: NextRequest) {
  const env = readServerEnv();
  const approver = env.APPROVER_WA ? normalizeWaNumber(env.APPROVER_WA) : null;
  if (!env.FONNTE_WEBHOOK_SECRET || !env.FONNTE_TOKEN || !approver) {
    return NextResponse.json({ error: 'WhatsApp belum dikonfigurasi.' }, { status: 503 });
  }
  const secret = request.nextUrl.searchParams.get('secret') ?? '';
  if (!safeEqual(secret, env.FONNTE_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'Secret tidak valid.' }, { status: 401 });
  }
  const incoming = FonnteIncoming.safeParse(await readBody(request));
  if (!incoming.success) return NextResponse.json({ ok: true });
  if (normalizeWaNumber(incoming.data.sender) !== approver) return NextResponse.json({ ok: true });
  const command = parseWaCommand(incoming.data.message);
  if (!command) return NextResponse.json({ ok: true });

  const { data } = await getAdminSupabase()
    .from('approvals')
    .select('id')
    .eq('channel', 'whatsapp')
    .eq('channel_ref->>code', command.code)
    .is('decided_at', null)
    .is('closed_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const open = Open.safeParse(data);
  const recorded =
    open.success &&
    (await recordDecision(
      { id: open.data.id, channel: 'whatsapp' },
      command.decision,
      'whatsapp',
      command.note,
    ));
  await sendOwnerWhatsapp(
    env,
    recorded
      ? `${REPLY[command.decision]} (kode ${command.code}). Keputusan tercatat.`
      : `Kode ${command.code} tidak berlaku: sudah diputuskan, kedaluwarsa, atau salah ketik.`,
  );
  return NextResponse.json({ ok: true });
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
