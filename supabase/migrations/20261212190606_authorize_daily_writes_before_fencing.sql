-- PostgreSQL runs same-kind triggers alphabetically. Check ownership with
-- the invoker's role before guard_daily_upload reads private reset state.
CREATE FUNCTION private.authorize_daily_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = current_user AND rolbypassrls)
     AND (auth.uid() IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'Daily summary owner mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.authorize_daily_owner() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER authorize_daily_owner BEFORE INSERT OR UPDATE ON public.daily_summaries
FOR EACH ROW EXECUTE FUNCTION private.authorize_daily_owner();

CREATE OR REPLACE FUNCTION private.guard_daily_upload() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE cutoff timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- A direct UPDATE already holds a row lock. A reset can hold the player
    -- lock while waiting for that row. Never wait in the opposite order.
    IF NOT pg_try_advisory_xact_lock(hashtextextended(NEW.user_id::text, 324)) THEN
      RAISE EXCEPTION 'Daily history is changing. Retry the update.' USING ERRCODE = '40001';
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 324));
  END IF;
  SELECT cleared_at INTO cutoff FROM private.daily_summary_resets WHERE user_id = NEW.user_id;
  IF statement_timestamp() <= cutoff OR (NEW.updated_at <> transaction_timestamp() AND NEW.updated_at <= cutoff) THEN
    RAISE EXCEPTION 'Daily upload predates reset' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER guard_daily_upload ON public.daily_summaries;
CREATE TRIGGER guard_daily_upload BEFORE INSERT OR UPDATE ON public.daily_summaries
FOR EACH ROW EXECUTE FUNCTION private.guard_daily_upload();
