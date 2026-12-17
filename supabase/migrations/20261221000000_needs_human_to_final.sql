-- Owner override: a draft stuck after 3 QA rounds can still go to the final gate, where a
-- human approves or rejects it (the gatekeeper opens WhatsApp/UI approval from qa_passed).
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
    ('needs_human', 'rejected'), ('needs_human', 'qa_passed'),
    ('failed', 'approved'), ('failed', 'rejected')
  )
$$;
