-- Fase 10: Instagram content pipeline. Agents coordinate only through content_items.status:
-- each worker loop claims work with claim_next (FOR UPDATE SKIP LOCKED) and moves it on with
-- transition_status, which validates the state machine and writes content_events.

create type public.content_status as enum (
  'idea', 'briefed', 'designed', 'captioned', 'qa_passed', 'awaiting_approval',
  'approved', 'scheduled', 'posted', 'revision_requested', 'rejected', 'needs_human', 'failed'
);

-- Source of truth for every fact on a poster or in a caption (dates, prices, mentors, links).
create table public.class_schedule (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  nama_kelas text not null,
  tanggal_mulai date,
  jadwal text,
  harga_normal numeric(12, 0) check (harga_normal >= 0),
  promo text,
  mentor text,
  link_daftar text,
  aktif boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.content_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  title text not null check (char_length(title) between 3 and 200),
  pillar text check (pillar in ('bootcamp', 'private_course', 'tips', 'testimoni', 'jadwal')),
  format text not null default 'poster' check (format in ('poster', 'carousel', 'reel')),
  status public.content_status not null default 'idea',
  idea jsonb,
  brief jsonb,
  class_id uuid references public.class_schedule (id) on delete set null,
  caption text check (char_length(caption) <= 2200),
  hashtags text[],
  asset_urls text[] not null default '{}',
  platform_targets text[] not null default '{instagram}',
  scheduled_at timestamptz,
  approved_at timestamptz,
  approved_via text check (approved_via in ('telegram', 'email', 'ui')),
  post_ids jsonb,
  review_notes text,
  revision_count int not null default 0 check (revision_count >= 0),
  -- Failed attempts at the current stage (worker retries at most 2 times with backoff).
  attempts int not null default 0 check (attempts >= 0),
  -- Backoff after a failed attempt: claim_next skips the item until then.
  retry_at timestamptz,
  locked_by text,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index content_items_claim_idx on public.content_items (org_id, status, created_at);

create table public.content_events (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  -- Pipeline role or person that caused the event (strategist, gatekeeper, fahmi, ...).
  actor text not null,
  agent_id text references public.agents (id),
  content_id uuid references public.content_items (id) on delete cascade,
  type text not null check (type in (
    'claimed', 'progress', 'handoff', 'transition', 'error', 'approved', 'revision',
    'rejected', 'posted', 'would_post', 'notified'
  )),
  message text,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index content_events_content_idx on public.content_events (content_id, id);
create index content_events_org_idx on public.content_events (org_id, id desc);

-- One row per channel per approval round. The first decision wins; the others are closed.
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  content_id uuid not null references public.content_items (id) on delete cascade,
  channel text not null check (channel in ('telegram', 'email', 'ui')),
  -- SHA-256 of the one-time email token; the token itself is never stored.
  token_hash text,
  expires_at timestamptz,
  decision text check (decision in ('approve', 'revise', 'reject')),
  note text check (char_length(note) <= 1000),
  decided_by text,
  decided_at timestamptz,
  closed_at timestamptz,
  reminded_at timestamptz,
  -- Telegram message ids, to edit the buttons away once decided.
  channel_ref jsonb,
  created_at timestamptz not null default now()
);

create index approvals_content_idx on public.approvals (content_id);
create unique index approvals_token_idx on public.approvals (token_hash) where token_hash is not null;

create table public.trend_signals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  source text not null,
  topic text not null,
  url text,
  score numeric,
  raw jsonb,
  fetched_at timestamptz not null default now()
);

create index trend_signals_recent_idx on public.trend_signals (org_id, fetched_at desc);

-- Global "Pause semua agen" switch (spec: system_flags.paused).
alter table public.settings add column content_paused boolean not null default false;

/* ---------- RLS: browsers read, the worker and server routes write ---------- */

alter table public.class_schedule enable row level security;
alter table public.content_items enable row level security;
alter table public.content_events enable row level security;
alter table public.approvals enable row level security;
alter table public.trend_signals enable row level security;

create policy class_schedule_select_own_org on public.class_schedule
  for select to authenticated using (org_id = (select public.current_org_id()));
create policy content_items_select_own_org on public.content_items
  for select to authenticated using (org_id = (select public.current_org_id()));
create policy content_events_select_own_org on public.content_events
  for select to authenticated using (org_id = (select public.current_org_id()));
create policy trend_signals_select_own_org on public.trend_signals
  for select to authenticated using (org_id = (select public.current_org_id()));
-- approvals: no policy, so only the service role reads it (token hashes stay server-side).

grant select on public.class_schedule, public.content_items, public.content_events,
  public.trend_signals to authenticated;
grant all on public.class_schedule, public.content_items, public.content_events,
  public.approvals, public.trend_signals to service_role;

alter publication supabase_realtime add table public.content_items, public.content_events;

/* ---------- State machine ---------- */

