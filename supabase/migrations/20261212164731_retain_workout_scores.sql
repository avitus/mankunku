-- Keep cumulative score sums attached to the largest report for each workout.
CREATE OR REPLACE FUNCTION public.preserve_daily_practice_time() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  incoming jsonb;
  previous jsonb;
  candidate jsonb;
  idx integer;
  ear_minutes numeric;
  lick_minutes numeric;
  known_attempts integer;
  known_minutes numeric;
  timed boolean;
  prior_slices jsonb;
  legacy_minutes integer;
  base_day public.daily_summaries%ROWTYPE := NEW;
  original_lick_count integer := NEW.lick_practice_sessions;
  original_minutes integer := NEW.practice_minutes;
  original_time jsonb := NEW.practice_time;
  original_unavailable boolean := NEW.practice_time_unavailable OR
    (NEW.session_count > 0 AND NEW.practice_minutes::bigint = NEW.session_count::bigint * 2);
BEGIN
  FOR idx IN 1..2 LOOP
    candidate := CASE WHEN idx = 1 THEN NEW.practice_time WHEN TG_OP = 'UPDATE' THEN OLD.practice_time ELSE NULL END;
    IF candidate IS NULL THEN CONTINUE; END IF;
    IF NOT (CASE
      WHEN jsonb_typeof(candidate) = 'object'
        AND jsonb_typeof(candidate->'minutes') = 'number'
        AND jsonb_typeof(candidate->'earTrainingSessions') = 'number'
        AND jsonb_typeof(candidate->'lickPracticeSessions') = 'number'
      THEN (candidate->>'minutes')::numeric BETWEEN 0 AND 2147483647
        AND (candidate->>'minutes')::numeric = trunc((candidate->>'minutes')::numeric)
        AND (candidate->>'earTrainingSessions')::numeric >= 0
        AND (candidate->>'earTrainingSessions')::numeric = trunc((candidate->>'earTrainingSessions')::numeric)
        AND (candidate->>'lickPracticeSessions')::numeric >= 0
        AND (candidate->>'lickPracticeSessions')::numeric = trunc((candidate->>'lickPracticeSessions')::numeric)
        AND (candidate->>'earTrainingSessions')::numeric + (candidate->>'lickPracticeSessions')::numeric BETWEEN 1 AND 2147483647
      ELSE false END
    ) THEN
      RAISE EXCEPTION 'Invalid practice-time provenance' USING ERRCODE = '23514';
    END IF;
    IF NOT (candidate ? 'earMinutes') AND NOT (candidate ? 'lickMinutes') THEN
      ear_minutes := CASE WHEN (candidate->>'lickPracticeSessions')::integer = 0 THEN (candidate->>'minutes')::numeric
        ELSE least((candidate->>'minutes')::numeric, (candidate->>'earTrainingSessions')::numeric * 0.5) END;
      lick_minutes := (candidate->>'minutes')::numeric - ear_minutes;
    ELSE
      IF jsonb_typeof(candidate->'earMinutes') IS DISTINCT FROM 'number'
        OR jsonb_typeof(candidate->'lickMinutes') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Invalid practice-time provenance' USING ERRCODE = '23514';
      END IF;
      ear_minutes := (candidate->>'earMinutes')::numeric;
      lick_minutes := (candidate->>'lickMinutes')::numeric;
    END IF;
    IF ear_minutes < 0 OR lick_minutes < 0 OR round(ear_minutes + lick_minutes) <> (candidate->>'minutes')::numeric
      OR ((candidate->>'earTrainingSessions')::integer = 0 AND ear_minutes <> 0)
      OR ((candidate->>'lickPracticeSessions')::integer = 0 AND lick_minutes <> 0) THEN
      RAISE EXCEPTION 'Invalid practice-time provenance' USING ERRCODE = '23514';
    END IF;
    candidate := candidate || jsonb_build_object('earMinutes', ear_minutes, 'lickMinutes', lick_minutes);
    IF idx = 1 THEN incoming := candidate; ELSE previous := candidate; END IF;
  END LOOP;

  IF TG_OP = 'UPDATE' THEN
    NEW.ear_training_sessions := greatest(OLD.ear_training_sessions, NEW.ear_training_sessions);
    NEW.lick_practice_sessions := greatest(OLD.lick_practice_sessions, NEW.lick_practice_sessions);
    NEW.session_count := NEW.ear_training_sessions + NEW.lick_practice_sessions;
  END IF;
  IF incoming IS NULL THEN incoming := previous;
  ELSIF previous IS NOT NULL THEN
    IF (previous->>'earTrainingSessions')::integer > (incoming->>'earTrainingSessions')::integer
      OR ((previous->>'earTrainingSessions')::integer = (incoming->>'earTrainingSessions')::integer
        AND (previous->>'earMinutes')::numeric >= (incoming->>'earMinutes')::numeric) THEN
      incoming := incoming || jsonb_build_object('earTrainingSessions', previous->'earTrainingSessions', 'earMinutes', previous->'earMinutes');
    END IF;
    IF (previous->>'lickPracticeSessions')::integer > (incoming->>'lickPracticeSessions')::integer
      OR ((previous->>'lickPracticeSessions')::integer = (incoming->>'lickPracticeSessions')::integer
        AND (previous->>'lickMinutes')::numeric >= (incoming->>'lickMinutes')::numeric) THEN
      incoming := incoming || jsonb_build_object('lickPracticeSessions', previous->'lickPracticeSessions', 'lickMinutes', previous->'lickMinutes');
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN prior_slices := OLD.lick_slices; END IF;
  IF prior_slices IS NOT NULL OR NEW.lick_slices IS NOT NULL THEN
    IF NEW.lick_slices IS NOT NULL AND (
      jsonb_typeof(NEW.lick_slices) <> 'array' OR EXISTS (
        SELECT FROM jsonb_array_elements(NEW.lick_slices) s
        WHERE NOT coalesce(
          jsonb_typeof(s->'workout') = 'string' AND length(s->>'workout') > 0
          AND jsonb_typeof(s->'progression') = 'string' AND length(s->>'progression') > 0
          AND jsonb_typeof(s->'attempts') = 'number' AND (s->>'attempts')::numeric BETWEEN 1 AND 2147483647
          AND trunc((s->>'attempts')::numeric) = (s->>'attempts')::numeric
          AND (NOT (s ? 'scores') OR (
            jsonb_typeof(s->'scores') = 'object'
            AND NOT EXISTS (
              SELECT FROM unnest(ARRAY['overall','pitch','rhythm']) k
              WHERE jsonb_typeof(s->'scores'->k) IS DISTINCT FROM 'number'
                 OR (s->'scores'->>k)::numeric NOT BETWEEN 0 AND (s->>'attempts')::numeric
            )
            AND (SELECT bool_and(jsonb_typeof(g) = 'number' AND (g::text)::numeric >= 0
                     AND trunc((g::text)::numeric) = (g::text)::numeric)
                   AND count(g) = 5 AND sum((g::text)::numeric) = (s->>'attempts')::numeric
                 FROM unnest(ARRAY['perfect','great','good','fair','tryAgain']) k
                 CROSS JOIN LATERAL (SELECT s->'scores'->'grades'->k AS g) grade)
          ))
          AND (s->'minutes' = 'null'::jsonb OR
            (jsonb_typeof(s->'minutes') = 'number' AND (s->>'minutes')::numeric BETWEEN 0 AND 2147483647)), false)
      )
    ) THEN RAISE EXCEPTION 'Invalid daily lick slices' USING ERRCODE = '23514'; END IF;

    WITH slices AS (
      SELECT workout, progression, max(s.attempts) AS attempts, max(s.minutes) AS minutes,
        (array_agg(s.scores ORDER BY s.attempts DESC, s.scores DESC NULLS LAST))[1] AS scores
      FROM jsonb_to_recordset(coalesce(prior_slices, '[]') || coalesce(NEW.lick_slices, '[]'))
        AS s(workout text, progression text, attempts integer, minutes numeric, scores jsonb)
      GROUP BY workout, progression
    ), workouts AS (
      SELECT workout, sum(attempts) AS attempts, max(minutes) AS minutes FROM slices GROUP BY workout
    )
    SELECT (SELECT jsonb_agg(CASE WHEN s.scores IS NULL THEN to_jsonb(s) - 'scores' ELSE to_jsonb(s) END ORDER BY workout, progression) FROM slices s),
      coalesce(sum(w.attempts), 0), sum(w.minutes), bool_and(w.minutes IS NOT NULL)
    INTO NEW.lick_slices, known_attempts, known_minutes, timed FROM workouts w;
    NEW.lick_practice_sessions := greatest(NEW.lick_practice_sessions, known_attempts,
      (incoming->>'lickPracticeSessions')::integer);
    NEW.session_count := NEW.ear_training_sessions + NEW.lick_practice_sessions;
    IF TG_OP = 'UPDATE' THEN NEW.best_score := greatest(NEW.best_score, OLD.best_score); END IF;
    IF TG_OP = 'UPDATE' AND OLD.ear_training_sessions > base_day.ear_training_sessions THEN
      base_day := OLD;
    END IF;
    IF known_attempts = NEW.lick_practice_sessions
       AND known_attempts > 0 AND NOT EXISTS (
         SELECT FROM jsonb_array_elements(NEW.lick_slices) s WHERE s->'scores'->'grades' IS NULL
       ) THEN
      -- Subtract the base day's workouts to retain its ear contribution once.
      IF NEW.ear_training_sessions = 0 OR (
          base_day.ear_training_sessions = NEW.ear_training_sessions AND
          base_day.lick_practice_sessions = (SELECT coalesce(sum((s->>'attempts')::integer),0)
            FROM jsonb_array_elements(base_day.lick_slices) s WHERE s->'scores'->'grades' IS NOT NULL)
      ) THEN
        IF NEW.ear_training_sessions = 0 THEN
          base_day.session_count := 0;
          base_day.lick_slices := NULL;
          base_day.grades := '{}'::jsonb;
        END IF;
        WITH contributions AS (
          SELECT s->'scores' v, 1 sign FROM jsonb_array_elements(NEW.lick_slices) s
          UNION ALL
          SELECT s->'scores', -1 FROM jsonb_array_elements(base_day.lick_slices) s
        ), grade_counts AS (
          SELECT k, coalesce((base_day.grades->>k)::integer,0) + sum(sign * (v->'grades'->>k)::integer) AS n
          FROM contributions CROSS JOIN unnest(ARRAY['perfect','great','good','fair','tryAgain']) k GROUP BY k
        )
        SELECT (base_day.avg_overall * base_day.session_count + sum(sign * (v->>'overall')::numeric)) / NEW.session_count,
               (base_day.avg_pitch * base_day.session_count + sum(sign * (v->>'pitch')::numeric)) / NEW.session_count,
               (base_day.avg_rhythm * base_day.session_count + sum(sign * (v->>'rhythm')::numeric)) / NEW.session_count,
               (SELECT jsonb_object_agg(k,n) FROM grade_counts)
          INTO NEW.avg_overall, NEW.avg_pitch, NEW.avg_rhythm, NEW.grades FROM contributions;
      END IF;
    END IF;
    IF timed AND known_attempts = NEW.lick_practice_sessions
       AND (incoming IS NOT NULL OR NEW.ear_training_sessions = 0) THEN
      incoming := coalesce(incoming, '{"earMinutes":0,"earTrainingSessions":0}'::jsonb)
        || jsonb_build_object('lickPracticeSessions', known_attempts,
             'lickMinutes', greatest(known_minutes, (incoming->>'lickMinutes')::numeric));
    END IF;

    -- A timed subset cannot replace an older day's duration while its remaining
    -- workouts are unidentified. Preserve the scalar in either arrival order.
    IF original_time IS NULL AND original_lick_count > coalesce((incoming->>'lickPracticeSessions')::integer, 0)
       AND (NOT coalesce(timed, false) OR known_attempts < original_lick_count) THEN
      legacy_minutes := original_minutes;
      NEW.practice_time_unavailable := original_unavailable;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.practice_time IS NULL
       AND OLD.lick_practice_sessions > coalesce((incoming->>'lickPracticeSessions')::integer, 0)
       AND (NOT coalesce(timed, false) OR known_attempts < OLD.lick_practice_sessions) THEN
      IF legacy_minutes IS NULL OR OLD.practice_minutes > legacy_minutes THEN
        legacy_minutes := OLD.practice_minutes;
        NEW.practice_time_unavailable := OLD.practice_time_unavailable OR
          (OLD.session_count > 0 AND OLD.practice_minutes::bigint = OLD.session_count::bigint * 2);
      END IF;
    END IF;
    IF original_time IS NULL AND original_lick_count = known_attempts AND known_attempts > 0
       AND NOT original_unavailable AND original_minutes > coalesce((incoming->>'earMinutes')::numeric, 0) + coalesce(known_minutes, 0) THEN
      legacy_minutes := greatest(legacy_minutes, original_minutes);
    END IF;
    -- Equal counts alone cannot identify a previously unlabelled workout.
    IF TG_OP = 'UPDATE' AND OLD.practice_time IS NULL AND NOT OLD.practice_time_unavailable
       AND OLD.lick_practice_sessions = known_attempts AND OLD.lick_practice_sessions > 0
       AND OLD.practice_minutes::bigint <> OLD.session_count::bigint * 2
       AND OLD.practice_minutes > coalesce((incoming->>'earMinutes')::numeric, 0) + coalesce(known_minutes, 0) THEN
      legacy_minutes := greatest(legacy_minutes, OLD.practice_minutes);
    END IF;
    IF legacy_minutes IS NOT NULL THEN
      NEW.practice_time := NULL;
      NEW.practice_minutes := greatest(legacy_minutes, round(known_minutes),
        round(coalesce((incoming->>'earMinutes')::numeric, 0) + coalesce((incoming->>'lickMinutes')::numeric, 0)));
      RETURN NEW;
    END IF;
  END IF;
  IF incoming IS NOT NULL THEN
    incoming := incoming || jsonb_build_object('minutes', round((incoming->>'earMinutes')::numeric + (incoming->>'lickMinutes')::numeric));
    NEW.practice_time := incoming;
    NEW.practice_time_unavailable := false;
    NEW.ear_training_sessions := greatest(NEW.ear_training_sessions, (incoming->>'earTrainingSessions')::integer);
    NEW.lick_practice_sessions := greatest(NEW.lick_practice_sessions, (incoming->>'lickPracticeSessions')::integer);
    NEW.session_count := NEW.ear_training_sessions + NEW.lick_practice_sessions;
    NEW.practice_minutes := round((incoming->>'earMinutes')::numeric + (incoming->>'lickMinutes')::numeric
      + (NEW.ear_training_sessions - (incoming->>'earTrainingSessions')::integer
      + NEW.lick_practice_sessions - (incoming->>'lickPracticeSessions')::integer) * 0.5)::integer;
  END IF;
  RETURN NEW;
