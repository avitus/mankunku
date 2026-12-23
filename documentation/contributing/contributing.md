# Contributing

Guidelines for contributing to Mankunku.

## Development Setup

> Looking for the player-facing introduction — what the app does, what gear you
> need, how a first session goes? That's [Getting Started](../getting-started.md).
> This section is the developer setup.

### Prerequisites

- **Node 22.17 or newer.** `package.json` and `engine-strict` enforce the dependency floor. Use `.nvmrc` (26.15.0) to match CI, the test sandbox and production. Production's Node is upgraded by hand, so a change of pin is finished only when the server has moved too. The lockfile is authoritative; install with `npm ci` for reproducible builds.
- **Docker**, required for automated tests and the optional local Supabase stack. On macOS use the dedicated headless Colima profile described in [the E2E guide](../../tests/e2e/README.md).
- **[uv](https://docs.astral.sh/uv/)**, only for the Python OMR subsystem under `omr/` (it pins Python 3.12 itself) — see [docs/omr/README.md](../../docs/omr/README.md).
- A **microphone**, to exercise anything in the audio pipeline by hand.

### First run

```sh
npm install
cp .env.example .env   # placeholder values are enough to build and practice
npm run dev            # http://localhost:5173
```

The `.env` is not optional: the Supabase clients import `PUBLIC_SUPABASE_URL`
and `PUBLIC_SUPABASE_ANON_KEY` from `$app/env/public`. Both are required
static variables declared in `src/env.ts`; Kit validates them at build time.
Their *values* can
stay the placeholders — Mankunku is **local-first**: every write goes to
localStorage/IndexedDB, and practice works fully signed out with no backend
behind those URLs. Sign-in, cloud sync and the community pages need the local
Supabase stack below.

Signed out, `/` is the landing page. The onboarding overlay (instrument,
microphone) mounts only on the mic-driven practice routes — ear training, lick
practice, tricks, record-a-lick, tune practice.

### Environment variables

`.env.example` lists all four; `.env` is gitignored.

| Variable | Read by | Without it |
|---|---|---|
| `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY` | Browser + server Supabase clients (`$app/env/public`, inlined at build) | Build fails — set placeholders at minimum |
| `PUBLIC_SENTRY_DSN` | Both Sentry inits, through `src/lib/util/sentry-dsn.ts` (`$app/env/public`, inlined at build). Leave it empty locally | Sentry initialises and sends nothing. Production's value lives in the CircleCI project settings, and the `build` job fails without it or with a DSN for any host or project other than the one `/api/monitoring` forwards to (`scripts/check-sentry-dsn.mjs`). A build made any other way with such a DSN reports nowhere, and the server logs why |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/lib/supabase/admin.ts` — account deletion (`/api/account`) and the owner-only `/admin` page. Server-only; bypasses RLS | Account deletion answers 500; `/admin` reports its client unavailable |
| `OPENAI_ADS_CONVERSIONS_API_KEY` | OpenAI Ads registration measurement. The server also needs `SUPABASE_SERVICE_ROLE_KEY` to claim a first sign-in and deliver the queued event. | Sign-in still succeeds. An empty ads key pauses measurement. A missing service-role key prevents claims and delivery. |
| `ANTHROPIC_API_KEY` | `src/lib/server/anthropic.ts` — the docs assistant (`/api/chat`) and PDF tune import (`/api/tune-parse`). Server-only, read at runtime | Chat answers 503 "not configured"; PDF import offers manual entry or an OMR-only import |

Build-time only, optional: `SENTRY_AUTH_TOKEN` (or a local
`.env.sentry-build-plugin`) enables source-map upload; without it the build
skips the upload. In production the runtime secrets come from
`shared/runtime.env` on the server, loaded by `ecosystem.config.cjs` — never
from `.env`.

PM2 sets `SENTRY_ENVIRONMENT=production` when it starts the deployed server.
Local builds and previews default to `development`, including errors captured
before the first request.

To pause registration measurement in production, set `OPENAI_ADS_CONVERSIONS_API_KEY=`
in `shared/runtime.env`. An explicit empty value overrides any key inherited
from the deployment shell. Use the release script’s PM2 delete-and-start
sequence from the active release with `--env production`. Check that the new
process is healthy and that its effective ads key is empty using a boolean
check that prints no secret values. This pauses new claims, browser pixel
authorization, and server delivery. First sign-ins during the pause stay
ineligible in later sessions. Previously queued events can retry with the same
ID until they reach the API’s seven-day age limit.

The browser SDK runs on the signed-in page. To contain a compromised SDK,
deploy an **enforcing** Content-Security-Policy at the edge that permits
Mankunku’s required scripts and blocks `https://bzrcdn.openai.com`. Verify the
header on the public signed-in HTML response and check in a fresh browser
document that the application starts and the SDK is blocked. Have users close
or reload affected pages to remove code already loaded into those documents.

For a project-wide incident review, omit the environment filter entirely. Supplying an empty environment can hide production issues. Inspect the event release, browser, timestamps and related requests. Compare the release with `/api/health` and check for recurrence before changing a filter. The [December investigation](../../docs/maintenance/2026-12-21-sentry.md) explains how a browser navigation can cancel an in-flight route refresh.

For Sentry issue diagnosis, the owner-managed Doppler secret is `SENTRY_TOKEN`
in project `mankunku`, configuration `dev`. Pass it to diagnostic tools as
`SENTRY_AUTH_TOKEN` without printing it or writing it into tracked files. A
source-map upload token with only `org:ci` scope cannot read issues; issue
diagnosis needs `org:read`, `project:read` and `event:read`. Check this Doppler
source before requesting credentials again.

When changing the public Supabase settings, restart the dev server or rebuild
the preview: these settings are compiled into the app, so changing only runtime
environment variables cannot repair an existing build. Each preview serves a private copy of the completed
build. Restart the preview to pick up a newer build.

### Optional — the local Supabase stack

Only needed when working on **auth, cloud sync, or anything touching the
database**. Development runs against a *local* Supabase instance so it never
touches production data.

```sh
npm run db:start       # boots Postgres + Auth + Storage in Docker, applying the migrations that exist now
npm run dev            # now talks to the local stack at http://127.0.0.1:54321
```

Then set `.env`'s `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` (and
`SUPABASE_SERVICE_ROLE_KEY`, for account deletion and `/admin`) to the values
printed by `npx supabase status` — the stack's standard local demo keys,
identical on every machine and not secret. Production credentials are
injected by CI at build time and are never read from `.env`.

