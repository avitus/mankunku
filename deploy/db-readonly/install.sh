#!/usr/bin/env bash
# deploy/db-readonly/install.sh: runs ON the production server, as root.
# setup.sh copies this directory there and starts it.
#
#   install.sh plan     report what is there and what apply would do; changes nothing
#   install.sh apply    create or converge everything; needs client.pub beside this file
#   install.sh remove   take all of it away again
#
# What apply leaves behind:
#   - the Postgres role mankunku_readonly (role.sql), with a new random password
#   - the Unix user mankunku-ro, whose one authorized key can run only the wrapper
#   - /usr/local/bin/mankunku-prod-read (the wrapper) and /etc/mankunku-readonly.conf
#   - the password in the user's own ~/.pgpass, readable by that user and root
#   - search permission for that user on the storage directories it could not enter
#
# Each apply rotates the password. Only a replacement client.pub rotates
# the SSH key. Publish that key last, after validating the installed path.
#
# Nothing here names the server's containers: they are found by what they do
# (the one publishing the database port, the one running the storage service).
set -euo pipefail
umask 077

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mode=${1:-}
root=${MRO_ROOT:-} # the tests point this at a scratch directory

readonly ro_role=mankunku_readonly
readonly ro_user=mankunku-ro
readonly ro_home=/var/lib/$ro_user
readonly wrapper=/usr/local/bin/mankunku-prod-read
readonly conf=/etc/mankunku-readonly.conf
readonly db=${MRO_DATABASE:-mankunku}
readonly pg_port=${MRO_PG_PORT:-55432}

say() { printf '%s\n' "$*"; }
die() {
	printf 'install.sh: %s\n' "$*" >&2
	exit 1
}

case $mode in
	plan | apply | remove) ;;
	*) die 'usage: install.sh plan|apply|remove' ;;
esac
[[ $(id -u) == 0 ]] || die 'run as root'
if [[ $mode != plan ]]; then
	# Serialize changes across independent setup sessions.
	exec 9>"${root:-/run}/mankunku-readonly.lock"
	flock -n 9 || die 'another read-only setup operation is running'
fi

# --- What is on this server ---------------------------------------------------

only_line() { # the single non-empty line of stdin, or nothing
	awk 'NF { n++; line = $0 } END { if (n == 1) print line }'
}

pg_container=$(docker ps --filter "publish=$pg_port" --format '{{.Names}}' | only_line)
[[ -n $pg_container ]] || die "expected exactly one container publishing port $pg_port"
pg_superuser=$(docker exec "$pg_container" printenv POSTGRES_USER 2>/dev/null || true)
pg_superuser=${pg_superuser:-postgres}

admin_psql() {
	docker exec -i "$pg_container" psql -X -q -v ON_ERROR_STOP=1 -U "$pg_superuser" -d "$db" "$@"
}

storage_container=$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /storage-api/ { print $1 }' | only_line)
storage_mount=
storage_root=
if [[ -n $storage_container ]]; then
	storage_mount=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}' "$storage_container" | only_line)
fi
if [[ -n $storage_mount && -d $storage_mount ]]; then
	# <mount>/<store>/<tenant>/<bucket>/<object name>/<version>
	recordings_dir=$(find "$storage_mount" -mindepth 3 -maxdepth 3 -type d -name recordings | only_line)
	[[ -z $recordings_dir ]] || storage_root=$(dirname "$recordings_dir")
fi

# The directories from / down to the recordings, outermost first.
storage_path() {
	local dir=$storage_root/recordings
	local -a path=()
	while [[ $dir != / && -n $dir ]]; do
		path=("$dir" ${path[@]+"${path[@]}"})
		dir=$(dirname "$dir")
	done
	printf '%s\n' ${path[@]+"${path[@]}"}
}

# Those of them an account that is neither owner nor group cannot enter: the
# tenth character of the mode, as ls prints it, is the search bit for others.
closed_to_others() {
	local dir mode
	while IFS= read -r dir; do
		mode=$(ls -ld "$dir" | cut -c10)
		[[ $mode == x || $mode == t ]] || printf '%s\n' "$dir"
	done < <(storage_path)
}

# Functions that run with their owner's rights and that $1 may call. They are
# the one route to a write that the role's own privileges do not close: only
# the read-only transaction stands in front of them.
definer_functions() {
	admin_psql -At <<SQL
SELECT p.oid::regprocedure
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef
  AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
  AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
  AND has_schema_privilege('$1', n.oid, 'USAGE')
  AND has_function_privilege('$1', p.oid, 'EXECUTE')
ORDER BY 1;
SQL
}

