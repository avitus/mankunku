#!/usr/bin/env bash
# Run inside the database container against the disposable race database.
set -euo pipefail
[[ $1 == mankunku_admin_* ]] || exit 2
db=(psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d "$1")
player=30000000-0000-4000-8000-000000000004
"${db[@]}" -c "INSERT INTO auth.users(id) VALUES ('$player')"
# Exercise both an empty snapshot and an old day replaced under the same
# key before the waiting DELETE acquires the lock.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
for shape in new replacement; do
  if [[ $shape == replacement ]]; then
    "${db[@]}" -c "INSERT INTO public.daily_summaries(user_id,date) VALUES ('$player','2026-11-25')"
  fi
  coproc UPLOAD { "${db[@]}"; }
  uploader=$UPLOAD_PID
  echo "BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('$player',324)); DELETE FROM public.daily_summaries WHERE user_id='$player'; INSERT INTO public.daily_summaries(user_id,date) VALUES ('$player','2026-11-25'); SELECT 'ready';" >&"${UPLOAD[1]}"
  read -rt 10 _ <&"${UPLOAD[0]}"
  read -rt 10 ready <&"${UPLOAD[0]}"
  [[ $ready == ready ]]
  reset="SET ROLE authenticated; SET request.jwt.claim.sub='$player'; SET request.method='DELETE'; DELETE FROM public.daily_summaries WHERE user_id='$player';"
  PGAPPNAME=legacy_reset_race "${db[@]}" -c "$reset" >"$log" 2>&1 &
  deleter=$!
  for attempt in {1..100}; do
    waiting=$("${db[@]}" -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='legacy_reset_race' AND wait_event='advisory'")
    if [[ $waiting == 1 ]]; then break; fi
    sleep 0.05
  done
  echo 'COMMIT;' >&"${UPLOAD[1]}"
  echo '\q' >&"${UPLOAD[1]}"
  wait "$uploader"
  [[ $waiting == 1 ]]
  if wait "$deleter"; then echo 'Stale reset unexpectedly succeeded'; exit 1; fi
  grep -F 'Daily history changed during reset' "$log" || { cat "$log"; exit 1; }
  "${db[@]}" -c "$reset"
  [[ $("${db[@]}" -c "SELECT count(*) FROM private.daily_summary_resets WHERE user_id='$player'") == 1 ]]
  [[ $("${db[@]}" -c "SELECT count(*) FROM public.daily_summaries WHERE user_id='$player'") == 0 ]]
done
"${db[@]}" -c "DELETE FROM auth.users WHERE id='$player'"
echo 'PASS: A legacy reset racing a new day fails explicitly and succeeds on retry.'
