BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(9);

CREATE TEMP TABLE players AS SELECT gen_random_uuid() AS owner, gen_random_uuid() AS other;
GRANT SELECT ON players TO authenticated, service_role;
INSERT INTO auth.users(id) SELECT owner FROM players UNION ALL SELECT other FROM players;
INSERT INTO public.user_settings(user_id, instrument_id) SELECT other, 'alto-sax' FROM players;
INSERT INTO public.user_licks(id, user_id, name, time_signature, key)
  SELECT gen_random_uuid()::text, other, 'Community lick', ARRAY[4,4], 'C' FROM players;
INSERT INTO public.tunes(id, user_id, title, time_signature, key)
  SELECT gen_random_uuid()::text, other, 'Community tune', ARRAY[4,4], 'C' FROM players;
SELECT set_config('request.jwt.claim.sub', (SELECT owner::text FROM players), true);
SET LOCAL ROLE authenticated;
INSERT INTO public.user_settings(user_id, instrument_id) SELECT owner, 'tenor-sax' FROM players;
INSERT INTO public.user_settings(user_id, instrument_id) SELECT owner, 'trumpet' FROM players
  ON CONFLICT (user_id) DO UPDATE SET instrument_id = excluded.instrument_id;
SELECT is((SELECT instrument_id FROM public.user_settings), 'trumpet',
  'settings sync can create and update its own row and reads only that row');
SELECT throws_ok($$INSERT INTO public.user_settings(user_id) SELECT other FROM players
  ON CONFLICT (user_id) DO UPDATE SET instrument_id = 'trumpet'$$,
  '42501', NULL, 'a signed-in player cannot sync settings for a different account');
SELECT throws_ok($$UPDATE public.user_profiles SET is_admin = true WHERE id = (SELECT owner FROM players)$$,
  '42501', NULL, 'a signed-in player cannot promote their own profile');

SELECT is((SELECT id FROM public.public_lick_authors WHERE id IN (SELECT owner FROM players UNION ALL SELECT other FROM players)),
  (SELECT other FROM players), 'community lick attribution includes only players with shared licks');
SELECT is((SELECT id FROM public.public_tune_authors WHERE id IN (SELECT owner FROM players UNION ALL SELECT other FROM players)),
  (SELECT other FROM players), 'community tune attribution includes only players with shared tunes');
SELECT ok(NOT has_table_privilege('authenticated','public.public_lick_authors','INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('authenticated','public.public_tune_authors','INSERT,UPDATE,DELETE'),
  'signed-in readers have no write access through author views');
SELECT ok(NOT has_table_privilege('anon','public.public_lick_authors','SELECT')
  AND NOT has_table_privilege('anon','public.public_tune_authors','SELECT'),
  'community author views require a signed-in reader');

SET LOCAL ROLE service_role;
SELECT is((SELECT array_agg(instrument_id ORDER BY instrument_id) FROM public.user_settings
    WHERE user_id IN (SELECT owner FROM players UNION ALL SELECT other FROM players)),
  ARRAY['alto-sax','trumpet'], 'the roster can read both instruments and the refused write preserved the other user');
UPDATE public.user_profiles SET is_admin = true WHERE id = (SELECT owner FROM players);
SELECT is((SELECT is_admin FROM public.user_profiles WHERE id = (SELECT owner FROM players)), true,
  'the trusted operator can set and read an administrator membership');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
