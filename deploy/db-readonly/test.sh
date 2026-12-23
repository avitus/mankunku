#!/usr/bin/env bash
# deploy/db-readonly/test.sh: tests for the read-only production access.
#
# Three programs, each run for real against stubs on PATH, so this runs
# anywhere and touches nothing:
#   - mankunku-prod-read, the server's forced command (psql stubbed)
#   - scripts/prod-db.sh, the client (ssh stubbed; one test wires the stub to
#     the real wrapper, so the two are exercised end to end)
#   - install.sh and setup.sh (docker, useradd and the rest stubbed)
#
# What these cannot show is that the DATABASE refuses a write: that is
# tests/database/readonly-role-checks.sh, which runs role.sql on a real one.
#
# Usage: bash deploy/db-readonly/test.sh   (exit 0 = pass)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WRAPPER="$HERE/mankunku-prod-read"
CLIENT="$REPO/scripts/prod-db.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"
LOG="$WORK/log"
mkdir -p "$BIN" "$LOG" "$WORK/home"

failures=0
current=
start() {
	current=$1
	rm -rf "$LOG"
	mkdir -p "$LOG"
}
# The same run as the test before, looked at for something else.
next() { current=$1; }
ok() { printf 'ok    %s\n' "$current"; }
fail() {
	printf 'FAIL  %s: %s\n' "$current" "$1"
	failures=$((failures + 1))
}
# check <description> <command...>: the command must succeed.
check() {
	local what=$1
	shift
	"$@" || fail "$what"
}
same() { [[ $1 == "$2" ]]; }
contains() { [[ $1 == *"$2"* ]]; }
absent() { [[ ! -e $1 ]]; }
no_line() { ! grep -qF -- "$2" "$1" 2>/dev/null; }
has_line() { grep -qxF -- "$2" "$1" 2>/dev/null; }

# Run "$@" on a stdin that stays open and never delivers anything, the way a
# session's shell holds it. True when the command ends within two seconds.
ends_without_stdin() {
	local waiting ended=1
	[[ -p $WORK/idle ]] || mkfifo "$WORK/idle"
	exec 3<>"$WORK/idle"
	"$@" <&3 >/dev/null 2>&1 &
	waiting=$!
	for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
		if ! kill -0 "$waiting" 2>/dev/null; then
			ended=0
			break
		fi
		sleep 0.1
	done
	kill "$waiting" 2>/dev/null || true
	exec 3>&-
	wait "$waiting" 2>/dev/null || true
	return "$ended"
}

USER_ID=0d0e2a5c-7c1e-4a50-9a3b-2f6f0e1d4c3b
TAKE=$USER_ID/take_2026-12-21.webm

# ==== The wrapper ================================================================

# psql stub: records how it was called and what environment reached it, then
# answers from a file. The wrapper starts psql with an emptied environment,
# so the paths are written into the stub.
cat >"$BIN/psql" <<EOF
#!/bin/sh
if [ "\$1" = --version ]; then echo "psql (PostgreSQL) \${PSQL_MAJOR:-17}.6"; exit 0; fi
echo call >> "$LOG/psql.calls"
env | sort > "$LOG/psql.env"
: > "$LOG/psql.args"
previous=
for argument in "\$@"; do
	printf '%s\n' "\$argument" >> "$LOG/psql.args"
	if [ "\$previous" = -c ]; then printf '%s' "\$argument" > "$LOG/psql.sql"; fi
	previous=\$argument
done
if [ -f "$WORK/psql.out" ]; then cat "$WORK/psql.out"; fi
exit "\$(cat "$WORK/psql.exit" 2>/dev/null || echo 0)"
EOF
chmod +x "$BIN/psql"

STORAGE="$WORK/storage/store/tenant"
cat >"$WORK/conf" <<EOF
PG_HOST=127.0.0.1
PG_PORT=55432
PG_DATABASE=mankunku
PG_PASSFILE=$WORK/home/.pgpass
STORAGE_ROOT=$STORAGE
EOF

# Run the wrapper as sshd would for the request in \$1: nothing in the
# environment but what sshd sets, the request in SSH_ORIGINAL_COMMAND.
wrapper() {
	env -i PATH="$BIN:/usr/bin:/bin" HOME="$WORK/home" MANKUNKU_RO_CONF="$WORK/conf" \
		SSH_ORIGINAL_COMMAND="$1" bash "$WRAPPER"
}
psql_calls() { wc -l <"$LOG/psql.calls" 2>/dev/null | tr -d ' ' || echo 0; }
psql_answers() {
	printf '%s' "$1" >"$WORK/psql.out"
	echo "${2:-0}" >"$WORK/psql.exit"
}
psql_answers ''

start 'query: the SQL reaches psql as one -c argument, byte for byte'
SQL="select name, 'it''s; \$1 \"x\"' from session_results
where source = 'ear-training' -- tail
order by 1"
wrapper "query $SQL" >/dev/null </dev/null
check 'the SQL changed on the way' same "$(cat "$LOG/psql.sql")" "$SQL"
check 'psql ran more than once' same "$(psql_calls)" 1
ok

start 'query: connects as the read-only role, read-only, with the server-side password file'
wrapper 'query select 1' >/dev/null </dev/null
for argument in -X -w mankunku_readonly mankunku 55432 --csv; do
	check "psql was not given $argument" has_line "$LOG/psql.args" "$argument"
done
check 'the transaction default is not read-only' grep -q '^PGOPTIONS=.*default_transaction_read_only=on' "$LOG/psql.env"
check 'the password file is not the configured one' has_line "$LOG/psql.env" "PGPASSFILE=$WORK/home/.pgpass"
ok

start 'query: nothing in the caller'"'"'s environment reaches psql'
env -i PATH="$BIN:/usr/bin:/bin" HOME="$WORK/home" MANKUNKU_RO_CONF="$WORK/conf" \
	PGUSER=postgres PGHOST=elsewhere PGDATABASE=other PGPASSWORD=x PGSERVICE=y \
	PGOPTIONS='-c default_transaction_read_only=off' \
	SSH_ORIGINAL_COMMAND='query select 1' bash "$WRAPPER" >/dev/null </dev/null
check 'PGUSER leaked' no_line "$LOG/psql.env" 'PGUSER='
check 'PGHOST leaked' no_line "$LOG/psql.env" 'PGHOST='
check 'PGPASSWORD leaked' no_line "$LOG/psql.env" 'PGPASSWORD='
check 'PGSERVICE leaked' no_line "$LOG/psql.env" 'PGSERVICE='
check 'the caller switched read-only off' no_line "$LOG/psql.env" 'read_only=off'
ok

