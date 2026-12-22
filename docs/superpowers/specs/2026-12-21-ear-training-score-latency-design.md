# Ear Training: time from the end of a take to its score — Design

**Date:** 2026-12-21
**Status:** Stages 0–3 approved (Andy, 2026-12-21) and built the same day. Sandbox, the saved-take browser test, take end to score on screen: Chromium 1470 ms before and 112 ms after, WebKit 1611 ms and 134 ms. Stage 4 left for later. Task plan: `docs/superpowers/plans/2026-12-21-ear-training-score-latency.md`.

**Found while building:** the browsers do not decode a 16-bit WAV alike, and only Linux WebKit decodes it as the app's own decoder does (Firefox divides a positive value by 32767; Chromium multiplies it by a single-precision 1/32767). "Deliberate small difference 2" below assumed they would agree. They do not, so the worker reads the capture's samples through a table of the browser's own decode, learned once per visit, and every browser scores the numbers it scored before. Reading the app's numbers everywhere is a decision still to be made.

**Changed after approval, in mechanism only:** the browser-decode check is one test per page visit that also gates the direct path at run time (stage 0 and stage 2 below), so stage 2 does not wait on a session in each browser; the corpus tests' helpers are left as they are (stage 1).

## Goal

After a take ends, the score should appear at once. Today it appears after about a second of computing plus several waits that are not computing. Each accuracy fix since November added to it: the five-phase vote (2026-12-18), the fine pitch track (2026-12-19), two sample scans (2026-12-16, 12-18, 12-20), the 128-placement attack detector (2026-12-17).

Two constraints, both Andy's:

1. No detection rule, threshold or score changes. The same recording gives the same notes and the same score as today, in the app, on /diagnostics and in the test corpora.
2. The code gets simpler where that costs nothing in behaviour.

## What happens today

The score on screen is not the live score. `finishRecording` in `src/routes/ear-training/+page.svelte` scores the live frames for a provisional result (saved at once, never shown), then replays the microphone recording for the score the player sees. From the end of the take, in order, each step waiting for the one before:

| # | Step | Where | Measured |
|---|------|-------|----------|
| 1 | Live pass: trim, segment one stream, score; `recordAttempt` writes progress | main thread | 2–3 ms for the segmenting; the progress write not measured |
| 2 | Stop both recorders: the MediaRecorder (listening mix) and the PCM capture, then encode the PCM as a WAV | main + audio thread | not measured (browser) |
| 3 | `await saveRecording`: open IndexedDB, read both blobs, write, prune | main | not measured (browser); up to 3 s when the open is blocked |
| 4 | Read the WAV blob back, `decodeAudioData`, copy the channel | main | not measured (browser) |
| 5 | Start a new worker, load its modules and Pitchy | worker | not measured (browser) |
| 6 | Attack pass over the recording | worker | 1–9 ms |
| 7 | Five pitch passes, one per frame phase | worker | 780–1440 ms |
| 8 | Stretches and the two sample scans (level, upper band) | worker | 26–43 ms |
| 9 | Copy the result to the page (424–651 KiB as JSON) | both | 2 ms |
| 10 | Trim, segment five streams, vote, bleed filter, score | main thread | 4–13 ms |
| 11 | Show the score | main | — |

Measured on 2026-12-21 in the test sandbox (Docker Desktop on this Mac, two CPUs, Node 22) on seven microphone-only takes from the corpus, 3.9–6.6 s of audio each, warm, by a throwaway test that is not in the repository. The rescore and the save run only when the listening mix came back non-empty (`blob.size > 0`, a rule from when the rescore read that file). With an empty mix the live score is shown and nothing is saved.

Steps 6–10 together: **810–1490 ms**, about 210 ms per second of audio. A first run in a fresh process is 2–10% slower.

One pitch pass costs 156–288 ms (40–44 ms per second of audio). Inside a pass, on the 2026-12-18 Step Up Blue take (179 ms): Pitchy's pitch pick 65, timbre 24, shape scan 20, upper-band filter 18, fine pitch 21, lock tests 0–33 depending on the instrument's band, the rest (band-floor filter, level loops, window copy) about 27.

### Findings