# The wrapper uses psql's zero-argument \bind to enforce a single statement.
supports_bind() {
	local version
	version=$(psql --version) || return 1
	[[ $version =~ PostgreSQL\)[[:space:]]+([0-9]+) ]] && ((BASH_REMATCH[1] >= 16))
}

# --- plan -----------------------------------------------------------------------

plan() {
	say "database:  container $pg_container, superuser $pg_superuser, database $db, port $pg_port"
	admin_psql -At <<'SQL'
SET default_transaction_read_only = on;
SELECT 'server:    ' || current_setting('server_version') ||
       ', connected as ' || current_user ||
       CASE WHEN (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN ' (superuser)' ELSE ' (NOT a superuser: apply would fail)' END;
SELECT 'roles:     ' || string_agg(rolname ||
         CASE WHEN rolsuper THEN '[super]' ELSE '' END ||
         CASE WHEN rolbypassrls THEN '[bypassrls]' ELSE '' END ||
         CASE WHEN NOT rolcanlogin THEN '[nologin]' ELSE '' END, ' ' ORDER BY rolname)
FROM pg_roles WHERE rolname !~ '^pg_';
SELECT 'tables:    ' || count(*) || ' in public, ' ||
       count(*) FILTER (WHERE rowsecurity) || ' with row-level security, owned by ' ||
       coalesce(string_agg(DISTINCT tableowner, ', '), 'nobody')
FROM pg_tables WHERE schemaname = 'public';
SELECT 'recordings: ' || count(*) || ' objects in the bucket'
FROM storage.objects WHERE bucket_id = 'recordings';
SQL
	say "role:      $ro_role $(admin_psql -At -c "SELECT CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = '$ro_role') THEN 'exists; apply converges it and replaces its password' ELSE 'does not exist; apply creates it' END")"
	local fn
	fn=$(definer_functions public | paste -sd ' ' -)
	say "definer functions any role may call (a read-only transaction refuses their writes): ${fn:-none}"
	local result
	if result=$(admin_psql -v plan_only=1 -f - <"$here/role.sql" 2>&1); then
		say 'role checks passed and rolled back'
	else
		say "BLOCKER: $result"
	fi
	say "storage:   container ${storage_container:-NOT FOUND}, directory ${storage_root:-NOT FOUND}"
	if ! result=$(verify_storage 2>&1); then say "BLOCKER: $result"; fi
	if id "$ro_user" >/dev/null 2>&1; then
		say "user:      $ro_user exists"
	else
		say "user:      $ro_user does not exist; apply creates it (system account, no password, home $ro_home)"
	fi
	if [[ -n $storage_root ]]; then
		say "           storage directories closed to other accounts, which apply opens to $ro_user alone (search only, by ACL): $(closed_to_others | tr '\n' ' ')"
	fi
	say "wrapper:   $wrapper $([[ -e $root$wrapper ]] && echo 'exists; apply replaces it' || echo 'does not exist; apply installs it')"
	say "settings:  $conf $([[ -e $root$conf ]] && echo 'exists; apply rewrites it' || echo 'does not exist; apply writes it')"
	say "sshd:      $(sshd -T 2>/dev/null | grep -iE '^(allowusers|allowgroups|denyusers|denygroups|pubkeyauthentication|authorizedkeysfile) ' | tr '\n' ';')"
	local tool
	for tool in psql node stat setfacl getfacl flock runuser useradd getent; do
		command -v "$tool" >/dev/null 2>&1 || say "BLOCKER: $tool is not installed"
	done
	supports_bind || say 'BLOCKER: the wrapper requires psql 16 or newer'
	say 'plan only: nothing was changed'
}

# --- apply ----------------------------------------------------------------------

# A SCRAM-SHA-256 verifier for the password in MRO_PASSWORD, so the database
# is sent a hash and the password itself appears in no server log.
scram_verifier() {
	node - <<'JS'
const crypto = require('node:crypto');
const salt = crypto.randomBytes(16);
const rounds = 4096;
const salted = crypto.pbkdf2Sync(process.env.MRO_PASSWORD, salt, rounds, 32, 'sha256');
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest();
const stored = crypto.createHash('sha256').update(hmac(salted, 'Client Key')).digest();
const server = hmac(salted, 'Server Key');
const b64 = (raw) => raw.toString('base64');
console.log(`SCRAM-SHA-256$${rounds}:${b64(salt)}$${b64(stored)}:${b64(server)}`);
JS
}

