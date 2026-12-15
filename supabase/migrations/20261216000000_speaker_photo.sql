-- Real speaker/trainer photo for the cover (file brand/speakers/<slug>.*), used as-is.
alter table public.content_items
  add column speaker_photo text check (speaker_photo is null or speaker_photo ~ '^[a-z0-9-]{1,64}$');
