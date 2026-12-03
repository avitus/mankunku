BEGIN;

ALTER TABLE public.pending_registration_conversions
  ADD COLUMN first_session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE;

CREATE INDEX pending_registration_session ON public.pending_registration_conversions (first_session_id)
  WHERE first_session_id IS NOT NULL;

CREATE FUNCTION private.bind_registration_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.pending_registration_conversions SET first_session_id = NEW.id
  WHERE user_id = NEW.user_id AND first_session_id IS NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.bind_registration_session() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER bind_registration_session AFTER INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.bind_registration_session();

-- Older pending rows have no trustworthy first-session identity when there
-- has already been a login. Never retroactively attribute that account.
DELETE FROM public.pending_registration_conversions p USING auth.users u
WHERE u.id = p.user_id AND (u.last_sign_in_at IS NOT NULL OR EXISTS (
  SELECT 1 FROM auth.sessions s WHERE s.user_id = p.user_id
));

DROP FUNCTION public.record_registration_conversion(uuid, text, text);
CREATE FUNCTION public.record_registration_conversion(p_user_id uuid, p_session_id uuid, p_source_url text, p_oppref text DEFAULT NULL)
RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH eligible AS (
    DELETE FROM public.pending_registration_conversions
    WHERE user_id = p_user_id AND first_session_id = p_session_id RETURNING user_id
  )
  INSERT INTO public.registration_conversion_outbox (source_url, oppref)
  SELECT p_source_url, p_oppref FROM eligible RETURNING id;
$$;
REVOKE ALL ON FUNCTION public.record_registration_conversion(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_registration_conversion(uuid, uuid, text, text) TO service_role;
COMMIT;
