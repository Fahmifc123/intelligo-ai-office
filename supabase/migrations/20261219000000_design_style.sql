-- Design mode per item: 'illustrated' (AI illustrations under template text) or 'text_first'
-- (editorial "Catatan Mentor" layout, typography only, no generated images).
alter table public.content_items
  add column design_style text not null default 'illustrated'
    check (design_style in ('illustrated', 'text_first'));
