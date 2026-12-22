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

ssh mankunku-ro recording <userId>/<sessionId>.webm > take.webm
```

The same through the repository, which is what the npm scripts run:

```sh
npm run -s db:prod:query -- "select count(*) from session_results"
npm run -s db:prod:query -- --table "select ..."        # aligned columns; --tuples for bare values; CSV is the default
npm run -s db:prod:query -- - < report.sql               # a lone - reads the SQL from stdin
npm run -s db:prod:recording -- <userId>/<sessionId>.webm   # saved under test-results/prod-recordings/, which git ignores
```

`mankunku-ro` is an ssh alias on the developer's machine (see Setup). The two
forms do the same thing; the first needs no checkout. A recording's path is
`<userId>/<sessionId>.webm` in the `recordings` bucket, and `sessionId` is
`session_results.id`.

Limits: one statement string of at most 100 kB, 60 seconds a statement, four
connections at a time. Query results land in the terminal or transcript of
whoever asked, so ask for the columns you need.

## What it can read

- Every table and view in `public`, with row-level security bypassed for
  reading. Tables that later migrations add are included from the start.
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
2. **Read-only transactions.** Every transaction on the connection starts
   read-only: the wrapper sets it on each connection, and the role carries it
   as its default for any other way in. That is what refuses a write that
   needs no privilege of the role's own, such as a function that runs with
   its owner's rights.
3. **The login.** The ssh key can start one program, as an unprivileged user,
   with no shell, terminal or forwarding. The request is passed to it as text
   and never read by a shell; `psql` receives the SQL through `-c`, where its
   backslash commands do not exist. The wrapper also refuses a statement that
   asks for a read-write transaction.

The second layer can be switched off by a client that sets out to, since
PostgreSQL lets any session choose its transaction mode; the wrapper's refusal
is a fence in front of that, not a guarantee. What would remain then is the
first layer: no table could be written. A temporary table, a large object or
an advisory lock could be made, because every PostgreSQL role may make those.
`install.sh` lists any function that would become a route to a table; at the
time of writing there is none.

The password of the role is generated on the server and stays there, in a file
only the wrapper's user and root can read. The database is sent its hash.

## Setup

Once, by the owner of the server. `setup.sh` reads host names and key files
from `~/.ssh/config`; none is written in this repository.

```sh
bash deploy/db-readonly/setup.sh key <new private key file>   # a dedicated key and the mankunku-ro alias
bash deploy/db-readonly/setup.sh plan                         # what the server holds, what apply would do; changes nothing
bash deploy/db-readonly/setup.sh apply                        # install
```

`plan` and `apply` use the existing root login (the `mankunku` alias, or
`MANKUNKU_ADMIN_SSH`) to copy this directory to the server and run
`install.sh` there. `apply` leaves:

- the PostgreSQL role `mankunku_readonly`;
- the system user `mankunku-ro`, whose `authorized_keys` holds the one key,
  restricted to `/usr/local/bin/mankunku-prod-read`;
- that wrapper, `/etc/mankunku-readonly.conf`, and the role's password in the
  user's `~/.pgpass`;
- search permission for that user, by ACL, on the storage directory that is
  otherwise closed to other accounts.

It ends by using the installed path: it connects, tries a write through the
wrapper, tries one with read-only transactions switched off, and reads the
newest recording back.

- **A new key or password:** `setup.sh apply` again. Both are replaced.
- **Removal:** `setup.sh remove` takes away the user, the files, the ACL entry
  and the role. Then delete the key and the `Host mankunku-ro` block locally.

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
  "Mankunku read-only production access: `ssh mankunku-ro query ...`, `ssh mankunku-ro recording ...`, `scripts/prod-db.sh ...` and `npm run db:prod:query` / `npm run db:prod:recording` in the mankunku repository reach a dedicated login whose only program connects to the production database as a SELECT-only role in read-only transactions (deploy/db-readonly). The owner allows these reads at any time without asking. This covers the `mankunku-ro` alias only: any other ssh to the production server, and anything that writes there, is not covered."
]
```

The rules name the ssh alias, not a script in the repository: whatever
follows `mankunku-ro` on the command line, the server runs the wrapper.

## Tests

- `bash deploy/db-readonly/test.sh` (part of `npm run test:deploy`): the
  wrapper, the client and the installer against stubs. Runs anywhere.
- `bash tests/database/readonly-role-checks.sh` (the `db-test` job): `role.sql`
  and the wrapper on a real database with every migration applied. This is
  the test that shows the database refusing each kind of write, with the
  read-only transaction in the way and without it.
