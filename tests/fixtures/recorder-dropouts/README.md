# Takes with audio missing from a held note

Failures of `tests/e2e/record-lick.spec.ts` ("even triplets"), 2026-12-16, in the Linux sandbox on Chromium. The microphone is synthetic: C4 E4 G4 F4 and a D4 held for two beats, at 80 BPM. Each file is the recorder's own audio from the entrance on, cut at 3.4 s (silence after that). Each was saved with a sixth note.

| File | What the stream lost | Saved as |
|---|---|---|
| `even-triplets-block-dropout.wav` | 2.5191–2.5249 s: a cut, a blank 128-sample block, a cut | an extra D4 at the release (3.10 s) |
| `even-triplets-packet-dropout.wav` | 1.8700–1.8800 s: 441 zeros put in; the tone resumes where it stopped. A 128-sample one at 1.01 s too | the D4 in two, at 1.95 s |
| `even-triplets-cut-and-packet-dropout.wav` | 2.4204 s: 128 samples dropped; 2.4233 s: 512 zeros put in. 441 zeros at 0.28 s too | the D4 in two, on beat 4 (at 4 of 7 frame phases) |
| `even-triplets-two-dropouts.wav` | 2.0300 s: 441 zeros put in; 2.4001 s: 128 samples dropped; 2.4030 s: 128 zeros put in | the D4 in two, on beat 4 |

Replayed by `tests/unit/audio/recorder-dropouts.test.ts`.
