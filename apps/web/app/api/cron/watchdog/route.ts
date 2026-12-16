import { safeEqual } from '@intelligo/shared/approval';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { telegramCall } from '@/lib/approvals/telegram';
import { sendOwnerWhatsapp } from '@/lib/approvals/whatsapp';
import { readServerEnv } from '@/lib/server-env';
import { getAdminSupabase } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const Heartbeat = z.object({ worker_id: z.string(), last_seen: z.string() });
const Settings = z.object({ org_id: z.string(), watchdog_alerted_at: z.string().nullable() });

/**
 * Worker watchdog: runs outside the worker (Vercel Cron or any pinger, Authorization: Bearer
 * CRON_SECRET). No heartbeat for WATCHDOG_STALE_MINUTES gives one Telegram alert per outage and
 * one recovery message.
 */
export async function GET(request: NextRequest) {
  const env = readServerEnv();
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'CRON_SECRET belum diisi.' }, { status: 503 });
  }
  const auth = request.headers.get('authorization') ?? '';
  if (!safeEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'Tidak diizinkan.' }, { status: 401 });
  }
  const admin = getAdminSupabase();
  const { data: settingsRows } = await admin.from('settings').select('org_id, watchdog_alerted_at');
  const results: {
    org: string;
    alive: boolean;
    lastSeen: string | null;
    notified: string | null;
  }[] = [];
  for (const raw of settingsRows ?? []) {
    const settings = Settings.safeParse(raw);
    if (!settings.success) continue;
    const { data: beats } = await admin
      .from('worker_heartbeats')
      .select('worker_id, last_seen')
      .eq('org_id', settings.data.org_id)
      .order('last_seen', { ascending: false })
      .limit(1);
    const latest = Heartbeat.safeParse(beats?.[0]).data;
    const ageMs = latest
      ? Date.now() - new Date(latest.last_seen).getTime()
      : Number.POSITIVE_INFINITY;
    const alive = ageMs <= env.WATCHDOG_STALE_MINUTES * 60_000;
    let notified: string | null = null;
    if (!alive && !settings.data.watchdog_alerted_at) {
      notified = 'down';
      await notify(
        env,
        latest
          ? `Worker Intelligo tidak aktif sejak ${new Date(latest.last_seen).toISOString()} (${latest.worker_id}). Pipeline konten berhenti sampai worker hidup lagi.`
          : 'Worker Intelligo belum pernah melapor. Periksa service worker di VPS.',
      );
      await admin
        .from('settings')
        .update({ watchdog_alerted_at: new Date().toISOString() })
        .eq('org_id', settings.data.org_id);
    } else if (alive && settings.data.watchdog_alerted_at) {
      notified = 'recovered';
      await notify(env, `Worker Intelligo aktif lagi (${latest?.worker_id ?? '-'}).`);
      await admin
        .from('settings')
        .update({ watchdog_alerted_at: null })
        .eq('org_id', settings.data.org_id);
    }
    results.push({
      org: settings.data.org_id,
      alive,
      lastSeen: latest?.last_seen ?? null,
      notified,
    });
  }
  return NextResponse.json({ ok: true, results });
}

async function notify(env: ReturnType<typeof readServerEnv>, text: string): Promise<void> {
  await sendOwnerWhatsapp(env, text);
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ALLOWED_CHAT_ID) return;
  await telegramCall(env.TELEGRAM_API_BASE, env.TELEGRAM_BOT_TOKEN, 'sendMessage', {
    chat_id: env.TELEGRAM_ALLOWED_CHAT_ID,
    text,
  }).catch(() => undefined);
}
