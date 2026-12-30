# Lick Alignment

How a lick gets placed inside a chord progression cycle, and how that placement adapts when the lick doesn't fit the cycle's bar count cleanly.

**Source files:** `src/lib/data/progressions.ts`, `src/lib/state/lick-practice.svelte.ts`, `src/lib/phrases/library-loader.ts` (ear-training's `transposeLickForTonality`)

## The problem

A "lick" carries melody + duration. A "progression" carries chord harmony spanning N bars. To practice a lick over a progression we need to answer two questions:

1. **Where in the progression cycle does the lick start?** (alignment)
2. **What if the lick doesn't fit inside the progression cycle?** (extension)

The answers depend on the lick's category (`major-chord`, `ii-V-I-major`, `V-I-major`, etc.), the progression type (`major-vamp`, `ii-V-I-major`, `ii-V-I-major-long`, etc.), and any per-lick metadata (`pickupBars`).

## Categories vs. progressions

Categories are a *role*, not a *bar count*. A `major-chord` lick is a 1-bar (or 2-, 3-bar) phrase that lives over a major-7 chord. The category describes the harmonic context the lick *expects*, not the progression it must run inside.

`PROGRESSION_LICK_CATEGORIES` (in `progressions.ts`) maps each progression to the categories it can host, plus the bar offset where each category lands. For example, on `ii-V-I-major` (a 2-bar | ii V | I | progression), the `major-chord` category is offset to bar 1 — so a 1-bar major-chord lick plays over the I chord, not over the ii-V.

```text
ii-V-I-major  (2 bars)
├── major-chord    offset [1, 1]   // I (maj7) on bar 1
├── ii-V-I-major   offset [0, 1]   // full progression starts at bar 0
└── short-ii-V-I-major offset [0, 1]
```

**Tune windows are sized by the role, not the progression (2026-09-17).** Side B plays the whole template, so the offset only says where the lick starts. In tune practice the same offset picks a *slot* of the detected progression, and the session planner (`state/tune-practice-plan.ts`) makes that slot the window: a chord-quality lick's window is the aligned chord's run, offered only when the chord lasts at least `lengthBars`, drawn as the chord's own vamp band; a phrase-shaped lick's window runs from its aligned bar to the progression's end, stretched to its own length. So a `minor-chord` lick on a long ii-V-i is a 2-bar Minor window on the i, not a 4-bar ii-V-i window with the lick aligned two bars in — the shape that named Cry Me a River at the top of every long cadence in Autumn Leaves. A role whose slot the detection lacks (the tonic of an unresolved ii-V) is not offered at all.

## Alignment math

Given a session:
- **`progressionType`** — picks one of `PROGRESSION_TEMPLATES`
- **`lick.category`** — picks an entry from `PROGRESSION_LICK_CATEGORIES[progressionType]`
- **`lick.difficulty.lengthBars`** — how many whole bars the lick occupies
- **`lick.difficulty.pickupBars`** *(optional)* — how many of those bars are anacrusis preceding the bulk downbeat

The engine computes:

```text
baseAlignment   = PROGRESSION_LICK_CATEGORIES[progressionType][lick.category].offset
shiftedAlign    = applyPickupBarShift(baseAlignment, pickupBars)        // pulls back, clamped at [0, 1]
alignmentBars   = ceil(shiftedAlign[0] / shiftedAlign[1])
lickBars        = max(template.bars, alignmentBars + lengthBars)        // per-lick cycle length
extension       = lickBars - template.bars                              // bars to sustain final chord
```

Notes are placed at `original_offset + shiftedAlign`. The progression's last harmony segment has `extension` bars added to its `duration` (via `extendHarmonyTail`).

The result: a single per-lick cycle whose length is *just enough* to host the lick. Other licks in the same session keep their own cycle lengths — the stretch is computed per lick, not per session.

### Two alignments, not one

`buildPhraseFor` and `buildLickSuperPhrase` actually compute *two* alignments:

- **`alignmentOffset`** (pickup-shifted) — applied to note offsets so the pickup falls on the right chord
- **`bodyAlignment`** (un-shifted) — passed to `resolveTransposeTarget` so chord-quality licks transpose to their *body* chord (the I), not the chord under the pickup (the V)

Without this split, a chord-quality `major-chord` lick with `pickupBars: 1` on long ii-V-I would transpose to G7 (the V) instead of Cmaj7 (the I), shifting every note up a fifth.

## Fit: which progressions a lick may be played over

New community steals are selected for practice automatically. For an adopter
with no existing tag entry, `seedStolenLickPracticeDefaults` also selects one
“Practice over” progression: the first category-compatible template that fits
the lick's harmony and length. This prefers a matching chord vamp or the
shortest fitting cadence. Defaults use the existing synced user metadata and
leave the author's payload unchanged. Existing choices (including empty tag
entries and explicit practice removal) survive repeat steals; hydration does
not reapply defaults. If no compatible template exists, practice membership
is still enabled but progression selection remains manual.