start 'query: over ssh a client cannot name another settings file'
cat >"$WORK/other.conf" <<EOF
PG_PORT=1
PG_PASSFILE=/somewhere/else
EOF
env -i PATH="$BIN:/usr/bin:/bin" HOME="$WORK/home" MANKUNKU_RO_CONF="$WORK/other.conf" \
	SSH_CONNECTION='192.0.2.1 50000 192.0.2.2 22' \
	SSH_ORIGINAL_COMMAND='query select 1' bash "$WRAPPER" >/dev/null </dev/null
check 'the other file was read' no_line "$LOG/psql.env" 'PGPASSFILE=/somewhere/else'
check 'the port came from the other file' has_line "$LOG/psql.args" 55432
ok

start 'query: output formats'
wrapper 'query --tuples select 1' >/dev/null </dev/null
check '--tuples did not ask for unaligned tuples' has_line "$LOG/psql.args" -At
check '--tuples reached the SQL' same "$(cat "$LOG/psql.sql")" 'select 1'
wrapper 'query --table select 1' >/dev/null </dev/null
check '--table still asked for CSV' no_line "$LOG/psql.args" --csv
ok

start 'query: a lone - reads the SQL from stdin'
printf 'select 2\n' | wrapper 'query --csv -' >/dev/null
check 'stdin was not used' same "$(cat "$LOG/psql.sql")" 'select 2'
ok

start 'query: with no SQL it fails at once and never waits on stdin'
check 'it is still waiting after two seconds' ends_without_stdin wrapper 'query --csv'
check 'psql was started' absent "$LOG/psql.calls"
ok

start 'query: psql'"'"'s output and exit status come back'
psql_answers 'id,score
7,0.91
' 3
status=0
out=$(wrapper 'query select 1' </dev/null) || status=$?
check 'output lost' same "$out" 'id,score
7,0.91'
check 'exit status lost' same "$status" 3
psql_answers ''
ok

# Each of these must be refused BEFORE psql is started.
refused() { # <name> <request> [stdin]
	start "$1"
	local status=0
	printf '%s' "${3:-}" | wrapper "$2" >/dev/null 2>"$LOG/stderr" || status=$?
	check 'it was accepted' test "$status" -ne 0
	check 'psql was started' absent "$LOG/psql.calls"
	ok
}
refused 'query: no SQL at all' 'query'
refused 'query: mistyped format' 'query --tuple select 1'
refused 'query: mistyped format after a format' 'query --table --tuple select 1'
start 'query: a leading SQL comment on its own line is valid'
wrapper $'query -- report\nselect 1' >/dev/null </dev/null
check 'SQL changed' same "$(cat "$LOG/psql.sql")" $'-- report\nselect 1'
check 'transaction not pinned' has_line "$LOG/psql.args" 'BEGIN READ ONLY'
check 'extended protocol missing' has_line "$LOG/psql.args" '\bind'
ok
refused 'query: a psql command (shell escape) is not SQL' 'query \! id'
refused 'query: a psql command behind leading space' 'query    \copy t to program x'
refused 'query: a psql command on stdin' 'query -' '\! id'
refused 'query: SET default_transaction_read_only = off' 'query set default_transaction_read_only = off; delete from t'
refused 'query: SET SESSION default_transaction_read_only' 'query SET  SESSION default_transaction_read_only TO off'
refused 'query: SET LOCAL transaction_read_only' 'query begin; set local transaction_read_only = off; delete from t'
refused 'query: BEGIN READ WRITE' 'query BEGIN READ   WRITE; delete from t; commit'
refused 'query: SET TRANSACTION READ WRITE across a newline' 'query set transaction read
write'
refused 'query: set_config' "query select set_config ('default_transaction_read_only', 'off', false)"
refused 'query: advisory lock' 'query select pg_catalog.pg_advisory_lock(1)'
refused 'query: non-blocking transaction lock' 'query select PG_TRY_ADVISORY_XACT_LOCK(1)'
refused 'query: shared advisory lock' 'query select pg_advisory_xact_lock_shared(1)'
refused 'query: longer than the limit' "query select '$(head -c 100001 /dev/zero | tr '\0' a)'"
refused 'query: the oversized prefix ends in newlines' 'query -' "select 1$(head -c 99993 /dev/zero | tr '\0' '\n'; printf '+ 2')"
start 'query: reject a NUL instead of joining text across it'
if printf 'select 1\0+2' | wrapper 'query -' >/dev/null 2>&1; then fail 'NUL accepted'; fi
check 'psql was started' absent "$LOG/psql.calls"
ok
refused 'no command (an interactive login)' ''
refused 'a shell command' 'sh -c id'
refused 'psql itself' 'psql -U postgres'
refused 'scp' 'scp -t /tmp'
refused 'a verb that only starts like one' 'queryx select 1'

start 'query: reading the read-only setting is not a switch'
wrapper "query select current_setting('transaction_read_only')" >/dev/null </dev/null
check 'a harmless read was refused' same "$(psql_calls)" 1
ok

start 'help prints the two verbs'
out=$(wrapper help)
check 'no usage text' contains "$out" 'recording <userId>/<sessionId>.webm'
ok

# ---- recording ----
mkdir -p "$STORAGE/recordings/$TAKE" "$STORAGE/tunes/$USER_ID"
printf 'OpusHead\000\001\002binary\377take' >"$STORAGE/recordings/$TAKE/v1-abc"
printf 'secret' >"$WORK/secret"

start 'recording: the stored bytes come back unchanged'
psql_answers 'version=v1-abc
'
wrapper "recording $TAKE" >"$WORK/out.webm" </dev/null
check 'bytes differ' cmp -s "$WORK/out.webm" "$STORAGE/recordings/$TAKE/v1-abc"
check 'the lookup did not name the object' contains "$(cat "$LOG/psql.sql")" "name = '$TAKE'"
check 'the lookup left the recordings bucket' contains "$(cat "$LOG/psql.sql")" "bucket_id = 'recordings'"
ok

start 'recording: the bucket prefix is accepted'
wrapper "recording recordings/$TAKE" >"$WORK/out.webm" </dev/null
check 'bytes differ' cmp -s "$WORK/out.webm" "$STORAGE/recordings/$TAKE/v1-abc"
ok

start 'recording: an object stored without a version directory'
mkdir -p "$STORAGE/recordings/$USER_ID"
printf 'flat' >"$STORAGE/recordings/$USER_ID/flat.webm"
psql_answers 'version=
'
check 'not served' same "$(wrapper "recording $USER_ID/flat.webm" </dev/null)" flat
ok

