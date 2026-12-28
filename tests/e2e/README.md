# E2E tests (Playwright)

End-to-end tests for Mankunku, covering what Vitest can't reach: a real browser, real DOM, real navigation and hydration, and persistence round-trips through real storage.

## Running safely

Browser tests run in disposable Linux containers. On macOS the container engine
runs in a headless VM: tests cannot open desktop windows, steal focus, request
macOS microphone access, or play through the host's audio devices. This follows
Veetbot's VM-first automation policy, using the same Linux browser image as
Mankunku's CI instead of a macOS/Xcode VM.

Install Docker Desktop, OrbStack, or Docker Engine, or use this dedicated Colima
VM on macOS (Homebrew required):

```sh
brew install colima docker
colima start --profile mankunku-tests --cpu 2 --memory 6 --disk 40 --vm-type vz --activate=false
```

The runner automatically uses `colima-mankunku-tests` when that context exists;
otherwise it uses your Docker context. `MANKUNKU_DOCKER_CONTEXT` selects an
explicit context. Standard `DOCKER_CONTEXT` and `DOCKER_HOST` settings take
precedence over automatic Colima selection. Start the VM again with the same
command after a reboot; stop it with `colima stop --profile mankunku-tests`.
No login service or automatic VM startup is installed.

```sh
# All three engines; first run downloads the image and installs dependencies.
npm run test:e2e

# One spec or engine; arguments are forwarded literally.
npm run test:e2e -- tests/e2e/smoke.spec.ts --project=chromium

# Headed browsers remain on the container's virtual display.
npm run test:e2e -- tests/e2e/smoke.spec.ts --headed

# Interactive UI: manually open the localhost address printed by the runner.
npm run test:e2e:ui -- tests/e2e/smoke.spec.ts

# Node tests, type checks, and deploy-script tests use the same required isolation.
npm run test:sandbox -- unit tests/unit/build/browser-test-sandbox.test.ts
npm run test:sandbox -- check
npm run test:sandbox -- deploy
```

`test:e2e:debug` is an alias for the sandbox UI. `--debug` is refused because the
native inspector would be invisible in the VM; use the web UI's trace/source
views instead. Ctrl-C stops the container and saves diagnostics. UI mode copies
the checkout once, so restart it after local edits.

Each run snapshots tracked and non-ignored untracked files, including local
edits and deletions. Host dependencies, `.env*` secrets (except `.env.example`),
registry credentials, Git metadata and nested agent worktrees are excluded.
Symlinks are refused. No host directories, Docker socket, audio devices or
display sockets are mounted into tests. This is desktop isolation for trusted
repository tests, not a security boundary for hostile code: containers retain
network access, and intentionally committed source/fixtures are included.

The Playwright image version comes from `package-lock.json`; dependencies are
cached in image layers. Each run has a separate container filesystem and network,
a two-CPU/four-GiB limit, two workers by default, and its own production server on
internal port 4173. Normal runs expose no ports. UI mode exposes only an ephemeral
localhost port. Parallel worktrees cannot reuse each other's preview servers or
overwrite each other's reports. Image builds share the VM's resource ceiling.

For a large full-suite sweep, Playwright's `--shard=1/6` (through `--shard=6/6`)
can divide the suite between independent sandbox invocations. Give the backing
VM enough resources for every concurrent container: each runner can use up to
two CPUs and four GiB, so six concurrent shards need a dedicated larger VM
(the November 13 audit used 12 CPUs and 32 GiB). Select it explicitly with
`MANKUNKU_DOCKER_CONTEXT`. Do not overlap full unit tests and real-time audio
browser tests on the default two-CPU VM: scheduler starvation can stop a take
and invalidate timing results. Keep each shard's recovered report and combine
all six outcomes before calling the sweep complete.

Reports, traces, screenshots and videos are copied to the printed
`test-results/sandbox/<run-id>/` directory on success, failure and interruption.
Open a saved report explicitly with:

```sh
npm run test:e2e:report -- test-results/sandbox/<run-id>/playwright-report
```

Each run removes its container after artifact recovery, then the image it built.
If copying fails, the stopped container is retained with its image, and its name
is printed for `docker cp` recovery. Afterwards remove the container with
`docker rm`, then the image, which
`docker images -a --filter label=mankunku-test-run=<container name>` finds. A
runner killed outright (`SIGKILL`) leaves both behind. The layer cache persists,
so the next build stays fast; periodically use your engine's normal cache
management. Do not prune containers or images belonging to another session.

