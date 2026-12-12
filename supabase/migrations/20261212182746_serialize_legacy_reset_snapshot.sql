-- A DELETE keeps the snapshot taken before it waits for the upload lock.
-- STABLE reads that snapshot. Compare the number of visible days with
-- the transition table so a new day cannot silently turn a reset into a
-- partial delete. Abort an ambiguous request instead of deleting extra rows.
CREATE FUNCTION private.lock_legacy_daily_reset() RETURNS trigger
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE player uuid := auth.uid();
BEGIN
  IF current_user = 'authenticated' AND player IS NOT NULL AND pg_trigger_depth() = 1
     AND current_setting('request.method', true) = 'DELETE' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(player::text, 324));
    PERFORM set_config('mankunku.visible_daily_rows',
      (SELECT count(*)::text FROM public.daily_summaries WHERE user_id = player), true);
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.reset_reports_with_legacy_summaries() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE player uuid := auth.uid();
BEGIN
  IF current_user = 'authenticated' AND player IS NOT NULL AND pg_trigger_depth() = 1
     AND current_setting('request.method', true) = 'DELETE' THEN
    IF NOT EXISTS (SELECT FROM public.daily_summaries WHERE user_id = player) THEN
      PERFORM public.clear_daily_practice_summaries(player);
      INSERT INTO public.lick_report_resets(user_id, generation) VALUES (player, gen_random_uuid());
    ELSIF (SELECT count(*) FROM removed_days WHERE user_id = player) =
          current_setting('mankunku.visible_daily_rows')::bigint THEN
      RAISE EXCEPTION 'Daily history changed during reset. Retry the reset.' USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER lock_legacy_daily_reset ON public.daily_summaries;
CREATE TRIGGER lock_legacy_daily_reset BEFORE DELETE ON public.daily_summaries
FOR EACH STATEMENT EXECUTE FUNCTION private.lock_legacy_daily_reset();
DROP TRIGGER reset_reports_with_legacy_summaries ON public.daily_summaries;
CREATE TRIGGER reset_reports_with_legacy_summaries AFTER DELETE ON public.daily_summaries
REFERENCING OLD TABLE AS removed_days
FOR EACH STATEMENT EXECUTE FUNCTION private.reset_reports_with_legacy_summaries();
