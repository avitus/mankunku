begin;
create extension if not exists pgtap with schema extensions;
select plan(4);
select set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
insert into auth.users (id) values (auth.uid());
set local role authenticated;
insert into public.user_settings (user_id, instrument_id, highest_note)
values (auth.uid(), 'voice', 72);

select is((select vocal_ranges from public.user_settings where user_id = auth.uid()),
  '{}'::jsonb, 'a Voice account starts without a range selection');
update public.user_settings set vocal_ranges = '{"selected":"tenor","highest":{"tenor":67,"bass":65}}'
where user_id = auth.uid();
select is((select vocal_ranges from public.user_settings where user_id = auth.uid()),
  '{"selected":"tenor","highest":{"tenor":67,"bass":65}}'::jsonb, 'a singer can save separate limits');
select is((select highest_note from public.user_settings where user_id = auth.uid()),
  72, 'the original instrument limit is preserved');
select throws_ok($$update public.user_settings set vocal_ranges = '[]' where user_id = auth.uid()$$,
  '23514', null, 'the range settings must be an object');
select * from finish();
rollback;