# One line, one ed25519 key, nothing that could start a second entry or carry
# an option: this text goes into authorized_keys.
read_public_key() {
	local file=$here/client.pub key
	[[ -f $file ]] || die 'client.pub is missing: run setup.sh, which sends it'
	key=$(cat "$file")
	[[ $key =~ ^ssh-ed25519\ AAAAC3NzaC1lZDI1NTE5[A-Za-z0-9+/]{40,}=*(\ [A-Za-z0-9@._+-]{1,64})?$ ]] ||
		die 'client.pub is not a single ed25519 public key'
	printf '%s' "$key"
}

# ACLs belong to inodes and numeric UIDs. A replacement volume or a new
# account with the same name must not stand in for the original grants.
storage_identity() {
	local uid dirs dir
	uid=$(id -u "$ro_user") || return 1
	dirs=$(storage_path | while IFS= read -r dir; do
		stat -Lc '%d:%i' -- "$dir" || exit 1
	done | paste -sd, -) || return 1
	[[ $uid =~ ^[0-9]+$ && -n $dirs ]] || return 1
	printf '%s/%s\n' "$uid" "$dirs"
}

# The first installation has no UID yet. Bind its temporary record to the
# account created by this run, even if useradd never returns to the script.
verify_new_account() {
	local record
	record=$(getent passwd "$ro_user") || die 'cannot identify the new account'
	[[ $record == "$ro_user:"*":$1:$ro_home:/bin/sh" ]] || die 'account does not match the interrupted installation'
}

verify_storage() {
	local previous saved current=${1:-}
	[[ -n $storage_root ]] || die 'the storage directory was not found'
	if [[ -f $root$conf ]]; then
		if grep -q '^INSTALLING_ACCOUNT=' "$root$conf"; then
			die 'interrupted first installation: run setup.sh remove before retrying'
		fi
		previous=$(sed -n 's/^STORAGE_ROOT=//p' "$root$conf")
		[[ $previous == "$storage_root" ]] || die 'restore the original storage mount before changing access'
		saved=$(sed -n 's/^STORAGE_IDENTITY=//p' "$root$conf")
		if [[ -z $current ]]; then
			current=$(storage_identity) || die 'could not identify the storage directories or read-only account'
		fi
		[[ -n $saved ]] || die "legacy settings: verify original UID and storage before recording STORAGE_IDENTITY=$current"
		[[ $saved == "$current" ]] || die 'restore the original storage directories and UID before changing access'
	elif id "$ro_user" >/dev/null 2>&1 || [[ -e $root$ro_home || -L $root$ro_home ]]; then
		die 'account or home already exists without settings: verify ownership before installing'
	fi
}

# The mask limits the owning group and every named entry. Recomputing it
# from their union could restore permissions the administrator took away.
grant_search() {
	local dir=$1 acl mask
	acl=$(getfacl -cpEn -- "$dir")
	mask=$(awk -F: '$1=="group" && $2=="" {g=$3} $1=="mask" {m=$3} END {print m ? m : g}' <<<"$acl")
	[[ $mask =~ ^[r-][w-][x-]$ ]] || die "cannot determine ACL mask on $dir"
	if [[ $mask != *x ]] && grep -Eq '^(group:[^:]*|user:[^:]+):..x$' <<<"$acl"; then
		die "granting search would unmask another ACL entry on $dir"
	fi
	setfacl -n -m "u:$ro_user:--x,m::${mask%?}x" "$dir"
}

