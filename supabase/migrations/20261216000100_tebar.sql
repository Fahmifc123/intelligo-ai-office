-- Tebar publishing (content office spec): webhook deliveries are deduplicated on their event id,
-- and posts are found back by their Tebar post id.
create table public.tebar_webhook_events (
  id text primary key,
  type text not null,
  content_id uuid references public.content_items (id) on delete set null,
  received_at timestamptz not null default now()
);
alter table public.tebar_webhook_events enable row level security;

create index content_items_tebar_post_idx
  on public.content_items ((post_ids -> 'tebar' ->> 'post_id'))
  where post_ids ? 'tebar';
