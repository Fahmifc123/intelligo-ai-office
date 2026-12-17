-- On-demand idea search: the dashboard or WhatsApp ("IDE <topik>") records a request here and
-- the worker's strategist picks it up on its next sweep (web and Edge Functions never run LLMs).
alter table public.settings
  add column ideas_requested_at timestamptz,
  add column ideas_request_topic text check (char_length(ideas_request_topic) <= 300),
  add column ideas_requested_by text;
