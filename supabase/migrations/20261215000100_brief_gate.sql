-- Two human gates: the brief (gate 1) and the finished content (gate 2). Nothing is produced
-- before gate 1 and nothing is scheduled before gate 2.

alter table public.content_items
  -- Tebar account ids this campaign posts to (one or more per platform).
  add column tebar_accounts text[] not null default '{}',
  -- Every human note: [{"by": "...", "at": "...", "stage": "brief|final", "decision": "...", "note": "..."}].
  add column human_notes jsonb not null default '[]'::jsonb,
  -- Who gave the final approval; the publisher refuses to run without it.
  add column approved_by text;

alter table public.approvals
  add column stage text not null default 'final' check (stage in ('brief', 'final')),
  -- The approver may set or change the posting time when approving the final content.
  add column scheduled_at timestamptz;

create or replace function public.content_transition_allowed(p_from public.content_status, p_to public.content_status)
returns boolean language sql immutable as $$
  select (p_from, p_to) in (
    ('idea', 'awaiting_brief_approval'), ('idea', 'rejected'), ('idea', 'needs_human'),
    ('awaiting_brief_approval', 'briefed'), ('awaiting_brief_approval', 'revision_requested'),
    ('awaiting_brief_approval', 'rejected'),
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