start 'recording: unknown to the database'
psql_answers ''
status=0
wrapper "recording $TAKE" >"$WORK/out.webm" 2>/dev/null </dev/null || status=$?
check 'it was served' test "$status" -ne 0
check 'something was written' test ! -s "$WORK/out.webm"
ok

start 'recording: a link in place of the stored file is not followed'
mkdir -p "$STORAGE/recordings/$USER_ID/link.webm"
ln -s "$WORK/secret" "$STORAGE/recordings/$USER_ID/link.webm/v9"
psql_answers 'version=v9
'
status=0
out=$(wrapper "recording $USER_ID/link.webm" 2>/dev/null </dev/null) || status=$?
check 'the link was followed' test "$status" -ne 0
check 'the link target was served' same "$out" ''
ok

start 'recording: a version that would leave the object'"'"'s directory'
psql_answers 'version=../../../../../../secret
'
status=0
out=$(wrapper "recording $TAKE" 2>/dev/null </dev/null) || status=$?
check 'it was served' test "$status" -ne 0
check 'something came back' same "$out" ''
ok

psql_answers 'version=v1-abc
'
for name in "../$TAKE" "$USER_ID/../../secret.webm" "/etc/passwd" "$USER_ID/a/b.webm" "$USER_ID/take.wav" \
	"$USER_ID/take.webm; id" "$USER_ID/'x'.webm" "tunes/$USER_ID/chart.webm" "$USER_ID/take.webm extra"; do
	refused "recording: refuses $name" "recording $name"
done

# ==== The client =================================================================

# ssh stub. "ssh -G alias" answers with the user the test chose. Anything else
# records the arguments and stdin; with SSH_STUB_WRAPPER set it then does what
# sshd would: start the forced command with the remote command as data.
cat >"$BIN/ssh" <<EOF
#!/bin/sh
if [ "\$1" = -G ] || [ "\$2" = -G ]; then
	echo "user \${SSH_STUB_USER:-mankunku-ro}"
	echo "hostname unused"
	exit 0
fi
echo call >> "$LOG/ssh.calls"
: > "$LOG/ssh.args"
for argument in "\$@"; do printf '%s\n' "\$argument" >> "$LOG/ssh.args"; done
while [ \$# -gt 0 ]; do
	case \$1 in
		-o) shift 2 ;;
		-*) shift ;;
		*) break ;;
	esac
done
echo "\$1" > "$LOG/ssh.host"
shift
echo "\$*" > "$LOG/ssh.command"
if [ -n "\${SSH_STUB_WRAPPER:-}" ]; then
	exec env -i PATH="$BIN:/usr/bin:/bin" HOME="$WORK/home" MANKUNKU_RO_CONF="$WORK/conf" \\
		SSH_ORIGINAL_COMMAND="\$*" bash "$WRAPPER"
fi
cat > "$LOG/ssh.stdin"
if [ -n "\${SSH_STUB_HOLD:-}" ]; then
	printf 'first'
	touch "$LOG/started"
	for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
		if [ -e "$LOG/resume" ]; then exit 0; fi
		sleep 0.1
	done
	exit 1
fi
if [ -f "$WORK/ssh.out" ]; then cat "$WORK/ssh.out"; fi
exit "\${SSH_STUB_EXIT:-0}"
EOF
chmod +x "$BIN/ssh"
client() { PATH="$BIN:$PATH" bash "$CLIENT" "$@"; }

start 'client query: the remote command is fixed text and the SQL travels on stdin'
client query "$SQL" >/dev/null
check 'the remote command carries more than the verb, the format and the stdin mark' same "$(cat "$LOG/ssh.command")" 'query --csv -'
check 'the SQL changed on the way' same "$(cat "$LOG/ssh.stdin")" "$SQL"
check 'not the read-only alias' same "$(cat "$LOG/ssh.host")" mankunku-ro
check 'ssh could stop to ask a question' has_line "$LOG/ssh.args" BatchMode=yes
ok

start 'client query: SQL on stdin with the default CSV format'
printf 'select 2' | client query - >/dev/null
check 'default format lost' same "$(cat "$LOG/ssh.command")" 'query --csv -'
check 'stdin lost' same "$(cat "$LOG/ssh.stdin")" 'select 2'
ok

start 'client query: SQL on stdin, and a format'
printf 'select 3' | client query --tuples - >/dev/null
check 'format lost' same "$(cat "$LOG/ssh.command")" 'query --tuples -'
check 'stdin lost' same "$(cat "$LOG/ssh.stdin")" 'select 3'
ok

start 'client query: a multiline report can begin with a SQL comment'
report=$'-- report\nselect 1'
status=0
client query "$report" >/dev/null 2>&1 || status=$?
check 'treated as an option' same "$status" 0
check 'report changed' same "$(cat "$LOG/ssh.stdin")" "$report"
ok

start 'client query: another alias by MANKUNKU_RO_SSH'
MANKUNKU_RO_SSH=some-other-alias client query 'select 1' >/dev/null
check 'alias ignored' same "$(cat "$LOG/ssh.host")" some-other-alias
ok

start 'client: an alias that logs in as root is never used'
status=0
SSH_STUB_USER=root client query 'select 1' >/dev/null 2>&1 || status=$?
check 'it ran' test "$status" -ne 0
check 'ssh was started' absent "$LOG/ssh.calls"
ok

start 'client: an alias with ssh options in it is refused'
status=0
MANKUNKU_RO_SSH='-oProxyCommand=id' client query 'select 1' >/dev/null 2>&1 || status=$?
check 'it ran' test "$status" -ne 0
check 'ssh was started' absent "$LOG/ssh.calls"
ok

start 'client query: with no SQL it fails at once and never waits on stdin'
check 'it is still waiting after two seconds' ends_without_stdin client query
check 'ssh was started' absent "$LOG/ssh.calls"
ok

start 'client: an unknown option is not taken for SQL'
status=0
client query --json 'select 1' >/dev/null 2>&1 || status=$?
check 'it ran' test "$status" -ne 0
check 'ssh was started' absent "$LOG/ssh.calls"
ok

start 'client recording: bad names never reach ssh'
for name in "../$TAKE" "$USER_ID/take.webm; id" "$USER_ID/\$(id).webm" '' "$USER_ID/take.wav"; do
	status=0
	client recording "$name" "$WORK/never.webm" >/dev/null 2>&1 || status=$?
	check "accepted: $name" test "$status" -ne 0
done
check 'ssh was started' absent "$LOG/ssh.calls"
check 'a file was written' absent "$WORK/never.webm"
ok

