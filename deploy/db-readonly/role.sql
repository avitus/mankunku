-- deploy/db-readonly/role.sql
--
-- The read-only role that `mankunku-prod-read` connects as. Run by a
-- superuser, in the application database, by install.sh. Running it again is
-- safe: it converges on the same privileges and never widens them.
--
-- What the role is for: a session diagnosing a mis-scored take reads rows and
-- one stored recording. What it must never be able to do: change anything.
-- So it gets SELECT and nothing else, and the checks at the bottom fail the
-- whole transaction if it could write through any route a GRANT controls,
-- including a privilege every role has through PUBLIC.
--
-- BYPASSRLS: every application table has row-level security with policies
-- for the signed-in owner only, so without it this role reads no rows at
-- all. It bypasses the row filter for reading; it gains no privilege by it.
--
-- auth.users is granted by column: the ids and addresses that say whose
-- rows are whose, and no password hash, token or other secret.

\set ON_ERROR_STOP on
BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mankunku_readonly') THEN
    CREATE ROLE mankunku_readonly;
  END IF;
END
$role$;

ALTER ROLE mankunku_readonly WITH
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT BYPASSRLS
  CONNECTION LIMIT 4;
-- The role's own defaults, for a connection that does not come through the
-- wrapper. The wrapper sets the same on every connection it opens.
ALTER ROLE mankunku_readonly SET default_transaction_read_only = on;
ALTER ROLE mankunku_readonly SET statement_timeout = '60s';
ALTER ROLE mankunku_readonly SET lock_timeout = '5s';
ALTER ROLE mankunku_readonly SET idle_in_transaction_session_timeout = '60s';

-- It belongs to no role, so it inherits nothing.
DO $memberships$
DECLARE
  granted record;
BEGIN
  FOR granted IN
    SELECT g.rolname
    FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid
    WHERE m.member = 'mankunku_readonly'::regrole
  LOOP
    EXECUTE format('REVOKE %I FROM mankunku_readonly', granted.rolname);
  END LOOP;
END
$memberships$;

DO $connect$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO mankunku_readonly', current_database());
END
$connect$;

-- Start from nothing, then SELECT. Views are tables to GRANT.
GRANT USAGE ON SCHEMA public TO mankunku_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mankunku_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM mankunku_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mankunku_readonly;

-- A table a later migration creates is readable from the start. Default
-- privileges belong to the role that creates the table: whoever owns the
-- tables now, and the migration role.
DO $defaults$
DECLARE
  creator record;
BEGIN
  FOR creator IN
    SELECT DISTINCT tableowner AS rolname FROM pg_tables WHERE schemaname = 'public'
    UNION
    SELECT rolname FROM pg_roles WHERE rolname = 'mankunku_migrator'
  LOOP
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO mankunku_readonly',
      creator.rolname
    );
  END LOOP;
END
$defaults$;

-- Outside the application schema: only what a diagnosis reads.
DO $others$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA storage TO mankunku_readonly;
    REVOKE ALL ON ALL TABLES IN SCHEMA storage FROM mankunku_readonly;
    GRANT SELECT ON storage.objects, storage.buckets TO mankunku_readonly;
  END IF;
  IF to_regclass('auth.users') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA auth TO mankunku_readonly;
    REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM mankunku_readonly;
    GRANT SELECT (id, email, created_at, last_sign_in_at) ON auth.users TO mankunku_readonly;
  END IF;
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    GRANT USAGE ON SCHEMA supabase_migrations TO mankunku_readonly;
    REVOKE ALL ON ALL TABLES IN SCHEMA supabase_migrations FROM mankunku_readonly;
    GRANT SELECT ON supabase_migrations.schema_migrations TO mankunku_readonly;
  END IF;
END
$others$;

-- The checks. Each asks the database what the role MAY do, which counts what
-- it holds through PUBLIC as well. Anything found aborts the transaction, so
-- the role is never left in place with a way to write.
DO $checks$
DECLARE
  found text;
BEGIN
  SELECT string_agg(c.oid::regclass::text, ', ' ORDER BY c.oid::regclass::text) INTO found
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname <> 'information_schema'
    AND n.nspname !~ '^pg_'
    -- CASE, because the planner may ask about a relation before it has
    -- looked at its kind, and the question is an error for the wrong kind.
    AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
      has_table_privilege('mankunku_readonly', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      OR has_any_column_privilege('mankunku_readonly', c.oid, 'INSERT, UPDATE, REFERENCES')
    ELSE false END;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'mankunku_readonly could write to: %', found;
  END IF;

  SELECT string_agg(c.oid::regclass::text, ', ' ORDER BY c.oid::regclass::text) INTO found
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname <> 'information_schema'
    AND n.nspname !~ '^pg_'
    AND CASE WHEN c.relkind = 'S' THEN
      has_sequence_privilege('mankunku_readonly', c.oid, 'USAGE, UPDATE')
    ELSE false END;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'mankunku_readonly could advance the sequences: %', found;
  END IF;

  SELECT string_agg(n.nspname, ', ' ORDER BY n.nspname) INTO found
  FROM pg_namespace n
  WHERE n.nspname !~ '^pg_'
    AND has_schema_privilege('mankunku_readonly', n.oid, 'CREATE');
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'mankunku_readonly could create objects in the schemas: %', found;
  END IF;

  IF has_database_privilege('mankunku_readonly', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'mankunku_readonly could create schemas in %', current_database();
  END IF;

  -- Check effective reads as well as the explicit grants. A table-level
  -- SELECT also implies SELECT on every column, including future columns.
  SELECT format('%I.%I.%I', n.nspname, c.relname, a.attname) INTO found
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE n.nspname NOT IN ('public', 'information_schema')
    AND n.nspname !~ '^pg_'
    AND a.attnum > 0 AND NOT a.attisdropped
    AND (n.nspname, c.relname) NOT IN (
      ('storage', 'objects'), ('storage', 'buckets'), ('supabase_migrations', 'schema_migrations')
    )
    AND NOT (n.nspname = 'auth' AND c.relname = 'users'
      AND a.attname IN ('id', 'email', 'created_at', 'last_sign_in_at'))
    AND has_schema_privilege('mankunku_readonly', n.oid, 'USAGE')
    AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
      has_column_privilege('mankunku_readonly', c.oid, a.attnum, 'SELECT')
    ELSE false END
  LIMIT 1;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'mankunku_readonly could read outside the allowed columns: %', found;
  END IF;

  -- Trigger functions cannot be invoked directly. Any other callable
  -- owner-rights routine would need an explicit review before installation.
  SELECT p.oid::regprocedure::text INTO found
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE p.prosecdef AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
    AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
    AND has_schema_privilege('mankunku_readonly', n.oid, 'USAGE')
    AND has_function_privilege('mankunku_readonly', p.oid, 'EXECUTE')
  LIMIT 1;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'mankunku_readonly could execute security definer routine: %', found;
  END IF;

  IF EXISTS (SELECT FROM pg_auth_members WHERE member = 'mankunku_readonly'::regrole) THEN
    RAISE EXCEPTION 'mankunku_readonly is a member of another role';
  END IF;

  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname = 'mankunku_readonly'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'mankunku_readonly holds an administrative attribute';
  END IF;
END
$checks$;

-- setup.sh plan passes plan_only. Keep the rehearsal and installation
-- identical through all effective-privilege checks.
\if :{?plan_only}
ROLLBACK;
\else
COMMIT;
\endif