Direct host `npx playwright test` is blocked in `playwright.config.ts`, including
headless runs and `CI=1`. A missing Docker engine fails with setup guidance and
never falls back to the host. Browser tests are admitted inside Linux Docker
containers or CircleCI Linux executors. Node-only Vitest tests must use the sandbox too. Python validation runs in a
Linux container; a host virtual environment is insufficient. For ad-hoc browser scripts and agent-driven UI verification,
use the sandbox too; do not bypass the guard or launch host browsers.

The `webServer` block builds and serves with `PLAYWRIGHT=1`, activating the
test-user cookie branch in `src/hooks.server.ts`. The sandbox uses `CI=1`, so
Linux Firefox retains its transport and real-time audio skips.

Smarter Testing also routes local browser batches through this sandbox:

```sh
circleci testsuite run "e2e tests" --local --run-tests=all --analyze-tests=none -t '^smoke\.spec\.ts$'
```

The runner maps JUnit and coverage output paths into the container and copies the results back for the CLI. It also forwards the sourcemap and real-time selection flags. Inside CircleCI or an existing Mankunku sandbox it invokes
Playwright directly, so CI needs no nested Docker daemon.

CI runs all three engines through CircleCI Smarter Testing (`.circleci/test-suites.yml`, suite `e2e tests`). Each node builds and serves the app once, then Playwright runs once per batch of spec files handed out by dynamic test splitting, against that server (`PLAYWRIGHT_REUSE_SERVER=1`). Each batch writes its own `playwright-report/<batch>/` and `test-results/<batch>/` (`PLAYWRIGHT_BATCH`), so a later batch can't wipe an earlier failure's traces. On branches only the spec files a change reaches run (test impact analysis). The impact data is refreshed on `main` and `dev`, by jobs that run beside the tests.

### Real-time audio tests

A test that plays a take on the real audio clock calls `requireRealtimeAudio(page)` first (`fixtures/realtime-audio.ts`). Those tests are a suite of their own, `e2e realtime tests`, run by the `e2e-realtime` job:

| Run | Which real-time tests | Engines |
|---|---|---|
| A push to a branch | Only the specs the change reaches | Chromium |
| `main`, before deploy | All | Chromium and WebKit |
| A full run on a branch | All | Chromium and WebKit |

The `e2e` job sets `E2E_REALTIME=skip`, so the same tests skip there. A local `npm run test:e2e` sets nothing and runs every test; `E2E_REALTIME=skip npm run test:e2e` leaves the takes out.

Ask for a full run on the release PR's final head before merging, either way (CircleCI builds `dev` only while a PR is open; the trigger command needs a token allowed to start pipelines, the commit marker needs none):

```sh
circleci run trigger --branch dev --parameter full-e2e=true
git commit --allow-empty -m 'test: full e2e run [full e2e]' && git push origin HEAD:dev
```

Until then an organ-only or WebKit-only regression in a take is not seen: 22 specs play the organ only in their WebKit run.

### Keep spec files small

CI hands whole spec FILES to its nodes, each node runs two workers, and WebKit gets one of them. A file's tests therefore run at most two at a time, and a serial `describe` one at a time per browser. One long file sets the length of the whole job however many nodes there are: `tune-practice.spec.ts` kept a node busy for 7.2 minutes while most of the other 39 finished in under two (pipeline 1563, 2026-12-13). It is now three files, and `tune-jam`, `tune-jam-endings` and `tune-pdf-import` two each, with their shared constants and helpers in `fixtures/`. When a file's tests add up to more than about three minutes, add a new file rather than growing it.

A new real-time test must call `requireRealtimeAudio`, or it runs on every push in the `e2e` job. Keep one take to a test, and few takes to a file. Two takes played back to back in one test set the floor under the whole job (`musicality-keys-answer.spec.ts` was nine and a half minutes). Splitting the test is enough on a branch, where both workers are Chromium. On `main` each engine has one worker and plays a file's tests one after another, so the two bands are two FILES, and the files that looped over several takes (`playback-budget`, `ensemble-continuity`, `common-tones`, `cross-bar`, `performance-arc`, `soloist-setups`) are split the same way: on the first full run one file of eight takes kept a node busy for eleven minutes (pipeline 1566, 2026-12-13). The thirteen files that still held two to four takes followed the same day, one take to a file (two where the takes are about a minute each): on a full run each kept a node for 5–7 minutes against 4.8 for the longest single take (pipeline 1569).