start 'client recording: writes the file it was asked for and prints its path'
printf 'webm-bytes' >"$WORK/ssh.out"
out=$(client recording "recordings/$TAKE" "$WORK/fetched/take.webm")
check 'path not printed' same "$out" "$WORK/fetched/take.webm"
check 'content differs' same "$(cat "$WORK/fetched/take.webm")" webm-bytes
check 'remote command' same "$(cat "$LOG/ssh.command")" "recording $TAKE"
rm -f "$WORK/ssh.out"
ok

start 'client recording: a failed fetch leaves no file behind'
status=0
SSH_STUB_EXIT=65 client recording "$TAKE" "$WORK/failed/take.webm" >/dev/null 2>&1 || status=$?
check 'it reported success' test "$status" -ne 0
check 'a file was left' absent "$WORK/failed/take.webm"
check 'a partial file was left' same "$(find "$WORK/failed" -type f)" ''
ok

start 'client recording: a competing failed fetch cannot discard an in-flight transfer'
dest=$WORK/shared/take.webm
SSH_STUB_HOLD=1 client recording "$TAKE" "$dest" >/dev/null &
first=$!
for _ in {1..20}; do
	[[ ! -e $LOG/started ]] || break
	sleep 0.05
done
check 'the first fetch never started' test -e "$LOG/started"
check 'the partial file was published' absent "$dest"
if SSH_STUB_EXIT=65 client recording "$TAKE" "$dest" >/dev/null 2>&1; then fail 'second fetch succeeded'; fi
touch "$LOG/resume"
wait "$first" || fail 'first fetch lost its staging file'
check 'first transfer changed' same "$(cat "$dest")" first
ok

start 'client recording: the default place is one git ignores'
(cd "$WORK" && umask 000 && printf 'x' >"$WORK/ssh.out" && client recording "$TAKE" >"$LOG/path")
check 'default path' same "$(cat "$LOG/path")" "test-results/prod-recordings/$TAKE"
copy="$WORK/$(cat "$LOG/path")"
check 'public copy' same "$(ls -l "$copy" | cut -c1-10)" '-rw-------'
check 'public directory' same "$(ls -ld "$(dirname "$copy")" | cut -c1-10)" 'drwx------'
other="1${TAKE:1}"
(cd "$WORK" && printf 'y' >"$WORK/ssh.out" && client recording "$other" >"$LOG/other")
check 'same filename replaced a different account' same "$(cat "$copy")" x
check 'second file missing' same "$(cat "$WORK/$(cat "$LOG/other")")" y
# The sandbox copies .gitignore but deliberately leaves .git behind.
git init -q "$WORK/checkout"
cp "$REPO/.gitignore" "$WORK/checkout/"
check 'not ignored by git' git -C "$WORK/checkout" -c core.excludesFile=/dev/null check-ignore -q "$(cat "$LOG/path")"
rm -f "$WORK/ssh.out"
ok

start 'end to end: client, forced command, psql'
if { printf 'select 1'; head -c 99993 /dev/zero | tr '\0' '\n'; } | SSH_STUB_WRAPPER=1 client query - >/dev/null 2>&1; then
	fail 'the client shortened an oversized request'
fi
check 'psql was started' absent "$LOG/psql.calls"
{ printf 'select 1'; head -c 99992 /dev/zero | tr '\0' '\n'; } | SSH_STUB_WRAPPER=1 client query - >/dev/null
check 'the exact limit changed' same "$(wc -c <"$LOG/psql.sql" | tr -d ' ')" 100000
psql_answers 'n
5
'
out=$(SSH_STUB_WRAPPER=1 client query "$SQL")
check 'result lost' same "$out" 'n
5'
check 'the SQL changed between the client and psql' same "$(cat "$LOG/psql.sql")" "$SQL"
psql_answers 'version=v1-abc
'
SSH_STUB_WRAPPER=1 client recording "$TAKE" "$WORK/e2e.webm" >/dev/null
check 'recording differs' cmp -s "$WORK/e2e.webm" "$STORAGE/recordings/$TAKE/v1-abc"
status=0
SSH_STUB_WRAPPER=1 client query 'begin read write; delete from session_results' >/dev/null 2>&1 || status=$?
check 'a read-write request was carried' test "$status" -ne 0
ok

# ==== The installer ==============================================================

ROOT="$WORK/root"
MOUNT="$WORK/srv/storage"
mkdir -p "$MOUNT/store/tenant/recordings" "$MOUNT/store/tenant/tunes"
PUB='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq0xkQhJ5mJ0vXkQO3o1y1T1b9nq2l2Gk3s0S5W4fXz mankunku-readonly'

stub() { # <name>: the body is on stdin
	{
		echo '#!/bin/sh'
		cat
	} >"$BIN/$1"
	chmod +x "$BIN/$1"
}
stub id <<EOF
if [ "\$1" = -u ] && [ "\$2" = mankunku-ro ]; then
	[ -e "$WORK/user-exists" ] || exit 1
	echo "\${READER_UID:-1234}"
	exit 0
fi
if [ "\$1" = -u ]; then echo "\${ID_STUB_UID:-0}"; exit 0; fi
[ -e "$WORK/user-exists" ]
EOF
stub useradd <<EOF
echo "useradd \$*" >> "$LOG/changes"
while [ "\$#" -gt 0 ]; do
	if [ "\$1" = --comment ]; then echo "\$2" > "$WORK/comment"; break; fi
	shift
done
if [ "\${USERADD_INTERRUPT:-}" = before ]; then exit 43; fi
touch "$WORK/user-exists"
if [ "\${USERADD_INTERRUPT:-}" = after ]; then exit 43; fi
EOF
stub getent <<EOF
[ "\$1 \$2" = 'passwd mankunku-ro' ] && [ -e "$WORK/user-exists" ] || exit 2
echo "mankunku-ro:x:1234:1234:\$(cat "$WORK/comment"):/var/lib/mankunku-ro:/bin/sh"
EOF
stub usermod <<EOF
echo "usermod \$*" >> "$LOG/changes"
EOF
stub userdel <<EOF
echo "userdel \$*" >> "$LOG/changes"
if [ "\${USERDEL_INTERRUPT:-}" = before ]; then exit 42; fi
rm -f "$WORK/user-exists"
if [ "\${USERDEL_INTERRUPT:-}" = orphan ]; then exit 42; fi
rm -rf "$ROOT/var/lib/mankunku-ro"
if [ "\${USERDEL_INTERRUPT:-}" = after ]; then exit 42; fi
EOF
stub chown <<EOF
echo "chown \$*" >> "$LOG/chown"
EOF
stub setfacl <<EOF
echo "setfacl \$*" >> "$LOG/changes"
[ "\$1" != -n ] || shift
if [ "\$1" = -x ]; then
	[ -z "\${ACL_FAIL:-}" ] || exit 1
	if [ -z "\${ACL_LINGER:-}" ]; then
		awk -v dir="\$3" '\$0 != dir' "$WORK/opened" >"$WORK/remaining" || exit 1
		mv "$WORK/remaining" "$WORK/opened" || exit 1
	fi
	exit 0
