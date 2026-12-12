-- A count cannot distinguish a replaced day from an untouched one. A tuple
-- visible in the DELETE snapshot cannot be vacuumed and its slot reused
-- while the statement is running. Keep its physical identity only for this
-- check. Even a replacement with the same date must trigger a retry.
CREATE OR REPLACE FUNCTION private.lock_legacy_daily_reset() RETURNS trigger
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE player uuid := auth.uid();
BEGIN
  IF current_user = 'authenticated' AND player IS NOT NULL AND pg_trigger_depth() = 1
     AND current_setting('request.method', true) = 'DELETE' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(player::text, 324));
    PERFORM set_config('mankunku.visible_daily_tuples',
      (SELECT coalesce(jsonb_object_agg(ctid::text, true), '{}'::jsonb)::text FROM public.daily_summaries WHERE user_id = player), true);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.reset_reports_with_legacy_summaries() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE player uuid := auth.uid();
  visible_rows jsonb;
BEGIN
  IF current_user = 'authenticated' AND player IS NOT NULL AND pg_trigger_depth() = 1
     AND current_setting('request.method', true) = 'DELETE' THEN
    visible_rows := current_setting('mankunku.visible_daily_tuples')::jsonb;
    PERFORM set_config('mankunku.visible_daily_tuples', '{}', true);
    IF NOT EXISTS (SELECT FROM public.daily_summaries WHERE user_id = player) THEN
      PERFORM public.clear_daily_practice_summaries(player);
      INSERT INTO public.lick_report_resets(user_id, generation) VALUES (player, gen_random_uuid());
    ELSIF EXISTS (
      SELECT FROM public.daily_summaries
      WHERE user_id = player AND NOT (visible_rows ? ctid::text)
    ) THEN
      RAISE EXCEPTION 'Daily history changed during reset. Retry the reset.' USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER reset_reports_with_legacy_summaries ON public.daily_summaries;
CREATE TRIGGER reset_reports_with_legacy_summaries AFTER DELETE ON public.daily_summaries
FOR EACH STATEMENT EXECUTE FUNCTION private.reset_reports_with_legacy_summaries();
