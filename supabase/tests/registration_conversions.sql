BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(8);

CREATE TEMP TABLE conversion_users AS SELECT gen_random_uuid() AS existing, gen_random_uuid() AS fresh, gen_random_uuid() AS other;
GRANT SELECT ON conversion_users TO authenticated;
INSERT INTO auth.users(id) SELECT existing FROM conversion_users;
-- A pre-migration account has no pending row.
DELETE FROM public.pending_registration_conversions WHERE user_id = (SELECT existing FROM conversion_users);
INSERT INTO auth.users(id) SELECT fresh FROM conversion_users UNION ALL SELECT other FROM conversion_users;

SELECT ok(NOT has_function_privilege('anon', 'public.claim_registration_conversion()', 'EXECUTE'), 'anonymous visitors cannot claim');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', (SELECT existing::text FROM conversion_users), true);
SELECT is(public.claim_registration_conversion(), false, 'an existing account never qualifies');
SELECT set_config('request.jwt.claim.sub', (SELECT fresh::text FROM conversion_users), true);
SELECT is((SELECT count(*) FROM public.pending_registration_conversions), 1::bigint, 'only the current registration is visible');
SELECT is(public.claim_registration_conversion(), true, 'first authenticated claim qualifies');
SELECT is(public.claim_registration_conversion(), false, 'another sign-in cannot claim again');
SELECT ok(NOT has_table_privilege('authenticated', 'public.pending_registration_conversions', 'INSERT'), 'a user cannot rearm the event');
SELECT set_config('request.jwt.claim.sub', (SELECT other::text FROM conversion_users), true);
SELECT is(public.claim_registration_conversion(), true, 'another new account has its own conversion');
SELECT is(public.claim_registration_conversion(), false, 'the second account also converts once');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