fi
for last in "\$@"; do :; done
echo "\$last" >> "$WORK/opened"
EOF
stub getfacl <<EOF
for last in "\$@"; do :; done
if [ "\$last" = "$MOUNT" ]; then
	printf '%s\n' "\${OUTER_ACL:-group::r--}"
else
	printf 'group::rwx\nmask::r-x\n'
fi
if grep -Fxq "\$last" "$WORK/opened" 2>/dev/null; then echo 'user:mankunku-ro:--x'; fi
EOF
stub sshd <<EOF
echo 'pubkeyauthentication yes'
EOF
# install(1) without the ownership it cannot give in a test.
stub install <<EOF
echo "install \$*" >> "$LOG/install"
arguments=
while [ \$# -gt 0 ]; do
	case \$1 in
		-o | -g) shift 2 ;;
		*) arguments="\$arguments \$1"; shift ;;
	esac
done
exec /usr/bin/install \$arguments
EOF
# runuser: "test -x <dir>" fails for the directory the test closed until
# setfacl has opened it; the wrapper answers as the installed one would.
stub runuser <<EOF
shift 3
if [ "\$1" = test ]; then
	if [ "\$3" = "$MOUNT" ] || [ "\$3" = "$MOUNT/store" ]; then
		grep -qxF "\$3" "$WORK/opened" 2>/dev/null || exit 1
	fi
	exit 0
fi
case "\$*" in
	*current_user*) echo 'mankunku_readonly read_only=on' ;;
	*'create table'*) echo 'ERROR:  cannot execute CREATE TABLE in a read-only transaction' >&2; exit 3 ;;
	*storage.objects*)
		if [ "\${CHURN:-}" = always ]; then
			echo x >>"$LOG/versions"
			echo "$USER_ID $TAKE 9 v\$(wc -l <"$LOG/versions" | tr -d ' ')"
			exit 0
		fi
		if [ -e "$LOG/read" ]; then
			case "\${CHURN:-}" in
				delete) exit 0 ;;
				replace) echo '$USER_ID $TAKE 10 v2'; exit 0 ;;
			esac
		fi
		echo '$USER_ID $TAKE 9 v1' ;;
	*recording*)
		touch "$LOG/read"
		case "\${CHURN:-}" in
			delete) exit 65 ;;
			replace) printf '1234567890' ;;
			short) printf '123' ;;
			*) printf '123456789' ;;
		esac ;;
esac
EOF
# docker: the two containers, and psql inside the database one.
stub docker <<EOF
echo "docker \$*" >> "$LOG/docker"
case \$1 in
	ps)
		case "\$*" in
			*publish=*) echo database-1 ;;
			*) echo 'storage-1 registry.example/storage-api:v1'; echo 'database-1 postgres:16' ;;
		esac ;;
	inspect) [ -n "\${NO_MOUNT:-}" ] || echo "$MOUNT" ;;
	exec)
		shift
		while :; do
			case \$1 in
				-i) shift ;;
				-e) shift 2 ;;
				*) break ;;
			esac
		done
		shift
		if [ "\$1" = printenv ]; then echo postgres; exit 0; fi
		number=\$(wc -l < "$LOG/docker" | tr -d ' ')
		cat > "$LOG/psql-stdin.\$number"
		if grep -q 'WHERE p.prosecdef' "$LOG/psql-stdin.\$number"; then
			printf '%s' "\${DEFINERS:-}"
		fi
		case "\$*" in
			*'plan_only=1'*) if [ -n "\${ROLE_BLOCKER:-}" ]; then echo "\$ROLE_BLOCKER" >&2; exit 3; fi ;;
			*'SET SESSION AUTHORIZATION'*) echo 'ERROR:  permission denied for table session_results' >&2; exit 3 ;;
			*'CASE WHEN EXISTS'*) echo 'does not exist; apply creates it' ;;
		esac ;;
esac
EOF

