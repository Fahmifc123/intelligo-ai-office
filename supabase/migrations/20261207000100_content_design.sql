-- Fase 10, Designer: what each slide prints (text and colors), so the QA Reviewer checks the
-- poster text against class_schedule from the template data instead of OCR.
alter table public.content_items add column design jsonb;

-- Public bucket for generated content (spec: content-assets, JPEG, random file names).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, allowed_mime_types)
    values ('content-assets', 'content-assets', true, array['image/jpeg', 'image/png'])
    on conflict (id) do nothing;
  end if;
end
$$;
