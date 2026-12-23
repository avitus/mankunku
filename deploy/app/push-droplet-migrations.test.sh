#!/usr/bin/env bash
# Exercise the migration job without a network connection or credentials.
set -euo pipefail
script="$(dirname "$0")/push-droplet-migrations.sh"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export PATH="$work:$PATH" DEPLOY_USER=test DEPLOY_HOST=example.invalid calls="$work/calls"
cat > "$work/ssh" <<'EOF'
#!/usr/bin/env bash
if [[ " $* " == *" -M "* ]]; then
  exec node -e 'require("net").createServer().listen(process.argv[1])' "${PGPASSFILE%/*}/ssh"
fi
EOF
cat > "$work/supabase" <<'EOF'
#!/usr/bin/env bash
set -eu
[[ "$PGSSLMODE" == disable && -f "$PGPASSFILE" ]]
[[ "$1" == db && "$3" == --db-url && "$4" == 'postgresql://mankunku_migrator@127.0.0.1:15432/mankunku?sslmode=disable' ]]
if [[ "$2" == query ]]; then
  [[ "$5" == "NOTIFY pgrst, 'reload schema';" ]]
fi
echo "$2" >> "$calls"
[[ "$2" != "$scenario" ]]
EOF
cat > "$work/curl" <<'EOF'
#!/usr/bin/env bash
set -eu
[[ "${!#}" == https://api.mankunkujazz.com/rest/v1/rpc/daily_upload_started_at ]]
while [[ "$1" != -o ]]; do shift; done
echo probe >> "$calls"
case "$scenario" in
  gateway) echo '{"code":"unauthorized"}' > "$2"; echo 401 ;;
  exposed) echo '"2026-12-13T00:00:00Z"' > "$2"; echo 200 ;;
  stale) echo '{"code":"PGRST202"}' > "$2"; echo 404 ;;
  retry)
    if [[ $(grep -c probe "$calls") == 1 ]]; then
      echo '{"code":"PGRST202"}' > "$2"; echo 404
    else
      echo '{"code":"42501","message":"permission denied for function daily_upload_started_at"}' > "$2"
      echo 401
    fi ;;
esac
EOF
cat > "$work/sleep" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" != 1 ]]; then exec /bin/sleep "$@"; fi
EOF
chmod +x "$work"/{ssh,supabase,curl,sleep}

check() {
  local scenario=$1 expected=$2 order=$3 result=pass
  shift 3
  : > "$calls"
  scenario="$scenario" bash "$script" "$@" > "$work/output" 2>&1 || result=fail
  if [[ "$result" != "$expected" || $(paste -sd, "$calls") != "$order" ]]; then
    echo "Unexpected migration result for $scenario ($result)" >&2
    cat "$calls" "$work/output" >&2
    exit 1
  fi
}
check dry pass push --dry-run
check push fail push
check query fail push,query
check retry pass push,query,probe,probe
for failure in stale gateway exposed; do
  check "$failure" fail "push,query$(printf ',probe%.0s' {1..10})"
done
echo 'Migration and PostgREST checks passed.'
