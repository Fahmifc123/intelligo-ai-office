-- Monitoring (content office spec): the worker reports a heartbeat every sweep; the web watchdog
-- alerts when it goes quiet. One row per worker process name.
create table public.worker_heartbeats (
  worker_id text primary key,
  org_id uuid not null,
  host text not null,
  started_at timestamptz not null,
  last_seen timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb
);
alter table public.worker_heartbeats enable row level security;
create policy worker_heartbeats_select_own_org on public.worker_heartbeats
  for select to authenticated using (org_id = (select public.current_org_id()));

-- Watchdog alert state, so one outage gives one alert (and one recovery message).
alter table public.settings add column watchdog_alerted_at timestamptz;