| Command | What it does |
|---|---|
| `npx supabase migration up --local` | Applies migrations added since the stack was started (e.g. after pulling `main`) |
| `npm run db:reset` | Re-applies every migration from a clean slate — **wipes local data** |
| `npm run db:stop` | Shuts the stack down |
| `npm run db:types:check` | Verifies the hand-maintained `src/lib/supabase/types.ts` still matches the schema |

**The Supabase CLI is linked to the hosted Supabase project**, which was
production until 2026-12-10 and is history since. The commands that take
`--linked` / `--local` — `migration up`, `migration list`, `db push`, `db reset`,
`gen types` — can all reach it, and **`db push` targets the remote
database by default**. Pass `--local` explicitly whenever you mean the local
stack. (`npx supabase migration new`, `db:start`, and `db:stop` accept neither
flag — they are local-only.) Production now runs its own Postgres behind
`api.mankunkujazz.com`; to read it, see `deploy/db-readonly/README.md`.

`npm run db:reset` defaults to local, but prefer `migration up --local` when you
only need to apply what's pending — a reset rebuilds from scratch for no reason.

### Database migrations

Create them with `npx supabase migration new <name>`, which produces the
Supabase-standard `<YYYYMMDDHHMMSS>_<name>.sql` UTC-timestamp filename in
`supabase/migrations/`. Do not hand-number new migrations. The legacy
`00001`–`00023` names stay as they are: renaming them would mean rewriting the
`version` keys in production's `supabase_migrations.schema_migrations` in
lockstep, and if files and rows disagree the CLI treats every migration as
pending and CI's `db-migrate` job fails. The mixed schemes sort correctly
(`00023` before any `2026…`). Apply a new one locally with
`npx supabase migration up --local`; CI pushes it to production after the
build on `main` (`deploy/app/push-droplet-migrations.sh`).

