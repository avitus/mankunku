#!/usr/bin/env bash
# Run on a fresh, disposable Linux Supabase stack with project_id=mankunku.
set -euo pipefail
docker exec -i supabase_db_mankunku psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < tests/database/admin-content-safety.sql
# The race runner commits overlapping transactions. Its private database
# needs the migrated schema, including auth and storage, without any rows.
docker exec -i supabase_db_mankunku bash -se <<'DB'
set -o pipefail
export PGPASSWORD="$POSTGRES_PASSWORD"
createdb -w -U supabase_admin -T template0 mankunku_admin_ci
psql -w -X -v ON_ERROR_STOP=1 -U supabase_admin -d mankunku_admin_ci <<'SQL'
DROP SCHEMA public;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE EXTENSION "uuid-ossp" SCHEMA extensions;
SQL
pg_dump -w -U supabase_admin --schema-only -n public -n private -n auth -n storage postgres |
  psql -w -Xq -v ON_ERROR_STOP=1 -U supabase_admin -d mankunku_admin_ci
DB
python3 tests/database/admin-content-races.py mankunku_admin_ci
docker exec -i supabase_db_mankunku bash -s -- mankunku_admin_ci < tests/database/legacy-reset-race.sh
