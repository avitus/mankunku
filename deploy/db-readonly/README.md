# Read-only access to the production database

Diagnosing a mis-scored take needs its row in `session_results` and sometimes
its stored recording. This directory is how a developer, or a coding session
working for one, reads both from production, and why nothing reached this way
can change anything there.

## Using it

```sh
ssh mankunku-ro query "select id, to_timestamp(timestamp / 1000) as at, phrase_name, overall
  from session_results where source is null or source = 'ear-training'
  order by timestamp desc limit 5"

# Use a new private file for a direct SSH download.
(umask 077 && set -C && ssh mankunku-ro recording USER_ID/SESSION_ID.webm > take.webm)
```

The same through the repository, which is what the npm scripts run:

```sh
npm run -s db:prod:query -- "select count(*) from session_results"
npm run -s db:prod:query -- --table "select ..."        # aligned columns; --tuples for bare values; CSV is the default
npm run -s db:prod:query -- - < report.sql               # a lone - reads the SQL from stdin
npm run -s db:prod:recording -- USER_ID/SESSION_ID.webm
```

`mankunku-ro` is an ssh alias on the developer's machine (see Setup). The two
forms do the same thing; the first needs no checkout. A recording's path is
`<userId>/<sessionId>.webm` in the `recordings` bucket, and `sessionId` is
`session_results.id`. Replace `USER_ID` and `SESSION_ID` with those values.
The npm client keeps the same path under the git-ignored
`test-results/prod-recordings/`. It uses owner-only directories and a
private temporary file per download, then renames it on success. A second
download of the same take replaces the local copy. Keep the checkout
private and remove local copies when finished. Direct SSH redirection can
leave a partial file if the transfer fails.

Limits: one SQL statement of at most 100 kB, 60 seconds a statement, four
connections at a time. Query results land in the terminal or transcript of
whoever asked, so ask for the columns you need.

## What it can read

- Every table and view in `public`, with row-level security bypassed for
  reading. Default grants cover future tables created by existing public
  table owners and by `mankunku_migrator` if present. Rerun setup when a new
  creator takes over.
- `storage.objects` and `storage.buckets` (names, sizes, dates), and the
  files of the `recordings` bucket through `recording`.
- From `auth.users` only `id`, `email`, `created_at` and `last_sign_in_at`:
  enough to say whose rows are whose. No password hash, token or session.
- `supabase_migrations.schema_migrations`, to see which migrations are applied.

Nothing in `private`, and nothing else in `auth` or `storage`.

## Why it cannot write

Three things stand between a request and a change, and the first two are the
database's own:

1. **The role.** The wrapper connects as `mankunku_readonly`, which holds
   `SELECT` and no other privilege on any table, owns nothing and belongs to no
   role. `role.sql` creates it and then asks the database what the role may do,
   counting what every role gets through `PUBLIC`; if it could insert, update,
   delete, truncate, create or advance a sequence anywhere, the installation
   is rolled back.
