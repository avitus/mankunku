# Ear Training Time to Score Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show an Ear Training take's score within a tenth of a second of the take's end, with every score unchanged.

**Architecture:** One worker lives for the page visit. The scoring capture streams its samples to it while the player plays; the worker runs the attack detector and the five frame-phase passes as they arrive and, at the end, the tail, the sample scans, the segmenting and the scoring. The capture's whole recording stays the source of truth: the worker compares it with what it streamed and re-reads from the start on any difference.

**Tech Stack:** TypeScript, Svelte 5, AudioWorklet, module Web Worker, Vitest (Linux sandbox), Playwright (Linux sandbox).

**Spec:** `docs/superpowers/specs/2026-12-21-ear-training-score-latency-design.md`

## As built (2026-12-21)

Built in one session, in this order, each step's tests seen passing in the sandbox. Where the build left the tasks below:

- **Task 1.** The decode check is `learnBrowserDecode`, not a yes or no: it keeps the browser's float for each of the 65,536 values as a table. The first browser run showed why. Chromium and Firefox do not decode a 16-bit WAV to `decodeWavMono16`'s numbers, and not to each other's. `tests/e2e/wav-decode.spec.ts` pins the three engines.
- **Task 2.** `replayRecording` calls `readTake`. The corpus tests' helpers do not: they take an export's stamp, which already holds the trim.
- **Tasks 4, 5, 7, 8, 9.** The worker scores from the first version of the kept worker on, so the page never held a second copy of the replay's scoring. `quantizeMono16` became `mapMono16(samples, table)`. The page wiring for the kept worker and for streaming landed together.
- **Task 6.** The reader is `replay-reader.ts`; `replay.ts` keeps the options, the result type and the blob helpers.
- **Not built:** the e2e that holds the IndexedDB open (the order is held by `take-finish.test.ts`, without a browser), and the e2e that presses Stop straight after a take (a window of about 50 ms now; `take-reader.test.ts` holds that a finished take is never dropped and that closing waits for it).

## Global Constraints

- No detection rule, threshold or score changes. No expected value in an existing test is edited.
- Tests run in the sandbox only: `npm run test:sandbox -- unit <files>`, `npm run test:e2e -- <spec> --project=<engine>`.
- New test first, watched failing, then the code.
- The dated regression blocks and the corpus tests' own helpers are not rewritten: an export's `context.transportSeconds` already holds the trim, the app's raw stamp does not.
- Lick Practice, Tune Practice, the recorder and /diagnostics read takes as they do now.
- A finished take always reports and is always persisted, whatever the page does next.
- Commit per stage, no attribution trailer; rebase on `origin/dev` before each push.

## Review Focus

- **Pause right after a take ends.** The final score still reaches the session row and the saved metadata. Test in Task 6 (take reader) and Task 4 (finishTake).
- **The worker dies mid-session.** That take shows the live score; the next take gets a new worker. Test in Task 6.
- **A take ends while the one before is still being scored** (fast tempo). Both report, each to its own take. Test in Task 6.
- **A chunk is lost or arrives out of order.** The whole recording is read instead; same result. Test in Task 9.
- **A browser whose WAV decode is not the app's.** The page keeps today's decode route for the samples; nothing streams. Test in Task 5.

---

## Stage 0

### Task 1: The timing record

**Files:**
- Create: `src/lib/audio/score-timing.ts`, `tests/unit/audio/score-timing.test.ts`
- Modify: `src/lib/audio/pitch-detector.ts` (frame count), `src/lib/persistence/audio-store.ts` (`RecordingMetadata.scoreTiming?`), `src/lib/diagnostics/recording-export.ts` (`DiagnosticsExport.scoreTiming`), `src/routes/diagnostics/+page.svelte` (one line, `data-testid="score-timing"`), `src/routes/ear-training/+page.svelte` (marks), `tests/e2e/ear-training.spec.ts`

**Interfaces — produces:**

