#!/usr/bin/env bash
# Run on a fresh, disposable Linux Supabase stack with project_id=mankunku.
#
# Installs the read-only production role (deploy/db-readonly/role.sql) on a
# real database with every migration applied, then uses it the way a session
# does: through the server's wrapper, mankunku-prod-read, with a real psql.
# deploy/db-readonly/test.sh stubs psql, so it cannot show the one thing that
# matters most: that the DATABASE refuses a write, with the read-only
# transaction in the way and with it out of the way.
#
# It leaves the role and one stored-object row behind. Never run it against a
# database that is not disposable.
#
#   SUPABASE_DB_CONTAINER   the database container (default: supabase_db_mankunku)
#   SUPABASE_DB_NAME        the database in it (default: postgres)
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
kit=$here/../../deploy/db-readonly
container=${SUPABASE_DB_CONTAINER:-supabase_db_mankunku}
database=${SUPABASE_DB_NAME:-postgres}

docker exec "$container" mkdir -p /tmp/readonly-check
for file in role.sql mankunku-prod-read; do
	docker exec -i "$container" sh -c "cat > /tmp/readonly-check/$file" <"$kit/$file"
done

docker exec -i "$container" bash -s -- "$database" <<'DB'
set -euo pipefail
export PGPASSWORD="$POSTGRES_PASSWORD"
db=$1
dir=/tmp/readonly-check
user=20000000-0000-4000-8000-000000000001
take=$user/readonly-check.webm

admin() { psql -w -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d "$db" "$@"; }
failures=0
ok() { echo "ok    $1"; }
fail() {
	echo "FAIL  $1: $2"
	failures=$((failures + 1))
}

# Twice: the second run has to converge on the same role, not trip over it.
admin -f "$dir/role.sql"
admin -f "$dir/role.sql"
ok 'role.sql applies, and applies again'

# The role's own login, as the installer gives it one.
admin -c "ALTER ROLE mankunku_readonly PASSWORD 'readonly-check'"
echo "127.0.0.1:5432:$db:mankunku_readonly:readonly-check" >"$dir/pgpass"
chmod 600 "$dir/pgpass"
cat >"$dir/conf" <<EOF
PG_HOST=127.0.0.1
PG_PORT=5432
PG_DATABASE=$db
PG_PASSFILE=$dir/pgpass
STORAGE_ROOT=$dir/storage
EOF
# The wrapper, as sshd starts it: the request is one string.
ro() { env -i PATH="$PATH" HOME=/tmp MANKUNKU_RO_CONF="$dir/conf" SSH_ORIGINAL_COMMAND="$1" bash "$dir/mankunku-prod-read"; }

# One account with a row behind row-level security (the profile its trigger
# makes) and one stored recording.
admin <<SQL
DELETE FROM auth.users WHERE id = '$user';
INSERT INTO auth.users (id, email, encrypted_password) VALUES ('$user', 'readonly-check@example.test', 'not-a-real-hash');
INSERT INTO storage.objects (bucket_id, name, version, metadata)
VALUES ('recordings', '$take', 'v1', '{"size": 9}')
ON CONFLICT DO NOTHING;
SQL
mkdir -p "$dir/storage/recordings/$take"
printf 'take\001\002\003\377!' >"$dir/storage/recordings/$take/v1"

# ---- It reads ----

out=$(ro "query --tuples select current_user || ' ' || current_setting('transaction_read_only')")
[[ $out == 'mankunku_readonly on' ]] && ok 'connects as the role, in a read-only transaction' ||
	fail 'identity' "got '$out'"

out=$(ro "query --tuples select count(*) from public.user_profiles where id = '$user'")
[[ $out == 1 ]] && ok 'reads a row that row-level security keeps from everyone but its owner' ||
	fail 'row-level security' "read $out rows of the test profile"
out=$(admin -At -c "SET ROLE authenticated" -c "select count(*) from public.user_profiles where id = '$user'")
[[ $out == 0 ]] && ok '(the same row is hidden from a signed-in role that does not own it)' ||
	fail 'row-level security fixture' "another role read $out rows, so the test above proves nothing"