### An export describes the instant of its click

A rolling take commits one bar at a time while it plays, and an export holds only the bars committed when it was clicked, often none past the sounding bar. A page reading taken after the download can be in a bar the export does not hold. To compare the page with an export, use `exportTakeOnClock` (`fixtures/musicality-listening.ts`): it reads the position row, the arc and the cards inside the export click's own task, ahead of the page's handler, and asserts that both describe one bar. `musicality-listening-lifecycle.spec.ts` read the page after the download instead. In the sandbox that read came 0.06–0.08 s behind the export and passed; on one slow node of 80 it failed all three attempts and held a deploy (main pipeline 1630, 2026-12-22 UTC). Held 0.8 s or more behind, it fails in the sandbox too.

### A bar is read by the page, while it sounds

A bar of a listening take lasts between one and three and a half seconds, and a test's question reaches the page when its round trips are done. A test that waits for bar N with `expect.poll` and then reads a card, marks the bar or exports acts on whichever bar the page has reached by then. The poll itself can answer up to a second into the bar, and it can step over a bar shorter than its interval. Where the bar must be exact, call `recordBars(page)` before playback starts. The page then logs what its three cards say in each bar, in the task that shows the bar. `barShown(page, N, timeout, { piano: ['…'] })` reads that log, so its answer is the same whether the test asks in time or late, and `clickAtBar(button, N)` has the page make a click itself in bar N. A take that has ended fails `barShown` at once, with the status the page shows. The compact desk's 3/4 panel draws no cards, so `musicality-waltz.spec.ts` keeps its own `atWaltzBar`: it reads the position line and the cue, and can press a button, in the first page task that shows the bar. A wait for "bar N or later" needs none of this.

Measured in the sandbox on 2026-12-22 with every answer about the sounding bar held back by a fixed delay, one take of each test at each. Polling, 5 of 16 takes failed at 0.7 s and 11 of 16 at 1.4 s, some because the read landed in a later bar and some because the poll for exactly bar N stepped over it. Reading the log, 48 of 48 passed at the same delays. The log also pins a card's text to its bar: a card drawn one bar late used to pass, because the old read retried until the text appeared.

The 3/4 spec, whose bars last 1.25 s, was measured the same day with each answer late by half to one and a half times the delay. As first written, the test that marks bar 5 after a poll failed 2 of 8 takes at 0.7 s and 8 of 8 at 1.4 s, and the test that reads bar 6's cue after `toHaveAttribute` failed 1 of 16 and 6 of 16: the wait stepped over the bar, or the cue had gone before it was read. With `atWaltzBar`, 48 of 48 passed under the same delays. A cue drawn one bar late passed the old read and fails `atWaltzBar`.

Two things to know when measuring a wait like these. Playwright 1.65 reads again after 100, 250, 500 and then every 1000 ms in `expect.poll`, and after 20, 50, 100, 100 and then every 500 ms in a locator matcher such as `toHaveAttribute`. And the delay must vary: a fixed one sets the poll's phase against the take, so every repeat is the same case. A one-second poll for bar 6 passed 8 of 8 takes at fixed delays of 0.7 s and 1.4 s and failed 8 of 16 once they varied.

## Coverage

The smoke suite checks public entry points and the original 308 from `/practice`. Feature specs exercise sign-in gates, dynamic pages and authenticated routes. Vitest covers server-only routes such as the auth callback, logout and sitemap. Playwright also checks the running server’s health response at `/api/health`.

