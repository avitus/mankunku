-- Supabase projects with explicit Data API grants start with no table access.
-- RLS still controls which rows a signed-in player can read or change.
GRANT SELECT ON public.user_profiles TO authenticated;
-- Editable profile columns were granted separately in 20261128022757.
GRANT SELECT, INSERT, UPDATE ON
  public.user_settings, public.user_progress, public.user_lick_metadata,
  public.user_licks, public.tunes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.session_results, public.scale_proficiency, public.key_proficiency,
  public.daily_summaries TO authenticated;
GRANT SELECT, INSERT, DELETE ON
  public.lick_favorites, public.tune_favorites,
  public.lick_adoptions, public.tune_adoptions TO authenticated;

-- The dashboard reads across accounts. Moderation writes already use
-- dedicated SECURITY DEFINER functions. Operators manage the role flag.
GRANT SELECT ON public.user_devices, public.session_results, public.user_licks
  TO service_role;
GRANT SELECT (id, display_name, is_admin), UPDATE (is_admin)
  ON public.user_profiles TO service_role;
GRANT SELECT (id, user_id, title, deleted_at) ON public.tunes TO service_role;
GRANT SELECT (user_id, lick_id) ON public.lick_adoptions TO service_role;
GRANT SELECT (user_id, tune_id) ON public.tune_adoptions TO service_role;
GRANT SELECT (user_id, updated_at, instrument_id, swing, backing_style)
  ON public.user_settings TO service_role;
GRANT SELECT (user_id, date, session_count, practice_minutes,
  practice_time_unavailable, tonal_mastery, ear_training_sessions, lick_practice_sessions)
  ON public.daily_summaries TO service_role;

-- Only signed-in readers use these owner-rights projections for attribution.
-- Older projects automatically granted broader privileges on new views.
REVOKE ALL ON public.public_lick_authors, public.public_tune_authors
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.public_lick_authors, public.public_tune_authors TO authenticated;

-- The signup and timestamp triggers use public-qualified relations and built-ins.
ALTER FUNCTION public.handle_new_user() SET search_path = '';
ALTER FUNCTION public.update_updated_at_column() SET search_path = '';
