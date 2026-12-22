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

# One value from the configuration ssh would use for a host.
resolved() {
	local -a file=()
	[[ -z ${MANKUNKU_SSH_CONFIG-} ]] || file=(-F "$ssh_config")
	ssh ${file[@]+"${file[@]}"} -T -G "$1" </dev/null | awk -v key="$2" '$1 == key { print $2; exit }'
}

make_key() {
	local key=${1:-}
	[[ -n $key ]] || die 'usage: setup.sh key <private key file>'
	[[ $alias_name =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "the alias must start with a letter or digit and hold only letters, digits, dot, dash and underscore"
	if [[ ! -e $key ]]; then
		# No passphrase: a session must be able to use it unattended, and all
		# it opens is the read-only wrapper.
		ssh-keygen -q -t ed25519 -N '' -C mankunku-readonly -f "$key"
	fi
	[[ -f $key.pub ]] || die "$key.pub is missing"

	if [[ $(resolved "$alias_name" user) == "$remote_user" ]]; then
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
  IdentityFile $key
  IdentitiesOnly yes
  BatchMode yes
  RequestTTY no
  ClearAllForwardings yes
EOF
	# An earlier "Host *" block wins over an appended one. If it sets the
	# user, this alias would log in as someone else, so undo and say so.
	if [[ $(resolved "$alias_name" user) != "$remote_user" ]]; then
		mv "$backup" "$ssh_config"
		die "an earlier block in $ssh_config sets the user for $alias_name; the file is unchanged"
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
		key=$(resolved "$alias_name" identityfile)
		key=${key/#\~/$HOME}
		[[ -f $key.pub ]] || die "no public key beside the identity file of $alias_name"
		cp "$key.pub" "$stage/client.pub"
	fi
	# The remote command is fixed text. The ustar format cannot carry the
	# extended attributes macOS would otherwise add to the archive.
	COPYFILE_DISABLE=1 tar --format ustar -C "$stage" -cf - . |
		ssh -o BatchMode=yes -o ConnectTimeout=15 -T "$admin" \
			"set -eu; d=\$(mktemp -d); trap 'rm -rf \"\$d\"' EXIT; tar -xf - -C \"\$d\"; bash \"\$d/install.sh\" $mode"
}

case ${1:-} in
	key) make_key "${2:-}" ;;
	plan | apply | remove) run_on_server "$1" ;;
	*) die 'usage: setup.sh key <private key file> | plan | apply | remove' ;;
esac
