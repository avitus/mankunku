BEGIN;

-- Only accounts created after this migration receive a pending registration.
CREATE TABLE public.pending_registration_conversions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.pending_registration_conversions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pending_registration_conversions FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.pending_registration_conversions TO authenticated;
CREATE POLICY read_own_registration ON public.pending_registration_conversions
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY claim_own_registration ON public.pending_registration_conversions
  FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE FUNCTION private.queue_registration_conversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.pending_registration_conversions (user_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.queue_registration_conversion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER queue_registration_conversion AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.queue_registration_conversion();

-- A single DELETE wins even when two authenticated requests arrive together.
CREATE FUNCTION public.claim_registration_conversion() RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH claimed AS (
    DELETE FROM public.pending_registration_conversions
    WHERE user_id = (SELECT auth.uid()) RETURNING user_id
  )
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;
REVOKE ALL ON FUNCTION public.claim_registration_conversion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_registration_conversion() TO authenticated;

COMMIT;
