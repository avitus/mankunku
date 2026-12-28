# Tune System

Everything that turns a full song form into something the app can render, play, and score against. Licks are the app's original unit; tunes were added on top **without** forking the playback, scoring, or notation engines — the design constraint throughout was "bridge into the existing `Phrase` pipeline rather than build a parallel one."

Source lives in `src/lib/tunes/` (domain + importers), `src/lib/music/tune-notation.ts` + the layout modules (engraving), `src/lib/notation/` (DOM-adjacent geometry), `src/lib/matching/` (melodic recognition), and `src/lib/state/tune-*.ts` (UI state).

The [Harmonic Analysis plan](./harmonic-analysis.md) tracks overlapping key-center
and progression analysis, now shared by live lick-practice preview and session
planning. Cornerstones take priority when assigning exercises; compatible major
regions offer eligible major licks in the remaining space. The plan records
finite-chorus boundaries, validation and future milestones.

## The data model

```typescript
interface Tune {
  id: string;
  title: string;
  composer?: string;
  key: PitchClass;              // CONCERT — unlike curated licks, which are all stored in C (C minor for minor licks)
  timeSignature: [number, number];
  style?: string;               // 'Medium Swing', 'Ballad', …
  backingStyle?: BackingStyle;  // saved accompaniment style; see "Tune desk accompaniment"
  tags: string[];
  sections: TuneSection[];
  source: TuneSource;           // 'curated' | 'user' | 'imported-ireal' | 'imported-biab' | 'imported-pdf' | …
  difficulty?: DifficultyMetadata;
  pdfUrl?: string;              // storage path of the original PDF, when imported that way
}

interface TuneSection {
  label: string;                // 'A', 'B', 'Intro', 'Coda', …
  bars: number;                 // authoritative even when melody is sparse or absent
  repeatStart?: boolean;        // |:
  repeatEnd?: boolean;          // :|
  ending?: 1 | 2;               // numbered volta
  pickupLength?: Fraction;      // printed length of an anacrusis first bar (0 < L < bar); the timeline still holds a full bar
  notes: Note[];                // SECTION-LOCAL offsets, starting at [0,1]
  harmony: HarmonicSegment[];   // SECTION-LOCAL offsets
}
```

Two decisions carry most of the weight:

**Tunes store their real concert key.** A curated lick is stored in C (its TONIC — C minor for minor licks, with `Phrase.mode`) and transposed to wherever it's needed; user licks keep their entered key. A tune in F is stored in F — transposing a whole chart on save would throw away the composer's spelling. `transposeTune` (book-loader) shifts to any target key at query time, and `HarmonicSegment.symbol` carries the raw chord text so display never loses the chart's own fidelity.

**Section offsets are section-local.** Sections are self-contained, which is what makes repeat expansion and section reordering tractable. Nothing downstream consumes sections directly — everything goes through the flatten.

## Flattening: two timelines

`flattenTune(sheet, options)` (`tunes/flatten.ts`) concatenates sections into one continuous melody + harmony timeline. It produces **two different timelines depending on one flag**, and confusing them is the single most common source of bugs in this subsystem:

| | `expandRepeats: false` (default) | `expandRepeats: true` |
|---|---|---|
| Called the | **notation timeline** | **playback timeline** |
| Order | sections once, in written order | repeats written out (body, ending 1, body, ending 2) |
| Consumed by | the chart renderer, chart markers | the backing-track scheduler, session windows |

`FlattenedTune` carries the bridge between them:

- `noteSourceIndices[i]` / `segmentSourceIndices[i]` — playback-timeline index → notation-timeline index. Identity when unexpanded; on an expanded timeline both passes of a repeated section map back to the *same* notation index, which is what lets one chart marker light up on both passes.
- `sectionMap[]` — one entry per emitted section in this timeline's order: which authored section it came from, and its bar offset here.
- `totalBars`.

`notationBarForPlaybackBar` (tune-practice-plan) is the helper that walks `sectionMap` to project a playback bar onto its chart bar.

## Bridging into the Phrase pipeline

`tuneToPhraseWithFlat(sheet, options)` (`tunes/to-phrase.ts`) wraps a flatten in a `Phrase` (`source: 'tune'`, `category: 'user'`), so `playback.ts`, `backing-track.ts`, and the scorer consume a tune with zero new orchestration. It returns the flatten alongside the phrase deliberately — consumers that need provenance take this form so phrase and provenance cannot diverge. `tuneToPhrase` is the convenience wrapper for callers that don't.

## The book

`tunes/book-loader.ts` mirrors `phrases/library-loader.ts`:

