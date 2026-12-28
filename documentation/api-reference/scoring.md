# API Reference: Scoring

The scoring system aligns detected notes to expected notes and produces per-note pitch and rhythm accuracy scores.

**Source:** `src/lib/scoring/`

---

## alignment.ts

Dynamic Time Warping (DTW) alignment of detected notes to expected notes.

### `alignNotes(expected, detected, tempo, swing?, octaveInsensitive?): AlignmentPair[]`

Find the minimum-cost alignment between two note sequences. When the opening note is the only pitch match on the first pass, a complete pattern of attacks can supply the delay for the second pass. See [the delay pass](../reference/algorithm-details.md#the-delay-pass) for the conditions.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `expected` | `Note[]` | — | Notes from the phrase (rests are filtered out internally) |
| `detected` | `DetectedNote[]` | — | Notes captured from microphone |
| `tempo` | `number` | — | BPM for converting offsets to seconds |
| `swing` | `number` | `0.5` | Swing ratio; shifts expected off-beat 8ths in the cost function (via the shared `applySwingToBeats`) to match swing playback |
| `octaveInsensitive` | `boolean` | `false` | Same pitch class in any octave is a zero-cost pitch match (lick-practice continuous mode) |

**Returns:** `AlignmentPair[]` where each pair is one of:
- `{ expectedIndex, detectedIndex, cost }` — matched pair
- `{ expectedIndex, detectedIndex: null, cost }` — missed note
- `{ expectedIndex: null, detectedIndex, cost }` — extra note (charged against both accuracies only when `scoring/extras.ts` judges it a note the player made; `NoteResult.charged` marks those, `Score.extrasCharged` counts them)

**Cost function:**

| Match type | Cost |
|---|---|
| Same MIDI note (`pitchMatches`) | `0.0` pitch + rhythm distance |
| 1 semitone off | `0.5` pitch |
| 2+ semitones off | `1.0` pitch (capped) |
| Skip (missed/extra) | `1.5` flat penalty (`SKIP_COST`; the delay-reading first pass uses `2.0`) |
| Rhythm | `\|expectedOnset - detectedOnset\| / beatDuration` (capped at 1.0) |

---

## pitch-scoring.ts

Per-note pitch accuracy scoring.

### `pitchMatches(expectedPitch, detected, octaveInsensitive?): boolean`

The one match rule, shared by `scorePitch`, the DTW pitch cost and the scorer's `notesHit`: the MIDI number (the pitch class when `octaveInsensitive`). A **ghost** note (`detected.ghost`, recovered by `findGhostNotes` from sub-threshold frames) gets no allowance — a ghost far enough out of tune to round to the neighbouring semitone is a wrong note, like any other (Andy, 2026-09-16: two of that take's ghosted Cs measured C + 62 and + 70 cents and score as C#).

### `scorePitch(expected, detected, octaveInsensitive?): number`

| Case | Score |
|---|---|
| Rest | `1.0` |
| No match (`pitchMatches` false) | `0.0` |
| Match | `1.0 + intonation bonus` |

With `octaveInsensitive` (default `false`) the match is by pitch class, any octave — lick-practice continuous mode, where the user may legitimately answer an octave up or down. The bonus still uses `detected.cents`, which is deviation from the nearest integer MIDI and so octave-independent.

**Intonation bonus:** `0.1 * max(0, 1 - |cents| / 50)`
- 0 cents: +0.10 (total 1.10)
- 25 cents: +0.05 (total 1.05)
- 50 cents: +0.00 (total 1.00)

The bonus is clamped to 1.0 at the composite score level.

---

## rhythm-scoring.ts

Per-note rhythm accuracy scoring.

### `scoreRhythm(expected, detected, tempo, swing?): number`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `expected` | `Note` | — | Expected note from phrase |
| `detected` | `DetectedNote` | — | Detected note from mic |
| `tempo` | `number` | — | BPM for timing conversion |
| `swing` | `number` | `0.5` | Swing ratio (0.5 = straight, 0.67 = triplet, 0.8 = heavy) |

```text
timingError = |detectedOnset - expectedOnset| / beatDuration
penalty     = min(1.0, 0.5 + tempo / 300)
rhythmScore = max(0, 1.0 - timingError * penalty)
```

The penalty is **tempo-scaled**: gentler at slow tempos (where a given absolute timing error is a smaller fraction of a beat) and tighter at fast tempos.

| Tempo | Penalty | 0-score threshold |
|---|---|---|
| 60 BPM | 0.70 | ~1.43 beats off (~1430 ms) |
| 100 BPM | 0.83 | ~1.20 beats off (~720 ms) |
| 200 BPM | 1.00 | 1.00 beat off (300 ms) |

**Swing awareness:** When `swing > 0.5` and the expected note falls on an off-beat eighth, the expected onset is adjusted to match swing playback timing.

**Rests:** If `expected.pitch` is `null`, the score is `1.0`.

---

## scorer.ts

Orchestrates the full scoring pipeline.

### `scoreAttempt(phrase, detected, tempo, _transportSeconds?, swing?, octaveInsensitive?): Score`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `phrase` | `Phrase` | — | The expected phrase |
| `detected` | `DetectedNote[]` | — | Detected notes from mic |
| `tempo` | `number` | — | BPM used during the attempt |
| `_transportSeconds` | `number` | `0` | Ignored; retained for API compatibility. Detected onset times are already recording-relative (recording start ≡ phrase start at offset 0), and the median latency correction absorbs any constant offset. An earlier implementation anchored onsets to the nearest bar downbeat, which corrupted rhythm cost when the user reacted mid-bar, so it was removed. |
| `swing` | `number` | `0.5` | Swing ratio for rhythm scoring adjustment |
| `octaveInsensitive` | `boolean` | `false` | If true, same pitch class in any octave counts as a pitch match (used by lick-practice continuous mode) |

**Pipeline:**

1. **DTW alignment** — `alignNotes()` pairs detected with expected notes in two passes: the first, on the raw recording-relative onset times (recording start ≡ phrase start at offset 0), reads the constant delay off the pitch-matched pairs; the second pairs with that delay removed, so a stray note at the front cannot make "every note one slot early" look on time. If no pitch-matched pair exists, retain the raw-clock pairing without inferring a delay. An unpaired note costs `SKIP_COST` 1.5, so a stray plus a miss (3.0) no longer outweighs three wrong pitches
2. **Latency correction** — Compute median timing offset of matched pairs and subtract from all detected onsets (absorbs ~100–300ms constant delay)
3. **Per-note scoring** — `scorePitch()` and `scoreRhythm()` for each matched pair
4. **Composite score** — `overall = pitchAccuracy * 0.6 + rhythmAccuracy * 0.4`
5. **Grade assignment** — `scoreToGrade(overall)`

**Returns:** `Score` object:

```typescript
{
  pitchAccuracy: number;       // 0-1, average of pitch scores
  rhythmAccuracy: number;      // 0-1, average of rhythm scores
  overall: number;             // 0-1, weighted composite
  grade: Grade;                // 'perfect' | 'great' | 'good' | 'fair' | 'try-again'
  noteResults: NoteResult[];   // Per-note breakdown
  notesHit: number;            // Count of correct pitches
  notesTotal: number;          // Total expected notes
  timing: TimingDiagnostics;   // Offset statistics after latency correction
}
```

`TimingDiagnostics`:

```typescript
interface TimingDiagnostics {
  meanOffsetMs: number;                // Average signed offset after correction
  medianOffsetMs: number;
  stdDevMs: number;                    // Rhythmic consistency
  latencyCorrectionMs: number;         // Median offset that was subtracted
  perNoteOffsetMs: (number | null)[];  // null = missed / extra
}
```

---

## score-pipeline.ts

The orchestration layer above `scoreAttempt` — bleed filtering plus the A/B
bookkeeping, kept out of the routes so every practice surface scores the same
way. Pure: it takes already-segmented notes and returns scores.

### `runScorePipeline(inputs): ScorePipelineResult`

```typescript
interface ScorePipelineInputs {
  detected: DetectedNote[];
  phrase: Phrase;
  tempo: number;
  transportSeconds: number;
  swing: number;
  bleedFilterEnabled?: boolean;  // defaults to true; historical replay may override
  bleedResult?: { kept: DetectedNote[]; filtered: DetectedNote[] } | null;
  octaveInsensitive?: boolean;   // default false; lick-practice continuous mode passes true
}

interface ScorePipelineResult {
  detected: DetectedNote[];
  filteredNotes: DetectedNote[];
  unfilteredScore: Score;
  filteredScore: Score | null;
  chosen: Score;                 // the one the caller should surface
  useFiltered: boolean;
  bleedLog: BleedFilterLog | null;
}
```

The unfiltered score is **always** computed. When `bleedResult` is supplied
practice uses the filtered score as `chosen`. Both scores are available in
`bleedLog` for diagnostics. A historical replay can request the raw score explicitly.

---

## fluency.ts

The trick (melodic-device) scorer. Produces a **`Score`-compatible** result so
grades, points, `recordKeyAttempt`, and `applyInsertionResult` all work
unchanged. See [Trick Scoring](../architecture/trick-scoring.md) for the
design.

### `scoreFluency({ played, trick, parameters, context }): FluencyScore`

```text
overall = FLUENCY_PATTERN_WEIGHT × patternScore + FLUENCY_RHYTHM_WEIGHT × rhythmAccuracy
        = 0.7 × patternScore + 0.3 × rhythmAccuracy
```

Deliberately not the 0.6/0.4 split of `scoreAttempt` — a trick is judged first
on landing the formula's shape. `pitchAccuracy` is the conformance
`patternScore`, per-note `pitchScore` is the slot's tiered credit, and
`notesHit` counts slots earning ≥ 0.7 (exact or in-pattern). `FluencyScore`
extends `Score` with the raw `conformance: ConformanceResult` for per-slot
display.

Expected notes come from `trick.generateExample(...)` re-run with
`exampleStyle: conformance.style` — the **winning** playing style, not the
style the round demoed — so the report's expected notes match what the player
actually did. If generation fails or returns a different note count, per-slot
placeholder notes are substituted rather than dropping the report.

### `FLUENCY_GRADE_THRESHOLDS` / `scoreToFluencyGrade(overall)`

Same boundaries as `scoreToGrade` today (0.95 / 0.85 / 0.70 / 0.55) but
defined locally, so trick grading can drift later without touching lick
grading.

---

## grades.ts

Score-to-grade mapping and display constants.

### `GRADE_THRESHOLDS`

`readonly { grade: Grade; min: number }[]`, highest first: perfect 0.95 · great 0.85 · good 0.70 · fair 0.55. The source of truth for the boundaries — `scoreToGrade` and the UI-layer `GRADE_COLORS` both derive from it, so a threshold change can't desync them. `try-again` is the implicit fallback below `fair`.

### `scoreToGrade(overall): Grade`

| Grade | Threshold |
|---|---|
| `'perfect'` | >= 95% |
| `'great'` | >= 85% |
| `'good'` | >= 70% |
| `'fair'` | >= 55% |
| `'try-again'` | < 55% |

### `GRADE_LABELS: Record<Grade, string>`

Display labels: `'Perfect'`, `'Great'`, `'Good'`, `'Fair'`, `'Try Again'`.

### `GRADE_CAPTIONS: Record<Grade, readonly string[]>` / `getGradeCaption(grade): string`

Each grade has a pool of attributed jazz quotes. `getGradeCaption` selects one at random. Ear Training refreshes the selection on the first scored attempt and every ten attempts thereafter, and only displays it during a pause.

Grade-to-color mapping lives in the UI layer, not here — `scoring/grades.ts` stays free of UI/CSS concerns.

---

## ui/score-colors.ts

Score → color mappings (UI/presentation layer). The display companion to the pure scoring layer.

### Accuracy medal scale — `ACCURACY_TIERS`, `accuracyTierInfo(score01)`, `accuracyTier(score01)`

The counterpart to the Tonal Mastery ramp (`masteryDisplay` in `difficulty/display.ts`): mastery is a smooth teal→gold climb, accuracy is a PERFORMANCE score and gets **discrete** tiers with meaningful breakpoints so a glance says which keys or notes need work. `ACCURACY_TIERS` (`AccuracyTier[]`, descending by `min`; `AccuracyTierKey` is `'gold' | 'silver' | 'bronze' | 'teal' | 'deep'`):

| Tier | Score | Label |
|---|---|---|
| gold | ≥ 95% | Excellence |
| silver | 85–94% | Very good |
| bronze | 70–84% | Decent |
| teal | 55–69% | Needs work |
| deep | < 55% | Rough |

The breakpoints match `GRADE_THRESHOLDS`, so grades, report chips, the key ring and per-note colours all agree. `accuracyTierInfo` returns the whole `{ key, min, color, label, range }` record (input clamped to [0, 1]); `accuracyTier` returns just its `color` — a theme-aware `var(--accuracy-*)` reference safe in an inline `style` — and is the one-stop helper for chips, the ring, grade readouts and per-note pitch/rhythm colours.

### `GRADE_COLORS: Record<Grade, string>`

Each grade is colored by its own lower-bound score (from `GRADE_THRESHOLDS`) via `accuracyTier(min)`, so grade colors can never desync from the grade cutoffs:

| Grade | Color |
|---|---|
| `perfect` | `var(--accuracy-gold)` |
| `great` | `var(--accuracy-silver)` |
| `good` | `var(--accuracy-bronze)` |
| `fair` | `var(--accuracy-teal)` |
| `try-again` | `var(--accuracy-deep)` |