installer() { # <mode> [client.pub text]
	local stage="$WORK/stage"
	rm -rf "$stage" "$ROOT" "$WORK/opened" "$WORK/user-exists"
	mkdir -p "$stage" "$ROOT"
	cp "$HERE/install.sh" "$HERE/role.sql" "$HERE/mankunku-prod-read" "$stage/"
	if [[ $# -gt 1 ]]; then printf '%s' "$2" >"$stage/client.pub"; fi
	PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$stage/install.sh" "$1" </dev/null
}

start 'install plan: reports and changes nothing'
out=$(DEFINERS=$'f()\ng()' installer plan)
check 'functions were repeated' same "$(printf '%s\n' "$out" | grep 'definer functions')" 'definer functions any role may call (a read-only transaction refuses their writes): f() g()'
check 'no closing line' contains "$out" 'plan only: nothing was changed'
check 'the storage directory was not found' contains "$out" "$MOUNT/store/tenant"
check 'a change was made' absent "$LOG/changes"
check 'a file was written' same "$(find "$ROOT" -type f | wc -l | tr -d ' ')" 0
check 'role.sql was not rehearsed' grep -qF -- '-v plan_only=1 -f -' "$LOG/docker"
check 'the role changes could commit' bash -c "! grep -F -- '-f -' '$LOG/docker' | grep -vF -- 'plan_only=1'"
ok

start 'install plan: a role refusal appears as a blocker'
out=$(ROLE_BLOCKER='could advance the sequences' installer plan)
check 'missing installation blocker' contains "$out" 'BLOCKER: could advance the sequences'
ok

start 'install apply: the key can run the wrapper and nothing else'
out=$(installer apply "$PUB
")
check 'authorized_keys' same "$(cat "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys")" \
	"restrict,command=\"/usr/local/bin/mankunku-prod-read\" $PUB"
check 'authorized_keys mode' same "$(ls -l "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys" | cut -c1-10)" '-rw-------'
check 'the wrapper is not the one in the repository' cmp -s "$ROOT/usr/local/bin/mankunku-prod-read" "$WRAPPER"
check 'the account can have a password' grep -qF "usermod --password * mankunku-ro" "$LOG/changes"
ok

next 'install apply: the password is random, stays in one file, and the database gets only its hash'
pgpass=$(cat "$ROOT/var/lib/mankunku-ro/.pgpass")
check 'pgpass line' bash -c "[[ '$pgpass' =~ ^127\.0\.0\.1:55432:mankunku:mankunku_readonly:[0-9a-f]{64}$ ]]"
check 'pgpass mode' same "$(ls -l "$ROOT/var/lib/mankunku-ro/.pgpass" | cut -c1-10)" '-rw-------'
password=${pgpass##*:}
check 'the password was sent to the database or printed' bash -c "! grep -rqF '$password' '$LOG' && [[ '$out' != *'$password'* ]]"
verifier=$(grep -o 'SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]*\$[A-Za-z0-9+/=]*:[A-Za-z0-9+/=]*' "$LOG/docker" | head -1 || true)
check 'no verifier was sent' test -n "$verifier"
# The hash the database got is the hash of the password in the file.
expected=$(VERIFIER=$verifier PASSWORD=$password node -e '
const crypto = require("node:crypto");
const [, salt, stored] = /:([^$]+)\$([^:]+):/.exec(process.env.VERIFIER);
const salted = crypto.pbkdf2Sync(process.env.PASSWORD, Buffer.from(salt, "base64"), 4096, 32, "sha256");
const client = crypto.createHmac("sha256", salted).update("Client Key").digest();
console.log(crypto.createHash("sha256").update(client).digest("base64") === stored ? "match" : "differ");
')
check 'the verifier is not of the stored password' same "$expected" match
ok

next 'install apply: role.sql is what the database is given, and the settings name what was found'
check 'role.sql was not sent' bash -c "cmp -s '$HERE/role.sql' \"\$(grep -lF 'CREATE ROLE mankunku_readonly' '$LOG'/psql-stdin.* | head -1)\""
check 'identity not saved' grep -Eq '^STORAGE_IDENTITY=1234/[0-9]+:[0-9]+(,[0-9]+:[0-9]+)+$' "$ROOT/etc/mankunku-readonly.conf"
check 'settings' same "$(grep -v '^STORAGE_IDENTITY=' "$ROOT/etc/mankunku-readonly.conf")" "PG_HOST=127.0.0.1
PG_PORT=55432
PG_DATABASE=mankunku
PG_PASSFILE=/var/lib/mankunku-ro/.pgpass
STORAGE_ROOT=$MOUNT/store/tenant"
check 'no ACL: group rights lost' has_line "$LOG/changes" "setfacl -n -m u:mankunku-ro:--x,m::r-x $MOUNT"
check 'masked write was restored' has_line "$LOG/changes" "setfacl -n -m u:mankunku-ro:--x,m::r-x $MOUNT/store"
check 'another directory was opened' same "$(grep -c '^setfacl' "$LOG/changes")" 2
check 'the checks did not run' contains "$out" 'the role itself is refused (permission denied)'
check 'the recording was not read back' contains "$out" 'reads back whole (9 bytes)'
ok

for entry in 'group::rwx' 'user:1001:--x' 'group:1002:r-x'; do
	start "install apply: refuses to unmask $entry"
	status=0
	OUTER_ACL="$entry"$'\nmask::r--' installer apply "$PUB" >/dev/null 2>&1 || status=$?
	check 'it reported success' test "$status" -ne 0
	check 'ACL changed' no_line "$LOG/changes" 'setfacl'
	check 'key published' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
	ok
done

for change in delete replace always short; do
	start "install apply: recording check during $change"
	status=0
	out=$(CHURN=$change installer apply "$PUB" 2>&1) || status=$?
	if [[ $change == short ]]; then
		check 'stable short read accepted' test "$status" -ne 0
		check 'key published' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
	else
		check 'a moving object blocked rotation' same "$status" 0
		check 'did not retry' contains "$out" 'recording changed'
		if [[ $change == replace ]]; then check 'replacement not checked' contains "$out" 'reads back whole (10 bytes)'; fi
		if [[ $change == always ]]; then
			check 'missing disclosure' contains "$out" 'no stable recording'
			check 'falsely confirmed a whole take' test "${out#*reads back whole}" = "$out"
			check 'replacement key missing' test -s "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
		fi
	fi
	ok
done

start 'install apply: stops when the role could write with read-only off'
cp "$BIN/docker" "$WORK/docker.good"
sed 's/echo .ERROR:  permission denied for table session_results. >&2; exit 3/exit 0/' "$WORK/docker.good" >"$BIN/docker"
status=0
installer apply "$PUB" >/dev/null 2>&1 || status=$?
check 'it reported success' test "$status" -ne 0
check 'key active after failed validation' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
cp "$WORK/docker.good" "$BIN/docker"
ok

start 'install apply: needs a psql with extended protocol support before making changes'
status=0
PSQL_MAJOR=15 installer apply "$PUB" >/dev/null 2>&1 || status=$?
check 'it ran with an old client' test "$status" -ne 0
check 'the role changed' no_line "$LOG/docker" '-f -'
check 'the account changed' absent "$LOG/changes"
ok

start 'install apply: a failed recheck retires the existing key'
installer apply "$PUB" >/dev/null
status=0
DEFINERS='unexpected()' PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" apply </dev/null >"$LOG/recheck" 2>&1 || status=$?
check 'it succeeded with a definer routine' test "$status" -ne 0
check 'the previous key stayed authorized' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
check 'wrong function report' has_line "$LOG/recheck" 'check: definer functions the role may call: unexpected()'
ok

start 'install apply: stops when that probe fails for any reason but a refusal'
sed 's/permission denied for table session_results/relation "public.session_results" does not exist/' "$WORK/docker.good" >"$BIN/docker"
status=0
installer apply "$PUB" >/dev/null 2>&1 || status=$?
check 'it reported success' test "$status" -ne 0
check 'key active after failed validation' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
cp "$WORK/docker.good" "$BIN/docker"
ok

bad_key() { # <name> <client.pub text>
	start "install apply: refuses $1"
	local status=0
	installer apply "$2" >/dev/null 2>&1 || status=$?
	check 'it was installed' test "$status" -ne 0
	check 'authorized_keys was written' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
	check 'something was changed first' absent "$LOG/changes"
	check 'the role was created first' no_line "$LOG/docker" '-f -'
	ok
}
bad_key 'a second key on a second line' "$PUB
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq0xkQhJ5mJ0vXkQO3o1y1T1b9nq2l2Gk3s0S5W4fXz other"
bad_key 'a key with options in front' "command=\"/bin/sh\" $PUB"
bad_key 'a key of another type' 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7 x'
bad_key 'a comment that could carry more' "$PUB\" extra"

start 'install apply: refuses without a key file'
status=0
installer apply >/dev/null 2>&1 || status=$?
check 'it ran' test "$status" -ne 0
check 'something was changed' absent "$LOG/changes"
ok

start 'install: refuses to run as anyone but root'
status=0
ID_STUB_UID=501 installer plan >/dev/null 2>&1 || status=$?
check 'it ran' test "$status" -ne 0
check 'docker was reached' absent "$LOG/docker"
ok

start 'install: replacement storage at the same path cannot be adopted or mistaken for a clean removal'
installer apply "$PUB" >/dev/null
conf=$ROOT/etc/mankunku-readonly.conf
cp "$conf" "$WORK/identity"
mv "$MOUNT" "$WORK/original"
mkdir -p "$MOUNT/store/tenant/recordings"
rm -f "$LOG/changes"
for mode in apply remove; do
	status=0
	PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" "$mode" </dev/null >"$LOG/result" 2>&1 || status=$?
	check "$mode accepted a different tree" test "$status" -ne 0
	check 'lost cleanup record' cmp -s "$conf" "$WORK/identity"
	check 'mutated user or permissions' absent "$LOG/changes"
done
mv "$MOUNT" "$WORK/replacement"
mv "$WORK/original" "$MOUNT"
status=0
READER_UID=2345 PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'changed user accepted' test "$status" -ne 0
check 'lost cleanup record after UID change' cmp -s "$conf" "$WORK/identity"
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null
check 'ACLs left after restoring original mount' test ! -s "$WORK/opened"
ok

start 'install: legacy storage settings need verification before changing access'
installer apply "$PUB" >/dev/null
cp "$conf" "$WORK/identity"
grep -v '^STORAGE_IDENTITY=' "$WORK/identity" >"$conf"
out=$(PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" plan </dev/null)
check 'legacy plan did not block' contains "$out" 'BLOCKER: install.sh: legacy settings'
check 'wrong identity proposed' contains "$out" "$(grep '^STORAGE_IDENTITY=' "$WORK/identity")"
status=0
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" apply </dev/null >/dev/null 2>&1 || status=$?
check 'adopted unknown mount' test "$status" -ne 0
check 'legacy key withdrawn' test -s "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
ok

start 'install remove: the user, the files and the role go'
installer apply "$PUB" >/dev/null
rm -f "$LOG/changes" "$LOG/docker"
for fault in NO_MOUNT ACL_FAIL ACL_LINGER; do
	status=0
	env "$fault=1" PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >"$LOG/remove" 2>&1 || status=$?
	check "$fault was ignored" test "$status" -ne 0
	check 'account deleted before ACL cleanup' test -e "$WORK/user-exists"
	check 'lost path for retry' test -e "$ROOT/etc/mankunku-readonly.conf"
	check 'login still active' absent "$ROOT/var/lib/mankunku-ro/.ssh/authorized_keys"
done
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove >/dev/null </dev/null
check 'ACL ledger missing' test -f "$WORK/opened"
check 'ACL kept' test ! -s "$WORK/opened"
check 'outer ACL untouched' has_line "$LOG/changes" "setfacl -n -x u:mankunku-ro $MOUNT"
check 'inner ACL untouched' has_line "$LOG/changes" "setfacl -n -x u:mankunku-ro $MOUNT/store"
check 'user kept' has_line "$LOG/changes" 'userdel --remove mankunku-ro'
check 'wrapper kept' absent "$ROOT/usr/local/bin/mankunku-prod-read"
check 'settings kept' absent "$ROOT/etc/mankunku-readonly.conf"
check 'role kept' bash -c "grep -qF 'DROP ROLE mankunku_readonly' '$LOG'/psql-stdin.*"
ok

start 'install remove: retry after account deletion finishes verified cleanup'
installer apply "$PUB" >/dev/null
status=0
USERDEL_INTERRUPT=after PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'did not reach interruption' same "$status" 42
check 'account still present' absent "$WORK/user-exists"
check 'ACL still present' test ! -s "$WORK/opened"
check 'role still present at interruption' bash -c "grep -qF 'DROP ROLE mankunku_readonly' '$LOG'/psql-stdin.*"
check 'missing checkpoint' has_line "$conf" 'ACL_CLEANUP_VERIFIED=1'
rm -f "$LOG"/psql-stdin.*
status=0
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'retry failed' same "$status" 0
check 'role cleanup not retried' bash -c "grep -qF 'DROP ROLE mankunku_readonly' '$LOG'/psql-stdin.*"
check 'account deletion repeated' same "$(grep -c '^userdel ' "$LOG/changes")" 1
check 'wrapper kept' absent "$ROOT/usr/local/bin/mankunku-prod-read"
check 'settings kept' absent "$conf"
ok

start 'install remove: a fresh apply invalidates any old checkpoint before granting access'
installer apply "$PUB" >/dev/null
status=0
USERDEL_INTERRUPT=before PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'did not reach interruption' same "$status" 42
check 'missing checkpoint' has_line "$conf" 'ACL_CLEANUP_VERIFIED=1'
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" apply </dev/null >/dev/null
check 'stale checkpoint' no_line "$conf" 'ACL_CLEANUP_VERIFIED=1'
check 'no new grants' test -s "$WORK/opened"
rm -f "$WORK/user-exists"
status=0
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'unexpected account loss treated as cleanup' test "$status" -ne 0
check 'lost cleanup record' test -s "$conf"
ok

start 'install remove: an orphaned home blocks success and keeps the cleanup record'
installer apply "$PUB" >/dev/null
status=0
USERDEL_INTERRUPT=orphan PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'did not reach interruption' same "$status" 42
check 'expected a leftover password file' test -f "$ROOT/var/lib/mankunku-ro/.pgpass"
status=0
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
check 'reported successful removal' test "$status" -ne 0
check 'lost checkpoint' has_line "$conf" 'ACL_CLEANUP_VERIFIED=1'
mv "$ROOT/var/lib/mankunku-ro" "$WORK/orphan"
PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null
check 'cleanup could not finish' absent "$conf"
ok

for phase in before after; do
	start "install remove: first install interrupted $phase user creation"
	status=0
	USERADD_INTERRUPT=$phase installer apply "$PUB" >/dev/null 2>&1 || status=$?
	check 'did not reach interruption' same "$status" 43
	check 'missing installation record' test -s "$conf"
	check 'storage granted before settings' absent "$WORK/opened"
	if [[ $phase == after ]]; then
		mv "$WORK/comment" "$WORK/original-comment"
		echo unrelated >"$WORK/comment"
		status=0
		PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
		check 'unrelated account accepted' test "$status" -ne 0
		check 'unrelated account deleted' test -e "$WORK/user-exists"
		mv "$WORK/original-comment" "$WORK/comment"
	fi
	status=0
	PATH="$BIN:$PATH" MRO_ROOT="$ROOT" bash "$WORK/stage/install.sh" remove </dev/null >/dev/null 2>&1 || status=$?
	check 'rollback failed' same "$status" 0
	check 'account kept' absent "$WORK/user-exists"
	check 'settings kept' absent "$conf"
	check 'role kept' bash -c "grep -qF 'DROP ROLE mankunku_readonly' '$LOG'/psql-stdin.*"
	ok
done

# ==== setup.sh key ===============================================================
# With the real ssh, because the question is what ssh itself resolves.

rm -f "$BIN/ssh"
if command -v ssh >/dev/null 2>&1 && command -v ssh-keygen >/dev/null 2>&1; then
	real_ssh=$(command -v ssh)
	# Real config resolution. All connections stop in this stub, including
	# when the alias guard itself is broken.
	stub ssh <<EOF
for arg in "\$@"; do
	if [ "\$arg" = -G ]; then exec "$real_ssh" "\$@"; fi
done
echo "\$*" >> "$LOG/connect"
case "\$*" in
	*'mankunku-ro query'*) echo mankunku_readonly ;;
	*) tar -xOf - ./client.pub > "$LOG/sent" ;;
esac
EOF
	setup() { PATH="$BIN:$PATH" MANKUNKU_SSH_CONFIG="$WORK/ssh/config" bash "$HERE/setup.sh" "$@"; }
	mkdir -p "$WORK/ssh"

	start 'setup key: makes the key and an alias that logs in as the read-only user'
	cat >"$WORK/ssh/config" <<'EOF'
Host mankunku
  HostName server.invalid
  Port 2222
  User root
EOF
	setup key "$WORK/ssh/ro_key" >/dev/null
	check 'no private key' test -f "$WORK/ssh/ro_key"
	check 'not an ed25519 key' grep -q '^ssh-ed25519 ' "$WORK/ssh/ro_key.pub"
	resolved=$(ssh -F "$WORK/ssh/config" -T -G mankunku-ro | grep -E '^(user|hostname|port|batchmode|identitiesonly) ' | sort | tr '\n' ' ')
	check 'alias' same "$resolved" 'batchmode yes hostname server.invalid identitiesonly yes port 2222 user mankunku-ro '
	check 'the admin alias changed' same "$(ssh -F "$WORK/ssh/config" -T -G mankunku | awk '$1 == "user" { print $2 }')" root
	ok

	start 'setup key: running it again changes nothing'
	before=$(cat "$WORK/ssh/config")
	setup key "$WORK/ssh/ro_key" >/dev/null
	check 'the file changed' same "$(cat "$WORK/ssh/config")" "$before"
	ok

	start 'setup key: requesting a different identity cannot silently reuse the old one'
	status=0
	setup key "$WORK/ssh/different" >/dev/null 2>&1 || status=$?
	check 'rotation falsely succeeded' test "$status" -ne 0
	check 'created an unused replacement' absent "$WORK/ssh/different"
	ok

	start 'setup apply: a relative key with a space survives a directory change'
	head -4 "$WORK/ssh/config" > "$WORK/ssh/base"
	cp "$WORK/ssh/base" "$WORK/ssh/config"
	(cd "$WORK" && setup key "ssh/new key") >/dev/null
	status=0
	setup apply >/dev/null 2>&1 || status=$?
	check 'rotation failed' same "$status" 0
	check 'wrong public key sent' cmp -s "$WORK/ssh/new key.pub" "$LOG/sent"
	check 'config not used' grep -qF -- "-F $WORK/ssh/config" "$LOG/connect"
	check 'archive owner retained' grep -qF 'tar --no-same-owner -xf' "$LOG/connect"
	check 'no confirmation with the replacement' grep -q 'mankunku-ro query' "$LOG/connect"
	ok

	start 'setup apply: refuses a stale public key after rotation'
	cp "$WORK/ssh/new key.pub" "$WORK/ssh/new.pub"
	cp "$WORK/ssh/ro_key.pub" "$WORK/ssh/new key.pub"
	status=0
	out=$(setup apply 2>&1) || status=$?
	check 'it installed the old key' test "$status" -ne 0
	check 'unexpected failure' contains "$out" 'public key does not match'
	check 'it contacted the server' absent "$LOG/connect"
	mv "$WORK/ssh/new.pub" "$WORK/ssh/new key.pub"
	ok

	start 'setup apply: refuses a reader targeting a different host'
	sed 's/  HostName server.invalid$/  HostName other.invalid/' "$WORK/ssh/config" >"$WORK/ssh/other"
	head -4 "$WORK/ssh/config" >"$WORK/ssh/base"
	tail -n +5 "$WORK/ssh/other" >>"$WORK/ssh/base"
	mv "$WORK/ssh/config" "$WORK/ssh/ok"
	mv "$WORK/ssh/base" "$WORK/ssh/config"
	status=0
	setup apply >/dev/null 2>&1 || status=$?
	check 'it accepted an unrelated reader' test "$status" -ne 0
	check 'it contacted the server' absent "$LOG/connect"
	mv "$WORK/ssh/ok" "$WORK/ssh/config"
	ok

	start 'setup apply: inherited identities are ambiguous'
	echo "Host *
  IdentityFile $WORK/ssh/ro_key" >> "$WORK/ssh/config"
	status=0
	setup apply >/dev/null 2>&1 || status=$?
	check 'it used the first identity' test "$status" -ne 0
	check 'it contacted the server' absent "$LOG/connect"
	ok

	start 'setup key: an earlier block that sets the user leaves the file as it was'
	cat >"$WORK/ssh/config" <<'EOF'
Host *
  User root
Host mankunku
  HostName server.invalid
EOF
	before=$(cat "$WORK/ssh/config")
	status=0
	setup key "$WORK/ssh/ro_key" >/dev/null 2>&1 || status=$?
	check 'it reported success' test "$status" -ne 0
	check 'the file changed' same "$(cat "$WORK/ssh/config")" "$before"
	ok

	start 'setup apply: refuses before the alias exists'
	status=0
	out=$(setup apply 2>&1) || status=$?
	check 'unexpected failure' contains "$out" 'ssh alias mankunku-ro is not set up'
	check 'it contacted the server' absent "$LOG/connect"
	check 'it ran' test "$status" -ne 0
	ok
else
	echo 'skip  setup key (no ssh on this machine)'
fi

if ((failures > 0)); then
	printf '\n%d failed\n' "$failures"
	exit 1
fi
printf '\nall passed\n'
