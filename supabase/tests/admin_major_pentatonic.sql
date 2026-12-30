begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

create temp table players as select i, gen_random_uuid() as id from generate_series(1,4) i;
insert into auth.users(id) select id from players;
insert into public.scale_proficiency(user_id, scale_id, level)
select id, 'major-pentatonic', 10 from players where i in (1,3)
union all select id, 'minor-pentatonic', 18 from players;

-- A newer lick and five other-scale takes must not displace the scale's own window.
insert into public.session_results (id, user_id, timestamp, phrase_id, phrase_name, category,
 key, tempo, difficulty_level, pitch_accuracy, rhythm_accuracy, overall, grade, notes_hit,
 notes_total, source, scale_type)
select gen_random_uuid()::text, p.id, n, 'lick', 'Example', 'blues', 'C', 100, 1, 1, 1,
 case when n between 3 and 6 then 1 else 0 end, 'good', 1, 1,
 case when n = 12 then 'lick-practice' when n <> 6 then 'ear-training' end,
 case when n between 7 and 11 then 'minor-pentatonic' else 'major-pentatonic' end
from players p, generate_series(1,12) n where p.i = 1 or (p.i = 2 and n = 1);

select ok(not has_function_privilege('authenticated','public.admin_major_pentatonic(uuid[])','EXECUTE')
  and not has_function_privilege('anon','public.admin_major_pentatonic(uuid[])','EXECUTE'),
  'Only the admin server can load other players’ progress');
grant select on players to service_role;
set local role service_role;
create temp table results as select p.i, s.* from public.admin_major_pentatonic(
  array(select id from players where i < 4)) s join players p on p.id = s.user_id;
reset role;
select is((select count(*) from results), 3::bigint, 'Returns only the requested players');
select is((select level from results where i = 1), 10, 'Uses synced scale level independently of take difficulty');
select is((select recent from results where i = 1 and samples = 5), 0.8::float8,
  'Averages the five most recent matching ear takes including legacy sources');
select is((select recent from results where i = 2 and samples = 1 and level is null), 0::float8,
  'Keeps a real zero and does not borrow a different scale level');
select ok(exists(select from results where i = 3 and level = 10 and samples = 0 and recent is null),
  'A player can have a level without retained scores');
select * from finish();
rollback;