out=$(admin -At -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m') and not has_table_privilege('mankunku_readonly', c.oid, 'SELECT')")
[[ $out == 0 ]] && ok 'every table and view of the application is readable' ||
	fail 'coverage' "$out relations in public are not readable"

out=$(ro "query select id, email from auth.users where id = '$user'")
[[ $out == *readonly-check@example.test* ]] && ok 'reads whose account is whose' || fail 'auth.users' "got '$out'"

if out=$(ro "recording $take" | od -An -c | tr -d ' \n'); [[ $out == 'take001002003377!' ]]; then
	ok 'fetches a stored recording, byte for byte'
else
	fail 'recording' "got '$out'"
fi

# ---- It cannot write: the read-only transaction ----

refused() { # <description> <SQL>
	local out
	if out=$(ro "query $2" 2>&1); then
		fail "$1" "the database accepted: $2"
	elif [[ $out == *'read-only transaction'* || $out == *'permission denied'* || $out == *'must be owner'* ]]; then
		ok "refused: $1"
	else
		fail "$1" "refused for another reason: $out"
	fi
}
refused 'UPDATE' "update public.user_profiles set is_admin = true where id = '$user'"
refused 'DELETE' "delete from public.user_profiles where id = '$user'"
refused 'INSERT' "insert into public.user_profiles (id) values ('20000000-0000-4000-8000-000000000002')"
refused 'TRUNCATE' 'truncate public.user_profiles cascade'
refused 'CREATE TABLE' 'create table public.readonly_check_made (x int)'
refused 'a temporary table' 'create temp table readonly_check_temp (x int)'
refused 'DROP TABLE' 'drop table public.user_profiles cascade'
refused 'a large object' 'select lo_create(0)'
refused 'its own password' "alter role mankunku_readonly password 'mine'"
refused 'its own defaults' 'alter role mankunku_readonly set statement_timeout = 0'
refused 'a write into storage' "delete from storage.objects where name = '$take'"
refused 'the secrets in auth.users' "select encrypted_password from auth.users where id = '$user'"
refused 'all of auth.users' "select * from auth.users where id = '$user'"
refused 'becoming another role' 'set role postgres; select 1'

if out=$(ro 'query begin read write; delete from public.user_profiles; commit' 2>&1); then
	fail 'the wrapper' 'carried a request for a read-write transaction'
else
	ok 'the wrapper does not carry a request for a read-write transaction'
fi

# ---- It cannot write: its privileges alone ----
# A superuser session standing in for the role, with read-only transactions
# switched off: what is left is what GRANT gave it. Every table it could
# name is tried with statements that could change no row even if allowed.
if admin <<'SQL'; then
SET SESSION AUTHORIZATION mankunku_readonly;
SET default_transaction_read_only = off;
DO $$
DECLARE
  target record;
  statement text;
  tried int := 0;
BEGIN
  FOR target IN
    SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'private', 'auth', 'storage', 'supabase_migrations')
  LOOP
    FOREACH statement IN ARRAY ARRAY[
      format('DELETE FROM %s WHERE false', target.name),
      format('LOCK TABLE %s IN ROW EXCLUSIVE MODE', target.name)
    ] LOOP
      BEGIN
        EXECUTE statement;
        RAISE EXCEPTION 'the role may run: %', statement USING ERRCODE = 'assert_failure';
      EXCEPTION WHEN insufficient_privilege THEN
        tried := tried + 1;
      END;
    END LOOP;
  END LOOP;
  IF tried < 30 THEN
    RAISE EXCEPTION 'only % statements were tried: the catalogue query found no tables', tried USING ERRCODE = 'assert_failure';
  END IF;
  -- INSERT and UPDATE on the two tables a session reads most.
  FOREACH statement IN ARRAY ARRAY[
    'INSERT INTO public.session_results SELECT * FROM public.session_results WHERE false',
    'UPDATE public.session_results SET id = id WHERE false',
    'INSERT INTO public.user_profiles SELECT * FROM public.user_profiles WHERE false',
    'UPDATE public.user_profiles SET id = id WHERE false'
  ] LOOP
    BEGIN
      EXECUTE statement;
      RAISE EXCEPTION 'the role may run: %', statement USING ERRCODE = 'assert_failure';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN
    CREATE TABLE public.readonly_check_made (x int);
    RAISE EXCEPTION 'the role may create a table' USING ERRCODE = 'assert_failure';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SET ROLE postgres;
    RAISE EXCEPTION 'the role may become postgres' USING ERRCODE = 'assert_failure';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;
SQL
	ok 'with read-only transactions switched off, its privileges refuse every table'
else
	fail 'privileges' 'see the error above'
fi

out=$(ro "query --tuples select count(*) from public.user_profiles where id = '$user'")
[[ $out == 1 ]] && ok 'the row is still there after all of that' || fail 'survival' "the test profile now has $out rows"

# ---- A table that arrives later ----
owner=$(admin -At -c "select tableowner from pg_tables where schemaname = 'public' and tablename = 'session_results'")
admin -c "SET ROLE $owner" -c 'CREATE TABLE public.readonly_check_later (x int)'
out=$(admin -At -c "select has_table_privilege('mankunku_readonly', 'public.readonly_check_later', 'SELECT')::text || has_table_privilege('mankunku_readonly', 'public.readonly_check_later', 'INSERT')::text")
admin -c 'DROP TABLE public.readonly_check_later'
[[ $out == truefalse ]] && ok "a table $owner creates afterwards is readable, and only readable" ||
	fail 'default privileges' "select/insert on a new table: $out"

admin -c "DELETE FROM auth.users WHERE id = '$user'"
if ((failures > 0)); then
	echo "$failures failed"
	exit 1
fi
echo 'all passed'
DB
