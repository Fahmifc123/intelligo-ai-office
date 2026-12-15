import {
  agentsConfig,
  AgentStateRow,
  CONTENT_ROLE_AGENTS,
  CONTENT_ROLES,
  type ContentRole,
} from '@intelligo/shared';
import { z } from 'zod';
import { PageShell } from '@/components/layout/PageShell';
import { requireViewer } from '@/lib/auth';
import { getServerSupabase } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const STALE_MS = 5 * 60_000;
const ROLE_LABELS: Record<ContentRole, string> = {
  scout: 'Trend Scout',
  strategist: 'Strategist',
  designer: 'Designer',
  copywriter: 'Copywriter',
  reviewer: 'Reviewer',
  gatekeeper: 'Meja Persetujuan',
  publisher: 'Publisher',
};

const Heartbeat = z.object({
  worker_id: z.string(),
  host: z.string(),
  started_at: z.string(),
  last_seen: z.string(),
  details: z.record(z.string(), z.unknown()).default({}),
});
const Event = z.object({
  actor: z.string(),
  type: z.string(),
  message: z.string().nullable(),
  created_at: z.string(),
});

const wib = (iso: string): string =>
  new Date(iso).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** Reads everything once per request (kept out of render: it uses the clock). */
async function loadStaff() {
  const supabase = await getServerSupabase();
  const now = Date.now();
  const since = new Date(now - 7 * 86_400_000).toISOString();
  const [beats, settings, states, events] = await Promise.all([
    supabase.from('worker_heartbeats').select('*').order('last_seen', { ascending: false }),
    supabase.from('settings').select('content_paused').maybeSingle(),
    supabase.from('agent_states').select('*'),
    supabase
      .from('content_events')
      .select('actor, type, message, created_at')
      .gte('created_at', since)
      .in('type', ['handoff', 'error'])
      .order('created_at', { ascending: false })
      .limit(1000),
  ]);
  const workers = (beats.data ?? []).flatMap((r) => {
    const p = Heartbeat.safeParse(r);
    return p.success ? [p.data] : [];
  });
  const paused =
    z.object({ content_paused: z.boolean() }).safeParse(settings.data).data?.content_paused ??
    false;
  const stateByAgent = new Map(
    (states.data ?? []).flatMap((r) => {
      const p = AgentStateRow.safeParse(r);
      return p.success ? [[p.data.agent_id as string, p.data] as const] : [];
    }),
  );
  const eventRows = (events.data ?? []).flatMap((r) => {
    const p = Event.safeParse(r);
    return p.success ? [p.data] : [];
  });
  return { workers, paused, stateByAgent, eventRows, now };
}

/** Content office staff: worker liveness, pipeline pause (quota), and per-role output and errors. */
export default async function KaryawanPage() {
  const viewer = await requireViewer();
  const { workers, paused, stateByAgent, eventRows, now } = await loadStaff();

  return (
    <PageShell viewer={viewer} title="Karyawan" active="/karyawan">
      <section className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-display text-lg font-semibold">Worker</h2>
        {paused ? (
          <p
            className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
            data-testid="paused-note"
          >
            Pipeline konten sedang dijeda (misalnya kuota model habis). Lanjutkan dari Papan Konten
            setelah kuota pulih.
          </p>
        ) : null}
        {workers.length === 0 ? (
          <p className="text-sm text-muted">Worker belum pernah melapor.</p>
        ) : (
          <ul className="grid gap-2" data-testid="workers">
            {workers.map((w) => {
              const alive = now - new Date(w.last_seen).getTime() <= STALE_MS;
              return (
                <li
                  key={w.worker_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3"
                >
                  <div className="grid">
                    <span className="font-semibold">{w.worker_id}</span>
                    <span className="text-xs text-muted">
                      {w.host} · hidup sejak {wib(w.started_at)}
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${alive ? 'bg-ok text-white' : 'bg-warn text-white'}`}
                  >
                    {alive ? 'Aktif' : `Tidak aktif sejak ${wib(w.last_seen)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-display text-lg font-semibold">Tim konten (7 hari terakhir)</h2>
        <ul className="grid gap-2 sm:grid-cols-2" data-testid="staff">
          {CONTENT_ROLES.map((role) => {
            const agentId = CONTENT_ROLE_AGENTS[role];
            const agent = agentsConfig.find((a) => a.id === agentId);
            const state = agentId ? stateByAgent.get(agentId) : undefined;
            const mine = eventRows.filter((e) => e.actor === role);
            const done = mine.filter((e) => e.type === 'handoff').length;
            const errors = mine.filter((e) => e.type === 'error');
            return (
              <li key={role} className="grid gap-1 rounded-xl border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    {agent ? `${agent.name} · ` : ''}
                    {ROLE_LABELS[role]}
                  </span>
                  <span className="text-xs text-muted">{state?.status_text || 'Siaga'}</span>
                </div>
                <span className="text-sm">
                  {done} selesai · {errors.length} error
                </span>
                {errors[0] ? (
                  <span className="text-xs text-muted">
                    Error terakhir {wib(errors[0].created_at)}:{' '}
                    {(errors[0].message ?? '').slice(0, 160)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </PageShell>
  );
}
