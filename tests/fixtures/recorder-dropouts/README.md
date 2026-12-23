# Takes with audio missing from a held note

Replayed by `tests/unit/audio/recorder-dropouts.test.ts`. The microphone in these browser tests is a second `AudioContext` feeding a `MediaStream`, and in the Linux sandbox on Chromium that stream loses audio in two ways, measured on every event in these files:

- **A packet of zeros put in.** The tone resumes where it stopped, so everything after is later by the length of the zeros (441 samples, 10 ms).
- **A skip ahead.** The stream skips 128 samples or 512, plays one 128-sample block, is silent for as many samples as it skipped, and is then back on its own timeline.

## Even triplets

Failures of `tests/e2e/record-lick.spec.ts` ("even triplets"), 2026-12-16. C4 E4 G4 F4 and a D4 held for two beats, at 80 BPM. Each file is the recorder's own audio from the entrance on, cut at 3.4 s (silence after that). Each was saved with a sixth note.

| File | What the stream lost | Saved as |
|---|---|---|
| `even-triplets-block-dropout.wav` | 2.5191 s: 128 samples skipped, one block, 128 zeros (2.5220–2.5249 s) | an extra D4 at the release (3.10 s) |
| `even-triplets-packet-dropout.wav` | 1.8700–1.8800 s: 441 zeros put in. A 128-sample run at 1.01 s too | the D4 in two, at 1.95 s |
| `even-triplets-cut-and-packet-dropout.wav` | 2.4204 s: 512 samples skipped, one block, 512 zeros (2.4233–2.4349 s). 441 zeros at 0.28 s too | the D4 in two, on beat 4 (at 4 of 7 frame phases) |
| `even-triplets-two-dropouts.wav` | 2.0300 s: 441 zeros put in; 2.4001 s: 128 samples skipped, one block, 128 zeros | the D4 in two, on beat 4 |

The third row said "128 samples dropped; 512 zeros put in" until 2026-12-22. Measured again: the block after the cut is 61.5 samples on in the D4's cycle of 150.2, which is 512 samples and not 128, and the tone after the zeros continues the tone from before the cut.

## A held C3

Takes of `tests/e2e/recorder-editor-pitch.spec.ts` ("preserves the recorded tenor register and written key in the editor"), 2026-12-22: a steady concert C3 (130.8 Hz) that sounds from before the count-in to the end, at 100 BPM. Each file is the whole capture the transcription was handed: it starts 0.25 s before the entrance, and the tone is already sounding at its first sample, so the take holds one note and no attack. Times are from the entrance. Of 60 takes saved in one run, 12 failed, each with a skip inside the note; no take without one failed.

| File | What the stream lost | Saved as |
|---|---|---|
| `held-c3-block-skip.wav` | 0.3087 s: 128 samples skipped, one block, 128 zeros (0.3116–0.3145 s) | an eighth and a half note |
| `held-c3-two-block-skips.wav` | The same at 0.7586 s and at 1.3826 s | three notes |
| `held-c3-four-block-skip.wav` | 1.1098 s: 512 samples skipped, one block, 512 zeros (1.1127–1.1243 s) | two half notes |
| `held-c3-block-skip-near-the-end.wav` | 1.4784 s: 128 samples skipped, one block, 128 zeros | one note, as played: two at five of seven frame phases |

One cycle of C3 is 337 samples, so a block 128 samples on is 137° out of phase. With that block and a block of zeros in its window the pitch detector reads the true period at 0.80. It takes the first peak within 0.9 of the highest, and a long lag whose sample pairs miss the loss still reads 1.00, so the pick falls at 12–19 Hz, under the 80 Hz floor. No window that holds the loss gives a reading: a hole of about a tenth of a second, where the D4 above (150 samples a cycle) goes on reading.