Alignment says *where* a lick lands in a template; fit says *whether* it belongs there at all. `progressionFitsLick(lick, type)` (`data/progressions.ts`) is one pure rule applied in six places — the detail-page pills (mismatches appear under **Doesn’t fit** with `fitReasonLabel` and remain removable if tagged), `pickProgressionForLick` (skips unfit tags when given the lick), `getPracticeLicks` (read-time safety net), `updateLickCategory` seeding (`getProgressionsForLick` = the category's templates filtered by fit), `pruneIncompatibleProgressionTags` on every successful hydrate, and tune practice's `suggestLicksForProgression` (substitution matches excepted, since they play a lick over a chord it was not written for by design) — so a lick is never served over changes that don't resemble its own:

- **Cadence categories with harmony** (ii-V-I / short ii-V / V-I, major and minor): every lick segment, re-rooted to C, must land on a template segment at the alignment offset with the same root and chord family; inner segments match duration exactly, the last may be shorter (or sit on the template's final segment, which the engine tail-extends). A 1|1|1-bar ii-V-i fits the long template only — on the short one the ½-bar ii and V are over by beat 4 while the lick is still on its ii; a ½|½|1 lick fits the short template (and the iii-VI-ii-V-I's second bar); nothing cadential fits a vamp or a blues.
- **Cadence categories without harmony** (editor licks): a native entry in `PROGRESSION_LICK_CATEGORIES` and `lengthBars` that fits after the offset and under the entry's `maxLickBars`. The cap is what keeps a 3-bar `ii-V-I-major` line off the short iii-VI-ii-V-I, whose two-bar tonic would otherwise leave room for it while the line's V landed on the I; the long iii-VI-ii-V-I takes it from its Dm7. Neither turnaround lists `ii-V-I-major`: at bar 0 it would start the line's ii on the I, and the ii-V inside a turnaround is detected as a ii-V-I of its own.
- **Chord-quality categories**: the chord in the lick's slot must be of the category's family.
- **Everything else** fits wherever the user tagged it — explicit intent — unless an EXPLICIT lick `mode` contradicts the slot chord's mode. `rhythm-changes` is deliberately not geometry-gated (its two-chords-per-bar curated harmony vs the one-per-bar `turnaround`).

The category table (`PROGRESSION_LICK_CATEGORIES`) stays as-is; fit is the per-lick refinement over it. Pinned by `tests/unit/lick-practice/progression-fit.test.ts` (table-driven over every curated cadence lick × every template).

Tags are the only thing that makes a lick eligible, and they are seeded exactly once — on a category write (`updateLickCategory` → `getProgressionsForLick`) — never inferred on hydrate. The one-time category-inference migration (`backfillInferredProgressionTags`, run via `runLickMetadataMaintenance`) was removed with the orphan reconciler in the data-layer simplification (PR #165); a user-removed tag stays removed, and the only hydrate-time tag write left is the prune above.

## Mode and the minor cadence

Templates are written in C, so a progression's mode is read off its tonic segment: `progressionMode(type)` is `'minor'` when the segment rooted on C has a minor-tonic quality (min7, min6, minMaj7). `buildPhraseFor` stamps `mode: progressionMode(type)` on every session phrase, which is what labels a minor drill's keys `D-` (`keyLabel`) in the header, the rows, the ring, the report and the progress page.

The minor templates use one cadence, `MINOR_CADENCE` — iiø7 from the locrian ♮6 mode and V7(♭9) from phrygian dominant, modes 2 and 5 of the SAME harmonic-minor parent, resolving to i-7 — and three consumers read it so they can't drift: the two minor ii-V-i templates, `getTransitionCadenceChords(type, key)` (the two-chord inter-lick cue the session route plays, mode-matched: iiø7–V7♭9 under a minor tonic, iim7–V7 otherwise — dominant and blues tonics take the major cadence, which resolves idiomatically to I7), and `turnaroundHarmony(type, targetKey, beatsPerBar)` — one bar of ii-V into a key as `HarmonicSegment[]` the backing engine can play, with the same mode rule. `turnaroundHarmony` is the deep-practice cycle-join bar (`audio/turnaround-bar.ts`) and, repeated once per pause bar, the lead-sheet reading pause `buildLickSuperPhrase` lays in; it moved into `data/progressions.ts` so those two and the inter-lick cue share one cadence definition.

### Ear training: tonic-keyed transposition

`transposeLickForTonality(lick, key, scaleId, rangeLow?, rangeHigh?)` (`phrases/library-loader.ts`) has three paths. A **minor cadence lick** — a `PROGRESSION_CATEGORIES` lick whose `lickMode` is minor — is keyed by its TONIC (curated ii-V-i licks are written in C *minor*), so it transposes tonic → tonality root under any tonality and is never snapped: the lick's own harmony is the context. Other cadence licks under a major-family mode hop to the **parent major** (an A Dorian ii-V-I lands in G major) so chord relationships survive — that hop assumes `lick.key` is the parent major, which is true for modal licks stored in C but sent a C-minor lick to F minor under a "D minor" tonality, the bug the first path fixes. Single-chord modal licks and every non-major scale transpose to the root and snap out-of-scale notes to the nearest scale tone (`snapLickToScale`).

## Worked example

The 3-bar `major-chord-pickup-001` lick (triplet pickup → bulk → resolution, `lengthBars: 3`, `pickupBars: 1`):

| Progression | template.bars | base | shifted | alignmentBars | lickBars | extension |
|---|---|---|---|---|---|---|
| `major-vamp` | 2 | `[0,1]` | `[0,1]` (clamp) | 0 | `max(2,3)=3` | 1 |
| `ii-V-I-major` | 2 | `[1,1]` | `[0,1]` | 0 | `max(2,3)=3` | 1 |
| `ii-V-I-major-long` | 4 | `[2,1]` | `[1,1]` | 1 | `max(4,4)=4` | 0 |

The `pickupBars` shift puts the anacrusis on V wherever V exists; the bulk lands on I; the resolution sits on the (sometimes-extended) I.

## Auto-inference of `pickupBars`

User-entered and community-stolen licks created before the field existed have no way to declare anacrusis: `calculateDifficulty` only emits `{ level, pitchComplexity, rhythmComplexity, lengthBars }`. To keep those licks working without a forced re-save, `resolveAlignedLickOffset` falls back to `detectPickupBars(lick.notes)` when `difficulty.pickupBars` is absent.

```ts
pickupBars = lick.difficulty.pickupBars ?? detectPickupBars(lick.notes)
```

`detectPickupBars` is conservative:

1. Filter out rest events (`pitch === null`) — step-entry fills empty beats with explicit rests, and including them would force `firstOffset = 0` and disable detection on the very licks it's meant to fix.
2. Find the smallest sounded-note offset (`firstOffset`).
3. Find the smallest sounded-note offset that's exactly on an integer downbeat (`firstDownbeatBar`).
4. Return `floor(firstDownbeatBar)` only when `firstOffset < firstDownbeatBar` (i.e. there's anacrusis before the first clean downbeat). Otherwise return 0.

Existing curated multi-bar licks all start on `[0, 1]`, so detection returns 0 and behavior is unchanged. Explicit `pickupBars` always wins over auto-detection. The enclosures device (`tricks/devices/enclosures.ts`) is the one generator that stamps it explicitly, through `realizeTrickExample`'s `pickupBars` argument — `1` for the drill figure's approach-note anacrusis bar, `0` when the offbeat single-approach edge case rebases that figure and for the compact tune-insertion figure. Explicit rather than detected because an offbeat figure may have no note on an integer downbeat for `detectPickupBars` to find.

## File map

| File | Purpose |
|---|---|
| `src/lib/data/progressions.ts` | `PROGRESSION_TEMPLATES`, `PROGRESSION_LICK_CATEGORIES`, `applyPickupBarShift`, `extendHarmonyTail`, `detectPickupBars`, `resolveLickAlignmentOffset`, `resolveTransposeTarget`, `resolveQualityRoleEntry` (trick suggestions), `progressionFitsLick` / `getProgressionsForLick` / `fitReasonLabel`, `MINOR_CADENCE`, `progressionMode`, `getTransitionCadenceChords`, `turnaroundHarmony` |
| `src/lib/state/lick-practice.svelte.ts` | `resolveAlignedLickOffset` (private), `getLickBars` (exported), `harmonyForLick`, `buildPhraseFor`, `buildLickSuperPhrase` |
| `src/lib/phrases/library-loader.ts` | `transposeLickForTonality`, `PROGRESSION_CATEGORIES`, `snapLickToScale` |
| `src/routes/lick-practice/session/+page.svelte` | Routes per-lick `lickBars` through `scheduleLickWindows` so transport ticks stretch with the lick |

## Tests

- `tests/unit/lick-practice/progression-helpers.test.ts` — `applyPickupBarShift`, `extendHarmonyTail`
- `tests/unit/lick-practice/progressions.test.ts` — the templates, `detectPickupBars`, `resolveLickAlignmentOffset`, `resolveTransposeTarget`, the substitution helpers, `getTransitionCadenceChords`, `progressionMode`, and the minor ii-7b5 · V7b9 · i-7 templates
- `tests/unit/lick-practice/super-phrase.test.ts` — full-cycle integration: `getKeyBars`, `buildLickSuperPhrase` (demo, per-key transposition, lead-sheet passes), the 3-bar pickup lick over `major-vamp` / short and long ii-V-I, and the `pickupBars` auto-detection fallback
- `tests/unit/lick-practice/progression-fit.test.ts` — `progressionFitsLick`, table-driven over every curated cadence lick × every template
- `tests/unit/audio/turnaround-bar.test.ts` — the turnaround bar built on `turnaroundHarmony`

---

# Future challenges

Three alignment problems we'll almost certainly hit, with the cheapest viable fix for each.

## 1. Mid-bar pickups (anacrusis < 1 bar)

**The problem.** A 2-bar lick with an eighth-note pickup that starts at offset `[7, 8]` (last eighth of bar 0) leading into a downbeat at `[1, 1]`. `detectPickupBars` returns 1 (because `firstDownbeatBar = 1.0` and `firstOffset = 0.875 < 1.0`), and the alignment shifts the *whole* anacrusis bar back. On short ii-V-I (`major-chord` base alignment `[1, 1]`), that pulls the bulk to `[0, 1]` — but the pickup is now buried at `[7, 8]` of the ii-V bar, where it should ideally sit on the V chord's last beat.

For short ii-V-I where ii and V are half-bars, this *happens* to land the pickup on V (which spans `[1/2, 1]`) — fine. But on long ii-V-I where V is a full bar `[1, 2]`, the pickup at `[7, 8]` sits on the *ii*, not the V. Aesthetically wrong.

**Plan.**
- Generalize `pickupBars: number` → `pickupOffset: Fraction` ("the offset where the bulk downbeat sits, relative to the lick's start"). `pickupBars: 1` becomes `pickupOffset: [1, 1]`. `applyPickupBarShift` becomes `applyPickupOffsetShift(baseAlignment, pickupOffset)`.
- `detectPickupBars` becomes `detectPickupOffset`: returns `firstSoundedDownbeat` (in fractional bars), not just `floor` of it.
- Alignment subtracts the *exact* fraction from the base: e.g. on long ii-V-I, base `[2, 1]` − `[1, 8]` (eighth pickup) = `[15, 8]` — the pickup sits one eighth before bar 2 (bar 1 last eighth, on V's last eighth) and the bulk on bar 2. Subtraction is fraction arithmetic via `addFractions(base, negate(pickupOffset))`.
- Migration: existing `pickupBars: N` licks read as `pickupOffset: [N, 1]`. No data change.

**Test plan.** New test cases in `progressions.test.ts` for half-bar and eighth-bar pickups; integration tests in `super-phrase.test.ts` covering long ii-V-I with eighth-pickup placement.

## 2. Multi-chord licks that span an unusual bar boundary

**The problem.** A 2-bar `V-I-major` lick is currently aligned via `PROGRESSION_LICK_CATEGORIES['ii-V-I-major-long'].V-I-major.offset = [1, 1]` — V starts on bar 1, I on bar 2. But suppose someone authors a `V-I-minor` lick where the V occupies a *half* bar (the lick implies a quick V→I resolution), or a 3-bar `iii-VI-ii-V-I` lick that crosses two existing progression-template boundaries. There's no machinery to express "this lick spans these specific chord roles in this specific bar pattern."

The current model is one-dimensional: a single offset places the whole lick. For multi-chord licks whose internal harmony layout is *different* from the progression's, we silently let the lick's intrinsic harmony get discarded (`buildPhraseFor` always replaces it with `progressionHarmony`) — which is fine for chord-quality licks but fails for licks whose melody is engineered around a specific internal harmonic rhythm.

**Plan.**
- Detect mismatches: compute "harmonic checksum" (chord-quality sequence + per-segment bar count) for both the lick's intrinsic harmony and the target progression's harmony at the lick's window. If they diverge beyond a threshold, refuse the placement (or warn at lick-add time).
- For the *legitimate* case (lick's harmonic rhythm matches but the *bar offsets* differ), introduce `lick.alignment` as a per-progression override map:
  ```ts
  alignment?: Partial<Record<ChordProgressionType, Fraction>>
  ```
  This lets a curated lick declare "on long ii-V-I I want offset `[1, 1]` (V starts bar 1)" or "on rhythm changes I want offset `[3, 1]`." The resolver consults `lick.alignment[progressionType]` before falling back to `PROGRESSION_LICK_CATEGORIES`.
- Tests: a synthetic 3-bar `iii-VI-ii-V` lick placed on rhythm changes; verify the override wins over the category default and the harmony chart matches.

## 3. Substitutions + pickups interaction (untested invariant)

**The problem.** With `enableSubstitutions: true`, the engine maps a `minor-chord` lick onto a dominant chord via the minor-over-dominant rule (lick transposes a semitone above the dominant root). The substitution alignment is computed in `getSubstitutionAlignmentOffset`. Per the current code, `resolveLickAlignmentOffset` returns the substitution offset and `resolveAlignedLickOffset` then applies `applyPickupBarShift` to it — so on paper, `pickupBars` is honored on substituted alignments. But this isn't covered by any test. The first time someone authors a `minor-chord` lick *with* `pickupBars: 1` (e.g. an Am7 lick with a triplet pickup) and substitutes it onto a G7 on long ii-V-I, we'll find out whether the invariant actually holds — and won't get a regression alarm if a future refactor breaks it.

**Plan.**
- Add an integration test: synthetic `minor-chord` lick with `pickupBars: 1` + `enableSubstitutions: true` + long ii-V-I; assert (a) `getLickBars` reflects the pickup shift, (b) the pickup falls on the bar *before* the V, not on the V's downbeat, (c) the substitution still transposes the lick a semitone above the V's root (Ab over G7).
- Add a parallel test for the auto-detected pickup case (lick with no explicit `pickupBars`, anacrusis pattern in notes, substitutions enabled).
- Cross-link from the substitution rules section to this alignment doc so the invariant is discoverable.

**Out of scope.** Cross-rule pickup composition (e.g. minor-over-dominant *and* tritone-sub stacked) — the substitution engine only supports one rule per lick today.
