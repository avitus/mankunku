#!/usr/bin/env bash
# Run in a checkout of the release with its pinned Supabase CLI on PATH.
set -euo pipefail
umask 077
dir=$(mktemp -d)
cleanup() {
  if [[ -n "${tunnel_pid:-}" ]]; then
    kill "$tunnel_pid" 2>/dev/null || true
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
peer="${DEPLOY_USER:?}@${DEPLOY_HOST:?}"
opt=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=mankunku-production
     -o "UserKnownHostsFile=$(dirname "$0")/migrations-known-hosts" -o ExitOnForwardFailure=yes)
# Reuse the server's database-scoped credential over the verified deployment
# connection. The database listener is loopback-only on both machines.
export PGPASSFILE="$dir/pgpass"
ssh "${opt[@]}" "$peer" 'cat /home/deploy/.mankunku-migration.pgpass' > "$PGPASSFILE"
ssh "${opt[@]}" -M -S "$dir/ssh" -NT -L 127.0.0.1:15432:127.0.0.1:55432 "$peer" &
tunnel_pid=$!
for _ in {1..50}; do
  if [[ -S "$dir/ssh" ]] && ssh "${opt[@]}" -S "$dir/ssh" -O check "$peer" 2>/dev/null; then break; fi
  kill -0 "$tunnel_pid"
  sleep 0.1
done
ssh "${opt[@]}" -S "$dir/ssh" -O check "$peer" >/dev/null
db_url='postgresql://mankunku_migrator@127.0.0.1:15432/mankunku?sslmode=disable'
export PGSSLMODE=disable
supabase db push --db-url "$db_url" --yes "$@"
for arg in "$@"; do
  case "$arg" in --dry-run|--dry-run=true|--help|-h) exit 0 ;; esac
done

# Self-hosted PostgREST has no DDL event trigger. Refresh even on a retry
# with zero pending migrations, since an earlier push may have committed.
supabase db query --db-url "$db_url" "NOTIFY pgrst, 'reload schema';"

# Daily sync needs this clock before it can read or write any summaries.
# An anonymous request must reach the function's permission check (42501).
# A stale cache returns PGRST202, and an upstream 401 alone proves nothing.
for attempt in {1..10}; do
  if status=$(curl -sS --max-time 5 -o "$dir/probe" -w '%{http_code}' \
      https://api.mankunkujazz.com/rest/v1/rpc/daily_upload_started_at) &&
      [[ "$status" == 401 ]] &&
      grep -Eq '"code"[[:space:]]*:[[:space:]]*"42501"' "$dir/probe" &&
      grep -q 'daily_upload_started_at' "$dir/probe"; then
    echo 'PostgREST recognizes the protected daily sync clock.'
    exit 0
  fi
  if (( attempt < 10 )); then sleep 1; fi
done
echo "PostgREST daily_upload_started_at check failed (HTTP $status, expected 401 with 42501)." >&2
exit 1
