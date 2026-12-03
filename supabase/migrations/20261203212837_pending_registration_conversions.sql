BEGIN;

-- Only accounts created after this migration receive a pending registration.
CREATE TABLE public.pending_registration_conversions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.pending_registration_conversions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pending_registration_conversions FROM PUBLIC, anon, authenticated;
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

COMMIT;
