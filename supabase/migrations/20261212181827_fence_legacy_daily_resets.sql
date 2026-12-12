-- Legacy clients delete summaries directly. Lock before taking row locks,
-- then apply the same upload cutoff as the RPC only on a full reset.
CREATE OR REPLACE FUNCTION private.reset_reports_with_legacy_summaries() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE player uuid := auth.uid();
BEGIN
  IF current_user = 'authenticated' AND player IS NOT NULL AND pg_trigger_depth() = 1
     AND current_setting('request.method', true) = 'DELETE' THEN
    IF TG_WHEN = 'BEFORE' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(player::text, 324));
    ELSIF NOT EXISTS (SELECT FROM public.daily_summaries WHERE user_id = player) THEN
      -- The owner-checked RPC runs its own DELETE as definer at depth two.
      -- Neither that nested statement nor a modern RPC advances reports here.
      PERFORM public.clear_daily_practice_summaries(player);
      INSERT INTO public.lick_report_resets(user_id, generation) VALUES (player, gen_random_uuid());
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER lock_legacy_daily_reset BEFORE DELETE ON public.daily_summaries
FOR EACH STATEMENT EXECUTE FUNCTION private.reset_reports_with_legacy_summaries();
