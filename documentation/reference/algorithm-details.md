# Algorithm Details

In-depth mathematical descriptions of Mankunku's core algorithms.

## Dynamic Time Warping (DTW)

**Source:** `src/lib/scoring/alignment.ts`

DTW finds the optimal alignment between a sequence of expected notes and a sequence of detected notes, handling timing variations, missed notes, and extra notes.

### Formulation

Given:
- Expected notes `E = [e_0, e_1, ..., e_{N-1}]`
- Detected notes `D = [d_0, d_1, ..., d_{M-1}]`

Build a cost matrix `dp[i][j]` of size `(N+1) x (M+1)`:

```text
dp[0][0] = 0
dp[i][0] = dp[i-1][0] + SKIP_COST          (skip all detected)
dp[0][j] = dp[0][j-1] + SKIP_COST          (skip all expected)

dp[i][j] = min(
  dp[i-1][j-1] + matchCost(e_{i-1}, d_{j-1}),   // match
  dp[i-1][j]   + SKIP_COST,                       // skip expected (missed)
  dp[i][j-1]   + SKIP_COST                        // skip detected (extra)
)
```

Where `SKIP_COST = 1.5` and:

```text
matchCost(e, d) = pitchDistance(e, d) + rhythmDistance(e, d)

pitchDistance(e, d) = {
  0.0,                   if e.pitch == d.midi
  min(1.0, |diff| * 0.5) otherwise
}

rhythmDistance(e, d) = min(1.0, |e.onset - d.onset| / beatDuration)
```

`E` is the phrase's *sounding* notes, not its raw note list: `scoreAttempt` runs `extractSoundingNotes` first, dropping rests and merging tied same-pitch chains, so the scorer expects exactly what playback sounded (a held note written as an eighth tied into a half is one expected note, not two). Expected onsets are swung with `applySwingToBeats` from `music/swing.ts` — the same off-beat-eighth shift playback applies — so a perfect performance of a swung phrase scores perfectly.

### Backtracking

Starting from `dp[N][M]`, trace back to `dp[0][0]` by checking which of the three options (match, skip expected, skip detected) produced each cell's value. This produces an `AlignmentPair[]`.

`alignNotes` also takes an `octaveInsensitive` flag (used by lick-practice continuous mode, where the player may legitimately drop a line an octave to keep it on the horn). With it set, `pitchDistance` compares pitch *classes* on the cyclic distance `min(d, 12 − d)` instead of absolute MIDI.

### The delay pass

`alignNotes` runs the DP twice. The detected onsets sit a constant delay behind the written line — the player's reaction time plus the capture's lag (in lick practice the window opens one Tone lookahead before the bar line and the live detector stamps a reading at the end of its analyser window: ~0.2 s, an eighth note at 162 BPM). Paired on the raw clock, "every note one slot early" looked on time, so a single stray note at the front of a line (a cracked attack saved as its own note, Honeysuckle Rose 2026-10-03) shifted every pairing after it and three correctly played notes were marked wrong.

1. **Read the delay.** Pair on the raw onsets with a skip cost of 2.0 — a pair's ceiling, so this pass pairs wherever it can — and take the median `detected.onset − expected.onset` over the **pitch-matched** pairs. Those are the anchors: the notes the player demonstrably got right. The median over every pair is pulled towards the shifted pairing it came from and would keep it (0.115 s against the real 0.21 s on that take). When no pair matches in pitch, infer no delay and retain the raw-clock pairing; reducing the skip cost on that uncorrected clock can invent gaps in a line played a step up. Returned gaps still carry the public `SKIP_COST` of 1.5.
2. **Pair with the delay removed**, at `SKIP_COST = 1.5`.

**Late entrance.** If the first detected note matches the first target and that is the only pitch match in the first pass, check the rhythm independently. Count non-ghost notes meeting the extra-note minimums of 150 ms duration and 0.8 clarity. Require one per target, including the opening detection, and at least three after it. Compare their onsets in order with the swung target times. Every subsequent offset must be smaller than the opening offset. After subtracting the median offset, each attack must be less than halfway to its nearest neighbouring slot. Only then does that median replace the opening offset. The second pass still considers every detection.