create function public.content_transition_allowed(p_from public.content_status, p_to public.content_status)
returns boolean language sql immutable as $$
  select (p_from, p_to) in (
    ('idea', 'briefed'), ('idea', 'rejected'), ('idea', 'needs_human'),
    ('briefed', 'designed'), ('briefed', 'revision_requested'), ('briefed', 'rejected'), ('briefed', 'needs_human'),
    ('designed', 'captioned'), ('designed', 'revision_requested'), ('designed', 'rejected'), ('designed', 'needs_human'),
    ('captioned', 'qa_passed'), ('captioned', 'revision_requested'), ('captioned', 'rejected'), ('captioned', 'needs_human'),
    ('qa_passed', 'awaiting_approval'),
    ('awaiting_approval', 'approved'), ('awaiting_approval', 'revision_requested'),
    ('awaiting_approval', 'rejected'),
    ('approved', 'scheduled'), ('approved', 'posted'), ('approved', 'failed'),
    ('scheduled', 'posted'), ('scheduled', 'failed'),
    ('revision_requested', 'idea'), ('revision_requested', 'briefed'),
    ('revision_requested', 'designed'), ('revision_requested', 'needs_human'),
    ('needs_human', 'idea'), ('needs_human', 'briefed'), ('needs_human', 'designed'),
    ('needs_human', 'rejected'),
    ('failed', 'approved'), ('failed', 'rejected')
  )
$$;

/**
 * Moves an item from p_from to p_to if it is still in p_from (optimistic check) and the step is
 * allowed. Entering revision_requested counts a revision; past 3 the item goes to needs_human.
 * Clears the claim lock, resets attempts, and writes a content_events row.
 * Returns the updated row, or nothing when the item was not in p_from.
 */
create function public.transition_status(
  p_id uuid,
  p_from public.content_status,
  p_to public.content_status,
  p_actor text,
  p_note text default null
) returns setof public.content_items
language plpgsql as $$
declare
  v_row public.content_items;
  v_to public.content_status := p_to;
begin
  if not public.content_transition_allowed(p_from, p_to) then
    raise exception 'Perpindahan status % ke % tidak diizinkan', p_from, p_to using errcode = '22023';
  end if;

  select * into v_row from public.content_items where id = p_id and status = p_from for update;
  if not found then
    return;
  end if;

  if p_to = 'revision_requested' and v_row.revision_count + 1 > 3 then
    v_to := 'needs_human';
  end if;

  update public.content_items set
    status = v_to,
    revision_count = revision_count + case when p_to = 'revision_requested' then 1 else 0 end,
    review_notes = coalesce(p_note, review_notes),
    approved_at = case when v_to = 'approved' then now() else approved_at end,
    attempts = 0,
    retry_at = null,
    locked_by = null,
    locked_at = null,
    updated_at = now()
  where id = p_id
  returning * into v_row;

  insert into public.content_events (org_id, actor, agent_id, content_id, type, message, payload)
  values (
    v_row.org_id,
    p_actor,
    (select id from public.agents where id = p_actor),
    p_id,
    'transition',
    p_note,
    jsonb_build_object('from', p_from, 'to', v_to)
  );

  return next v_row;
end $$;

/**
 * Takes the oldest unlocked item in p_from for a worker. Locks older than p_lock_timeout are
 * considered abandoned (crashed worker). Returns nothing while the pipeline is paused.
 */
create function public.claim_next(
  p_org uuid,
  p_worker text,
  p_from public.content_status,
  p_lock_timeout interval default interval '15 minutes'
) returns setof public.content_items
language plpgsql as $$
declare
  v_row public.content_items;
begin
  if coalesce((select content_paused from public.settings where org_id = p_org), false) then
    return;
  end if;

  select * into v_row from public.content_items
   where org_id = p_org
     and status = p_from
     and (locked_at is null or locked_at < now() - p_lock_timeout)
     and (retry_at is null or retry_at <= now())
   order by created_at
   for update skip locked
   limit 1;
  if not found then
    return;
  end if;

  update public.content_items
     set locked_by = p_worker, locked_at = now(), updated_at = now()
   where id = v_row.id
  returning * into v_row;
  return next v_row;
end $$;

revoke execute on function public.transition_status(uuid, public.content_status, public.content_status, text, text)
  from public, anon, authenticated;
revoke execute on function public.claim_next(uuid, text, public.content_status, interval)
  from public, anon, authenticated;
grant execute on function public.transition_status(uuid, public.content_status, public.content_status, text, text)
  to service_role;
grant execute on function public.claim_next(uuid, text, public.content_status, interval)
  to service_role;

/* ---------- Wake the worker ---------- */

-- New ideas and decisions wake the worker at once; polling remains the fallback.
create function public.notify_content() returns trigger
language plpgsql as $$
begin
  if tg_table_name = 'content_items' then
    perform pg_notify('intelligo_dispatch', json_build_object('kind', 'content', 'id', new.id)::text);
  elsif tg_table_name = 'approvals' and new.decided_at is not null and old.decided_at is null then
    perform pg_notify('intelligo_dispatch', json_build_object('kind', 'approval', 'id', new.id)::text);
  end if;
  return new;
end $$;

create trigger content_items_notify
  after insert or update of status on public.content_items
  for each row execute function public.notify_content();
create trigger approvals_notify
  after update of decided_at on public.approvals
  for each row execute function public.notify_content();