2. **One read-only transaction per query.** The wrapper begins a read-only
   transaction and takes a snapshot before accepting the caller's statement.
   It uses psql's zero-parameter [`\bind`](https://www.postgresql.org/docs/16/app-psql.html)
   to make PostgreSQL enforce [one command](https://www.postgresql.org/docs/17/libpq-exec.html).
   A request cannot end the transaction and run a second command. Semicolons
   in values work as usual. The wrapper also reports common requests for
   read-write mode early.
3. **The login.** The dedicated key runs a single forced command as an
   unprivileged user, without shell, terminal or forwarding. The wrapper
   rejects psql commands and passes the SQL as data to `psql -c`.

The installer also rejects extra readable application columns outside the
allowed schemas and callable security definer routines outside the system
schemas. Trigger functions cannot be called directly. These checks apply at
installation time. Recheck grants and views after migrations or restores.

A direct database login would have a weaker guarantee. PostgreSQL lets a
login change its own password in a writable transaction. Keep the password
on the server and give readers only the restricted SSH path. Read-only
queries can still use resources and return sensitive data. Removing access
cannot recall local copies.

This is a trusted operator login on the primary. The wrapper rejects direct
advisory lock calls, even in comments and literals, to prevent accidental
contention with uploads and moderation. This text check cannot isolate
lock namespaces or prevent arbitrary SQL from causing contention. Do not
give the key to untrusted readers. Use a separate read replica if that
isolation is required.

The password of the role is generated on the server and stays there, in a file
only the wrapper's user and root can read. The database is sent its hash.

## Setup

The server owner runs setup separately from the app deployment. The server
needs psql 16 or newer, Node, flock and the ACL utilities. Verify the resolved
host, port, account and dedicated identity before enabling unattended reads.
Exclude this alias from wildcard IdentityFile entries so it has exactly one
identity. Use an absolute path for an existing alias. `setup.sh` reads host names and key files
from `~/.ssh/config`; none is written in this repository.

```sh
bash deploy/db-readonly/setup.sh key <new private key file>   # a dedicated key and the mankunku-ro alias
bash deploy/db-readonly/setup.sh plan                         # what the server holds, what apply would do; changes nothing
bash deploy/db-readonly/setup.sh apply                        # install
```

`plan` rehearses the role grants and checks inside a transaction that rolls
back. It reports the first database refusal as a blocker. Fix the cause and
repeat the plan before applying. The rehearsal can briefly take catalog
locks. It makes no persistent role or grant changes.

`plan` and `apply` use the existing root login (the `mankunku` alias, or
`MANKUNKU_ADMIN_SSH`) to copy this directory to the server and run
`install.sh` there. `apply` leaves:

- the PostgreSQL role `mankunku_readonly`;
- the system user `mankunku-ro`, whose `authorized_keys` holds the one key,
  restricted to `/usr/local/bin/mankunku-prod-read`;
- that wrapper, `/etc/mankunku-readonly.conf`, and the role's password in the
  user's `~/.pgpass`;
- search permission for that user on closed storage directories. The installer
  preserves existing effective permissions and refuses to open a directory
  if adding search would also grant it to another account.

On first installation, setup records a unique account tag in the settings
before creating the Unix account. It replaces that temporary record with
the UID and storage identity before granting storage access. If installation
stops before that replacement, run `setup.sh remove` to roll back. Removal
checks the tag and home of any account it finds. It refuses to adopt an
unrelated account or assume that missing settings mean no ACLs exist.

Once the inputs and storage path are validated, the installer withdraws the
existing key. It tests the database identity, write denials, storage traversal
and the oldest matching recording (when present) before publishing the single
replacement key. If the object changes during the read, the installer repeats
the check up to three attempts in total. A stable size mismatch or a read
error on an unchanged object stops installation. If all three reads race
with changes, the installer reports that recording bytes are unverified.
As with an empty bucket, rotation can finish once traversal, storage
metadata and database checks pass. Check a known recording through the
new login before relying on audio retrieval.
The client then checks a fresh SSH connection without using the agent.
If that final client check fails, the server change may already be active.
Check the alias and server state before retrying. A failed server check
after withdrawal leaves access disabled until a successful apply.

### Rotation and removal

Run `setup.sh plan` first. Keep the account, mounts and directories in place
throughout the operation. The server records the reader's numeric UID and
each directory's device and inode from the top of the storage path through
the recordings bucket. A replacement at the same path fails this check.

For legacy settings without `STORAGE_IDENTITY`, the plan shows a blocker
and the current candidate value. The server owner must verify the original
UID and tree against the installation and storage history before adding
that single line to `/etc/mankunku-readonly.conf` and repeating the plan.
If the original tree cannot be identified, keep the account reserved and
audit any retained volumes for that UID's ACLs before releasing it. Never
replace an existing identity just to clear a mismatch.

- **Database password only.** `setup.sh apply` changes the database password
  and reuses the configured SSH key. It does **not** retire that key.
- **SSH key.** Move both files of the old pair to a secure location, then
  run `setup.sh key` with the same absolute path to generate a new pair.
  Alternatively remove only the old alias block and run `setup.sh key` with
  a new, unused path. Check the new public key fingerprint against the old
  one. Run `setup.sh apply` and confirm the new key works and the old key is
  refused on a fresh connection before declaring rotation complete. The
  server replaces the entire authorized key list for this account. A key
  change does not disconnect existing sessions.
- **Removal.** Run `setup.sh remove` before deleting the local key and alias.
  The server removes the authorized key, checks the saved storage identity and
  verifies ACL removal. It then drops the database role, removes the wrapper
  and records verified cleanup in the settings before deleting the account.
  If interrupted, rerun `setup.sh remove`. A missing account with surviving
  settings is accepted only after verified cleanup or during rollback of
  an incomplete first installation. If the home directory remains after
  account deletion, removal keeps the settings and stops. Inspect the
  directory, including any leftover `.pgpass`, and clear it only after
  confirming ownership, then rerun removal. If the mount has moved,
  the account disappeared unexpectedly or ACL cleanup failed, preserve the
  settings and restore the original mount and UID before retrying.

### Claude Code in auto mode

Auto mode judges each command that reaches a production server, and refused
the reads this replaces (a root login, another role's password file). A fresh
auto-mode session ran `ssh mankunku-ro query` and `recording` on the first try
on 2026-12-22 with nothing added, but that is the checker's judgement and can
go the other way. Two entries in the user's own `~/.claude/settings.json` make
it a rule (project settings cannot carry the second). Under
`permissions.allow`:

```json
"Bash(ssh mankunku-ro query:*)",
"Bash(ssh mankunku-ro recording:*)"
```

and under `autoMode`, beside the lists already there:

```json
"allow": [
  "$defaults",
  "The owner allows only `ssh mankunku-ro query ...` and `ssh mankunku-ro recording ...` for unattended Mankunku production reads through the restricted login. This permission excludes other SSH commands, local scripts, npm commands and all writes."
]
```

The rules name the ssh alias, not a script in the repository: whatever
follows `mankunku-ro` on the command line, the server runs the wrapper.

## Tests

- `bash deploy/db-readonly/test.sh` (part of `npm run test:deploy`): the
  wrapper, the client and the installer against stubs. Runs anywhere.
- `bash tests/database/readonly-role-checks.sh` (the `db-test` job): `role.sql`
  and the wrapper on a fresh, disposable database with every migration applied.
  The Supabase CLI installs `pg_net` with table and sequence writes granted to
  `PUBLIC`. The test proves that each grant blocks installation, then removes
  those grants in the test database alone. It checks that the database refuses
  writes both with and without read-only transactions. The installer never
  changes those shared grants.