- `getAllTunes()` — curated + user-created + community-adopted, deduped by id, earlier source winning (curated > user > adopted).
- `isCuratedTuneId(id)`, `getTuneById(id)`.
- `tunes/tune-slug.ts` — readable URLs (`/tunes/autumn-leaves?licks=1`, 2026-09-16). The slug is an ALIAS derived from the title at read time (`slugify(foldAccents(title))`, shared with the docs heading anchors via `util/slug.ts` — the accent fold is separate so anchors stay byte-identical), never a stored id: `Tune.id` is the cloud primary key, two foreign keys, the PDF bucket path and the IndexedDB key, so it stays as minted. `resolveTuneRef(ref)` tries the id first (old URLs, bookmarks and the PDF flow's pre-assigned id keep resolving), then the slug; duplicate titles get `-2`, `-3` in curated-then-creation order (`sheet-<ms>` ids sort by time); an unsluggable title falls back to the id; a renamed title moves the slug. `tunePath`/`tunePracticePath` build links — always from the BASE sheet, since `transposeTune` suffixes the id. Both `/tunes/[id]` routes accept either form; the community browse and the editor's `?edit=` keep ids.
- `transposeTune(sheet, targetKey, rangeLow?, rangeHigh?)` — whole-sheet transposition: melody shifted with ONE octave adjustment computed over the whole sheet (`bestOctaveShift` against the player's range, so sections stay in a consistent register), chord roots and bass shifted, and `symbol` text re-derived via parse → shift → format (`transposeChordSymbol`); an unparseable symbol is dropped rather than left displaying the old key's chord.

## Importers

All five add-paths converge on the same `Tune` shape. Two shared modules do the converging:

- **`segment-from-symbol.ts`** — the one place chord text becomes a `HarmonicSegment`. Maps the open-ended written symbol onto the closed `ChordQuality` enum, picks a default scale context, and stamps the raw concert text into `symbol`. Manual entry and every importer route through it, so a `C7b9` typed by hand and a `C7b9` read off a PDF produce identical data.
- **`section-builder.ts`** — the one place a flat bar-by-bar structural reading (rehearsal marks, repeat barlines, voltas, pickup flags) plus absolute-offset events becomes `TuneSection[]`. Both score importers feed it, so equivalent structural readings produce identical forms *by construction*. Its rules were grown against real charts: split at marks / `|:` / after `:|` / at volta-membership changes; a flagged anacrusis stays unlabeled and outside repeats and carries its printed length as `pickupLength` (MuseScore's `len=`; the PDF path takes `ModelBar.pickupBeats` when the source measured it, else the bar's first pitched beat); an orphan `:|` synthesizes a repeat from the top; unmarked sections take the next unused letter; ending sections inherit their body's label; the in-effect chord restates across boundaries.

| Module | Input | Notes |
|---|---|---|
| `import/ireal.ts` | `irealbook://` and `irealb://` URLs | Includes the 50-char-chunk unscrambler for the `irealb://` variant (the transform is an involution). Playlists yield many sheets. Harmony only — iReal charts have no melody. |
| `import/biab.ts` | `.SGU`/`.MGU` binary, or BIAB MusicXML | Binary reader follows MuseScore's `importexport/bb` layout (version byte, pascal title, style/key/tempo, RLE chord-extension streams over a 255-bar × 4-beat grid). MusicXML is the recommended fallback when the binary read comes out wrong. Harmony only. |
| `import/musescore.ts` | `.mscz` / `.mscx` | The richest and only **lossless** import. Reads staff 1 voice 1 as melody, `<Harmony>` as changes. Resolves both pitch conventions exactly: `<Note><pitch>` is already concert; `<Harmony>` roots are written-pitch and get shifted back by `<transposeChromatic>`; `<KeySig><concertKey>` gives the concert key directly. A pickup is a measure with `len=` **and** an `<irregular>` child (the exclude-from-count flag — `len=` alone is also what split measures carry); it is right-aligned into a full first bar and its printed length carried as `pickupLength`. |
| `import/claude-pdf.ts` + `import/pdf-*.ts` | A PDF, via `/api/tune-parse` | Geometry detection (staves, barlines, chord text, noteheads) feeds Claude's transcription one **system** at a time; `claudeJsonToTune` converts the returned JSON. `extractionConsistencyScore` counts structural warnings (resyncs, bar-count mismatches, overview disagreements) and the route buys a steadying second pass when it's high *and* the clock allows. `pdf-system-assemble.ts` decides the sheet-opening pickup from three signals — the model's flag, a first bar narrower than 0.8× the median bar width, or a first onset at or past mid-bar (the late-onset rule that catches LEGATO's habit of writing a pickup as a full measure behind a leading rest) — and moves a rehearsal mark off a pickup bar onto the first full bar. `claudeJsonToTune` stamps the pickup's printed length from `ModelBar.pickupBeats` when the source measured it, else from the bar's first pitched beat; a chords-only pickup keeps none. Output always lands in a review panel — warnings name the *printed bar* they refer to. See "PDF import timing" below. |
| `import/omr-transcription.ts` | A PDF **plus** a locally-generated `.omr.json` (the `omr/` Python subsystem, `python -m omr transcribe`) | Hybrid fusion: the OMR transcription supplies **melody** for every system it covers (validated as untrusted input, flat measures sliced into systems by geometry bar counts, whole-note fractions converted to declared-denominator beats), while the text layer keeps chords/marks/endings and geometry keeps bar counts. Covered systems never call `/api/tune-parse`; uncovered ones fall back to Claude (or stay blank without a key). Recorded comparison: melody pitch agreement 0.89–1.0 vs the Claude reader's 0.5–0.6, chords at exact printed positions on 2 of 3 charts, A-Train's full repeat form strict-exact — pinned in `pdf-vs-musescore.test.ts`'s OMR family (`omrFloors` in the corpus manifest; re-record via `npm run test:sandbox -- diagnostics record-omr-fixtures --project=chromium`). |

### PDF import timing and partial results

Transcription latency is set by the model, not the chart. Measured 2026-08-09
against the live API, one system-mode call on the same 4-bar crop ran **15s at
`effort: 'low'` and 109s / 180s / 345s at `'high'`** — Fable spends 7k–23k
adaptive thinking tokens to produce a ~250-token answer, and `thinking:
adaptive` emits nothing at all between `message_start` and the final second.
Three consequences shape the design, and none of them are tunable by guessing a
bigger number:

- **The response is an NDJSON heartbeat stream** (`Accept:
  application/x-ndjson`; plain JSON otherwise). A `progress` line every 3s,
  then exactly one terminal `result` or `error`. nginx's `proxy_read_timeout`
  measures the gap *between* reads, and a browser cannot tell a thinking model
  from a dead socket — the heartbeat answers both. The client's deadline is
  therefore an **inactivity** budget, never a total elapsed time.
- **No single request stacks model calls without budget.** The per-bar QA
  re-read is bought only if the first pass returned inside
  `SYSTEM_RETRY_BUDGET_MS`; past it the shaky transcription is returned with a
  warning naming the skip. The model *fallback* is unbudgeted — it only runs
  when there is no transcription at all.
- **A failed system costs only that system.** `pdf-import-run.ts` fans the
  systems out, retries each independently, and keeps what succeeded.
  `assembleClaudeDoc` pads a missing system to empty bars, so the chords and
  bar layout still come from the page and `importReviewNotes` flags those bars
  as untranscribed. Only a geometry failure — or every system failing — drops
  to whole-PDF extraction. The earlier `Promise.all` fan-out did the opposite:
  one abort discarded every completed system and restarted on the slowest path.

**The meter is declared, not discovered.** Every per-line prompt needs the beat
grid, so the meter has to be known before the first request goes out. It used
to be read off a *full transcription of line 1*, which serialised the entire
import behind one model call — 263s of a 604s run, 43%, to learn something the
user can read at a glance. `TimeSignatureSelect` now asks up front, beside the
source-pitch control, and every line goes out at once.

Detection was considered and rejected as the primary source: MuseScore exports
put the meter in the PDF **text layer** as SMuFL `timeSig*` glyphs (`U+E084`
stacked, right after `gClef` `U+E050`) — present in 9 of the 10 reference
charts, and `pdf-text-chords.ts` already walks that exact item list — but the
tenth is a Sibelius/Inkpen2 export whose music font is not SMuFL and carries no
such glyphs. Asking is universal; detection would have needed the ask as a
fallback anyway. The model still *reports* the printed meter for systems that
show one, and that is used as a free cross-check: a declaration contradicting
the print becomes the first review warning rather than silently reshaping every
bar.

`source-transposition.ts` handles a question every add-path has to ask: the chart in front of the user may be a written-pitch part (a Bb book page, an Eb alto edition). Every add method lets the user declare the source pitch, and this module shifts to concert on the way in.

`adopted-tune-validator.ts` structurally validates foreign payloads (community adoptions, the community listing and detail page, PDF conversions) against caps — `MAX_SECTIONS_PER_ADOPTED_TUNE`, `MAX_BARS_PER_SECTION`, `MAX_NOTES_PER_ADOPTED_TUNE`, and the meter rule in `tunes/meter.ts` (`isSupportedMeter`: a whole-beat numerator up to 32 over a power-of-two note value up to 64), because the community preview draws one beat mark per numerator and the engravers split notes at every barline. That rule is shared: the Band-in-a-Box MusicXML, MuseScore and PDF importers refuse a meter outside it, so an import never saves a tune that sharing would hide. The listing validates every row before the desk can auto-preview it, and decides its page boundary on the rows fetched, so a dropped row never hides the next page.

## Engraving

`music/tune-notation.ts` renders a `Tune` to ABC. It and `phraseToAbc` retain separate layout entry points, but share the rhythm-to-notation layer in `music/rhythm-notation.ts`.

`prepareRhythmNotation` fills silent gaps, groups rests and splits notes at barlines into tied display fragments. Source-index ranges survive splits and merges, keeping editor selection attached to the stored notes. Pickup prefixes and complete measure rests remain layout-aware. `rhythmGroups` supplies both entry points with beam decisions and explicit tuplet ratios/counts, including mixed-duration and partial triplets. Duration formatting and the existing rest helpers also live in this module; `notation.ts` re-exports their original API for callers.

These are display transformations only: stored notes, recorder fitting and playback timing are not rewritten. Attack decorations stay on the first fragment, outgoing ties and glissandi on the last, and tied continuations keep their original harmonic spelling. Pitch spelling and articulation conversion were already shared; section labels, chords, repeats, endings and system layout remain the tune renderer's responsibility.

- `tuneToAbc(sheet, options)` and `tuneToAbcWithMap(...)`. The `WithMap` form additionally returns `BarAnchor[]` and `ChordSlotAnchor[]`: char-span anchors into the emitted ABC that the hit-zone layer maps onto rendered geometry.
- Chords, repeat barlines, numbered endings, section letters, and multi-system reflow are all handled here.
- **Note spelling runs the shared chain.** Since 2026-09-11 `renderElement` spells each note through the same `spellingContextAt` + `resolveUseFlats` call as `phraseToAbc`: explicit `Note.spelling` › the enharmonic already in the key signature › the segment's declared `scaleId` (settles only b3/#9, b5/#11 and #5/b13) › diatonic to the governing chord › the key's side, with chord roots read in the chart's `mode`. Before that it ran its own copy without the scale tier, so the lick-practice lead-sheet row (which engraves through `tuneToAbc`) disagreed with the lick chart and the note list on 7,415 of 55,380 curated-lick renders. One consequence for tunes: importers synthesize a segment's scale from its chord quality (`scaleIdForQuality`), and 7b9, 7#9 and 7alt default to the altered scale, so an UNSPELLED melody note on their #9 prints as the b3 — as the lick chart already did. Notes an importer stored with a spelling are untouched.
- **Chord roots are spelled once, in the ABC text.** `chordDisplayText` respells a parseable symbol's root and bass for the display key through `displayPitchClass` (diatonic sharps in sharp keys: G#-7b5 · C#7b9 in written A, Gb7 in F), and NotationDisplay's pretty tspan pass must draw exactly those letters. It rebuilds each annotation through `chordDisplayModelFromText`, which since 2026-09-17 keeps the spelling the text carries; before that it re-parsed the text into the canonical `PitchClass` root (Ab for G#) and drew Autumn Leaves' minor ii-V-i on tenor as A♭ø7 · D♭7(♭9) under three sharps, beside a correct F♯- — the one canonical sharp. Pinned on the MuseScore fixture in `tune-notation.test.ts`, on the detail page in `tunes.spec.ts`, and for the lick-practice row and chart together in `lead-sheet-notation.test.ts`.
- **Pickup bars.** A tune's anacrusis is a FULL bar on the timeline (melody right-aligned behind a silent lead-in, so playback, the backing grid, the playhead and every `bars × barLength` consumer stay uniform) and a SHORT bar in the engraving. `music/pickup.ts` is the one resolver: `resolvePickupLength` returns the explicit `TuneSection.pickupLength` when the melody agrees with it (no pitched note inside the silent prefix), else — only for the legacy import shape every importer wrote before the field existed: the FIRST section, blank label, exactly one bar, with a form after it (a lone blank section is a lick's lead-sheet window, never a pickup) — the length inferred from the first pitched beat (`pickupLengthFromMelody`, floored to the beat unit), so tunes imported before the field existed render right with no re-import and no hydrate-time write. A labelled section whose first bar is a padded pickup (the Amazing Grace / Saints charts, curated until 2026-10-25 and test fixtures since) needs the field. Given a length, the renderer starts the gap-fill at the silent prefix (stored rests inside it are dropped, one straddling it is clipped), shortens the chord voice's spacers to match, gives the partial bar no bars-per-line column (a pickup-only section shares the first system with the section it leads into), emits `[I:setbarnb 1]` after its barline because abcjs counts an anacrusis as bar 1, closes a pickup-only section with a thin `|` — or lets the next section's `|:` be its barline, since a thin bar before `|:` would print two — and hands the pickup line the boxed letter of the following section — abcjs draws part labels only at a line start — which `NotationDisplay` then nudges over the first full bar (`nudgePartLabelsPastPickups`, `pickupPartLabelDx`), as MuseScore prints it. A field that contradicts the melody falls back to the full bar. The lead-in is still the count in playback: a tune opening on a pickup is counted on through that bar (`playPhrase`'s `countIn.pickup`, the bar becoming the count's last; the band sits it out on both the desk and in practice), and the desk's and tune practice's playheads mark the pickup only from its first printed beat (`isInPickupLeadIn`, 2026-10-25 — Black Orpheus's one-beat pickup used to light on beat 1, under a silent drummer). The editor's `setTunePickup` writes the same shape back (see [State Management](./state-management.md#tune-entry-state-srclibstatetune-entrysveltets)). The OMR bridge (`tunes/import/omr-transcription.ts`) mirrors the Python validator: a short FIRST measure with a form after it is the anacrusis — right-aligned into a full bar and carried with its exact length as `ModelBar.pickupBeats` (which `claude-pdf.ts` prefers over the first-beat derivation) — while a short later measure is a misread flagged for review ("fills N of M beats"), with one exception, the **complement rule**: a short LAST measure passes when the first and last together fill exactly one bar; a lone short measure complements nothing. LEGATO itself tends to write a pickup as a full measure behind a leading rest, which the assembler's late-onset rule already catches (pinned on the recorded Donna Lee run).

The Autumn in New York production snapshot in `tests/fixtures/leadsheets/autumn-in-new-york.json` pins the four-bar head layout. Its third chord in section C bar 4 must not shrink the whole chart to three-bar systems. Practice uses the same density decision regardless of setup focus mode; detail/setup retain their existing two-bar narrow-screen layout and four-bar desktop layout.

Layout policy lives in pure modules beside it:

- **`pickup.ts`** — the anacrusis resolver above (`resolvePickupLength`, `pickupLengthFromMelody`, `isPickupOnlySection`, `pickupPrefix`, `pickupFirstBeat`), plus the editor's option list (`pickupLengthOptions`: every eighth-note multiple inside the bar) and beat labels (`pickupLengthLabel`).
- **`chart-layout.ts`** — density-aware reflow (`suggestBarsPerLine`, 4 bars per system, including silent stretches and ordinary eighth-note runs; 3 only for exceptional density of 12+ pitched notes or 4+ chord changes in a bar), multi-rest runs, `CHART_STAFF_WIDTH` (750), and jazz slash notation for chord-only charts (no stored melody entries). In a head, full-bar silence prints a whole-measure rest in any meter, including entirely silent sections; explicit stored rests also remain rests. A partial pickup bar prints a rest of its own length, never slashes.
- **`chord-layout.ts`** — the app-wide pretty chord convention, **display-only**. `chordDisplayModel(cs)` (and `chordDisplayModelFromText`) splits a `ChordSymbol` into root + the minor "-" on the baseline, a superscript run with real glyphs (Δ7, ø7, °7, +7, 7sus4), a single alteration parenthesized inside that run and two or more stacked in one tall paren pair (`supStack`), and a hanging slash bass; `chordTspanSpecs` turns the model into the `ChordTspanSpec[]` `NotationDisplay` draws in `--chord-font`, and `ChordChart` / `ChordSymbolText` render the same model in HTML. `formatChordSymbol` and the ABC text stay canonical ASCII-plus-Δ (`chordDisplayLine` for single-line contexts), so the convention never leaks into stored data or aria text.
- **`lead-sheet.ts`** — `leadSheetTuneFor(phrase)` wraps a lick as an untitled one-section `Tune` (at most `LEAD_SHEET_MAX_BARS` = 4) so the lick-practice lead-sheet row can ride `NotationDisplay tune=`; `leadSheetAbcOptions` supplies the three `TuneAbcOptions` added for it — the phrase's `mode`, one stretched system, no bar number.
- **`ending-layout.ts`** — first/second-ending (volta) policy following Sibelius / Real Book convention: `[1]` continues the approach system when there's room; `[2]` always opens a fresh system with **no musical pad bars**, aligned under `[1]` by a post-render indent. Stacked `[2]` glyphs are *repositioned*, never horizontally scaled — scaling was the original source of squashed noteheads and "2"/chord collisions. Line art scales instead: the volta onto `[1]`'s span, and every beam, tie, slur and triplet bracket by `endingLineArtTransform`, which carries each end with the note it rests on (abcjs draws a beam as `path.abcjs-beam-elem` with no group, so until 2026-10-25 a stacked `[2]`'s beams never moved). The pass assumes abcjs drew the `[2]`'s system full width, which it does for every system but the last: a stacked `[2]` that ENDS the tune emits `%%stretchlast 1`, or its staff stops two bars in and the slid bars float past it (Mankunku Blues, 2026-10-25). A stacked `[2]` also opens on a barline (`|[2`), which the pass moves under `[1]`'s. A section whose first bar is a partial pickup (`pickupBar`) fills one column fewer; a pickup-only section fills none and leaves its system open for the section after it.
- **`chord-symbol.ts`** — the canonical chord model. `ChordSymbol` preserves what the lead sheet actually says (base quality, stacked extension, alterations, slash bass) independent of the closed `ChordQuality` enum the audio layer voices. `parseChordSymbol` / `formatChordSymbol` / `transposeChordSymbol` / `chordSymbolToQuality`.

`src/lib/notation/` holds the DOM-adjacent half, all of it DOM-free and unit-testable:

- **`chart-geometry.ts`** — turns ABC char-span anchors plus a reduced view of abcjs' rendered layout into hit rectangles (bar zones, per-beat chord zones) and beat-advance logic. A partial pickup bar gets cells only from its first printed beat (beat numbers stay those of the full bar, so a chord written from a cell lands on its real offset), marker clipping maps only its printed span, and beat stepping never enters its silent prefix.
- **`abcjs-adapter.ts`** — adapts abcjs' returned `visualObj` onto those pure shapes. abcjs types are deliberately *not* imported; the interfaces structurally describe only what's consumed.
- **`follow-scroll.ts`** — teleprompter math: fractional bar position → translateY, keeping the music near a fixed reading line. Backward returns preview their destination two quarter-note beats early. Both tune playback and lick practice switch from the head notation to the solo chord chart at that same preview position; audio, phase labels and scoring retain the sounding position.
- **`ending-align-dom.ts`** — applies the ending-layout transform to rendered SVG and returns the transforms it applied, keyed by staff wrapper. `NotationDisplay` maps the `[2]` system's layout items through the same rule (`alignSystemLayouts` in `abcjs-adapter.ts`) before building bar zones, so range markers, the practice playhead, the editor's hit rects and the chord-editor overlay follow the moved glyphs — the zones come from abcjs's pre-alignment `visualObj`, and until 2026-09-16 they were drawn at the line start while the music sat under `[1]`. The per-system bands are measured from the SVG after the pass and carry only y, so they need no remap.
- **`abcjs-loader.ts`** — the one dynamic import of abcjs, memoised (`load()` shared by every caller, `loaded()` synchronous once resolved, a failed fetch retried rather than cached). `NotationDisplay` reads from it; a route that will engrave calls `load()` early — the lick-practice session at mount — so the first staff never pays the chunk download at the moment it must be read.

`tuneToAbc` takes `TuneAbcOptions` — `defaultLength`, `barsPerLine`, `mode` (a Tune carries no mode of its own; minor draws the relative major's signature and prints `K:Dm`, as `phraseToAbc` does for a minor lick), `stretchLast` and `measureNumbers` (the last three added for the lead-sheet row, defaults byte-identical).

`NotationDisplay.svelte` (`src/lib/components/notation/`) is the single component behind all of it, taking either `phrase` or `tune` (+ `instrument`), with `variant: 'print' | 'practice'`, `selectedIndex`, `cursorIndex`, `rangeMarkers` (a `status: 'playhead'` marker is the moving current-bar band the lick-practice lead-sheet row uses, drawn from abcjs's own bar geometry), `autoScrollPlayhead` + `playheadBarFraction`, `tuneOptions`, `frameless` and `staffWidth` (the SVG is sized by width, so that number is the zoom), and optional `onSelect` / `onBarClick` / `chordEditor` wiring for the editor. Note the deliberate asymmetry: changing `selectedIndex` re-renders, changing `cursorIndex` or a marker's status only swaps CSS classes and overlay rects — so playback can drive them per-note without re-engraving the chart. abcjs facts it works around: responsive mode sets the SVG `position:absolute` inside a `padding-bottom: h/w%` aspect box, all inline (sizing by width needs `!important` on four properties), and a `T:` line reserves masthead height even when CSS hides the title — hence `title: ''`.

## Progression detection

`tunes/progression-detector.ts` finds known progression shapes (`PROGRESSION_SHAPES`) inside a flattened tune's harmony. It's **timeline-agnostic**: pass the notation flatten for chart annotations or the expanded flatten for playback scheduling, and the returned `segmentIndices` refer to whichever harmony array was scanned.

```typescript
interface DetectedProgression {
  type: ChordProgressionType;
  slots: DetectedSlot[];          // one per shape slot, in order
  segmentIndices: number[];
  localKey: PitchClass;           // concert local tonic (Bb inside an F tune)
  tuneKeyDegree: ScaleDegree;     // localKey labelled against the tune's key ('4' = the IV key)
  startOffset: Fraction;
  duration: Fraction;
  startBar: number;
  endBarExclusive: number;
  wrapsAround: boolean;           // trailing slots matched by wrapping to the top of the form
}
```

`detectProgressions` is cyclic by default (a form loops, so a turnaround's resolution can live at offset 0). The short cadences' tonic slot is **optional** (`ShapeSlot.optional`, 2026-09-17): a half-bar ii-V whose resolution is deceptive or absent still matches, one bar long, with no tonic slot — so a `major-chord` role has nowhere to land on it and the matcher offers nothing for that role (Autumn Leaves bars 22-23, `E-7 A7 | D-7 G7`, matched nothing before). `selectNonOverlapping` resolves competing matches longest-first, with `SHAPE_PRIORITY` (most specific shape first) breaking duration ties; the session planner applies the same rule lick-aware (below), and the setup preview uses it as-is.

**Tonic blues regions (2026-12-12).** The `blues` shape is one slot: the tune-key I7 for at least a bar. A blues whose tonic is a two-chord vamp (F7 Eb7 in every tonic bar) has no such bar, and the slot table cannot say "these two chords, any number of times", so `detectProgressions` runs one more pass after the shapes (`tonicBluesRegions`). A region starts on the tune-key I7 and alternates with a bVII7 neighbour of at most a bar; the neighbour must return to the I7 at least once, a trailing neighbour then belongs to the region, the whole must last a bar, and nothing wraps the form. It is emitted as an ordinary `blues` detection in the tune key with ONE slot holding every segment, so lick matching, cornerstone reservation and the key-centre rail need nothing new. Single-chord detections inside it are kept beside it. The rule is chord-level on purpose: a tune-wide "this is a blues" licence would open the bars where the tonic blues scale clashes (a substituted IV, a ii-V chain). Because that one slot holds two chords, `roleWindowsFor` sizes a single-chord role by the slot's LEADING same-chord run, so a `dominant-chord` lick never takes the neighbour's bars.

## Lick matching

`tunes/lick-matcher.ts` turns detected progressions into ranked, **mastery-aware** suggestions. Pure core over injected `LickMatcherDeps`; `buildLickMatcherDeps` is the *only* function that touches persistence, and it imports loaders exclusively — never the store's setters, which enqueue cloud pushes.

Eligibility keys off `prog:*` tags first. Category *overrides* are write-only at read time, so a user's re-categorization survives only as the auto-seeded prog tags; a lick's inline `category` remains a valid secondary signal for curated licks. Category-`user` licks with no prog tags land in an `uncategorized` bucket so they surface as needs-setup rather than silently failing to match.

Each `LickSuggestion` carries the target key, the insertion offset and bar, the template alignment offset, every eligibility path that applied (`matchSources: ('prog-tag' | 'category' | 'substitution')[]`, `[0]` the strongest), the active substitution rule if any, and a `masteryTier` (`known` | `learning` | `unknown`, `classifyMasteryTier`) derived from the lick's unlocked-key count and practice history — which is what stops the app suggesting a line in a key the player hasn't earned.

### Trick suggestions

The same matcher also emits suggestions for the melodic-device variants the user has *selected* (`state/tricks.svelte.ts`), and they are gated more tightly than licks. A variant whose device implements `compatibleQualitiesFor` is matched by `resolveQualityRoleEntry` against a **full-bar** progression chord of one of its qualities, in the device's own most-characteristic-first order, and is then re-rooted onto **that** chord rather than the progression's tonic — so an altered triad pair lands on the V of a long ii-V-I. When no chord in the progression qualifies, the variant is skipped for that progression rather than placed somewhere it doesn't belong. Chord substitutions are deliberately bypassed on this path, and devices that don't implement the hook fall back to ordinary category-registration alignment.

Scoring a trick window goes through `scoring/fluency.ts` rather than the exact-phrase scorer, with the played onsets rebased by the insertion's alignment shift. See [Trick Scoring](./trick-scoring.md).

## Session planning

The lick-practice split is mirrored exactly: pure logic in a plain module, a thin runes wrapper, and the route owning audio orchestration.

**`state/tune-practice-plan.ts`** (pure):

- `buildSessionPlan(deps)` → `InsertionPoint[]`. Takes EVERY detection, overlaps included, and selects **lick-aware** (2026-09-17 — before, `selectNonOverlapping` kept the longest detection before any lick was matched, so a long ii-V-i with no cadence lick ready named a single-chord minor lick across its whole band, aligned two bars in). Each detection's suggestions are grouped into **role windows** by alignment offset: a single-chord role (`isChordQualityCategory`) is the aligned slot's coalesced chord run, offered only to licks no longer than it (`LickSuggestion.lengthBars`) and typed as the chord's vamp (`minor-chord` → `minor-vamp`, etc.; `diminished-chord` keeps the parent type and colour but its `bandName` reads "Diminished" — every other window's `bandName` is its band type's short name); a phrase role runs from its aligned bar to the progression's end, stretched to hold the group's longest lick (an unresolved ii-V's resolution bar) and taking the harmony segments inside the stretch. Windows with a lick are placed first — a window holding a lick the player HAS in that key (`masteryTier` known or learning) before one holding only unknown material (Points mode admits the player's whole book — `ownBookOnly`, never the curated catalog, 2026-10-07 — so a cadence may hold a lick of theirs never played in that key), then longest span, then `SHAPE_PRIORITY` of the parent, then position — kept when segment-disjoint from everything kept; the bare detections follow by the same rule, so an untouched stretch still shows its progression band. Each point carries `progressionType` (the band: colour, name, rotation pool), `detectedType` (provenance), `keyCenter` (the top suggestion's target, else the local key), both timelines (playback bar range + notation segment indices/bar range/time range) over the WINDOW's span, absolute transport open/close ticks, its suggestions (capped per window by `suggestionLimit` — Points mode's `MAX_SUGGESTIONS`), and a `markerKey` grouping repeat occurrences so one chart marker maps to N playback windows. An already-selected, lick-less set plans identically.
- `headBarsForFlat(flat)` — the **jazz form rule**, implemented against the *expanded section map*, never raw repeat markers (imported charts express those inconsistently). A whole-form outline is a repeat where, once the second pass begins, the replayed body runs to the end with only a SHORT new tail after it — a second ending or coda shorter than the pass it follows. An internal repeat is anything else: new material interleaved with replayed material (`|: A :| B A` in an AABA chart), or a tail at least as long as the pass (`|: A [1 :| [2 | B` — Autumn Leaves, a 16-bar B after an 8-bar repeat; the closing A of an AABA chart authored as its own section reads the same way, since it is never a replay). Both are ordinary play-twice repeats, not form outlines. The length condition was added 2026-09-16: without it Autumn Leaves' head ended at the second A, where the melody stopped and the chart swapped to the changes sheet.
- `buildSessionPhrase({flat, timeSignature, playHead})` — head chorus (melody once) plus melody-free solo material. On a whole-form-repeat chart the expanded timeline *already* holds head pass + solo pass, so only the second pass's melody is dropped; on a repeat-free chart the practice chorus is an appended duplicate of the changes. A pickup is the head's alone (`pickupBars` from `soloPassPickupBars`, 2026-10-25): every practice chorus runs bar 1 to the end — the appended chorus starts at the form's bar 1, a whole-form repeat's solo pass drops a pickup bar it replays, and a head-less session opens on bar 1 — because the bar it would replay carries no chord and, after the head, no melody, so the band dropped out for a bar after the head and before every chorus. Session start and the setup preview first pass the flatten through `clearPickupBarHarmony`, so the band sits the pickup bar out under the count, as on the desk, and a chord a chart writes over it (When the Saints' C6) sounds from bar 1 — the window it opens survives the skip, a bar shorter. `buildSessionPlan` takes the same `pickupBars` (windows a bar sooner, detections in the pickup bar heard but never practiced) and `practiceStartBar` includes it, so the playhead maps every chorus onto bar 1 like the desk's form loop. It also returns the `sectionMap` of the timeline it emits — the head as played, each solo pass from bar 1 with later sections moved up, every chorus mapped — and `playedPhrase` carries it, because the backing reads it for section-final bars, chorus starts and intensity; the flatten's own map is one pass of the chart (CodeRabbit on #288, 2026-10-26). Melody notes stay a prefix of `flat.notes` so `PlaybackEvent.sourceIndex` provenance stays valid.
- `assignSuggestRotation(plan)` — least-used-first rotation per progression type, so a tune with four ii-Vs drills four different licks rather than the same favourite four times. A positional index-modulo would not work: each point's eligible list differs in order and length because the target key varies.
- `strictnessKnobs(strictness)` — maps onto **existing** pipeline knobs only; the grading scale never changes. Listening is identical at every level — octave-insensitive, because nothing is demonstrated in tune practice so there is no heard register to match, and bleed filter on — and the levels differ only in `cueLevel`: Guided names the lick over each band (`'lick'`), Standard the progression alone (`'progression'`), Solo nothing (`'none'`).
- `windowCandidates(suggestions, pickedIndex, cueLevel)` — the answers a window accepts: the named lick alone at `'lick'` (the pick, else the top rank), every fitting suggestion otherwise. The route scores the take against each and `bestCandidateResult` keeps the best, so a player who was never told which lick to play is graded on the one they chose. `insertionLabel` is the band-text rule (the lick, falling back to the progression when nothing fits; the progression; nothing — and never in freestyle).
- `applyInsertionResult(...)` — points = `round(overall * 100)`, doubled when this window *and* the previous one both clear `KEY_PROFICIENT_THRESHOLD` (0.90 — the existing pass bar, not a new threshold). A null score is a skipped window: no points, streak resets.
- `indexResultsByInsertion(results)` — keyed lookup, not array position. Results accrue in play order and a skipped window contributes none, so `results[i]` would map every later plan point to the wrong result after any gap.
- `resolvePickedSuggestion`, `insertionMarkerCleared`, `emptyResultTally` — the points-mode pick, the chart-marker status rule, and the running tally shape.
- `annotationsVisible({phase, playHead})` — while a head plays (count-in included) the chart carries no bands, no lick names and no pick card; everything appears with the solo chorus. `windowLabel(name, writtenKey, mode)` is the band text: the lick and the written key it is played in (`Cry Me a River · F#m`), because a single-chord window may sit two bars from where its progression began.

**`state/tune-practice.svelte.ts`** (runes wrapper) exposes the `tunePractice` rune, `previewSessionPlan`, `startTunePracticeSession(sheet, ppq, focusSpots?)` → `TunePracticeAudioPlan`, the phase transitions (`setup` → `count-in` → `head` → `running` → `complete`), window bookkeeping (`candidatesForWindow` over `expectedForSuggestion` / `trickForSuggestion`, `recordWindowResult`), and `buildFreestyleBook`.

`TunePracticeAudioPlan` hands the route the transposed `sheet`, a melody-free `changesSheet` (built by `tunes/changes-sheet.ts` `changesSheetFor`, which stamps each section's resolved pickup length so the partial first bar survives the note strip — a legacy-shape pickup is inferred from the melody), `chartOptions` (the melody sheet's own `barsPerLine` pick, passed to BOTH renders so the head→changes swap re-engraves identical systems — the density pick reads note counts and a melody-free sheet would otherwise widen its lines; pinned per corpus chart in `changes-sheet.test.ts` and on the practice page by the Autumn Leaves e2e), the `playedPhrase`, both flattens (`flat` in playback order, `notationFlat` for chart markers), `leadBars`, `countInBars` and `countInPickup` (the session opens on a pickup bar, so the count runs on through it), `duplicatedForm` (true on a repeat-free chart, where the practice chorus is an appended copy of the form) and `playHead`. Consumers must read `TunePracticeAudioPlan.playHead` — the *effective* decision (`config.playHead && hasMelody`) — rather than `config.playHead`, which ignores that a melody-less chart never plays a head.

**Chorus report.** `tunes/practice-report.ts` projects the emitted `playedPhrase.performanceForm` solo passes into four-bar chord systems. `TunePracticeReport.svelte` aligns each chorus's insertion windows beneath those changes; different closing harmonies have separate systems. Spot identity is the relative performed start (from scheduled ticks minus count-in ticks), duration and progression type, not source-relative offsets or `markerKey` (the head/pickup shifts those offsets, and an internal repeat may revisit the same marker within one chorus). Results join by insertion ID. The report receives its return URL from the base sheet; its transposed display sheet must not resolve navigation, because duplicate titles use identity-specific slugs. A scored grade other than `try-again` is landed; a completed silent window with a fitting lick is a missed opening. Unreached windows show No take, and windows without fitting licks show No matching lick. Neither contributes to needs-work selection. Mid-bar and multi-system windows retain their real span; overlaps use independent lanes.

The needs-work filter uses the latest completed attempt at each spot; an unplayed later chorus cannot erase an earlier miss. Selected spots can be retried across the full tune: `focusPracticePlan` filters only capture/cue windows, preserving the emitted harmony, melody and chorus timeline. The route holds this focus only until another report action or navigation, and clears it when a reused route switches tunes. Setup can clear it, and an incompatible setup returns an explicit message instead of silently starting an empty plan. Freestyle keeps its recognition report.

**Session results are not persisted.** No `recordAttempt`, no per-key lick writes, no adaptive movement. This is a product decision, not an omission — see [The Practice Modes](./overview.md).

## Freestyle recognition

`src/lib/matching/` is an n-gram inverted-index melodic matcher, shared between the server-side `/api/lick-match` attribution endpoint and client-side freestyle recognition.

- `encode.ts` / `live-feature.ts` — encode a `Phrase` (notated fractions) or a live `DetectedNote[]` stream (mic-time seconds, tempo-quantized to 16th-note ticks) into the same transposition-invariant `LickFeature`: semitone intervals + inter-onset intervals.
- `search.ts` — builds an interval 5-gram index (`DEFAULT_NGRAM_SIZE`), then for each query n-gram finds hits, groups by `(phraseIndex, offset)`, and scores each alignment. `pitchWeight` defaults to **0.6**, matching the project's 60/40 pitch-rhythm convention; `/api/lick-match` passes 0.7 explicitly because its tuned WJazzD-attribution weighting is the exception, not the rule.
- `book-index.ts` — `buildBookIndex` over the user's *own* licks. The server index is the WJazzD attribution corpus, which is the wrong corpus for "did the user just play a lick they know."
- `freestyle.ts` — the stateful debounced live recognizer (silence guard, per-lick cooldowns; create one per session). Fires at ≥ 0.9 confidence, reusing the `/api/lick-match` "quote" cutoff rather than inventing a bar; a minimum-length single-n-gram match needs 0.95, because its pitch side carries no discrimination.

`buildFreestyleBook` checks practice-set members, licks with practice progress and the player’s own or adopted licks. The live status line shows the recognized name and confidence percentage.

## Backing style

`resolveTuneBackingStyle` returns the feel and its source together. A saved practice override takes priority during practice. Otherwise, the desk checks personal settings for shared charts, then the tune’s explicit choice, then its marking, then Swing. Leave `backingStyle` unset locally and write SQL `NULL` to `backing_style` for inferred choices, even after an unrelated edit. Older saves stored inferred and explicit values identically. Preserve those stored values to avoid discarding a player’s choice.

## Editor state

`state/tune-entry.svelte.ts` builds long-form entry **on top of** the shared `stepEntry` buffer rather than beside it. The section list is authoritative; melody is edited one ≤4-bar *page* at a time through step-entry, so `PitchEntryPanel` / `DurationSelector` / keyboard entry all work unmodified. The buffer commits on page and section navigation, and is suspended (committed + emptied) on route exit so `/licks/editor` never sees tune content.

Manual entry is 4/4-only (`melodyEditingSupported`). Imported charts in other meters keep their meter with melody editing gated off — the 4/4 buffer would corrupt them. Chords are typed as written-pitch text and stored concert with re-derived change-point durations.

Edit selections (a clicked or arrowed element, `isEditSelection`) are the position the rail reads and the target the keys act on: `tuneAddNote`/`tuneAddRest`/`tuneEnterTiedNote` delegate to step-entry's in-place paths, and `entryCursorPosition` reads the selection before the bar-click cursor. `selectBarAcrossPages(±1)` (Ctrl/⌘+←/→) selects the first stored element of the neighbouring bar, loading its page, or parks the bar cursor on a silent bar; `selectFirstInSection`/`selectLastInSection` (Home/End) cross pages the same way. Insert mode (`stepEntry.insertMode`) routes `tuneAddNote`/`tuneAddRest` to `insertInSection`: the element goes in front of the selection or cursor and every later note in the SECTION moves later across pages (chords stay); refused — `tuneEntry.lastRefusal` 'insert-no-room', shown in the rail — when a pitched note would be pushed past the section's end; the page reloads WITHOUT a commit, since the stale buffer would write over the section edit. Cursor-mode entry overhanging the window splits with a tie across the page like append mode. `insertBar(section, bar)` / `deleteBar(section, bar)` grow or shrink a section by a bar, moving later notes and chords with it (`recomputeHarmonyDurations` lets the chord in force extend). The PDF review loop lives in `tunes/review-bars.ts` (pure: `clearEditedSuspectBars` compares per-bar note signatures between drafts, `nextSuspectBar`, `absoluteBarToSection`); the route draws `importReview.suspectBars` as brass `rangeMarkers`, clears a bar in the history effect once its melody changed, binds `N`, and hands `PdfSourceReview` the current absolute bar so the panel follows the cursor. A GAP rest — silence the section never stored, every rest of a PDF import — carries a `GapAnchor` (`tuneToAbcWithMap`, one per engraved segment, none for slash bars); `resolveChartClick` returns `kind: 'gap'`, `NotationDisplay.onGapClick` fires, and `tuneSelectGap(section, offset, duration)` loads the gap's page, selects a buffer rest already at that offset or materializes the segment as a rest element (bridging the silence before it, clipped to the page window) and selects it in edit intent — the fix for Andy's "unable to select the half note rest" (2026-10-16). Ranges never cross pages: `selectRangeToFlattened` extends within the current buffer or falls back to a plain select; `tuneDeleteSelected` rests a range in place, `tuneRemoveSelectedTime` removes its span section-wide through `removeSpanInSection` (which `removeTimeInSection` now calls for a single element); `NotationDisplay` takes `selectedEndIndex` and reports Shift on `onSelect`. Cursor-mode entry OVERWRITES whatever its span covers, pitched notes included (2026-10-15 — the 2026-07-26 "block on pitched collision" refusals are gone, on cursor entry and on the roll/split onto an occupied page alike; `spliceElement` in `step-entry/buffer-ops.ts` is the one write), and `mergeWindow` runs `trimOverlappingNotes` so a note straddling in from the previous page is shortened to end where the new note begins, in the draft and on commit.

Delete goes through `tuneDeleteSelected` / `tuneRemoveSelectedTime` (2026-10-15), never the raw step-entry call: a note before the section's end becomes a rest in the buffer (`restInPlace` — the rest stays selected in edit intent, so the rail reads it and typing fills it; a stored whole-bar rest remains selectable through its note anchor); a rest, or the Ctrl/⌘ ⌫ gesture, removes its time at the SECTION level (`removeTimeInSection`: commit, drop the stored element, pull every later note in the section earlier across page boundaries, leave the tail silent, harmony untouched, reload) — the page-local shift used to leave a hole at the page's end. The section's last element is removed outright (the entry flow); a no-selection Backspace is refused on any page that is not the section's end, and the pickup lead-in rest is always refused (`TuneDeleteResult` carries the reason to the rail's status line).

The Pickup control (`setTunePickup`) keeps the pickup as its own unlabeled one-bar section in front of the form, with the silent lead-in stored as a rest, so the user's sections keep their bar counts and step entry lands the first typed note on the pickup's beat; an existing pickup — its own section, or one an importer embedded in a labelled section — is resized in place. `tunePickupLength` / `hasPickupSection` read the same resolver the chart does.

## Related

- [Data Model](./data-model.md) — full type reference.
- [The Practice Modes](./overview.md) — how tune practice relates to Side A and Side B.
- [Your Tunes](../tunes.md) / [Playing Over Tunes](../tune-practice.md) — the player-facing view of all this.

### Tune desk accompaniment

`Tune.backingStyle` stores a supported engine style (`swing`, `bossa-nova`,
`ballad`, or `straight`) separately from the free-text chart marking `style`.
`tuneBackingStyle` resolves an explicit choice first, then a legacy chart marking,
then Swing; it never falls back to the last global practice style. `saveUserTune`
assigns the choice on creation, and both cloud mappers preserve `tunes.backing_style`.
The editor retains it across chart edits and lets the author choose it in Tune settings.

On `/tunes/[id]`, personal tune changes update that tune. Curated/adopted/shared
charts use `settings.tuneBackingStyles[baseTuneId]`, synced through the existing
owner-scoped settings outbox and `user_settings.tune_backing_styles`. Transposition
and title slugs never change the persistence key. Editing a curated copy inherits
the personal choice. The migration adds nullable tune styles for legacy compatibility
and an empty personal map by default; existing RLS policies continue to apply.

`TunePlayer` owns the desk's tempo, backing/melody/metronome switches and solo
chorus count. The desk and tune practice play one finite head → solos → outro
sequence through `jam-form.ts` and `jam-sheets.ts`. Returning passes use the first
ending; the closing pass uses the second. Melody notation appears for the heads,
with smoothly scrolling chord bars during solos. Muting melody does not remove
heads from the form. Practice's separate Head & outro switch controls that.
The compact editor preview retains its optional loop through `formLoopRegion`.
Stop/navigation cancels late loads, audio and cursor updates.

Tune controls are native Svelte 5 components (`TuneBandControls`, `TuneTransport`,
`TunePracticeSetup`, and `TunePracticeOptions`), backed by runes state. Their
local preferences use the active user's storage namespace:

- `playback-preferences.ts`: backing, melody, metronome, shared by both pages.
- `solo-choruses.ts`: solo count, shared by both pages.
- `preferences.ts`: mode, cues and head/outro; per-tune concert key shared by
  both pages; per-tune practice feel; harmony colors, focus views, and disclosure.
- Tempo uses the existing `settings.tuneTempos` path; main-page backing style
  uses the tune/personal style paths described above.

Restore occurs on setup entry, including a client-side return to the same tune.
Changes save immediately; stored keys, styles and option enums are validated.
Practice playback and bleed evidence use the same captured audio switches.
Style changes on the desk require stopped playback. Focus hides navigation and
the right rail; mobile/focus settings use native dialogs and Escape exits Focus.

### Bar-anchored rehearsal marks and solo omissions

The tune editor uses `tunes/section-labels.ts` to repartition section-local notes and harmony around an absolute bar anchor. Moving or removing a rehearsal mark never moves music: notes crossing a new boundary split with a tie, harmony is clipped/restated, and repeat starts, repeat ends, endings, pickups and solo-omission boundaries stay on their original bars. Only redundant unmarked boundaries are joined. The editor commits its live page through `buildDraftTune` before repartitioning and includes the result in its existing undo snapshots.

`TuneSection.labelExplicit` keeps a deliberately placed mark visible even when the preceding mark uses the same letter; legacy repeated ending labels remain suppressed. It and `TuneSection.omitFromSolos` persist inside the existing sections JSON. When present, `flattenTune` carries the omitted section indices, and `solo-form.ts` builds the explicit head/solo/outro timeline instead of inferring the solo form from a closing repeat. The planner detects on the compact solo harmony while retaining notation provenance; the player and practice route use `sessionBarMap` to skip omitted bars on the original chart. Heads retain the written repeat structure. Without a head, all requested choruses use the solo form. A rehearsal mark labelled Intro defaults to omission from solos, including its continuation fragments. An explicit false includes that material in the solo form. The closing melody skips Intro sections independently of the solo setting.