```ts
export type ScoreStep = 'livePass' | 'recordersStopped' | 'saved' | 'analysisStarted' | 'analysisDone' | 'scoreShown';
export interface ScoreTiming {
	version: 1;
	/** Milliseconds from the take's end to each step; null when it did not happen. */
	livePass: number | null; recordersStopped: number | null; saved: number | null;
	analysisStarted: number | null; analysisDone: number | null; scoreShown: number | null;
	shown: 'replay' | 'live' | null;
	liveFrames: number | null; liveSeconds: number | null;
	/** Whether this browser decodes a 16-bit WAV to exactly `decodeWavMono16`'s numbers; null when not tested. */
	browserDecodeExact: boolean | null;
	/** Stage 3: read from the stream (true) or re-read whole (false). */
	streamed?: boolean | null;
	/** Stage 3: the worker's own milliseconds. */
	worker?: { read: number; scans: number; score: number };
}
export function createScoreTimer(now?: () => number): { mark(step: ScoreStep): void; set(patch: Partial<ScoreTiming>): void; timing(): ScoreTiming };
/** Every 16-bit value through the browser's decoder against the app's. Remembered per context. */
export function browserDecodeIsExact(context: BaseAudioContext): Promise<boolean>;
// pitch-detector.ts
PitchDetectorHandle.getFrameStats(): { frames: number; seconds: number };
```

The decode test replaces the spec's per-take comparison: one WAV of all 65,536 values at the context's rate, `decodeAudioData` against `decodeWavMono16`, same length and every sample `===`; a rejection counts as not exact. It answers the question once per page visit and needs no take.

- [ ] Unit tests: a timer stamps each step once against an injected clock and leaves unreached steps null; `browserDecodeIsExact` is true for a fake context that decodes by ÷32768, false for ÷32767, false for a wrong length, false on rejection, and asks the context once.
- [ ] Implement; add `getFrameStats`; thread `scoreTiming` into the metadata written after the rescore and on the live fallback; export and show it.
- [ ] E2e (`ear-training: saved take`): the saved take's `scoreTiming` has `shown === 'replay'`, a numeric `scoreShown` under 15 000 ms, `browserDecodeExact === true`, `liveFrames > 0`. Run on chromium, firefox, webkit. Note each engine's `scoreShown` as the before figure.
- [ ] Commit `feat: record where an Ear Training take's time to score goes`.

## Stage 1

### Task 2: `readTake` and `scoreTake`

**Files:**
- Create: `src/lib/audio/take-score.ts`, `tests/unit/audio/take-score.test.ts`
- Modify: `src/lib/diagnostics/recording-export.ts` (`replayRecording` calls `readTake`)

**Interfaces — produces:**

```ts
export interface TakeCapture {
	readings: PitchReading[]; weakReadings: PitchReading[]; onsets: number[]; duration: number;
	notches?: StretchNotch[]; alternates?: ReadingStream[];
}
export interface TakeReadContext {
	/** Which frame the take is read in (`diagnosticsReplayFrame`). */
	source: 'ear-training' | 'lick-practice' | null | undefined;
	/** Transport clock at the capture's first sample; null when the take stored none. */
	transportSeconds: number | null;
	tempo: number;
	/** Saved recording-relative onsets, used as given. */
	savedBleedOnsets?: number[];
	schedule?: BackingTrackSchedule | null; backingTrackEnabled?: boolean;
	metronomeEnabled?: boolean; metronomeDenominator?: number; metronomeGridOriginSeconds?: number;
	instrument?: Pick<InstrumentConfig, 'concertRangeLow' | 'mechanicalFloor'>;
}
export interface TakeReading extends ReturnType<typeof segmentPerformance> {
	frame: TrimmedCapture; bleedOnsets: number[] | undefined;
	/** Transport clock at the frame's first sample. */
	transportSeconds: number | null;
}
export function readTake(capture: TakeCapture, context: TakeReadContext): TakeReading;
export interface TakeScoreContext extends TakeReadContext { phrase: Phrase; swing: number; transportSeconds: number; }
export function scoreTakeReading(read: TakeReading, context: TakeScoreContext): ScorePipelineResult;
export function scoreTake(capture: TakeCapture, context: TakeScoreContext): TakeReading & { result: ScorePipelineResult };
```

Evidence order in `readTake`: `savedBleedOnsets` when defined; else the schedule's `bleedEventsIn` when `backingTrackEnabled && schedule`; else the click grid when `metronomeEnabled && transportSeconds != null`; else none. `scoreTakeReading` filters bleed when `context.schedule` is set and scores with the read's own stream.