| Area | Browser behavior |
| --- | --- |
| Navigation | The welcome tour highlights the available links on desktop and in the mobile menu. The suite also exercises the documentation tree, missing pages and mobile menu navigation. Desktop links change the URL, current-page marker and practice accent. Home is tested from a different page. |
| Ear training and lick practice | Instrument settings change the written pitch labels. Practice tests cover the tricks mastery ladder, key stack, lead sheet, reading pause, focus ramp, microphone refusal and take persistence. |
| Lick and tune libraries | Tests cover clearing empty searches in both books, signing in from each community prompt, a delayed notation load before the first Steal action, filtered scores, tune editing, chart entry, all five tune importers and tune practice. |
| Storage and sync | Two browser contexts share an in-memory cloud to exercise account isolation and cross-device convergence. |
| Audio | The decoder checks every mapped drum and a sample from each shipped saxophone. Meter and full-tune checks use distinct audible fixtures for the remote bass, piano and organ banks, with the shipped drums and native playback graph. Separate real-bank diagnostics measure instrument selection and levels. Each WAV bounce must emit a new file long enough for the music. The test checks signal across the form, then exercises isolated stems. |

Vitest and the recorded-take corpus cover pitch detection, segmentation and scoring algorithms. Browser microphone scenarios use synthetic input. Native recording checks can exercise the browser’s MediaRecorder on that input. Real microphone hardware, native Safari and a live Supabase instance require separate validation.

## Fixtures

```text
tests/e2e/
├── README.md
├── fixtures/
│   ├── test.ts            ← canonical { test, expect } export (anonymous specs)
│   ├── console-errors.ts  ← the automatic console guard + allowDocument404 option
│   ├── auth.ts            ← signedInPage, testUser and per-test cloud
│   ├── storage.ts         ← seed localStorage before load; pre-stamps the namespace pointer
│   ├── audio.ts           ← getUserMedia + MediaRecorder mocks, stubCdnInstrumentSamples
│   ├── stub-cloud.ts      ← shared in-memory Supabase, bridged by route interception
│   ├── date.ts            ← freezeDate: a fixed "today" with native timers
│   ├── lick-practice-seeds.ts ← progress seeds shared by the lick-practice session specs
│   ├── circleci-coverage.ts ← per-test impact data for CircleCI's analysis (inert by default)
│   └── app-chunks.ts      ← maps the app chunks a page requested to their source files
├── reporters/
│   └── circleci-coverage.ts ← writes that coverage as CircleCI's coverage JSON
└── *.spec.ts              ← per-feature flows
```

- **`date.ts`** pins "now" for a spec that needs a fixed calendar. Use it instead of `page.clock.setFixedTime`, which fakes every timer as well: Sentry then takes `setTimeout` from a sandbox iframe with its own fake clock, Replay's debounce clears that timer through the page's clock, and the colliding ids made progress-trend-chart throw 1 run in 10.
- **`circleci-coverage.ts`** is the base of the console guard's `test`, so it reaches every spec, and it does nothing unless `CIRCLECI_COVERAGE` is set. That happens only in the `e2e tests` suite's `analysis` command (the CI `e2e-analysis` job on main, or a local `circleci testsuite run "e2e tests" --analyze-tests=…`). Coverage is by chunk: a test covers every source file in the sourcemap of every app script its page loaded, so the build needs `E2E_SOURCEMAPS=1` (hidden maps). Server-only code never reaches the browser, so the suite lists those paths under `full-test-run-paths` instead.

- **`auth.ts`** provides a per-test in-memory cloud for `signedInPage`. The server hook reads `e2e-test-user`, and the browser client uses the matching stub session. Tests can seed or inspect rows via the `cloud` fixture. A missing-authentication warning or skipped tag backfill fails a signed-in test. `setE2EAuthCookie` sets only the server cookie for tests that need to control identity changes directly.
- **`storage.ts`** seeds keys before the first script runs and pre-stamps the per-user namespace pointer. A signed-in spec must seed **after** the cookie is set, or the root layout re-homes the page with a reload — unless that reload is what the spec tests.
- **`audio.ts`** patches `MediaDevices.prototype.getUserMedia` (WebKit re-creates the `navigator.mediaDevices` wrapper, so an instance patch gets lost — `audio-mock.spec.ts` pins this) and hands back a synthetic oscillator stream. It never calls the real `getUserMedia`, so the suite never waits on an OS microphone prompt. `stubCdnInstrumentSamples` serves instrument samples locally.
- For a deliberate miss in Daily Practice, pass `{ microphoneWav: SILENT_PRACTICE_MIC }` from `lick-practice-seeds.ts` to `installAudioMock`. The default oscillator can trigger a microphone speed warning. A silent stream lets the window close and score zero. A paused take has no score and cannot exercise the report. Keep the capture-rate specs on their own signals.
- **`stub-cloud.ts`** runs one in-memory Supabase in the Node process and bridges every context to it, so two "devices" can converge (`cloud-convergence`, `stub-cloud-smoke`, `anon-lick-absorption`). A signed-in page is mounted (`data-hydrated`) before it has finished talking to the cloud: the hydration reads and the outbox's drain can run on for another half second. A test that makes its document leave must wait for that first, with `watchCloudTraffic(page).quiet()` (called before the navigation) and `expectCloudWritesSettled` from `auth.ts`. A sync request cancelled by the navigation is a page error in WebKit, and `route-data-leaving.spec.ts` failed on it whenever the drain was still under way.