The skip cost is the other half. At 2.0 a stray plus a miss cost 4.0 and three wrong pitches 3.0, so whenever a stray and a swallowed note bracketed three notes the aligner preferred to call all three wrong. At 1.5 the pitch costs tie at 3.0 and the timing — a slot per note for the shifted pairing, once the delay is gone — decides for the notes. A wrong note played in time still pairs (1.0 + timing < 3.0); a line played a step up still pairs note for note.

When pitch anchors exist, each pair's `cost` is from the second pass, so a correctly pitched take played a whole beat late pairs at the same cost as one on time. Without anchors, matched costs retain their raw-clock timing. The scorer's own median correction (below) then runs over the final pairs.

### Complexity

Time: O(N * M). Space: O(N * M). For typical phrase sizes (4–16 notes), this is negligible.

### The conformance variant

`src/lib/tricks/conformance.ts` runs the same DP skeleton — the three-way recurrence and the diagonal-first backtrack, at the skip cost of 2.0 the lick scorer had until 2026-10-06, single pass on the raw clock — but replaces `pitchDistance` with a **tiered conformance cost** against a slot's accepted pitch-class sets (exact 0.0 / in-pattern 0.3 / in-scale 0.6 / out-of-scale 1.0). It is a deliberate clone rather than a parameterization: the two cost models have nothing in common beyond the DP, and merging them would put trick semantics in the path of every lick score. See [Trick Scoring](../architecture/trick-scoring.md).

## Latency Correction

**Source:** `src/lib/scoring/scorer.ts`

Human latency (reaction time + audio detection delay) creates a constant offset between expected and detected onsets. Rather than penalizing this as rhythmic inaccuracy, the scorer absorbs it.

### Algorithm

1. Align with DTW (the two passes above: the first reads the constant delay off the pitch-matched pairs, the second pairs with it removed)
2. For each matched pair (expectedIndex, detectedIndex), compute: `offset = detected.onset - expected.onset`
3. Take the **median** of all offsets (robust to outliers from misaligned pairs)
4. Subtract this median from all detected onsets, then score per-note rhythm against the corrected onsets

The median typically absorbs 100–300ms of constant delay without affecting relative timing accuracy between notes.

### Why Median?

The mean is sensitive to outliers — a single badly aligned pair could skew the correction. The median ignores up to 50% outliers, making it robust when some pairs are poorly matched by DTW.

## McLeod Pitch Method