END;
$$;

-- Take the batch timestamp from the same clock as the reset fence.
CREATE OR REPLACE FUNCTION public.daily_upload_started_at() RETURNS timestamptz
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$ SELECT clock_timestamp() $$;
REVOKE ALL ON FUNCTION public.daily_upload_started_at() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.daily_upload_started_at() TO authenticated;

-- A reset and an upload must serialize even when this account has no rows yet.
CREATE TABLE private.daily_summary_resets (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  cleared_at timestamptz NOT NULL
);
REVOKE ALL ON private.daily_summary_resets FROM PUBLIC, anon, authenticated;
ALTER TABLE private.daily_summary_resets ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.clear_daily_practice_summaries(p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_user_id IS NULL OR auth.uid() IS DISTINCT FROM p_user_id THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 324));
  INSERT INTO private.daily_summary_resets VALUES (p_user_id, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE SET cleared_at = excluded.cleared_at;
  DELETE FROM public.daily_summaries WHERE user_id = p_user_id;
END;
$$;

CREATE FUNCTION private.guard_daily_upload() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  cutoff timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 324));
  SELECT cleared_at INTO cutoff FROM private.daily_summary_resets WHERE user_id = NEW.user_id;
  -- The app supplies the time it prepared the batch. SQL defaults use transaction time.
  IF statement_timestamp() <= cutoff OR (NEW.updated_at <> transaction_timestamp() AND NEW.updated_at <= cutoff) THEN
    -- Older writers can submit browser time. Reject explicitly so the outbox
    -- retains its intent for a fresh reconciliation on an updated client.
    RAISE EXCEPTION 'Daily upload predates reset' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_daily_upload() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_daily_upload BEFORE INSERT ON public.daily_summaries
FOR EACH ROW EXECUTE FUNCTION private.guard_daily_upload();
