BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(19);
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
SELECT throws_ok($$INSERT INTO public.daily_summaries(user_id,date,updated_at)
VALUES(auth.uid(),'2025-06-17',now() - interval '1 day')$$,'40001','Daily upload predates reset','stale batches fail explicitly for retry');
SELECT is((SELECT count(*) FROM public.daily_summaries),0::bigint,'a delayed pre-reset upload cannot restore a day');
INSERT INTO public.daily_summaries(user_id,date,session_count,ear_training_sessions,lick_practice_sessions,practice_minutes)
VALUES(auth.uid(),'2025-06-18',90,30,60,74);
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":2,"minutes":1}]',2,1);
SELECT is((SELECT ARRAY[session_count,practice_minutes] FROM public.daily_summaries),ARRAY[90,74],
  'a retained subset cannot replace an older scalar');
SELECT is((SELECT practice_time FROM public.daily_summaries),NULL::jsonb,'partial minutes do not gain full-day provenance');
SELECT pg_temp.submit('[{"workout":"b","progression":"blues","attempts":2,"minutes":90}]',2,90);
SELECT is((SELECT practice_minutes FROM public.daily_summaries),105,'verified partial time can exceed a legacy floor');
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
INSERT INTO public.daily_summaries(user_id,date,session_count,lick_practice_sessions,lick_slices)
VALUES(auth.uid(),'2025-06-19',1,1,'[{"workout":"a","progression":"blues","attempts":1,"minutes":1,
  "scores":{"overall":1,"pitch":1,"rhythm":1,"grades":{"perfect":1,"great":0,"good":0,"fair":0,"tryAgain":0}}}]');
UPDATE public.daily_summaries SET lick_slices='[{"workout":"b","progression":"blues","attempts":1,"minutes":1,
  "scores":{"overall":0,"pitch":0,"rhythm":0,"grades":{"perfect":0,"great":0,"good":0,"fair":0,"tryAgain":1}}}]'
  WHERE date='2025-06-19';
SELECT ok((SELECT avg_overall=0.5 AND avg_pitch=0.5 AND avg_rhythm=0.5 AND session_count=2
  AND grades->>'perfect'='1' AND grades->>'tryAgain'='1' FROM public.daily_summaries WHERE date='2025-06-19'),
  'scores follow the union of independently recorded workouts');
SELECT set_config('request.jwt.claim.sub', (SELECT b::text FROM players), true);
SELECT throws_ok($$UPDATE public.daily_summaries SET updated_at=now()-interval '1 day'
  WHERE date='2025-06-18'$$,'40001','Daily upload predates reset','direct updates respect the daily cutoff');
SELECT set_config('request.jwt.claim.sub', (SELECT a::text FROM players), true);
SELECT throws_ok($$INSERT INTO public.daily_summaries(user_id,date,updated_at)
  SELECT b,'2025-06-21',now()-interval '1 day' FROM players$$,
  '42501','Daily summary owner mismatch','ownership is checked before the reset cutoff');
SELECT throws_ok($$UPDATE public.daily_summaries SET user_id=(SELECT b FROM players)
  WHERE date='2025-06-18'$$,'42501','Daily summary owner mismatch','an update cannot change owner');
RESET ROLE;
SELECT lives_ok($$INSERT INTO public.daily_summaries(user_id,date)
  SELECT a,'2025-06-22' FROM players UNION ALL SELECT b,'2025-06-22' FROM players$$,
  'trusted maintenance can write for more than one owner');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