**Source:** `src/lib/audio/pitch-detector.ts` (the live loop, via [Pitchy](https://github.com/ianprime0509/pitchy)); the per-frame math and its constants live in `src/lib/audio/pitch-frame.ts`, shared with the offline replay path.

The McLeod Pitch Method is an autocorrelation-based algorithm optimized for monophonic pitch detection.

### Key Properties

- **Autocorrelation-based** — Measures the similarity of a signal with time-shifted copies of itself. Peaks in the autocorrelation correspond to the fundamental period.
- **Normalized Square Difference Function (NSDF)** — Instead of raw autocorrelation, McLeod uses NSDF which normalizes by the signal energy, making peaks comparable across different amplitudes.
- **Peak picking** — The algorithm finds peaks in the NSDF and selects the one that best balances clarity (peak height) and frequency (peak position).
- **Parabolic interpolation** — Refines the peak position for sub-sample accuracy, yielding fractional MIDI values.

### Parameters in Mankunku

| Parameter | Value | Rationale |
|---|---|---|
| Buffer size | 4096 samples | The `AnalyserNode`'s `fftSize`: ~93 ms at 44.1 kHz (the figure the segmenter's `ANALYSER_WINDOW_SECONDS` assumes), ~85 ms at 48 kHz. Sufficient for frequencies down to ~80 Hz. |
| Clarity threshold | 0.80 | `DEFAULT_CLARITY_THRESHOLD` — only accept readings where the signal is clearly periodic. Clarity is amplitude-invariant, so a quiet periodic sound (a metronome's ringing tail) reads as confident too; level gating happens later, in `capture-window.ts`. |
| Min frequency | 80 Hz | Below the lowest note of supported instruments. |
| Max frequency | 1200 Hz | Above the highest fundamental of supported instruments. |
| Update rate | ~60fps | `requestAnimationFrame` loop. |
| Octave confirm | 3 frames (~50 ms) | `OCTAVE_CONFIRM_FRAMES` — an octave-only jump (±12/±24) must persist this long before it is accepted, filtering subharmonic glitches. |
| Warmup | 5 frames (~80 ms) | `WARMUP_FRAMES` — confident frames observed before committing to an initial stable MIDI; warmup readings are flagged and down-weighted downstream. |
| Octave-lock checks | ≤ 350 Hz / 160–370 Hz | Single-bin Goertzel tests on low readings: a *subharmonic* lock (doubled period, reported an octave low — often with higher clarity than the truth; tested at ≤ 350 Hz via the fundamental's energy and the odd-harmonic rank) and a *2nd-harmonic* lock (halved period, reported an octave high; tested for readings in 160–370 Hz). Notes from ~G3 up detect their own fundamental and never mislock. |

The analyser window ENDS at the live loop's timestamp (`windowAnchor: 'end'`), while the replay harness timestamps a window by its start — `detectFrame` takes the anchor explicitly so both paths agree on when a reading happened.

### MIDI Conversion

```text
midiFloat = 12 * log2(frequency / 440) + 69
midi = round(midiFloat)
cents = round((midiFloat - midi) * 100)
```

## Onset Detection (HFC)

**Source:** `src/lib/audio/onset-core.ts` (pure algorithm + constants, shared with the offline replay path), run on the audio thread by the `src/lib/audio/onset-worklet.js` AudioWorklet shim (plain JS by necessity — it executes in `AudioWorkletGlobalScope` and Vite loads its URL as a raw asset, so it can't be TypeScript and its constants are kept in sync with `onset-core.ts`).

An energy-based onset detector running on the audio thread via AudioWorklet. It reads blocks of 128 samples, and since 2026-12-17 it reads them at all 128 placements at once and takes the majority (see "Every block placement" below).

### High-Frequency Content (HFC)

For each 128-sample frame:

```text
HFC = sum(|sample[i]| * (i + 1)) / N
```

The weighting by `(i + 1)` makes the newest samples of a block count most, so a level that rises inside the block reads higher than one that falls. It is a ramp over the block's samples and not a frequency weighting, whatever the name says.

### Detection Logic

```text
energy = sum(sample[i]²) / N
if energy < silenceFloor:
  EMA = EMA * silenceDecay       // the EMA sinks through silence, so the
  return                         // next attack produces a large ratio

ratio = HFC / EMA                 // against the EMA *before* this frame
if ratio > threshold AND time - lastOnset > cooldown:
  fire onset event
  lastOnset = currentTime
EMA = alpha * EMA + (1 - alpha) * HFC
```

The first `settleFrames` frames only seed the EMA.

That is one block at one placement (`judgePlacementBlock`).

| Parameter | Constant | Value |
|---|---|---|
| Alpha (smoothing) | `ENERGY_SMOOTHING` | 0.85 |
| Threshold | `ONSET_THRESHOLD` | 3.0 |
| Cooldown | `MIN_ONSET_INTERVAL` | 60 ms |
| Silence floor | `SILENCE_THRESHOLD` | 0.001 (mean squared amplitude) |
| Silence decay | `SILENCE_DECAY` | 0.95 per frame |
| Settle frames | `SETTLE_FRAMES` | 5 |

### Every block placement

A block is 2.9 ms. One cycle of a tenor's low D is 6.8 ms, so a block holds less than a cycle of most notes and its level swings two- to four-fold on a steady tone. Read at one placement, both decisions above (three times the recent level; under the silence floor) fell either way with where the blocks happened to start. Across the two recording corpora at five frame phases, 55 of the 371 onsets the single detector found were found at some phases only: a swell read 2.8 at one placement and 3.0 at the next.

`processOnsetFrame` therefore runs the detector at every placement: 128 of them, one whose blocks start on each sample of a block, each with its own EMA, settle count and cooldown. Every sample ends one placement's block. The block's sums are carried from the block one sample earlier (and summed afresh once a block, so rounding cannot build up), so a sample costs a handful of operations, as before.

```text
for each sample:
  p = the placement whose block ends here
  if judge(block p) is an attack:
    found[p] = now
  if outside the cooldown after the last onset
     and more than half the placements have found[·] within the last cooldown:
    fire onset event at this sample's time
```

The count can only rise when a placement finds an attack, so it is taken then, and once more on the first sample past the cooldown for what was found during it. The placements that made an onset have aged out of the count by the time its cooldown ends. One that finds an attack during the cooldown is counted when it ends, because each placement keeps a cooldown of its own from its own last attack; discarding those findings was tried and cost the whole gain on the archive below (6546 corrections against 6482).

Every interval is counted in samples (`OnsetState.seen` is the clock, `interval` the cooldown in samples). "Exactly 60 ms later" is a whole number of samples, and a comparison of rounded seconds fell either way with where the stream started.

| Parameter | Constant | Value |
|---|---|---|
| Block | `BLOCK_SIZE` | 128 samples |
| Share of placements | `PLACEMENT_MAJORITY` | 0.5 |

Half is the value with no preference in it and the measured one. Over both corpora at five phases: a fifth or a third of the placements gave fewer notes hit and more recorder corrections than the single detector; two thirds gave fewer notes hit; a half gave 1039 notes hit against 1037 and 83 corrections against 85. All 316 onsets the single detector found at every phase are still found, none is added, and none depends on the phase. On a private archive of 277 practice takes through the recorder at five phases, corrections went from 6550 to 6482 and the takes with the same count at every phase from 123 to 138.

An onset's time is that of the sample at which the majority is reached, about 1 ms after the single detector's block boundary on average. The stream's first tenth of a second is not placement-free: each placement settles on its own first five blocks.

What it does not change: a soft entrance is still found where its level crosses the silence floor, because the EMA sinks through the quiet before it. Letting the EMA follow the level through quiet instead lost 29 of the 316 onsets, most of them quiet attacks after rests, and was not adopted.

### Without the worklet

Every mic route wraps `createOnsetDetector` in a try/catch; if the worklet cannot load (no `AudioWorklet`, a failed `addModule`) the take is segmented without worklet onsets. `resolveOnsets` in `note-segmenter.ts` falls back to `extractOnsetsFromReadings` — an onset at every reading gap over 100 ms (backdated 50 ms for attack latency) or pitch change, at least 80 ms apart — and the same fallback covers a take whose worklet onsets all fail validation. A repeated note tongued without a reading gap then has no onset of its own until the segmenter's re-articulation tiers find one ([Audio Pipeline](../architecture/audio-pipeline.md)).

### Why HFC over Spectral Flux?

HFC is computationally simpler (no FFT required) and works well for percussive onsets typical of wind instruments. Spectral flux requires computing the magnitude spectrum of each frame and comparing to the previous frame — more accurate for subtle onsets but more expensive.

## Note Segmentation

**Source:** `src/lib/audio/note-segmenter.ts`

### Clarity-Weighted Pitch Assignment

Within each onset-bounded segment, the pitch is chosen by `pickMidi()`, a two-stage clarity-weighted vote (effectively a weighted mode):

1. **Pitch class** — Sum each reading's weight per pitch class (`midi % 12`) and pick the heaviest pitch class.
2. **Octave** — Within that pitch class, sum weights per octave (per absolute MIDI) and pick the heaviest octave. Near-ties (within 5%) are broken by proximity to the previous note's MIDI so cross-note octave flips don't occur.

Each reading's weight is `clarity²`, further scaled by `0.25` for warmup frames (emitted during the octave stabilizer's warmup window, where raw MIDI often reflects attack-transient partials).

**Why weighted mode:**
- **Sustained frames dominate** — High-clarity, held frames outweigh brief transients, so the true pitch wins the vote
- **Outlier suppression** — Attack transients and subharmonic/octave glitches get outvoted rather than averaged in
- **Octave continuity** — The proximity tie-break keeps octave choices stable across adjacent notes

The cents deviation *is* a median, but only over the readings that already match the chosen MIDI (filtering out octave errors before computing intonation).

## Rhythmic Quantization

**Source:** `src/lib/audio/recorder-rhythm.ts`

Record-a-lick keeps the count-in tempo fixed. It tests several swing ratios and a bounded common offset from the entrance (at most 90 ms early or 300 ms late, with a narrower beat range for short phrases). For each combination, dynamic programming chooses an ordered path through downbeats, straight offbeats and triplet positions. The cost includes both attack timing and successive intervals. A swung offbeat can land at two-thirds of the beat and still print as an ordinary eighth. Three attacks spaced by a third or two-thirds of a beat provide evidence for a triplet figure. One phrase can use both subdivisions.

Before fitting the rhythm, `recorder-boundaries.ts` checks candidate attacks against centered pitch windows. It times every note that does not repeat the pitch before it by the centre of the first window on its pitch (since 2026-12-16; before that only a start 65 ms or more away from that window was moved, so a slurred note could be timed from where the fingers moved or from where the new pitch was first read, about 100 ms apart, depending on where the detector's frames fell). It can also shorten a segment with a long silent tail, or make a brief unsupported pitch, octave transient, or continuously tracked repeated tone optional. A detected gap, tongue stop, or reed reset protects repeated attacks. When PCM is available, an isolated sample discontinuity in an otherwise level tone favors joining the two segments. The decoder also recognizes a short packet of digital zeros when the tone runs at its level up to both edges and, with the zeros taken out, it goes on from where it stopped. A stream that falls behind can also skip ahead one render block before the zeros: it plays one 128-sample block, is silent for as long as it skipped, and is then back on its own timeline. Up to a cycle of 256 samples the block before the zeros is compared and not the whole cycle, which holds the cut. On a lower note (concert E3 and under at 44.1 kHz) a block is too little of the cycle, so two things are asked: the block runs on into the tone after the zeros, and a whole cycle of that tone continues the tone from before the cut with the zeros and the block left in place (since 2026-12-22; a held C3 was saved as two notes). Lost samples are looked for whether or not the pitch windows around the boundary read, because the windows that hold the loss are the ones that fail, and as far as the recording reaches. A separate energy stop in the 105 ms lead-in (no earlier than the preceding note’s onset) or between the candidate attack and a later packet keeps the repeat mandatory, even when the pitch windows are missing. The check compares whole cycles against half the lower level at the two packet edges, excluding the packet itself. A boundary joined on either evidence is not protected as a tongued final repeat, because lost samples break the waveform as a reed reset does. Stable quiet pitches found between confident frames can supply a ghosted note. The alignment can omit optional candidates at a cost and still compare the timing between the surrounding retained attacks. Repeated long–short pairs also help distinguish the onbeat from its swung offbeat.

A stable intermediate pitch can split the end of a segment into a passing note when three closely spaced windows agree, at least two are confident, and the neighboring notes leave enough time to write it. For adjacent equal pitches at the end of a phrase, the recorder checks whether the strongest harmonic continues through the proposed attack with steady phase and a level or fading envelope. A verified reed reset with an instrument-band dip and recovery preserves a real repeat. A confirmed continuous ending is joined after fitting the rhythm, retaining the clock and every earlier note.

Straight eighths, quarters and their multiples receive the lowest notation cost. Durations usually reach the following attack. A sufficiently long measured silence lets the quantizer write a rest; the last detected release helps choose a conventional ending or a longer tied value. Positions and durations are stored as whole-note fractions. The recorder is capped at eight bars of 4/4. If two in-range attacks must occupy one written slot, the later note occupies it and the benchmark counts the collision.

## Proficiency Advancement

**Source:** `src/lib/difficulty/adaptive.ts`

### Rule

Each attempt's overall score is pushed into a 25-score window, then:

| Condition (checked only when ≥ 10 attempts since the last change) | Result |
|---|---|
| window average ≥ 85% | level + 1 (max 100) |
| window average < 50% | level − 1 (min 1) |
| otherwise | hold |

A change resets the since-change counter, so the level moves at most one step per ten attempts, preventing oscillation.

### Per-Scale / Per-Key Tracking

The same single-dimension rule runs independently for each scale type (`processScaleAttempt`) and each key (`processKeyAttempt`). These proficiencies gate ear-training content selection and drive key/scale unlocks.

The old global two-dimension variant (`processAttempt`, averaging a pitch and a rhythm complexity into a displayed level) was retired 2026-08-31 — nothing consumed its output, so it only ratcheted to 100.

