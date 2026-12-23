#!/usr/bin/env bash
# scripts/prod-db.sh: read the production database, and nothing else.
#
#   scripts/prod-db.sh query [--csv|--table|--tuples] "<SQL>"    (a lone - reads the SQL from stdin)
#   scripts/prod-db.sh recording <userId>/<sessionId>.webm [output file]
#
#   npm run -s db:prod:query -- "select count(*) from session_results"
#   npm run -s db:prod:recording -- <userId>/<sessionId>.webm
#
# It talks to one ssh alias, mankunku-ro (MANKUNKU_RO_SSH to name another),
# whose key can start a single program on the server: a wrapper that connects
# as a role holding SELECT only, in read-only transactions. See
# deploy/db-readonly/README.md for how that is set up.
#
# Two rules here keep a mistake from reaching anything else:
#   - The remote command is fixed text. SQL travels on stdin, so no shell on
#     either side ever reads it.
#   - An alias that resolves to root is refused: this script never uses a
#     login that could do more than read.
set -euo pipefail

host=${MANKUNKU_RO_SSH:-mankunku-ro}
readonly recording_pattern='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+\.webm$'

die() {
	printf 'prod-db: %s\n' "$*" >&2
	exit "${2:-64}"
}

usage() {
	sed -n '2,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

remote() {
	local user
	[[ $host =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die 'MANKUNKU_RO_SSH must be an ssh alias'
	user=$(ssh -T -G "$host" </dev/null | awk '$1 == "user" && !seen++ { print $2 }')
	[[ $user == mankunku-ro ]] || die "ssh alias $host must log in as mankunku-ro" 78
	ssh -o BatchMode=yes -o ConnectTimeout=15 -T "$host" "$@"
}

query() {
	local format=--csv sql
	case ${1:-} in
		--csv | --table | --tuples)
			format=$1
			shift
			;;
		--*$'\n'*) ;; # A report can begin with a SQL comment.
		-?*) die "unknown option $1" ;;
	esac
	# Stdin only when asked for: with nothing given this must fail at once,
	# not wait on a stdin that nothing will ever close.
	(($# > 0)) || die 'give the SQL as an argument, or - to read it from stdin'
	if [[ $* == - ]]; then
		# Let the wrapper enforce the byte limit on the original stream.
		remote query "$format" -
		return
	fi
	sql=$*
	[[ $sql =~ [^[:space:]] ]] || die 'no SQL given'
	printf '%s' "$sql" | remote query "$format" -
}

recording() (
	local name=${1:-} out=${2:-} partial dir
	umask 077
	name=${name#recordings/}
	[[ $name =~ $recording_pattern ]] || die 'expected <userId>/<sessionId>.webm'
	if [[ -z $out ]]; then
		# Recordings are someone's playing: the default is a directory git ignores.
		out=test-results/prod-recordings/$name
		for dir in test-results test-results/prod-recordings "${out%/*}"; do
			[[ ! -L $dir ]] || die "refusing linked directory $dir"
			mkdir -p "$dir"
			[[ -O $dir ]] || die "not the owner of $dir"
			if [[ $dir != test-results ]]; then chmod 700 "$dir"; fi
		done
	fi
	[[ ! -d $out ]] || die "expected a file, got directory $out"
	dir=$(dirname -- "$out")
	mkdir -p -- "$dir"
	partial=$(mktemp "$dir/.recording.XXXXXXXX")
	trap 'rm -f -- "$partial"' EXIT
	if ! remote recording "$name" </dev/null >"$partial"; then
		die "could not fetch $name" 1
	fi
	mv -- "$partial" "$out"
	trap - EXIT
	printf '%s\n' "$out"
)

case ${1:-} in
	query)
		shift
		query "$@"
		;;
	recording)
		shift
		recording "$@"
		;;
	help | --help | -h) usage ;;
	*)
		usage >&2
		exit 64
		;;
esac
