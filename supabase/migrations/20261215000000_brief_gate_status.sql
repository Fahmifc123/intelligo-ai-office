-- Content office spec: a human approves the idea/brief before production starts (gate 1).
alter type public.content_status add value if not exists 'awaiting_brief_approval' after 'idea';
