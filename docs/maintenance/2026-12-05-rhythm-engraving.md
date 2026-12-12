# Shared rhythm engraving

WJD 325-49 exposed two shared notation defects: a quarter triplet crossed the ii/V barline without a tied split, and incomplete/mixed triplets were emitted as bare fractional ABC lengths. The melody voice had 4⅓ beats in the first bar and 3⅔ in the second. The defect was in engraving; the stored timing and playback data did not need to change.

## Implementation and shared-function review

Both `phraseToAbcWithMap` and `tuneToAbcWithMap` now use `music/rhythm-notation.ts`. It owns display-only gap filling, rest grouping, barline and glyph splitting, duration formatting, beam planning, and explicit triplet ratios/member counts. Existing rhythm helper exports remain available from `notation.ts` for editor callers.

Splits retain their original source index so both glyphs select the same stored note. Attack articulation and accidental reminders stay on the first fragment; glissandi and outgoing ties stay on the last. A continuation uses the original attack's harmonic spelling. No stored note, recorder fit, performed onset, or played duration is rewritten. The layer preserves genuine dotted notes, complete and mixed triplets, offbeat triplet entrances, pickup prefixes, and whole-bar rests in irregular meters.

The duplication review also covered pitch spelling, articulation conversion, accidental state and anchor emission. Pitch policy and articulation conversion already have shared helpers. The layouts retain their own token/anchor orchestration because tunes additionally carry chord slots, silent-bar slashes, section/repeat/ending boundaries and system reflow. Those responsibilities were not folded into the rhythm layer.

## Regression coverage

- `rhythm-notation.test.ts` parses both entry points with abcjs and checks bar durations for crossing notes/rests, mixed triplets, complete triplets, dotted figures, long ties in 4/4, 3/4 and 6/8, pickup boundaries, gaps, sixteenth triplets, and consecutive offbeat triplets. A combined-grid matrix checks 143 entrance/length pairs through both paths. It also checks source-index continuity, decorations and enharmonic spelling across ties.
- `lickbrowser/rhythm.test.ts` checks WJD 325-49 as three complete 4/4 bars in both paths, its duplicated anchor for the tied source note, and the original measured performance offsets/durations. Existing WJD 1-63/1-96 and whole-corpus fitting checks remain in place.
- `lickbrowser.spec.ts` checks the actual WJD 325-49 SVG: 22 note fragments, three triplet groups and one tie, and captures the corrected score.

## Local validation

All execution used disposable Linux Docker sandboxes; no CircleCI jobs were requested. The dev submission uses `[skip ci]` to prevent a branch push from starting CI.

Final targeted run: 62 files / 1,179 tests passed. It includes all music, notation, lickbrowser and step-entry suites, recorder rhythm and its 64-output comparison fixture, notation integration, and the real-audio recorder baseline. Artifacts: `test-results/sandbox/mankunku-test-35b48b29-ce3b-4fbe-b010-70c299fc5037/`.

Chromium run: 27 of 28 passed across lickbrowser, recorder, recorder-to-editor pitch, and tune editor entry. The live swung-eighth recorder case initially saved an extra final attack. Its exact assertions were retained. In a separate Docker Desktop Linux sandbox, the unchanged dev engravers from `c3bf7db3` passed the case twice; the updated engravers also passed twice, sequentially with one worker and no retries. This establishes a non-reproducing intermittent failure in that run, not a proven cause. The fixed-audio baselines and saved performance timing checks passed throughout. The later offbeat-group refinement only changes engraving; its new regression and the affected suites passed in the final targeted run.

Browser artifacts: `test-results/sandbox/mankunku-test-0f3f77ee-9793-4b5c-89b0-dee859c0b2ae/`, `test-results/sandbox/rhythm-live-baseline/`, and `test-results/sandbox/rhythm-live-updated/`.

After the offbeat-group refinement, all three WJD browser scenarios passed again on the final engraving code (`test-results/sandbox/rhythm-final-scores/`). Final Svelte/TypeScript checking reported zero errors and warnings. The local docstring audit covered 22/22 changed functions; its sandbox used a synthetic Git baseline solely to supply the diff because normal sandbox snapshots deliberately omit Git metadata.

The full local unit/integration sweep completed with 632 files passing: 9,843 tests passed and 40 existing expected failures. Artifacts: `test-results/sandbox/mankunku-test-cb34ed77-b0bb-4e2a-ac38-ca087312c87f/`. Its snapshot preceded the final one-line offbeat-group refinement; the final 62-file regression run and three WJD browser scenarios above cover that refinement. No expected-failure markers were added or changed.

Before submission, dev advanced to `de009d2e` with the separate audio-pipeline consolidation. The worktree fast-forwarded without conflicts and the full 62-file / 1,179-test targeted set passed again on that combined base, including real-audio recorder replay (`test-results/sandbox/mankunku-test-3fad2d9a-5456-4315-9cc0-9a2ea8d60eb4/`). The earlier full-suite and isolated baseline comparisons above are explicitly against the preceding base, not claimed as combined-head runs.

Final combined-base check: zero Svelte/TypeScript errors or warnings, followed by seven Chromium scenarios passing without retries. These cover all three WJD scores, recording/saving straight and swung eighths and even triplets, and recorded tenor register/key transfer into the editor. Artifacts: `test-results/sandbox/rhythm-combined-browser/`. This run used one worker in the otherwise idle local sandbox; the earlier intermittent live-recorder failure did not recur.