**Import rule:** anonymous specs import from `./fixtures/test`; signed-in specs import from `./fixtures/auth`, which extends the same guarded `test`. Never import `test` from `@playwright/test` (type-only imports are fine).

The shared `page` fixture waits for the root layout's `data-hydrated="true"` marker after both `goto()` and `reload()`. Visible server-rendered controls alone do not prove their client event handlers are attached. Additional pages created directly from a browser context need their own readiness check before interaction.

## The console guard

The guard is automatic: every test that uses the fixture `test` fails on any unexpected `console.error` or `pageerror`. Warnings are attached to the report but don't fail. Name `consoleCollector` only when a test needs to read the collected output mid-test.

- **Expected 404 pages.** A spec whose subject is a 404 page (the error page, admin's stealth 404s) opts in with `test.use({ allowDocument404: true })`. That admits only the navigated document's own "Failed to load resource … 404" line — never a fetch, asset or API 404, and never a pageerror. A test that only checks a status code should use `page.request.get` instead of navigating.
- **WebKit pageerrors.** Playwright reports every WebKit console message with level `error` and source `javascript` as a pageerror, so a WebKit "pageerror" is not always an uncaught exception.
- **Scope.** The guard listens to every page in the test's own browser context, including later tabs and popups. Separate browser contexts a spec creates itself are not guarded.

**Adding an allowlist entry.** If a real, unavoidable and benign message pollutes tests, add the narrowest possible entry to `IGNORED_PATTERNS` in `fixtures/console-errors.ts`, with a comment naming the spec and engine that need it. Don't suppress real errors: a test that surfaces a console error almost always means the app needs fixing.

## Skips and local-only specs

- `ear-training-takes.spec.ts` keeps the saved-take scoring budget and the two level-up animations in the real-time suite. The setup and navigation checks stay in `ear-training.spec.ts`. Run both files for local Ear Training coverage.
- Transport-driven specs (ear training, lick practice, tune practice, record-a-lick) skip on headless Linux Firefox in CI, where `Tone.start()` hangs without an audio device. The sandbox uses the same skips; Chromium and WebKit still exercise those flows.
- Explicit `*.diagnostic.ts` files are selected only by the diagnostics config (see below). These include artifact producers and native sample assertions.
- `backing-keyboard-level.diagnostic.ts` and `backing-keyboard-phrasing.diagnostic.ts` calibrate real CDN samples through explicit diagnostics; ordinary CI does not select them.
- Native ownership cancellation, fixed bass/piano stems and rolling live-output checks run in normal CI with deterministic buffers/samples. Linux Firefox still skips real-time playback, and its offline context does not support the mid-render suspension used by the cancellation test.
- `musicality-form-ride.spec.ts` uses audible PCM fixtures for the external instruments on Linux WebKit after repeated stalls in the 108-bar organ guide (very likely the memory-monitor stop described under Debugging tips, found on 2026-12-13; the fixtures also make the page smaller, and they stay). Chromium retains CDN audio. Both engines check every sounding bar, dispatch and scheduling lead.
- `musicality-playback-budget.spec.ts` and its three `-seed-N` siblings run the eight full-tune timing cases on WebKit, one seed (two takes) to a file. `speaker-room.spec.ts` restricts native microphone and speaker measurements to Chromium.
- `backing-render-audio.spec.ts` checks full WAV bounces and isolated stems on all three engines. The lab decodes the kit and room offline, so export works without a live output device. Keep the render tests in the ordinary job.
- The ear-training playback and replay cases in `ear-training-audio.spec.ts` run on Linux Firefox when the executor provides `MANKUNKU_TEST_AUDIO_SINK=1`. The standard sandbox has no output device. The soloist comparison in `musicality.spec.ts` uses the same condition for playback clock advancement. Seeking, mix changes, export and navigation still run on Firefox.

## Debugging tips

- Open the run-specific saved HTML report after a failure — traces, screenshots, video, and the captured console output as a JSON attachment.
- `npm run test:e2e:ui` serves the inspector UI from the sandbox; open its printed localhost URL manually.
- Host secrets and arbitrary environment variables are not forwarded to tests; add diagnostic settings explicitly inside the sandbox when needed.
- A hang at a count-in on macOS usually means the host process is waiting on an OS permission dialog; Chromium runs with `--disable-audio-output` so output devices are irrelevant.
- CI's WebKit flakes reproduce under a one-core throttle: `docker run --cpus=1` on the Playwright image.
- **A WebKit page that stops for good in the middle of a take** (status still "Playing", every `evaluate` and locator poll hangs until the test times out) is Linux WebKit's memory monitor, and the `webkit` project launches with it off (`WEBKIT_DISABLE_MEMORY_PRESSURE_MONITOR=1`, 2026-12-13). The monitor reads the page process's resident size every 30 s. From 1 GB it runs an ordinary memory release each time and from 1.5 GB a critical one, and now and then a critical release never returns. What was shown and on which take, so the next one is recognised:
  - **CI.** `musicality-extended-fill.spec.ts` timed out on its first WebKit attempt on three of four full runs (pipelines 1558, 1566, 1569), frozen at bar 85, 104 and 104 of 108, and passed on the retry each time. The node was not short of anything: 8 CPUs, 8 GB.
  - **Reproduced on a WebKit piano take.** In the sandbox, beside a Chromium take, 5 of 8 stopped with the monitor on, between 142 and 185 s into the take, and none of 7 with it off. At the stop the page process held 1.5–1.7 GB, its main thread was asleep in a condition wait with no CPU time, and the audio threads were still rendering. The audio clock never stalled, and nothing was out of memory (`memory.events` all zero).
  - **Not reproduced on the spec's own WebKit take, which plays organ**, a smaller page. Monitor off: 0.96–0.98 GB at the first note, 1.5 GB by about bar 80, 1.47–1.58 GB at the end (4 takes). Monitor on: the ordinary releases hold it at 1.2–1.43 GB (peak at bar 77), and none of 3 takes stopped. So the CI stops are put down to the monitor on three grounds short of a reproduction: the same frozen page, where they fell (just past the bar where the unchecked process reaches 1.5 GB), and the two full runs since (pipelines 1575 and 1580: first attempt both times, 194 and 198 s). If an organ take stops like this with the monitor off, this was not its cause.
  - **Why the first count was a piano take (corrected later on 2026-12-13).** The probe chose organ straight after `goto`, before the page had hydrated, so the select took the value and the app never heard it. The figures first written here (1.45–1.85 GB, 331 buffers in both engines) were that piano take's. A probe that sets a control right after `goto` must check afterwards that the value held.
  - **Sizes of the WebKit page process.** Idle page: 0.57–0.61 GB (Chromium 0.17). Piano take (331 buffers, 590 MiB decoded, before the listening desk's piano was trimmed to its band's register on 2026-12-13): 1.45 GB at the first note; with the monitor on it saws between 1.45 and 1.6 GB; with it off it ends at 1.85 GB beside a Chromium take and 2.45 GB alone. Organ take (193 buffers, 191 MiB): as above. Chromium: piano 0.87 → 0.95 GB, organ 0.44 → 0.51. The sandbox's 4 GB is tight for a WebKit piano take beside a Chromium one (peak 3.6 GB); CI's nodes have 8.
  - The stop is a WebKit fault that the size of the page sets off. Safari and iOS do their own memory handling, which this Linux build says nothing about.
  - To look again: log each `WPEWebProcess`'s `VmRSS` from `/proc` during a take, and on a hang read its threads' `stat`, `syscall` and `wchan` from the test process (the browser's ancestor, so `ptrace_scope` 1 allows it). The image has no `gdb`. Measure the project's own page: a WebKit launched by hand inside a Chromium test played the organ take 0.2–0.3 GB smaller (1.0–1.36 GB, in the sandbox and on a CI node, pipeline 1578), for a reason not found.
- WebKit runs one worker at a time (`workers: 1` on the `webkit` project). Two WebKits on two CPUs stop delivering `requestAnimationFrame` for seconds, and every click waits two frames for "stable": `tricks.spec.ts` timed out on every attempt at two WebKit workers, on `/docs` as much as the enclosure canvas. A click stuck at "waiting for element to be visible, enabled and stable" on WebKit is CPU starvation before it is the component.

## Artifact recording tools

Normal E2E discovery includes `*.spec.ts`. The calibration, milestone WAV and OMR fixture recorders are `*.diagnostic.ts`, selected only by `playwright.diagnostics.config.ts`:

```sh
CALIB_DIR=tests/fixtures/backing npm run test:sandbox -- diagnostics backing-calibration --project=chromium
RENDER_DIR=tests/fixtures/backing/milestone-a npm run test:sandbox -- diagnostics backing-milestone-render --project=chromium
npm run test:sandbox -- diagnostics record-omr-fixtures --project=chromium
npm run test:sandbox -- diagnostics backing-bass-selection --project=firefox
npm run test:sandbox -- diagnostics backing-pitched-timing --project=webkit
npm run test:sandbox -- diagnostics musicality-native-audio --project=chromium
npm run test:sandbox -- diagnostics musicality-blues-output --project=chromium
npm run test:sandbox -- diagnostics musicality-blues-stem --project=chromium
npm run test:sandbox -- diagnostics musicality-motif-output --project=chromium
npm run test:sandbox -- diagnostics backing-keyboard-level --project=chromium
npm run test:sandbox -- diagnostics backing-keyboard-phrasing --project=chromium
npm run test:sandbox -- diagnostics audio-mixer-reference --project=chromium
E2E_SOURCEMAPS=1 npm run test:sandbox -- diagnostics ear-training-schedule-lateness --project=chromium
```

Inputs must be repository-relative directories. Outputs are stored under the recovered sandbox artifacts; review generated files before replacing a committed fixture. The calibration/recording commands collect artifacts; the native bass-selection, pitched-timing and musicality-audio diagnostics assert behavior using real CDN recordings. All require explicit diagnostic selection, and all engines remain selectable. Linux Firefox real-time audio cases retain the documented device skip; offline bass-selection remains runnable. The normal backing-render regression now supplies audible deterministic CDN samples and asserts output over the whole form, including isolated stems.

`ear-training-schedule-lateness` measures scheduling, not sound: it logs every source start against the audio clock (a start whose time has passed is a late sound), every main-thread stall with its place in the bar, and the sounds started per bar; in Chromium a CPU profile names what ran in each stall, which needs the source maps of an `E2E_SOURCEMAPS=1` build. On every engine a census wraps each timer, animation-frame, event and message callback and puts a stall down to the callbacks that began in it, a timer in a worker says whether a second thread stalled at the same moment, and the container's `cpu.stat` is read before and after the run. It asserts nothing about the numbers. The sandbox is not the player's machine, so read where a stall falls and what runs in it, not how long it is.

**Read `cpuHeldBack` before any stall on WebKit.** The container has two CPUs, Linux WebKit paints in software, and when the allowance is spent the kernel holds every thread of every process until the next 100 ms period. A 150 s Ear Training run on 2026-12-21 was held back in 253 of 1529 periods on WebKit (18.8 s of thread time) and in 11 on Chromium (0.8 s): WebKit's 133 stalls of 25–74 ms had no page callback running in them (7.9 s of 8.2 s), and a worker's timer stalled through 98 of them. They are the sandbox's, not the app's. The pitch detector, the page's busiest callback, averaged 1.6 ms a frame there. `--grep "backing on, 100"` runs one case.

The [December 23 browser inventory](../../docs/maintenance/2026-12-23-browser-exclusions.md) lists every affected spec and case group, including coverage through shared audio helpers and partial engine checks.

The automatic console guard also watches additional tabs and popups in the test context. `console-errors.spec.ts` verifies that errors from a second tab are retained even after it closes.
