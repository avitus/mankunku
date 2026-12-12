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
PGSSLMODE=disable supabase db push --db-url 'postgresql://mankunku_migrator@127.0.0.1:15432/mankunku?sslmode=disable' --yes "$@"
