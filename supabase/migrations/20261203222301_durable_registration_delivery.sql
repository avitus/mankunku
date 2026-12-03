BEGIN;

-- Only the server can turn an eligible account into an event. Recording the
-- ID and consuming eligibility commit together, even across concurrent logins.
-- Also retire the earlier development version if this database ran it.
DROP FUNCTION IF EXISTS public.claim_registration_conversion();
REVOKE ALL ON public.pending_registration_conversions FROM authenticated;
CREATE TABLE public.registration_conversion_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  source_url text NOT NULL,
  oppref text,
  next_attempt_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.registration_conversion_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.registration_conversion_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.registration_conversion_outbox TO service_role;
GRANT SELECT, DELETE ON public.pending_registration_conversions TO service_role;
CREATE INDEX registration_conversion_due ON public.registration_conversion_outbox (next_attempt_at);

CREATE FUNCTION public.record_registration_conversion(p_user_id uuid, p_source_url text, p_oppref text DEFAULT NULL)
RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH eligible AS (
    DELETE FROM public.pending_registration_conversions WHERE user_id = p_user_id RETURNING user_id
  )
  INSERT INTO public.registration_conversion_outbox (source_url, oppref)
  SELECT p_source_url, p_oppref FROM eligible RETURNING id;
$$;
REVOKE ALL ON FUNCTION public.record_registration_conversion(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_registration_conversion(uuid, text, text) TO service_role;
COMMIT;