- **The five pitch passes are 96% of the computing.** Everything else in steps 6–10 is under 70 ms together.
- **The passes can run before the take ends.** Each frame is a function of its 4096 samples, the attacks found before it and the octave stabilizer's state. The attack detector reads the samples in order. Nothing in a pass needs audio that has not been played yet. Only the last frames, the two scans and the segmenting need the end of the take.
- **Steps 2–5 wait for things the score does not need.** The rescore needs the microphone PCM only. It waits for the MediaRecorder to stop, for the take to be saved, and for a WAV that was encoded a moment earlier to be decoded again.
- **A new worker is started for every take.** Its modules load each time.
- **The code comment says the rescore takes "~200–500 ms".** That was true in November.
- **The next call starts one bar after the take ends and decides retry or advance from whatever score has landed.** One bar is 2.4 s at 100 BPM and 1.5 s at 160. With a long take at a fast tempo the decision can be made on the provisional score while the screen shows the final one. A fast score removes that case.
- **There is no dead code to remove.** A reference count over the scoring modules found none. The simplification available is structural: the sequence trim → bleed evidence → segment → bleed filter → score is written out by hand twice in the page and again in the helpers of three corpus test files, and its first three steps once more in `replayRecording` (`src/lib/diagnostics/recording-export.ts`, which reads a take without an instrument and does not score it); `rescoreFromBlob` takes eleven positional arguments; `finishRecording` is 250 lines doing six jobs. `note-segmenter.ts` is 5,181 lines, half of them comments, with one function of 886 lines.

## Approaches considered

1. **Read the take while it is played (chosen).** The capture streams its samples to one long-lived worker, which runs the attack detector and the five passes as the samples arrive. At the end of the take only the tail is left. The wait stops growing with the length of the take and with the number of phases.
2. **Five workers at the end of the take, one pass each.** About 1.0–1.5 s becomes about 0.25–0.35 s on a machine with five free cores. Still grows with the take, needs five workers and five copies of the modules, and gains nothing on a two-core device.
3. **Fewer phases** (`REPLAY_VOTE_PHASES` 5 → 3). 40% less computing. It changes what the vote decides, so it is Andy's dial and not a refactor. With approach 1 the vote's cost leaves the wait altogether.
4. **Cheaper passes.** The savings that keep every number identical are small (allocations). The larger ones (filtering the bands once for all overlapping windows, a cheaper pitch pick) move measures that the rules' thresholds were fitted against on the corpus. Not proposed. After approach 1 the cost of a pass no longer shows in the wait.

## The design

Four stages. Each is shippable alone and leaves the scores as they are.

### Stage 0 — Record where the time goes

The browser steps above are not measured, and the sandbox is not Andy's Chrome, Firefox or Safari.

- Stamp each stage of a take with `performance.now()`: take ended, recorders stopped, saved, analysis started, analysis done, score shown.
- Save the stamps in the take's metadata beside `captureTiming` (a new optional `scoreTiming`), show them on /diagnostics and include them in the corpus export.
- With them, the live detector's frame count over the take (its frames per second), so a later stage that slows the page's own frames shows up in the record.
- Once per page visit: whether the browser decodes a 16-bit WAV to exactly `decodeWavMono16`'s numbers, tested on a WAV that holds every one of the 65,536 values at the context's rate. The answer is saved with each take's timing. (First written as a comparison on every take that stage 2 would wait for. A test of every value answers the same question without a take, and stage 2 can then read the answer at run time: see there.)
- An e2e assertion on the total with a generous bound, so a later change that puts a wait back fails a test.

This is the before-and-after record for every later stage, taken from real sessions.

### Stage 1 — One function scores a take (simplification, no behaviour change)

- Two pure functions in `src/lib/audio/` (`scoring/` takes no audio imports), so the sequence is held once. `readTake` (working name): trim to the performance (when asked) → bleed evidence (from a schedule, from saved onsets, or the click grid) → `segmentPerformance`, with or without an instrument. `scoreTake`: `readTake` → bleed filter → `runScorePipeline`. Input: the capture (readings, weak readings, onsets, duration, and for a replay its notches and alternates) and one context object (phrase, tempo, swing, transport stamp, backing schedule, metronome settings, instrument). Output: the notes, the bleed evidence used, the trim offset, the stream the vote chose, and from `scoreTake` the pipeline result.
- Callers: the page's live pass and rescore (`scoreTake`), `replayRecording` in `recording-export.ts` (`readTake`, without an instrument, as now), Each passes what it passes now; where the live pass and the rescore differ today (how they decide that backing was on), each keeps its own input. The corpus tests' helpers and the dated regression blocks stay as written: an export's `context.transportSeconds` already holds the trim and the app's raw stamp does not, so they are not the same sequence.
- The page: `rescoreFromBlob`'s eleven arguments become one take context, captured once when the take ends. Saving and rescoring move out of `finishRecording` into a plain module that returns the final score, testable in Node. The page keeps the state the screen reads.
- Not in this stage: `note-segmenter.ts` itself (stage 4).

