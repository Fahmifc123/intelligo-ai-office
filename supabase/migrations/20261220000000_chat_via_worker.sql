-- Chat replies written by the worker (Claude subscription CLI) when the web server has no
-- model key. The web inserts the user message with reply_status 'pending'; the worker claims it,
-- writes the assistant row with reply_to, and marks the request done or failed.
alter table public.chat_messages
  add column reply_status text check (reply_status in ('pending', 'working', 'done', 'failed')),
  add column reply_to bigint references public.chat_messages (id) on delete cascade;

create index chat_messages_pending_idx on public.chat_messages (created_at)
  where reply_status in ('pending', 'working');
create index chat_messages_reply_to_idx on public.chat_messages (reply_to) where reply_to is not null;

create or replace function public.notify_chat_request() returns trigger
language plpgsql as $$
begin
  if new.reply_status = 'pending' then
    perform pg_notify('intelligo_dispatch', json_build_object('kind', 'chat', 'id', new.id::text)::text);
  end if;
  return new;
end;
$$;

create trigger chat_messages_notify after insert on public.chat_messages
  for each row execute function public.notify_chat_request();
