-- Image engine per item, chosen at the idea gate: 'codex' (ChatGPT subscription) or 'openai'
-- (API key, MODEL_IMAGE). Null means the worker's IMAGE_BACKEND default.
alter table public.content_items
  add column image_backend text check (image_backend is null or image_backend in ('codex', 'openai'));