`src/lib/supabase/types.ts` is **hand-maintained**, not generator output. Edit
it by hand when a migration changes the schema, then run `npm run db:types:check`
(needs the local stack). There is deliberately no regenerate-in-place script —
generator output would drop the file's source-interface header, add the unused
`graphql_public` schema and widen `public_lick_authors.id` to `string | null`.

A new column on a synced table must reach **every** hand-written row mapper:
the cloud reconcile is whole-row last-writer-wins, so a mapper that forgets
the column writes `NULL` and erases the value on the next pull.
`user_licks.mode` rides four (`cloudRowToPhrase`/`phraseToRow` in
`persistence/user-licks.ts`, `rowToPhrase` in `community.ts`, `toRow` in
`sync.ts`), each with a test.

## Code Style

### TypeScript

- Strict mode (`"strict": true` in `tsconfig.json`)
- Bundler module resolution
- Relative imports use bare, extensionless paths (e.g. `import { getScale } from './scales'`); most cross-module imports use the `$lib/...` alias (e.g. `import type { ScaleDefinition } from '$lib/types/music'`). Svelte component imports carry a `.svelte` extension (as do runes state modules, whose `.svelte` suffix resolves to a `.svelte.ts` file); JSON imports keep their `.json` extension.
- Prefer `const` over `let`; avoid `var`
- Use explicit types for function parameters and return values
- Use `type` imports for type-only imports

### Svelte

- Svelte 5 runes only — no Svelte 4 stores or `$:` reactive statements
- `$state()` for reactive state, `$derived()` for computed values, `$props()` for component inputs, `$effect()` for side effects
- Components use `interface Props` pattern for typed props
- Use Tailwind CSS utility classes with CSS custom properties for theming
- Component files: PascalCase (e.g. `NotationDisplay.svelte`)

### CSS

- Tailwind utility-first approach
- Theme colors via CSS custom properties (`var(--color-accent)`, etc.)
- Defined in `src/app.css` for both dark and light modes
- Listen/play indicators use the semantic aliases `--color-phase-listen` / `--color-phase-play`, never a raw palette token — `tests/unit/ui/design-token-consistency.test.ts` sweeps the phase surfaces ([Design System](../architecture/design-system.md))
- Component-scoped `<style>` blocks for non-utility CSS (e.g. abcjs SVG overrides)

### File Organization

- Module files: kebab-case (e.g. `pitch-detector.ts`)
- State modules: `.svelte.ts` extension (e.g. `session.svelte.ts`)
- Types in `src/lib/types/` grouped by domain
- One module per concern — avoid god files

## Architecture Conventions

### Concert Pitch Canonical

All pitches are stored and processed in **concert pitch** (MIDI note numbers). Transposition to written pitch happens only at display time, in two places:
- `phraseToAbc()` in `notation.ts`
- `concertToWritten()` in `transposition.ts`

### Fractions for Rhythm

Note durations and offsets use `[numerator, denominator]` tuples (type `Fraction`) to avoid floating-point errors. Convert to floats only when computing seconds or ticks.

### Explicit State Saves

State is **not** auto-saved on every change. Call `saveSettings()` or `saveProgress()` explicitly after user-initiated mutations. This avoids excessive writes during real-time operations (e.g. pitch detection updating at 60fps).

### Dynamic Imports

Heavy libraries (Tone.js, smplr, Pitchy, abcjs, pdfjs-dist) are dynamically imported to keep initial bundle size small. abcjs has exactly one loader, `src/lib/notation/abcjs-loader.ts` (memoised `load()` plus a synchronous `loaded()`); a new consumer goes through it rather than issuing its own `import('abcjs')`.

## Workflow

### Branches

`main` is what production runs — every merge to it deploys. Day-to-day work
lands on `dev`, and a release is a pull request from `dev` into `main`.
CodeRabbit reviews every PR (`.coderabbit.yaml`); its walkthrough carries a
docstring-coverage pre-merge check over the changed declarations.

### Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/), scoped by area:

```text
feat(tunes): carry a pickup through the OMR transcription
fix(lick-practice): keep the reading pause on a no-demo cycle
docs(omr): re-check LEGATO 2 availability
refactor(audio): extract the bleed-evidence resolver
test(e2e): pin the mic-error banner on WebKit
```

### Pull Requests

