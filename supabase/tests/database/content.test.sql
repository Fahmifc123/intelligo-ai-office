begin;
select plan(13);

select has_table('public', 'content_items', 'content_items exists');
select has_table('public', 'approvals', 'approvals exists');
select is((select count(*)::int from public.class_schedule), 1, 'seed has one sample class');
select is((select count(*)::int from public.agents where id in ('scout', 'qa', 'publisher')), 3, 'pipeline agents seeded');

insert into public.content_items (id, org_id, title)
values ('dddddddd-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000001', 'Ide uji');
insert into public.approvals (org_id, content_id, channel, token_hash)
values ('00000000-0000-0000-0000-000000000001', 'dddddddd-0000-4000-8000-000000000001', 'email', 'hash');

-- member of the org: reads items, never approvals (token hashes stay server-side)
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"org_id":"00000000-0000-0000-0000-000000000001"}}';
select is(
  (select count(*)::int from public.content_items where id = 'dddddddd-0000-4000-8000-000000000001'),
  1,
  'member reads content items'
);
select is((select count(*)::int from public.approvals), 0, 'member cannot read approvals');
select throws_ok(
  $$insert into public.content_items (org_id, title) values ('00000000-0000-0000-0000-000000000001', 'x')$$,
  '42501', null, 'member cannot insert content items directly'
);
select throws_ok(
  $$select public.transition_status('dddddddd-0000-4000-8000-000000000001', 'idea', 'briefed', 'x')$$,
  '42501', null, 'member cannot call transition_status'
);
select throws_ok(
  $$select public.claim_next('00000000-0000-0000-0000-000000000001', 'x', 'idea')$$,
  '42501', null, 'member cannot call claim_next'
);
reset role;

-- other org sees nothing
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"org_id":"cccccccc-0000-4000-8000-000000000009"}}';
select is((select count(*)::int from public.content_items), 0, 'other org cannot read content items');
reset role;

set local role anon;
select is((select count(*)::int from public.content_items), 0, 'anon reads no content items');
reset role;

-- the worker (postgres) moves the item through the state machine
select throws_ok(
  $$select public.transition_status('dddddddd-0000-4000-8000-000000000001', 'idea', 'briefed', 'strategist')$$,
  '22023', null, 'an idea cannot skip the human brief gate'
);
select is(
  (select status::text from public.transition_status('dddddddd-0000-4000-8000-000000000001', 'idea', 'awaiting_brief_approval', 'strategist')),
  'awaiting_brief_approval',
  'worker can move an idea to the brief gate'
);

select * from finish();
rollback;
