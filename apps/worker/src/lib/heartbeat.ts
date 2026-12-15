import { hostname } from 'node:os';
import type { Db } from './db';

export interface HeartbeatInfo {
  workerId: string;
  orgId: string;
  startedAt: Date;
}

/**
 * Upserts this worker's heartbeat (every sweep, about 15 s). The web watchdog alerts when it is
 * older than WATCHDOG_STALE_MINUTES. Details hold only non-sensitive status.
 */
export async function beat(
  db: Db,
  info: HeartbeatInfo,
  details: Record<string, string | number | boolean>,
): Promise<void> {
  await db.query(
    `insert into public.worker_heartbeats (worker_id, org_id, host, started_at, last_seen, details)
     values ($1, $2, $3, $4, now(), $5::jsonb)
     on conflict (worker_id) do update
       set host = excluded.host, started_at = excluded.started_at,
           last_seen = now(), details = excluded.details`,
    [info.workerId, info.orgId, hostname(), info.startedAt, JSON.stringify(details)],
  );
}