Proof: the unit, integration and e2e suites pass with no expected value edited.

### Stage 2 — Stop waiting for what the score does not need

- **One worker per page visit**, started when the microphone is prepared. It keeps its modules, Pitchy and its compiled code between takes. Leaving the page closes it only after every finished take has reported: today nothing cancels a finished take's rescore, and its final score is written to the session row and the recording's metadata even after Stop or a navigation. That stays so.
- **The PCM goes to the worker as it comes from the capture.** No encode → blob → decode → copy on the way to the score. The worker rounds each sample to 16 bits by `encodeWavMono16`'s own formula and back by `decodeWavMono16`'s, so it reads the numbers the saved WAV holds, which are the numbers /diagnostics and the corpus tests read. This path is taken only in a browser that passed stage 0's decode test, where it is the same numbers the page reads today. In a browser that did not pass, the page keeps today's route for the samples (the WAV through `decodeAudioData`), and nothing else in this stage changes.
- **Saving runs beside the rescore, not before it.** The MediaRecorder's stop, the WAV encoding and the IndexedDB write start at the same moment as the analysis. The metadata update that follows the rescore waits for both.
- **The empty-mix rule stays.** The final score is shown once the MediaRecorder has stopped and its mix is known to be non-empty; with an empty mix the live score is shown and nothing is saved, as today. The analysis does not wait for that answer, only the showing does. Stage 0 records what the stop costs in each browser. Dropping the rule would be a change of behaviour and is not proposed here.
- **The capture is stopped first, the live pass runs after.** Today the live pass and the progress write run before the recorders are told to stop.

The score still comes from the same replay of the same samples. If the worker fails or does not answer, the provisional live score is shown, as today.

### Stage 3 — Read the take while it is played

- **Capture.** `scoring-capture-worklet.js` keeps its whole recording as now, and also posts each 2048 samples (46 ms) as they fill, only when the start message asks for it: Lick Practice shares this capture and does not. `scoring-capture.ts` today treats any message without the whole recording as a failed capture, so it learns the new message first. The page forwards each chunk to the worker. (Handing the worklet a port straight to the worker is the alternative; it saves about twenty small page tasks a second and needs a port transfer into the audio thread that all three engines would first have to be shown to support. Start with the forward.)
- **Worker.** `replaySamples` is split into a reader that takes samples as they come: it advances the attack detector, then each of the five phase streams as far as the samples and the attacks allow, with the same loop bodies and the same stabilizer resets. `replaySamples` becomes that reader fed the whole recording in one piece, so the offline path, /diagnostics, the recorder and every corpus test run the same code. The attack detector is fed the same 128-sample blocks from sample zero with the same time expression as now. Each take gets an array of its own: the sample scans cache a recording's filtered bands by the array's identity.
- **End of the take.** The capture's final message carries the whole recording, as today. The worker compares it with what it was streamed (length and every sample). When they match, it reads the few frames left, drops anything read past the end by `replaySamples`' own loop bounds (an attack found in the last, partial 128-sample block has a time inside the recording and does not exist in a one-piece replay), then runs the octave-attack pass, the stretches, the two scans, and `scoreTake`. When they do not match (a chunk lost, a late start), it reads the final recording from the start, as in stage 2. A streaming fault costs time. It cannot change a score.
- **Scoring in the worker.** The worker returns the score, the notes, the bleed log and the bleed evidence. The page shows them. The backing schedule crosses as plain data (its notes, transient onsets, loop length and the loop offset, which `buildSchedule` keeps private today) and is rebuilt by the same function on both sides. The phrase and everything else that crosses is a plain snapshot.
- **Until the player comes in** the worker only stores samples. At the first confident live reading the page tells it to start, and it catches up while the player plays. A window nobody plays in costs no analysis.
- **A window nobody entered** (Stop while waiting, a new call) tells the worker to drop it. A take that has ended is never dropped: it reports, whatever the page does next.

Expected wait after the take ends, at sandbox speed: the last frames about 10 ms, the scans 26–43 ms, segmenting and scoring 4–13 ms. **About 50–70 ms in place of 810–1490 ms**, and none of steps 2–5.

Cost while the player plays: five passes are about 0.2 s of computing per second of audio at sandbox speed, a fifth of one core, off the main thread. A device too slow to keep up finishes after the take, never later than today.

### Stage 4 — The segmenter file (optional, no speed gain)

