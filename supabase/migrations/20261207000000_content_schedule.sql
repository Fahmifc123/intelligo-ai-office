-- Fase 10, Publisher: a scheduled item is not claimable before its time. transition_status sets
-- retry_at = scheduled_at when an item enters `scheduled` (claim_next skips it until then).

create or replace function public.transition_status(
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
    retry_at = case when v_to = 'scheduled' then scheduled_at else null end,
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

revoke execute on function public.transition_status(uuid, public.content_status, public.content_status, text, text)
  from public, anon, authenticated;
grant execute on function public.transition_status(uuid, public.content_status, public.content_status, text, text)
  to service_role;
