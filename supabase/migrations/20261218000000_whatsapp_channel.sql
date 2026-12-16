-- WhatsApp (Fonnte) as an approval channel next to Telegram, email and the UI desk.
alter table public.approvals drop constraint if exists approvals_channel_check;
alter table public.approvals
  add constraint approvals_channel_check check (channel in ('telegram', 'email', 'ui', 'whatsapp'));

alter table public.content_items drop constraint if exists content_items_approved_via_check;
alter table public.content_items
  add constraint content_items_approved_via_check
  check (approved_via in ('telegram', 'email', 'ui', 'whatsapp'));

-- Reply codes ("SETUJU K7QX") are looked up among open WhatsApp approvals.
create index if not exists approvals_whatsapp_code_idx
  on public.approvals ((channel_ref ->> 'code'))
  where channel = 'whatsapp' and decided_at is null and closed_at is null;