Split `note-segmenter.ts` by concern into a folder (onsets and the click grid; pitch-change splits and boundary runs; lock folds; octave artefacts and merges; the re-articulation tiers, one function per tier called in today's order; stretches; ghost notes), with no line of logic changed, and give `segmentNotes` and `findReArticulationsInSegment` named options in place of ten and seven positional arguments. Shared small helpers written twice (`biquad`, `foldToward`) move to one place.

This is a move, checked by the survey earlier segmenter changes used: both corpora at five frame phases, both clocks, trimmed and untrimmed, with and without worklet onsets, every note, onset, duration and cents value identical. It touches every reference to the file in AGENTS.md and the memory notes. Recommended after stages 0–3 have run in real sessions, so that if a score ever moves it is clear which change moved it.

## What does not change

- Every detection rule and threshold; the five-phase vote; the sample scans; the fine pitch track.
- What is saved: the listening mix, the microphone WAV, the metadata, the capture timing.
- The fallback: no microphone PCM, an empty listening mix, a failed worker or a silent replay shows the provisional live score.
- A finished take's final score reaches its session row and its saved metadata even when the player has stopped or left the page.
- When a take ends: the phrase's length plus two beats from the first performance-level reading, or two seconds of silence.
- Lick Practice, Tune Practice, the recorder, /diagnostics results.
- The provisional score still feeds `recordAttempt` and the level signal; the final score still corrects the session row.

## Deliberate small differences

1. **The recording ends a few milliseconds earlier** (stage 2): the capture is stopped before the live pass and the progress write, not after. Only trailing silence gets shorter. The amount is whatever stage 0 measures for that step.
2. **The page reads the 16-bit samples by the app's own decoder**, not the browser's (stage 2). It does so only where stage 0's test showed the two give the same numbers, so no browser's scores move. A browser that fails the test keeps its own decoder and loses only the streaming of stage 3; its takes say so in their timing, and that is then a finding to bring back.

## Verification

| Stage | What proves it |
|-------|----------------|
| 1 | Whole unit, integration and e2e suites, no expected value edited. `npm run check`. |
| 2 | New unit test: the worker's rounding equals `decodeWavMono16(encodeWavMono16(x))` on random and corpus samples. E2e per engine: the browser's WAV decode equals the app's. E2e: a take's score appears while its save is held back. The existing "rescored in a worker with the band playing" test, updated for the worker's name. |
| 3 | New integration test: the streaming reader, fed every corpus recording in random chunk sizes and with samples past the end, returns exactly what `replaySamples` returns for it (every reading field, onset, notch and alternate). A targeted case for an attack in the last partial block. New unit tests: a dropped chunk falls back and gives the same result; a take that ended still reports after Stop and after the page is left; Lick Practice's capture posts no chunks. E2e per engine: the saved take's timing says it was read from the stream, which means the worker found its streamed samples equal to the whole recording; with the reader proven equal to the one-piece replay in Node, that is the same result. The frame-phase sweep and both corpora unchanged. |
| all | Stage 0's stamps from Andy's sessions on dev, before and after each stage. The real-time e2e suite on both sandbox VMs, since a busy worker shares the CPU with the takes it plays. |

Every test runs in the Linux sandbox. Native Safari is checked only in a session Andy arranges.

## Risks

- **CPU during takes in the e2e suites.** The mock microphone is a full-scale oscillator, so every frame is confident, the dearest case. Five passes beside a WebKit page on a two-CPU container may disturb the real-time takes. Measured in stage 3 before anything ships.
- **CPU during takes on a slow device.** The page's own live frames end the take and give the provisional score that moves levels. Stage 3 ships without pacing. Stage 0's frame-rate record shows whether the live frames slowed; if they did on any device Andy plays on, the worker is made to yield between chunks and fall behind, which the design allows since the tail is finished after the take.
- **Chunks from the audio thread.** A posted chunk is an allocation there, as the capture's one-second blocks already are. The final whole-recording message stays the source of truth.
- **Two changes at once.** Stages ship one at a time, each with its timing record.

## Not in this plan

- **Level progression from the final score.** Today levels move on the provisional live score, because the final one used to arrive late. Once it arrives in a tenth of a second the attempt could be recorded once, with the final score. That changes which number moves a level, so it is Andy's decision.
- **The wait before scoring starts.** Two beats of grace after the phrase's time is 1.2 s at 100 BPM, more than the computing. Changing it changes when a take ends.
- **Lick Practice and Tune Practice.** They score live frames because a replay came 0.3–1 s too late for their decisions. A reader that finishes with the window removes that reason. A separate piece of work.

## Left to the builder

Names of the new modules and messages; the chunk size; whether stage 2's reordering is worth it if stage 0 shows the live pass under a few milliseconds; how the worker reports its own stage times; the order of commits inside a stage.
