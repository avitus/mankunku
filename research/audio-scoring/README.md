# Audio-domain lick comparison — research spike (2026-10-07)

**Question.** Lick scoring is note-based (readings → segmentation → DTW pairing
→ per-note pitch/rhythm). It is a recall measure: extra notes are free and one
false note can re-pair its neighbours. Would an additive signal computed
*in the audio domain* — comparing the recorded take with a rendering of the
expected lick — track "sounds correct" better, or usefully beside it?

**Status.** Research only. Nothing in `src/` imports this and nothing here
imports `src/` (two formulas are copied and cited at their use sites). The
verdict and numbers are in [REPORT.md](REPORT.md).

## Layout

- `harness/takes.py` — loads a take (WAV + diagnostic JSON) and its expected
  notes from `savedScore.noteResults[].expected`; `takes/expected-overrides.yaml`
  covers the four corpus takes without a saved score.
- `harness/render.py` — two renderings of the expected line: the app's own
  tenor samples (`static/samples/tenor-sax`, forte layer, tuning corrections
  parsed from `sample-maps.ts`) and a timbre-free harmonic tone.
- `harness/features.py` — band-pass, chroma, harmonic-salience semitone map,
  onset-strength envelope, pyin f0; "sounding" is gated on 250–5000 Hz (the
  segmenter's click-immune band) at −30 dB relative to the take.
- `harness/metrics.py` — M1 raw cross-correlation, M2 onset-envelope
  cross-correlation, M3 chroma similarity (no warp / banded DTW), M4 the same
  on the semitone map (register-aware), M5 frame-level pitch coverage
  (the app's own audio check, `src/lib/scoring/frame-coverage.ts`, read from
  pyin frames: precision, per-note recall, F1).
- `harness/prod_import.py` / `harness/prod_eval.py <folder>` — pull and score
  production takes (E5); the evaluator runs own-lick scoring over any take
  folder (`prod`, `firefox`).
- `harness/firefox_import.py <idb copy>` — decode a Firefox profile's
  IndexedDB copy of `mankunku-audio[:uid]` (Snappy + SpiderMonkey structured
  clone, inline ArrayBuffer audio or Blob payloads in `<db>.files/`) into `takes/firefox/`: every stored
  recording with its RecordingMetadata, which includes the lick-practice
  windows the cloud never sees. A take saved from 2026-11-16 is written
  from its microphone-only capture, the audio the app scores, and the rest
  from the playback mix (`context.scoringAudio`). `--account <uid>` reads
  one account's database and `--instrument` names the horn of takes that
  stored none (before 2026-12-16): one account per horn, so import each
  account by itself. A run adds its rows to the `truth-firefox.yaml` beside
  `--out` (`takes/truth-firefox.yaml` by default) and replaces only the rows
  of the takes it wrote, so the Safari import and each account's run can
  share one folder. A WAV already there is kept when the JSON beside it
  names the same recording and the same audio, and written again when the
  audio differs or no JSON says whose it is. A take whose file name holds
  another recording is skipped, with nothing written, so no take replaces
  another's files or truth row; a take naming an instrument the importer
  does not know is skipped too, and the run goes on. Run one import at a
  time into a corpus: two at once each read the truth file, and the later
  write wins.
- `harness/safari_import.py <WebKit copy>` — the same import from Safari's store: a
  Finder copy of `~/Library/Containers/com.apple.Safari/Data/Library/WebKit`, made
  with Safari quit. Reads only the Mankunku sites in it (`--host`, `--account`),
  decodes WebKit's serialised records (format version 15; anything else is refused)
  and writes takes through `firefox_import.write_takes`, in the same form.
  `harness/safari_import_selftest.py` is its check, no audio needed.
- `harness/firefox_import_selftest.py` — the importer's own check, no audio
  needed: an inline record and one Firefox moved to a side file both load,
  and the writer both imports share keeps a WAV, skips a take and merges
  the truth rows as described above.
- `harness/evaluate.py` — E1 discrimination (own lick vs transpositions and
  other licks), E2 agreement with the per-take truth, E3 named cases,
  E4 controlled perturbations. Writes `results/`.
- `harness/selftest.py` — invariants every metric must hold (self-similarity,
  lag recovery, semitone and octave sensitivity, cross-timbre, trailing extra,
  M5's app rule: release credit, window, per-note recall).
- `harness/inspect_take.py <id>` — spectrogram + expected roll + f0 overlay.
- `takes/truth.yaml` — what each take actually sounded, as pinned by its
  fixture test; `takes/downloads/` — Andy's diagnostic exports that never
  became fixtures; `takes/prod/` — further production takes.
- **The take folders are not in git.** `takes/downloads/`, `takes/firefox/`
  and `takes/prod/` hold recorded audio and session data from Andy's account,
  so they are gitignored and were removed from the public history
  (2026-10-08). They live only on Andy's machine; a fresh clone has the
  truth and override YAML but cannot re-run the evaluation without them.

## Run

```sh
cd research/audio-scoring
uv sync                                   # uv-managed Python 3.12 (pyenv's lacks _lzma)
mkdir -p cache/tenor                      # gitignored; ffmpeg won't create it
for f in ../../static/samples/tenor-sax/*.ogg; do   # decode the Opus samples once
  ffmpeg -v error -y -i "$f" -ac 1 -ar 48000 -f f32le "cache/tenor/$(basename "$f" .ogg).f32"; done
uv run python -m harness.selftest
uv run python -m harness.evaluate         # ~20 min, both renderers, E1–E4
uv run python -m harness.inspect_take 2026-10-06-fats-navarro-wail-a
```

## TypeScript research reports

The dedicated Vitest configuration runs three historical report generators in an isolated Linux checkout with the private inputs present. Run `npx vitest run -c research/audio-scoring/ts/vitest.config.ts` from the repository root in that environment. The standard test sandbox omits gitignored recordings.

- The two tuning-cue reports read `takes/prod/raw/session_results.json` under this research directory, or the path in `PROD_ROWS`. Vitest skips them when that file is absent.
- The scorer-variant CSV requires the original production rows and the Firefox JSON exports in `takes/firefox/`. It checks that the historical corpus produces more than 2,000 CSV rows. An incomplete checkout cannot regenerate this comparison.

The [research report](REPORT.md) preserves the measured results.