- [ ] Unit tests, on the 2026-12-18 Step Up Blue replay (five phases) and on a one-stream capture: `scoreTake` deep-equals the sequence written out as the page has it today, for backing-schedule evidence, click-grid evidence and none; `readTake` with `savedBleedOnsets` and no instrument deep-equals `replayRecording`'s present sequence.
- [ ] Implement; switch `replayRecording`. `tests/unit/diagnostics/replay-recording.test.ts` passes untouched.
- [ ] Commit with Task 3.

### Task 3: `finishTake` and the page

**Files:**
- Create: `src/lib/audio/take-finish.ts`, `tests/unit/audio/take-finish.test.ts`
- Modify: `src/routes/ear-training/+page.svelte`

**Interfaces — produces:**

```ts
export interface TakeOutcome {
	/** Null when the replay read nothing: the live score stands. */
	score: Score | null; notes: DetectedNote[]; bleedLog: BleedFilterLog | null;
	/** Recording-relative backing onsets, saved for /diagnostics. */
	backingBleedOnsets?: number[];
}
export interface TakeFinish {
	stopped: Promise<RecordedAudio>;
	sessionId: string | undefined;
	metadata: RecordingMetadata;
	analyse(audio: RecordedAudio): Promise<TakeOutcome | null>;
	save(blob: Blob, scoringBlob: Blob | undefined, metadata: RecordingMetadata): Promise<void>;
	updateMetadata(metadata: RecordingMetadata): Promise<void>;
	/** The final score: session state and the screen (the page guards a stale take). */
	onScore(outcome: TakeOutcome & { score: Score }): void;
	/** No final score: show the live one. */
	onLive(): void;
	/** Keyed by session id, never guarded. */
	persistScore(score: Score): void;
	timer: ReturnType<typeof createScoreTimer>;
}
export function finishTake(take: TakeFinish): Promise<void>;
```

Stage 1 keeps today's order inside it: stop → (mix non-empty and a session id, else `onLive`) → save → analyse → `onScore` or `onLive` → `persistScore` → `updateMetadata`.

- [ ] Unit tests with hand-made promises: empty mix shows live and saves nothing; no scoring audio saves and shows live; a rejected or null analysis shows live; a null-score outcome shows live and still writes `backingBleedOnsets`; a score calls `onScore`, `persistScore`, then `updateMetadata` with `scoreSource: 'replay'` and the timing; `updateMetadata` rejecting does not call `onLive`.
- [ ] Implement; the page's `finishRecording` builds one take context, runs `scoreTake` for the live pass, hands the rest to `finishTake`; `rescoreFromBlob` becomes the `analyse` closure. The screen state stays in the page.
- [ ] Sandbox: full unit run, `check`, e2e `ear-training.spec.ts`, `microphone-scoring.spec.ts`, `diagnostics.spec.ts` on three engines.
- [ ] Commit `refactor: one function reads and scores an Ear Training take`.

## Stage 2

### Task 4: Samples as the capture gives them

**Files:**
- Modify: `src/lib/audio/wav.ts`, `src/lib/audio/scoring-capture.ts`, `src/lib/audio/recorder.ts`, their unit tests

**Interfaces — produces:**

```ts
/** `decodeWavMono16(encodeWavMono16(samples))`, in place. */
export function quantizeMono16(samples: Float32Array): Float32Array;
export interface ScoringAudio { blob: Blob; samples: Float32Array; sampleRate: number; }
ScoringCapture.stop(contextTime: number): Promise<ScoringAudio | null>;
RecordedAudio.scoring: ScoringAudio | null;               // `scoringBlob` stays
RecorderHandle.stopParts(): { playback: Promise<Blob>; scoring: Promise<ScoringAudio | null> };
```

- [ ] Unit tests: `quantizeMono16` equals the encode/decode round trip on 10 000 random samples, on ±1, ±0, values past ±1, NaN, and on a corpus WAV's floats; the capture's `stop` hands back the samples the worklet posted and a WAV of them; `stopParts` resolves the scoring half without the MediaRecorder's stop.
- [ ] Implement. `stop()` is `Promise.all` of the parts.

### Task 5: One worker for the page visit; the save beside the rescore