apply() {
	local public_key password verifier dir identity installing=
	public_key=$(read_public_key)
	verify_storage
	supports_bind || die 'the wrapper requires psql 16 or newer'
	# A failed reapply must not leave the old key on the new credentials.
	if [[ -f $root$conf ]]; then rm -f -- "$root$ro_home/.ssh/authorized_keys"; fi

	say "role: $ro_role in $db"
	admin_psql -f - <"$here/role.sql"
	password=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
	[[ ${#password} == 64 ]] || die 'could not generate a password'
	verifier=$(MRO_PASSWORD=$password scram_verifier)
	[[ $verifier =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$ ]] ||
		die 'could not derive the password verifier'
	admin_psql -c "ALTER ROLE $ro_role PASSWORD '$verifier'"

	say "user: $ro_user"
	if [[ ! -f $root$conf ]]; then
		installing="mankunku-$(cat /proc/sys/kernel/random/uuid)"
		install -d -m 0755 "$root$(dirname "$conf")"
		printf 'INSTALLING_ACCOUNT=%s\n' "$installing" >"$root$conf.new"
		mv "$root$conf.new" "$root$conf"
		useradd --system --user-group --home-dir "$ro_home" --no-create-home --comment "$installing" --shell /bin/sh "$ro_user"
		verify_new_account "$installing"
		# No password can ever match, and the account is not "locked", which
		# some sshd configurations refuse even for a key.
		usermod --password '*' "$ro_user"
	fi
	install -d -m 0750 -o "$ro_user" -g "$ro_user" "$root$ro_home"
	install -d -m 0700 -o "$ro_user" -g "$ro_user" "$root$ro_home/.ssh"

	say "wrapper: $wrapper"
	install -d -m 0755 "$root$(dirname "$wrapper")"
	install -m 0755 -o root -g root "$here/mankunku-prod-read" "$root$wrapper"

	printf '127.0.0.1:%s:%s:%s:%s\n' "$pg_port" "$db" "$ro_role" "$password" >"$root$ro_home/.pgpass.new"
	chown "$ro_user:$ro_user" "$root$ro_home/.pgpass.new"
	chmod 0600 "$root$ro_home/.pgpass.new"
	mv "$root$ro_home/.pgpass.new" "$root$ro_home/.pgpass"

	# Preserve the original identity on reapply. Write the cleanup record
	# before granting access, even if a later check fails.
	identity=$(storage_identity) || die 'could not identify the storage directories or read-only account'
	if [[ -n $installing ]]; then
		verify_new_account "$installing"
	else
		verify_storage "$identity"
	fi
	cat >"$root$conf.new" <<EOF
PG_HOST=127.0.0.1
PG_PORT=$pg_port
PG_DATABASE=$db
PG_PASSFILE=$ro_home/.pgpass
STORAGE_ROOT=$storage_root
STORAGE_IDENTITY=$identity
EOF
	chmod 0644 "$root$conf.new"
	mv "$root$conf.new" "$root$conf"

	# Outermost first, asking again at each step: opening one directory is
	# what makes the next one reachable at all.
	while IFS= read -r dir; do
		if ! runuser -u "$ro_user" -- test -x "$dir" </dev/null 2>/dev/null; then
			say "storage: search permission for $ro_user on $dir"
			verify_storage
			grant_search "$dir"
		fi
	done < <(storage_path)
	runuser -u "$ro_user" -- test -x "$storage_root/recordings" || die 'cannot search the recordings directory'

	check
	verify_storage
	# The key can start the wrapper and nothing else: no shell, no forwarding,
	# no terminal, whatever the client asks for.
	printf 'restrict,command="%s" %s\n' "$wrapper" "$public_key" >"$root$ro_home/.ssh/authorized_keys.new"
	chown "$ro_user:$ro_user" "$root$ro_home/.ssh/authorized_keys.new"
	chmod 0600 "$root$ro_home/.ssh/authorized_keys.new"
	mv "$root$ro_home/.ssh/authorized_keys.new" "$root$ro_home/.ssh/authorized_keys"
	say 'applied'
}

# A recording can be replaced or deleted between lookup and read. Compare
# the same object ID, name, size and version on both sides of the transfer.
# Prefer older recordings so ongoing uploads do not move the probe.
check_recording() {
	local snapshot current id name size version bytes attempt
	local fields="select id || ' ' || name || ' ' || coalesce(metadata->>'size', '-') || ' ' || coalesce(version, '')
		from storage.objects where bucket_id = 'recordings'"
	for attempt in 1 2 3; do
		snapshot=$("$@" query --tuples "$fields and name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.]webm$' order by created_at, id limit 1")
		if [[ -z $snapshot ]]; then
			say 'check: no matching recording is stored, so none was read'
			return
		fi
		read -r id name size version <<<"$snapshot"
		[[ $id =~ ^[a-f0-9-]{36}$ ]] || die 'unexpected recording ID'
		bytes=$("$@" recording "$name" | wc -c | tr -d ' ') || bytes=unreadable
		current=$("$@" query --tuples "$fields and id = '$id'")
		if [[ $current != "$snapshot" ]]; then
			say "check: recording changed during attempt $attempt"
			continue
		fi
		[[ $size =~ ^[0-9]+$ && $bytes == "$size" ]] || die "check failed: recording returned $bytes bytes, expected $size"
		say "check: recording reads back whole ($bytes bytes)"
		return
	done
	# Object churn is not evidence of a permissions failure. As with an
	# empty bucket, report exactly which part couldn't be verified.
	say 'check: no stable recording after three attempts, recording bytes unverified'
}

# The installed path, end to end, as the user sshd will run it as.
check() {
	local as_user=(runuser -u "$ro_user" -- env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$ro_home" "$wrapper")
	local out fn
	out=$("${as_user[@]}" query --tuples "select current_user || ' read_only=' || current_setting('transaction_read_only')")
	[[ $out == "$ro_role read_only=on" ]] || die "check failed: the wrapper connected as '$out'"
	say "check: connects as $out"

	if out=$("${as_user[@]}" query "create table public.mankunku_readonly_probe ()" 2>&1); then
		die 'check failed: the wrapper created a table'
	fi
	[[ $out == *'read-only transaction'* ]] || die "check failed: unexpected refusal: $out"
	say "check: a write through the wrapper is refused (${out##*ERROR:  })"

	# Check grants independently in an administrative test session. The
	# statement could change no row even if the grants were wrong.
	if out=$(admin_psql -c "SET SESSION AUTHORIZATION $ro_role" -c 'SET default_transaction_read_only = off' \
		-c 'UPDATE public.session_results SET id = id WHERE false' 2>&1); then
		die 'check failed: the role holds UPDATE on session_results'
	fi
	[[ $out == *'permission denied'* ]] || die "check failed: unexpected refusal: $out"
	say 'check: with read-only transactions switched off, the role itself is refused (permission denied)'

	check_recording "${as_user[@]}"

	fn=$(definer_functions "$ro_role" | paste -sd ' ' -)
	say "check: definer functions the role may call: ${fn:-none}"
	[[ -z $fn ]] || die 'review callable security definer functions before enabling access'
}

# --- remove ---------------------------------------------------------------------

remove() {
	local dir acl remove_account=false installing=
	if [[ -f $root$conf ]]; then
		installing=$(sed -n 's/^INSTALLING_ACCOUNT=//p' "$root$conf")
	fi
	if [[ -n $installing ]]; then
		# No key or ACL can have been published under this record.
		[[ $installing =~ ^mankunku-[a-f0-9-]{36}$ && $(cat "$root$conf") == "INSTALLING_ACCOUNT=$installing" ]] ||
			die 'invalid installation record'
		if id "$ro_user" >/dev/null 2>&1; then
			verify_new_account "$installing"
			remove_account=true
		fi
	elif id "$ro_user" >/dev/null 2>&1; then
		# Keep both the UID and the recorded path until every grant is
		# gone. If a step fails, remove can be retried safely.
		[[ -f $root$conf ]] || die 'restore the original settings before removing the account'
		rm -f -- "$root$ro_home/.ssh/authorized_keys"
		verify_storage
		dir=$storage_root/recordings
		while [[ $dir != / && -n $dir ]]; do
			acl=$(getfacl -cp -- "$dir")
			if grep -q "^user:$ro_user:" <<<"$acl"; then
				setfacl -n -x "u:$ro_user" "$dir"
				acl=$(getfacl -cp -- "$dir")
				if grep -q "^user:$ro_user:" <<<"$acl"; then
					die "search permission remains on $dir"
				fi
			fi
			dir=$(dirname "$dir")
		done
		verify_storage
		remove_account=true
	elif [[ -f $root$conf ]] && ! grep -qxF 'ACL_CLEANUP_VERIFIED=1' "$root$conf"; then
		die 'account missing before verified ACL cleanup: restore the original account and UID'
	fi
	# Retire the login before releasing the UID. The database step is
	# idempotent, including a retry after userdel but before settings removal.
	admin_psql <<SQL
DO \$\$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = '$ro_role') THEN
    DROP OWNED BY $ro_role;
    DROP ROLE $ro_role;
  END IF;
END
\$\$;
SQL
	rm -f -- "$root$wrapper"
	if [[ $remove_account == true ]]; then
		if [[ -n $installing ]]; then
			verify_new_account "$installing"
		else
			verify_storage
			# Apply replaces the whole file before granting any new ACLs.
			if ! grep -qxF 'ACL_CLEANUP_VERIFIED=1' "$root$conf"; then
				printf '\nACL_CLEANUP_VERIFIED=1\n' >>"$root$conf"
			fi
		fi
		userdel --remove "$ro_user"
	fi
	[[ ! -e $root$ro_home && ! -L $root$ro_home ]] ||
		die "account home remains at $ro_home: inspect and clear it before retrying removal"
	rm -f -- "$root$conf" "$root$conf.new"
	say 'removed'
}

"$mode"
