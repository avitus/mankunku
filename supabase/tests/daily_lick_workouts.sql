BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(11);
CREATE TEMP TABLE players AS SELECT gen_random_uuid() AS a, gen_random_uuid() AS b;
INSERT INTO auth.users(id) SELECT a FROM players UNION ALL SELECT b FROM players;
GRANT SELECT ON players TO authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT a::text FROM players), true);
SET LOCAL ROLE authenticated;

-- Two offline clients both started from the same 30 ear attempts. Exercise the
-- same ON CONFLICT update as PostgREST, including stale and duplicate payloads.
CREATE FUNCTION pg_temp.submit(workouts jsonb, attempts integer, minutes integer) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO public.daily_summaries(user_id,date,session_count,ear_training_sessions,
    lick_practice_sessions,practice_minutes,practice_time,lick_slices)
  VALUES(auth.uid(),'2025-06-18',30+attempts,30,attempts,15+minutes,
    jsonb_build_object('minutes',15+minutes,'earTrainingSessions',30,'earMinutes',15,
      'lickPracticeSessions',attempts,'lickMinutes',minutes),workouts)
  ON CONFLICT (user_id,date) DO UPDATE SET session_count=excluded.session_count,
    ear_training_sessions=excluded.ear_training_sessions,lick_practice_sessions=excluded.lick_practice_sessions,
    practice_minutes=excluded.practice_minutes,practice_time=excluded.practice_time,lick_slices=excluded.lick_slices
$$;
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":12,"minutes":4}]',12,4);
SELECT pg_temp.submit('[{"workout":"a","progression":"blues","attempts":5,"minutes":4},
                        {"workout":"a","progression":"minor","attempts":4,"minutes":4}]',9,4);
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries WHERE date='2025-06-18'),
  ARRAY[51,23], 'disjoint workouts add, progression durations count once');
SELECT pg_temp.submit('[{"workout":"a","progression":"blues","attempts":2,"minutes":1}]',2,1);
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":12,"minutes":4}]',12,4);
SELECT is((SELECT ARRAY[lick_practice_sessions,practice_minutes,jsonb_array_length(lick_slices)]
  FROM public.daily_summaries WHERE date='2025-06-18'), ARRAY[21,23,3], 'partial retries and replays preserve the union');
UPDATE public.daily_summaries SET lick_slices=NULL,practice_time=NULL,
  ear_training_sessions=30,lick_practice_sessions=12,session_count=42,practice_minutes=19;
SELECT is((SELECT ARRAY[session_count, practice_minutes] FROM public.daily_summaries WHERE date='2025-06-18'),
  ARRAY[51,23], 'legacy write preserves the union');
SELECT throws_ok($$SELECT pg_temp.submit('[{"workout":"a","progression":"minor","attempts":-1,"minutes":4}]',9,4)$$,
  '23514','Invalid daily lick slices','invalid counters are rejected');

SELECT set_config('request.jwt.claim.sub', (SELECT b::text FROM players), true);
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":2,"minutes":1}]',2,1);
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries WHERE date='2025-06-18'),
  ARRAY[32,16], 'another account can use the same workout ID independently');

-- Start with a legacy scalar covering many more attempts than the retained log.
SELECT public.clear_daily_practice_summaries(auth.uid());
SELECT is((SELECT count(*) FROM public.daily_summaries),0::bigint,'practice reset clears the account history');
INSERT INTO public.daily_summaries(user_id,date,session_count,ear_training_sessions,lick_practice_sessions,practice_minutes)
VALUES(auth.uid(),'2025-06-18',90,30,60,74);
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":2,"minutes":1}]',2,1);
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries),ARRAY[90,74],
  'a retained subset cannot replace an older scalar');
SELECT is((SELECT practice_time FROM public.daily_summaries),NULL::jsonb,'partial minutes do not gain full-day provenance');
SELECT public.clear_daily_practice_summaries(auth.uid());
SELECT pg_temp.submit('[{"workout":"new","progression":"blues","attempts":1,"minutes":1}]',1,1);
SELECT is((SELECT ARRAY[lick_practice_sessions,jsonb_array_length(lick_slices)] FROM public.daily_summaries),
  ARRAY[1,1], 'first post-reset workout starts fresh');
UPDATE public.daily_summaries SET lick_slices=NULL,practice_time=NULL,
  session_count=90,ear_training_sessions=30,lick_practice_sessions=60,practice_minutes=74;
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries),ARRAY[90,74],
  'a larger historical scalar also survives when its writer arrives second');
SELECT set_config('request.jwt.claim.sub', (SELECT a::text FROM players), true);
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries),ARRAY[51,23],
  'reset and replay affect only their owner');
SELECT * FROM finish();
ROLLBACK;