**Files:**
- Create: `src/lib/audio/take-reader.ts`, `src/lib/audio/take-reader-worker.ts`, `tests/unit/audio/take-reader.test.ts`
- Delete: `src/lib/audio/replay-take.ts`, `src/lib/audio/replay-take-worker.ts`
- Modify: `src/lib/audio/take-finish.ts`, `src/routes/ear-training/+page.svelte`, `tests/e2e/ear-training.spec.ts`

**Interfaces — produces (stage 2 form):**

```ts
export interface TakeReader {
	/** Replay a whole recording. `quantize` rounds to 16 bits first. */
	replay(samples: Float32Array, sampleRate: number, opts: ReplayOptions, quantize: boolean): Promise<ReplayResult>;
	/** Close once every pending replay has reported. */
	dispose(): void;
}
export function createTakeReader(spawn?: () => Worker): TakeReader;
```

`TakeFinish` changes: `stopped` becomes `parts: { playback; scoring }`; `analyse(audio: ScoringAudio)`. Order: analysis starts when the scoring audio is in hand; when both parts are in, the gate (mix non-empty and a session id) decides `onLive` or the save; `onScore` waits for the gate and the analysis, not the save; `updateMetadata` waits for the save.

The page: `stopParts()` before the live pass; the samples go to the reader with `quantize: true` when `browserDecodeIsExact`, else through `decodeAudioData` of the WAV with `quantize: false`.