- Include description of what changed and why
- Reference any related issues
- Run the relevant isolated suites below, including browser regressions for user flows, release tests for `deploy/`, and Python tests for `omr/`
- Ensure build succeeds (`npm run build`)
- Ensure types are clean (`npm run check`) — `svelte-check` prints its error count
  *before* the word ERRORS, so gate on the exit code, never on the summary line

### CI

CircleCI, two config files: `.circleci/config.yml` is a setup workflow whose
path filter sets `nginx-changed` / `omr-changed`, and
`.circleci/continue-config.yml` holds the jobs.

The exact `musicality` branch skips the setup workflow, including its
path-filtering job, so none of the continuation jobs run. CircleCI may still
show a skipped pipeline record. `dev`, `main` and other branches retain their
usual CI, including branches with names such as `musicality/example`.

Keep ongoing musicality work on `musicality` and validate it on a Chunk sidecar
or locally: use the relevant Vitest and Playwright suites, plus `npm run check`
and `npm run build` for completed milestones. Moving the work to `dev` or
`main` is a separate, explicitly approved release decision. To restore hosted
CI on `musicality`, deliberately remove the setup workflow's `unless` guard.

| Job | Runs on | What it does |
|---|---|---|
| `list-unit-tests` / `list-e2e-tests` / `list-e2e-realtime-tests` | every eligible push | Select the test files to run (Smarter Testing; impacted files only on branches) and size the next job |
| `test` | every eligible push, after `list-unit-tests` | `circleci testsuite run "unit tests"` (Vitest), then `npm run test:deploy` on the first node |
| `e2e` | every eligible push, after `list-e2e-tests`, in parallel with `test` | Playwright on all three engines; each node builds and serves the app once, then runs the spec files dynamic splitting hands it |
| `e2e-realtime` | every eligible push | The tests that play a take on the real audio clock: on a branch only those a change reaches, in Chromium; on `main` all of them, in Chromium and WebKit |
| `unit-analysis` / `e2e-analysis` / `e2e-realtime-analysis` | `main` and `dev`, non-blocking, beside the tests | Refresh the test-impact data |
| `build` | `main`, after `test` | `npm run build` |
| `db-test` | `main` and changes under `supabase/`, `tests/database/`, `deploy/db-readonly/` or `.circleci/` | Fresh database, pgTAP, admin safety, race tests and read-only role checks |
| `db-migrate` | `main`, after `build` and `db-test` | Pending migrations to production's Postgres, through `deploy/app/push-droplet-migrations.sh` |
| `deploy` | `main`, after `build` + `db-migrate` + `e2e` + `e2e-realtime` | Atomic release on the server, then verifies the public `/api/health` reports this commit |
| `omr-test` | any eligible branch, only when `omr/**` or `.circleci/**` changed | `uv sync --frozen`, `ruff check`, hermetic `pytest` |
| `nginx-deploy` | `main`, only when `nginx/**`, `deploy/nginx/**` or `.circleci/**` changed | Installs and reloads the nginx config (see the root README) |

A failed Firefox/WebKit spec blocks the deploy just like a unit test does.

## Running Tests

```bash
npm run test:sandbox -- unit
npm run test:sandbox -- unit tests/unit/audio/capture.test.ts
npm run test:e2e
npm run test:sandbox -- deploy
npm run test:sandbox -- check
# In an isolated Python 3.12 checkout with uv and the CircleCI CLI:
# cd omr && circleci testsuite run "omr tests" --local --run-tests=all --analyze-tests=none
```

`npm test` does **not** cover the last three — CI runs `npm run test:deploy`
inside the same job as vitest, Playwright in the ordinary and real-time jobs, and the OMR suite
when `omr/` or `.circleci/` changed. Coverage tooling (`@vitest/coverage-v8`) is installed
only to feed CircleCI's test impact analysis; there is no coverage report or
threshold.

`npm run test:e2e` runs Playwright inside a disposable Linux Docker sandbox
(`scripts/test-sandbox.mjs`) that snapshots this checkout and owns its own
server, ports and artifacts, so parallel worktrees cannot collide; direct
host Playwright runs are blocked. See `tests/e2e/README.md`. The deploy-lock
cases in `test:deploy` need `flock` and skip on macOS.

See [Testing Guide](testing-guide.md) for patterns and conventions.

## Building

```bash
# Development server
npm run dev

# Production build
npm run build

# Preview production build
npm run preview
```
