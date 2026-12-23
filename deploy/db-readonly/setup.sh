#!/usr/bin/env bash
# deploy/db-readonly/setup.sh: run on the developer's machine, once.
#
#   setup.sh key <private key file>   make the dedicated key and the ssh alias for it
#   setup.sh plan                     report what the server holds and what apply would do
#   setup.sh apply                    install the read-only access on the server
#   setup.sh remove                   take it away again
#
# plan, apply and remove copy this directory to the server over the ADMIN
# login and run install.sh there as root. They are the only steps that use
# that login; everything afterwards goes through the read-only one.
#
#   MANKUNKU_ADMIN_SSH   the ssh alias of the root login (default: mankunku)
#   MANKUNKU_RO_SSH      the ssh alias to create and use (default: mankunku-ro)
#
# Host names, addresses and key files stay in ~/.ssh/config. None is written
# here, and the alias for the read-only login is derived from the admin one.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
admin=${MANKUNKU_ADMIN_SSH:-mankunku}
alias_name=${MANKUNKU_RO_SSH:-mankunku-ro}
readonly remote_user=mankunku-ro
ssh_config=${MANKUNKU_SSH_CONFIG:-$HOME/.ssh/config} # the tests point this elsewhere

die() {
	printf 'setup.sh: %s\n' "$*" >&2
	exit 1
}

for name in "$alias_name" "$admin"; do
	[[ $name =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die 'expected an SSH alias'
done
file=()
[[ -z ${MANKUNKU_SSH_CONFIG-} ]] || file=(-F "$ssh_config")

# Drain ssh -G even after a match (pipefail), and preserve embedded spaces.
resolved() {
	ssh ${file[@]+"${file[@]}"} -T -G "$1" </dev/null |
		awk -v key="$2" '$1 == key { print substr($0, length(key) + 2) }'
}

# IdentityFile accumulates across matching Host blocks. Never choose one
# implicitly, including when an earlier wildcard supplies a general key.
identity() {
	local path
	path=$(resolved "$alias_name" identityfile) || return 1
	[[ $path == /* && $path != *$'\n'* ]] || die "$alias_name needs exactly one absolute IdentityFile"
	printf '%s' "$path"
}

make_key() {
	local key=${1:-}
	[[ -n $key ]] || die 'usage: setup.sh key <private key file>'
	[[ $key == /* ]] || key=$PWD/$key
	[[ $key != *[[:cntrl:]]* && $key != *'"'* && $key != *'\'* && $key != *%* && $key != *'$'* ]] ||
		die 'use a literal path without SSH expansion or escape characters'
	local existing
	existing=$(resolved "$alias_name" user)
	if [[ $existing == "$remote_user" ]]; then
		[[ $(identity) == "$key" ]] || die "alias already exists with a different identity; see README for rotation"
	fi
	if [[ ! -e $key ]]; then
		# No passphrase: a session must be able to use it unattended, and all
		# it opens is the read-only wrapper.
		ssh-keygen -q -t ed25519 -N '' -C mankunku-readonly -f "$key"
	fi
	[[ -f $key.pub ]] || die "$key.pub is missing"

	if [[ $existing == "$remote_user" ]]; then
		echo "ssh alias $alias_name is already set up"
		return
	fi
	local host port backup
	host=$(resolved "$admin" hostname)
	port=$(resolved "$admin" port)
	[[ -n $host && $host != "$admin" ]] || die "ssh alias $admin does not resolve to a host: set MANKUNKU_ADMIN_SSH"

	mkdir -p "$(dirname "$ssh_config")"
	touch "$ssh_config"
	backup=$ssh_config.before-$alias_name
	cp -p "$ssh_config" "$backup"
	cat >>"$ssh_config" <<EOF

# Mankunku: read-only production access (deploy/db-readonly in the repository).
# This login can run one program, which reads the database and nothing else.
Host $alias_name
  HostName $host
  Port ${port:-22}
  User $remote_user
  IdentityFile "$key"
  IdentitiesOnly yes
  BatchMode yes
  RequestTTY no
  ClearAllForwardings yes
EOF
	# An earlier "Host *" block wins over an appended one. If it sets the
	# user, this alias would log in as someone else, so undo and say so.
	if [[ $(resolved "$alias_name" user) != "$remote_user" || $(identity) != "$key" ]]; then
		mv "$backup" "$ssh_config"
		die "an earlier block in $ssh_config changes the user or identity for $alias_name; the file is unchanged"
	fi
	echo "ssh alias $alias_name added to $ssh_config (the previous file is $backup)"
}

# The directory install.sh needs, with the alias's public key beside it.
run_on_server() {
	local mode=$1 key
	# Not local: the EXIT trap runs after this function has returned.
	stage=
	stage=$(mktemp -d)
	trap 'rm -rf -- "$stage"' EXIT
	cp "$here/install.sh" "$here/role.sql" "$here/mankunku-prod-read" "$stage/"
	if [[ $mode == apply ]]; then
		[[ $(resolved "$alias_name" user) == "$remote_user" ]] ||
			die "ssh alias $alias_name is not set up: run setup.sh key <private key file> first"
		local field target
		for field in hostname port; do
			target=$(resolved "$admin" "$field")
			[[ -n $target && $(resolved "$alias_name" "$field") == "$target" ]] ||
				die "$alias_name and $admin must use the same $field"
		done
		key=$(identity)
		[[ -f $key.pub ]] || die "no public key beside the identity file of $alias_name"
		# Derive the public key from the selected private file. A stale
		# .pub left after rotation must not re-authorize the previous key.
		local public
		public=$(ssh-keygen -y -P '' -f "$key" </dev/null)
		[[ $(awk '{ print $1, $2 }' "$key.pub") == "$(awk '{ print $1, $2 }' <<<"$public")" ]] ||
			die "the public key does not match the selected private key"
		printf '%s\n' "$public" >"$stage/client.pub"
	fi
	# The remote command is fixed text. The ustar format cannot carry the
	# extended attributes macOS would otherwise add to the archive.
	COPYFILE_DISABLE=1 tar --format ustar -C "$stage" -cf - . |
		ssh ${file[@]+"${file[@]}"} -o BatchMode=yes -o ConnectTimeout=15 -T "$admin" \
			"set -eu; d=\$(mktemp -d); trap 'rm -rf \"\$d\"' EXIT; tar --no-same-owner -xf - -C \"\$d\"; bash \"\$d/install.sh\" $mode"
	if [[ $mode == apply ]]; then
		# No cached session or agent can satisfy this check on behalf of
		# the selected file. The installer replaces the entire key list.
		local reader
		reader=$(ssh ${file[@]+"${file[@]}"} -o BatchMode=yes -o ConnectTimeout=15 \
			-o ControlPath=none -o IdentityAgent=none -o IdentitiesOnly=yes -T "$alias_name" \
			query --tuples 'select current_user' </dev/null) ||
			die 'server applied the change but SSH verification failed'
		[[ $reader == mankunku_readonly ]] || die 'unexpected database identity after apply'
		echo 'verified the read-only login with the configured key'
	fi
}

case ${1:-} in
	key) make_key "${2:-}" ;;
	plan | apply | remove) run_on_server "$1" ;;
	*) die 'usage: setup.sh key <private key file> | plan | apply | remove' ;;
esac