- [ ] Unit tests with a fake worker: two replays in flight resolve to their own results; an `error` rejects the pending replays and the next `replay` spawns a new worker; `dispose` with a replay pending terminates only after it reports; a 30 s (or the take's length) silence rejects. `finishTake`: the score is shown while the save is still pending; metadata waits for the save; empty mix still shows live.
- [ ] Implement. E2e: the saved-take test names the new worker file and passes on three engines; a new test holds the IndexedDB open and sees the score.
- [ ] Commit `perf: score an Ear Training take without waiting for its save`.

## Stage 3

### Task 6: A reader that takes samples as they come

**Files:**
- Modify: `src/lib/audio/replay.ts`
- Create: `tests/integration/replay-stream.test.ts`

**Interfaces — produces:**

```ts
export interface ReplayReader {
	/** Samples held. */
	readonly length: number;
	/** Append samples. Reads as far as they allow unless `hold` is set. */
	push(chunk: Float32Array): void;
	/** Only store until `read()`. */
	hold: boolean;
	read(): void;
	/** Whether the first `count` samples held equal `samples`. */
	holds(samples: Float32Array): boolean;
	/** End at `total` samples (default: all held) and return what `replaySamples` returns for them. */
	finish(total?: number): ReplayResult;
}
export function createReplayReader(sampleRate: number, opts?: ReplayOptions): Promise<ReplayReader>;
```

`replaySamples` becomes `createReplayReader` + one `push` + `finish`. Past the end: attacks are kept by block (`start + 128 <= total`), frames by window (`start + fftSize <= total`). With `windowAnchor: 'end'` and samples held past `total`, `finish` re-reads from the start (an attack in the straddling block could have reset a kept frame's stabilizer).

- [ ] Integration test, every WAV under `tests/fixtures/recordings` and `recorder-baseline`: chunks of random size (seeded), with up to 4096 extra samples pushed past the end, deep-equal `replaySamples` of the recording at five phases; the same with `hold` until half-way. A targeted case: a click placed in the final partial 128-sample block. End-anchored with overrun equals the one-piece replay.
- [ ] Implement. The whole unit and integration suite passes with no expected value edited.

### Task 7: The schedule as data

**Files:** Modify `src/lib/audio/backing-track-schedule.ts`, its unit test.

```ts
export interface BackingScheduleData { notes: BackingScheduleNote[]; transientOnsets: number[]; loopSeconds: number | null; offsetSeconds: number; }
BackingTrackSchedule.data: BackingScheduleData;
export function scheduleFromData(data: BackingScheduleData): BackingTrackSchedule;
```

- [ ] Unit test: for a looped and an unlooped schedule, `scheduleFromData(structuredClone(schedule.data))` gives the same `activeMidiAt` and `bleedEventsIn` over a sweep of times.
- [ ] Implement: `buildSchedule` computes the data and returns `scheduleFromData(data)`.

### Task 8: Chunks from the capture

**Files:** Modify `src/lib/audio/scoring-capture-worklet.js`, `src/lib/audio/scoring-capture.ts`, `src/lib/audio/recorder.ts`, `tests/unit/audio/scoring-capture.test.ts`, `tests/unit/audio/recorder.test.ts`.

```ts
createScoringCapture(source, context, onChunk?: (chunk: Float32Array, offset: number) => void);
createRecorder(micSource, programGain, audioCtx, options?: { onScoringChunk?: (chunk: Float32Array, offset: number) => void });
// worklet: start message { type: 'start', frame, chunk?: 2048 }; posts { chunk, offset } as each fills
```

- [ ] Unit tests (the worklet's processor run in Node as its existing test does): with `chunk` set, the posted chunks laid end to end equal the start of the final recording, zeros for frames before a late start included; without it, no chunk is posted; a chunk message does not end `stop()`; a chunk after `stop()` is ignored.
- [ ] Implement.

### Task 9: Read and score in the worker, during the take

**Files:**
- Modify: `src/lib/audio/take-reader.ts`, `src/lib/audio/take-reader-worker.ts`, `tests/unit/audio/take-reader.test.ts`, `src/lib/audio/take-finish.ts`, `src/routes/ear-training/+page.svelte`, `tests/e2e/ear-training.spec.ts`
- Create: `src/lib/audio/take-reader-core.ts` (the worker's logic, plain, Node-tested), `tests/integration/take-reader-core.test.ts`

**Interfaces — produces:**

```ts
export interface TakeScoringContext {   // plain data
	phrase: Phrase; tempo: number; swing: number; transportSeconds: number;
	schedule: BackingScheduleData | null; metronomeEnabled: boolean; metronomeDenominator: number;
	instrumentId: InstrumentId;
}
export interface TakeWorkerResult { outcome: TakeOutcome; streamed: boolean; worker: { read: number; scans: number; score: number }; }
export interface OpenTake {
	push(chunk: Float32Array, offset: number): void;
	/** The player came in: read what is held and keep reading. */
	enter(): void;
	/** The take ended. `samples` is the whole recording; `quantize` as in stage 2. */
	finish(samples: Float32Array, quantize: boolean, context: TakeScoringContext): Promise<TakeWorkerResult>;
	/** Nobody came in. A take that has finished is never dropped. */
	drop(): void;
}
TakeReader.begin(sampleRate: number, opts: ReplayOptions): OpenTake;
// take-reader-core.ts
export function createTakeCore(): { handle(message: TakeMessage): Promise<TakeReply | null> };
```

The core at `finish`: quantize when asked; if the reader's samples equal the recording (a missing tail is pushed), `finish(total)` and `streamed: true`; if a chunk arrived out of place or any sample differs, a new reader over the whole recording and `streamed: false`; then `scoreTake` with `source: 'ear-training'` and the schedule rebuilt from its data.

- [ ] Integration tests for the core on three corpus takes with their exports' context: streamed in 2048-sample chunks with `enter` part-way, the outcome deep-equals `scoreTake` over `replaySamples` of the recording; a dropped chunk, a chunk out of order and a recording that differs in one sample each give the same outcome with `streamed: false`; two takes open at once keep apart; a dropped take frees its samples; `finish` on a take that was never entered reads it whole.
- [ ] Unit tests for the reader over a fake worker: `drop` after `finish` sends nothing; `dispose` waits for a finished take; a dead worker rejects open takes and `begin` spawns anew.
- [ ] Implement; the page opens a take when the capture is armed, forwards chunks, calls `enter` at the first confident reading, `finish` at the end, `drop` when an armed window is abandoned. Everything that crosses is a `$state.snapshot`.
- [ ] E2e, three engines: the saved take has `scoreTiming.streamed === true` and `scoreShown` under 3000 ms; Stop pressed straight after a take still leaves `scoreSource: 'replay'` on it. Real-time suite on both sandbox VMs.
- [ ] Commit `perf: read an Ear Training take while it is played`.

### Task 10: Documents

- [ ] AGENTS.md: one section on the take reader (what streams, the guard, what stays the source of truth, the decode test, where the timing is shown). Design doc: status and the two changes of mechanism (the decode test once per visit; the e2e proof by `streamed`). Session log, observations, memory.
- [ ] Commit, rebase, push to dev.
