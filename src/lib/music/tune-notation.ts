import type { Mode, Fraction, HarmonicSegment, Note, PitchClass } from '$lib/types/music';
import type { InstrumentConfig } from '$lib/types/instruments';
import type { Tune, TuneSection } from '$lib/types/tune';
import { fractionToFloat } from './intervals';
import { concertKeyToWritten, concertToWritten, transposePitchClass } from './transposition';
import { parseChordSymbol, formatChordSymbol, type ChordSymbol } from './chord-symbol';
import { noteArticulationPrefix } from './articulation-abc';
import { CHORD_DEFINITIONS } from './chords';
import {
	emptyMelodyBars,
	slashBarAbc,
	suggestBarsPerLine
} from './chart-layout';
import {
	advanceEndingLayout,
	columnsOf,
	initialEndingLayoutState,
	placeEndingSection,
	type EndingPlacement
} from './ending-layout';
import { resolvePickupLength } from './pickup';
import {
	abcKeyField,
	approxToFraction,
	displayPitchClass,
	durationToAbc,
	getBeamGroupDuration,
	getTripletBase,
	initBarState,
	mergeConsecutiveRests,
	midiToAbcPitch,
	resolveUseFlats,
	sameDuration,
	shorterFraction,
	signatureAccidentalsFor,
	spellingContextAt,
	type KeySigMap,
	type NoteAnchor
} from './notation';

// Re-export layout helpers so call sites can share one module surface.
export {
	CHART_STAFF_WIDTH,
	suggestBarsPerLine,
	slashBarAbc,
	emptyMelodyBars,
	multiRestRuns
} from './chart-layout';
export { placeEndingSection } from './ending-layout';
// multiRestRuns is exported for callers/tests; empty bars currently engrave
// as individual rests in heads and slashes in chord-only charts. ABC Z{n} multi-
// rests remain deferred — they fight bar anchors, system reflow, and playhead zones.

/**
 * ABC generation for tunes — full song forms with chord symbols,
 * section labels, repeats/endings, and multi-system reflow.
 *
 * Reuses notation.ts's low-level primitives (bar-persistent accidental state,
 * duration mapping, rest merging, beam grouping) but owns its orchestration:
 * unlike a lick, a tune is bar-structured (every bar renders, melody or
 * not), sections decorate barlines, and the body spans multiple lines. The
 * melody-only `phraseToAbc` path is untouched.
 */

export interface TuneAbcOptions {
	/** Whole octaves added to printed melody pitches only. A single octave uses an octave clef. */
	melodyOctaves?: number;
	/** Keep adjacent source rests separately selectable in an editor. */
	preserveRestBoundaries?: boolean;
	/** Page UI owns the title, composer and style; omit their engraving space. */
	omitMasthead?: boolean;
	/** ABC L: default note length. */
	defaultLength?: Fraction;
	/** Bars per system before a line break. */
	barsPerLine?: number;
	/** Minimum gap between systems, in ABC points, for below-staff overlays. */
	staffSeparation?: number;
	/**
	 * How to read `sheet.key`: minor draws the relative major's signature and
	 * prints `K:Dm` (as `phraseToAbc` does for a minor lick). Default major —
	 * a Tune carries no mode of its own.
	 */
	mode?: Mode;
	/** Stretch the last system to the full staff width (default: leave short systems short). */
	stretchLast?: boolean;
	/** Print a measure number at the start of each system (default true). */
	measureNumbers?: boolean;
}

/**
 * Maps one rendered melody bar (voice M) back to its section/bar. The char
 * span covers the bar's melody tokens through its closing barline token; it
 * excludes leading `|:` / `[n` decorations and any inter-system chord flush.
 */
export interface BarAnchor {
	/** Character index where the bar's first melody token begins. */
	startChar: number;
	/** Character index just past the bar's closing barline token. */
	endChar: number;
	sectionIdx: number;
	/** 0-based bar within the section. */
	bar: number;
}

/**
 * Maps one engraved GAP rest — silence a section stores no element for — back
 * to its position (2026-10-16). A PDF import stores no rests at all, so
 * without this a click on such a rest had nothing to select and fell through
 * to the bar; the editor materializes the gap as a rest element and selects
 * it. Chord-only slash bars stay bar clicks and get no gap anchor.
 */
export interface GapAnchor {
	startChar: number;
	endChar: number;
	sectionIdx: number;
	/** Section-local whole-note offset of the rest, as a float. */
	offset: number;
	/** Length in whole notes, as a float. */
	duration: number;
}

/**
 * Maps one chord-voice (voice H) segment token — including its quoted
 * `"chord"` prefix — back to its position. Segments are cut at chord events,
 * sound-span boundaries and bar edges, so a bar can hold several slots.
 */
export interface ChordSlotAnchor {
	/** Character index where the segment token (incl. quoted chord) begins. */
	startChar: number;
	/** Character index just past the segment token. */
	endChar: number;
	sectionIdx: number;
	/** 0-based bar within the section. */
	bar: number;
	/** Segment start within the bar, in beats (float — off-beats like 1.5). */
	beat: number;
	/** Display text when this segment starts a chord event, else null. */
	chord: string | null;
}

interface DisplayElement {
	note: Note;
	/**
	 * Index into the flattened (notation-order) note array — for a merged
	 * display rest, the FIRST stored element it covers. Null when the element
	 * covers no stored source (a pure melody gap).
	 */
	sourceIndex: number | null;
	/** Last stored flattened index a merged display rest covers (else = sourceIndex). */
	sourceIndexEnd: number | null;
	/** The section's harmony — the chord governing this element's offset spells it. */
	harmony: readonly HarmonicSegment[];
}

/**
 * ABC chord annotations are delimited by double quotes (`"C7"`), so a raw
 * imported symbol containing a `"` (or a newline / control char) would break the
 * entire voice-line's parse. `HarmonicSegment.symbol` is free-form text from the
 * iReal/MusicXML/BiaB/PDF importers and passes through verbatim when unparseable,
 * so strip those characters before emission. Legitimate chord text never contains
 * them, so this is lossless in practice.
 */
function escapeChordAnnotation(text: string): string {
	let out = '';
	for (const ch of text) {
		// Drop the ABC annotation delimiter and any control char / newline.
		if (ch === '"' || ch.charCodeAt(0) < 0x20) continue;
		out += ch;
	}
	return out;
}

/**
 * Build the display text for one harmony segment's chord symbol, at written
 * pitch: a parseable raw symbol is transposed and re-formatted canonically
 * with its root respelled for the display key and mode; an unparseable one
 * shows verbatim (untransposed) or, on a transposing instrument, falls back
 * to the structured chord.
 */
function chordDisplayText(
	seg: HarmonicSegment,
	instrument: InstrumentConfig | undefined,
	keyContext: PitchClass,
	mode: Mode
): string {
	const semitones = instrument?.transpositionSemitones ?? 0;

	if (seg.symbol) {
		// Parseable raw symbols are re-formatted canonically (compact jazz
		// spellings: Δ, -7) so display is uniform regardless of the source's
		// spelling, with the color tokens surviving the round trip. Only an
		// UNPARSEABLE symbol shows verbatim — and only untransposed, since
		// its root can't be shifted.
		const parsed = parseChordSymbol(seg.symbol);
		if (parsed) {
			const shifted: ChordSymbol = {
				...parsed,
				root: transposePitchClass(parsed.root, semitones),
				bass: parsed.bass ? transposePitchClass(parsed.bass, semitones) : undefined
			};
			return respellFormat(shifted, keyContext, mode);
		}
		if (semitones === 0) return seg.symbol;
		// Unparseable + transposing — fall through to the structured chord.
	}

	const root = instrument ? concertKeyToWritten(seg.chord.root, instrument) : seg.chord.root;
	const bass = seg.chord.bass
		? instrument ? concertKeyToWritten(seg.chord.bass, instrument) : seg.chord.bass
		: undefined;
	const bassStr = bass ? `/${displayPitchClass(bass, keyContext, mode)}` : '';
	return `${displayPitchClass(root, keyContext, mode)}${CHORD_DEFINITIONS[seg.chord.quality].symbol}${bassStr}`;
}

/**
 * Format a ChordSymbol with roots respelled for the key context (F#→Gb in
 * flat keys; a minor key reads through its relative major, as ChordChart and
 * the note-spelling chain do).
 */
function respellFormat(cs: ChordSymbol, keyContext: PitchClass, mode: Mode): string {
	const rootStr = displayPitchClass(cs.root, keyContext, mode);
	// Format against a placeholder root, then strip it — keeps one formatter.
	const body = formatChordSymbol({ ...cs, root: 'C', bass: undefined }).slice(1);
	const bassStr = cs.bass ? `/${displayPitchClass(cs.bass, keyContext, mode)}` : '';
	return `${rootStr}${body}${bassStr}`;
}

/**
 * Generate ABC for a tune, with anchors mapping each pitched-note token
 * (including its quoted chord prefix) back to its index in the flattened
 * note array (`flattenTune(sheet).notes` order).
 */
export function tuneToAbcWithMap(
	sheet: Tune,
	instrument?: InstrumentConfig,
	options: TuneAbcOptions = {}
): {
	abc: string;
	noteAnchors: NoteAnchor[];
	barAnchors: BarAnchor[];
	chordSlotAnchors: ChordSlotAnchor[];
	gapAnchors: GapAnchor[];
} {
	const defaultLength = options.defaultLength ?? [1, 8];
	const availableBars = options.barsPerLine ?? suggestBarsPerLine(sheet);
	const printedWidth = sheet.sections[0]?.printedBarsPerLine;
	const barsPerLine = printedWidth && printedWidth >= 2 && Number.isInteger(printedWidth)
		? Math.min(availableBars, printedWidth) : availableBars;

	const displayKey = instrument ? concertKeyToWritten(sheet.key, instrument) : sheet.key;
	const mode: Mode = options.mode ?? 'major';
	const keySigAccidentals: KeySigMap = signatureAccidentalsFor(displayKey, mode);

	const barDuration = sheet.timeSignature[0] / sheet.timeSignature[1];
	// Only a chart with no melody entries is a chord-only slash chart.
	// Silence inside a head (including an entirely silent section) is a rest.
	// Explicit stored rests also carry musical intent, even without pitches.
	const slashAbsBars = sheet.sections.every((section) => section.notes.length === 0)
		? emptyMelodyBars(sheet)
		: new Set<number>();

	const melodyOctaves = options.melodyOctaves ?? 0;
	const octaveClef = melodyOctaves === 1 ? ' clef=treble-8' : melodyOctaves === -1 ? ' clef=treble+8' : '';
	const headerLines: string[] = [
		`X:1`,
		...(options.omitMasthead ? [] : [`T:${sheet.title}`]),
		...(!options.omitMasthead && sheet.composer ? [`C:${sheet.composer}`] : []),
		// R: is abcjs's left-of-title "rhythm" field — style/feel on the masthead.
		...(!options.omitMasthead && sheet.style ? [`R:${sheet.style}`] : []),
		`M:${sheet.timeSignature[0]}/${sheet.timeSignature[1]}`,
		`L:${defaultLength[0]}/${defaultLength[1]}`,
		// Boxed rehearsal marks [A] [B] — standard lead-sheet / Real Book form
		// so section letters never read as chord symbols.
		`%%partsbox 1`,
		...(options.staffSeparation !== undefined ? [`%%staffsep ${options.staffSeparation}`] : []),
		// Measure numbers at the start of every system (abcjs: 0 = each line).
		...(options.measureNumbers === false ? [] : [`%%measurenb 0`]),
		// Don't stretch a short last system to full width — a bar or two spread
		// across the page reads as a layout bug. A one-system lead-sheet row
		// asks for the stretch so its bars span the row; a stacked [2] that
		// ends the tune needs it too (set after the body is placed, below).
		`%%stretchlast ${options.stretchLast ? 1 : 0}`,
		// Two voices merged onto ONE staff: M carries the melody (and the
		// reader's rests / slashes / multi-rests); H is an invisible spacer
		// voice that only positions chord symbols — never draws rests — so
		// mid-bar chords never force a melody note to split or stack.
		`%%score (M H)`,
		`K:${abcKeyField(displayKey, mode)}${octaveClef}`,
		`V:M`,
		// The explicit stem= on H keeps abcjs's createVoice from splicing a
		// forced stem-up into the MELODY (its two-real-voices convention,
		// triggered by a second voice declared without one). M then follows
		// the normal single-voice pitch rules; H draws no stems at all.
		`V:H stem=down`
	];

	const tokens: string[] = [];
	/** Gap rests awaiting their char positions (see `GapAnchor`). */
	const pendingGapAnchors: { tokenIndex: number; sectionIdx: number; offset: number; duration: number }[] = [];
	let currentSectionIdx = 0;
	const pendingAnchors: Array<{
		tokenIndex: number;
		sourceIndex: number;
		offset: number;
		rest?: true;
		sourceIndexEnd?: number;
		gliss?: boolean;
	}> = [];
	const pendingBarAnchors: Array<{
		startTokenIndex: number;
		barlineTokenIndex: number;
		sectionIdx: number;
		bar: number;
	}> = [];
	const pendingChordSlots: Array<{
		tokenIndex: number;
		sectionIdx: number;
		bar: number;
		beat: number;
		chord: string | null;
	}> = [];

	// Melody-bar span tracking: one span is open at a time; it starts at the
	// bar's first melody token and closes at its barline token (see hooks in
	// the section loop). Padding/decoration tokens are never inside a span.
	let openBar: { startTokenIndex: number; sectionIdx: number; bar: number } | null = null;
	function openBarSpan(sectionIdx: number, bar: number): void {
		openBar = { startTokenIndex: tokens.length, sectionIdx, bar };
	}
	function closeBarSpan(barlineTokenIndex: number): void {
		if (!openBar) return;
		pendingBarAnchors.push({
			startTokenIndex: openBar.startTokenIndex,
			barlineTokenIndex,
			sectionIdx: openBar.sectionIdx,
			bar: openBar.bar
		});
		openBar = null;
	}

	// Whole empty bar in a chord-only chart → beat-aligned jazz slashes. Shared
	// by renderElement (what to draw) and emitElement (slash bars are never
	// anchored — clicking one keeps arming the bar cursor) so the two can't
	// drift.
	function isSlashBarRest(note: Note, duration: Fraction): boolean {
		if (note.pitch !== null) return false;
		const bar = Math.floor(fractionToFloat(note.offset) / barDuration + 1e-9);
		return (
			slashAbsBars.has(sectionBaseBars + bar) &&
			Math.abs(fractionToFloat(duration) - barDuration) < 1e-9
		);
	}

	/**
	 * The ABC token for one display element: chord-only bars draw as rhythm
	 * slashes, rests as `z`, and notes as their written pitch —
	 * spelled by the app's ONE enharmonic policy against the running bar
	 * state — with its articulation prefix and tie.
	 */
	function renderElement(el: DisplayElement, duration: Fraction, barState: ReturnType<typeof initBarState>): string {
		const note = el.note;
		if (note.pitch === null) {
			if (isSlashBarRest(note, duration)) {
				return slashBarAbc(sheet.timeSignature, defaultLength);
			}
			// abcjs engraves a measure-length z as a whole-measure rest in
			// any meter; shorter rests retain their ordinary duration glyph.
			return `z${durationToAbc(duration, defaultLength)}`;
		}
		const midi = (instrument ? concertToWritten(note.pitch, instrument) : note.pitch) + 12 * melodyOctaves;
		// The ONE enharmonic policy `phraseToAbc` and every note-name display
		// use: explicit > key signature > the segment's declared scale >
		// governing chord (judged at WRITTEN pitch, root read in the display
		// key and mode) > key-side default. A lick engraved as a lead-sheet
		// row must print what its lick chart and note list print.
		const noteUseFlats = resolveUseFlats(
			midi,
			spellingContextAt({
				displayKey,
				mode,
				harmony: el.harmony,
				offset: fractionToFloat(note.offset),
				transpositionSemitones: instrument?.transpositionSemitones ?? 0,
				explicit: note.spelling
			})
		);
		const pitch = midiToAbcPitch(midi, noteUseFlats, keySigAccidentals, barState, note.showAccidental);
		const art = noteArticulationPrefix(note);
		const tieSuffix = note.tied ? '-' : '';
		return `${art}${pitch}${durationToAbc(duration, defaultLength)}${tieSuffix}`;
	}

/** Push one engraved element's token, recording its note anchor (stored elements) or gap anchor (gap rests) first. */
	function emitElement(el: DisplayElement, duration: Fraction, barState: ReturnType<typeof initBarState>): void {
		if (el.sourceIndex === null && el.note.pitch === null && !isSlashBarRest(el.note, duration)) {
			// A gap rest: no stored element behind it, but a place the editor
			// can materialize and select (one anchor per engraved segment).
			pendingGapAnchors.push({
				tokenIndex: tokens.length,
				sectionIdx: currentSectionIdx,
				offset: fractionToFloat(el.note.offset),
				duration: fractionToFloat(el.note.duration)
			});
		}
		if (el.sourceIndex !== null && !isSlashBarRest(el.note, duration)) {
			pendingAnchors.push({
				tokenIndex: tokens.length,
				sourceIndex: el.sourceIndex,
				// Absolute whole-note offset = the section's base offset plus the
				// element's section-local offset (sectionBaseBars is this
				// section's base while the body loop runs).
				offset: sectionBaseBars * barDuration + fractionToFloat(el.note.offset),
				...(el.note.pitch === null ? { rest: true as const } : {}),
				...(el.note.pitch === null &&
				el.sourceIndexEnd !== null &&
				el.sourceIndexEnd !== el.sourceIndex
					? { sourceIndexEnd: el.sourceIndexEnd }
					: {}),
				// The MuseScore-style wavy connector is drawn over the SVG by
				// NotationDisplay (abcjs has no native glissando).
				...(el.note.gliss ? { gliss: true } : {})
			});
		}
		tokens.push(renderElement(el, duration, barState));
	}

	let flattenedNoteBase = 0;
	let previousLabel: string | null = null;
	let lineLabelSection: TuneSection | undefined;
	// Ending placement: [1] may flow inline; [2] always starts a fresh system
	// with NO pad bars (alignment under [1] is post-render).
	let endingState = initialEndingLayoutState();
	let lineColumn = 0; // bars into the current line where this section starts
	// The system opened last holds only a stacked [2] (see the header fix-up).
	let lastSystemIsStackedEnding = false;

	// ── Global chord timeline (absolute whole-note offsets) ──────────────
	// The chord voice is built per system line from these. Display text is
	// the flat compact form; hierarchical stacking is applied post-render
	// (ABC quoted chords cannot carry newlines safely).
	const chordEvents: { at: number; text: string }[] = [];
	const sectionPickup: (Fraction | null)[] = sheet.sections.map((_, i) => resolvePickupLength(sheet, i));
	const sectionPrefix: number[] = sectionPickup.map((L) => (L ? barDuration - fractionToFloat(L) : 0));
	const directions = new Map<number, string[]>();
	const continuedDirections = new Set<number>();
	{
		let base = 0;
		for (const [index, sec] of sheet.sections.entries()) {
			const printedFrom = sectionPrefix[index];
			for (const direction of sec.directions ?? []) {
				const at = base + Math.max(printedFrom, fractionToFloat(direction.offset));
				if (direction.extendsToBarline) continuedDirections.add(at);
				if (direction.text === 'N.C.') chordEvents.push({ at, text: 'N.C.' });
				else {
					const annotation = direction.text === 'Fine' ? '"_Fine"' : '"^Solo break"';
					directions.set(at, [...(directions.get(at) ?? []), annotation]);
				}
			}
			for (const h of sec.harmony) {
				const at = base + fractionToFloat(h.startOffset);
				const text = chordDisplayText(h, instrument, displayKey, mode);
				const existing = chordEvents.findIndex((c) => Math.abs(c.at - at) < 1e-9);
				if (existing >= 0) chordEvents[existing] = { at, text };
				else chordEvents.push({ at, text });
			}
			base += sec.bars * barDuration;
		}
		chordEvents.sort((a, b) => a.at - b.at);
	}

	/**
	 * One chord-voice bar: ALWAYS invisible spacers (`x`) with optional chord
	 * annotations. Visible rests live in M so single-voice placement is
	 * correct and we no longer need a post-render rest-shift on voice H.
	 */
	function chordBar(
		barStartAbs: number,
		printedFrom = 0
	): {
		tokens: string[];
		slots: { beat: number; chord: string | null }[];
	} {
		// A partial pickup bar prints only from `printedFrom` (whole notes into
		// the bar): the spacer run must match the melody voice's length or
		// abcjs mis-aligns the two voices.
		const start = barStartAbs + printedFrom;
		const be = barStartAbs + barDuration;
		// Cut only at chord events (and bar edges). H is spacer-only, so
		// melody sound-span boundaries no longer affect the chord voice —
		// mid-bar chords still land on their beat via the event cuts.
		const cuts = new Set<number>([start, be]);
		for (const c of chordEvents) if (c.at > start + 1e-9 && c.at < be - 1e-9) cuts.add(c.at);
		for (const at of directions.keys()) if (at > start && at < be) cuts.add(at);
		const points = [...cuts].sort((a, b) => a - b);
		const segs: { chord: string | null; from: number; to: number }[] = [];
		for (let i = 0; i + 1 < points.length; i++) {
			const [s0, s1] = [points[i], points[i + 1]];
			let chord = chordEvents.find((c) => Math.abs(c.at - s0) < 1e-9)?.text ?? null;
			// A chord anchored inside the silent prefix (the section builder
			// carries/snaps pickup chords to the bar start) prints at the
			// start of the printed pickup rather than vanishing.
			if (chord === null && printedFrom > 0 && Math.abs(s0 - start) < 1e-9) {
				for (const c of chordEvents) {
					if (c.at >= barStartAbs - 1e-9 && c.at < start - 1e-9) chord = c.text;
				}
			}
			const prev = segs[segs.length - 1];
			// Merge consecutive chordless spacers (no event on either side).
			if (prev && chord === null && prev.chord === null && !directions.has(s0)) {
				prev.to = s1;
			} else {
				segs.push({ chord, from: s0, to: s1 });
			}
		}
		// A "beat" is a denominator-note; beat = whole-notes-into-bar × den.
		const beatsPerWhole = sheet.timeSignature[1];
		return {
			tokens: segs.map((sg) => {
				const prefix = (directions.get(sg.from) ?? []).join('') +
					(sg.chord ? `"${escapeChordAnnotation(sg.chord)}"` : '');
				const beats = (sg.to - sg.from) * beatsPerWhole;
				// A whole-rest system otherwise collapses to the width of the
				// instruction, leaving almost no room for its printed dashed line.
				if (continuedDirections.has(sg.from) && Number.isInteger(beats) && beats > 1) {
					const beat = 'x' + durationToAbc([1, beatsPerWhole], defaultLength);
					return prefix + Array(beats).fill(beat).join(' ');
				}
				return prefix + 'x' + durationToAbc(approxToFraction(sg.to - sg.from), defaultLength);
			}),
			slots: segs.map((sg) => ({
				beat: Math.round((sg.from - barStartAbs) * beatsPerWhole * 1e6) / 1e6,
				chord: sg.chord
			}))
		};
	}

	// ── Line management: each system emits a melody line + a chord line ──
	let lineStartBar = 0; // absolute bar where the open line begins
	let lineOpen = false;
	let sectionBaseBars = 0;

	// Base-bar table: sectionBases[i] = absolute bar where section i begins.
	// Lets the chord-voice flush map any absolute bar back to its section.
	const sectionBases: number[] = [];
	{
		let acc = 0;
		for (const s of sheet.sections) {
			sectionBases.push(acc);
			acc += s.bars;
		}
	}
	// Pickup (anacrusis) bars: the timeline keeps a full bar, the engraving
	// starts `prefix` whole notes into it. One resolver for every consumer
	// (see ./pickup): the explicit field, else the legacy lone '' section.
	const pickupPrefixByAbsBar = new Map<number, number>();
	sheet.sections.forEach((_, i) => {
		if (sectionPickup[i]) pickupPrefixByAbsBar.set(sectionBases[i], sectionPrefix[i]);
	});
	/**
	 * A standalone pickup fills no column, even when it has a rehearsal label.
	 */
	const isPickupOnly = (i: number): boolean =>
		sectionPickup[i] !== null && sheet.sections[i].bars === 1;

	function absBarToSection(absBar: number): { sectionIdx: number; bar: number } {
		let idx = 0;
		for (let s = 0; s < sectionBases.length; s++) {
			if (sectionBases[s] <= absBar) idx = s;
			else break;
		}
		return { sectionIdx: idx, bar: absBar - sectionBases[idx] };
	}

	function openLine(startBar: number): void {
		tokens.push('[V:M]');
		// Never emit musical pad bars — indent for stacked endings is SVG-side.
		lineStartBar = startBar;
		lineOpen = true;
	}

	function flushLine(endBar: number): void {
		if (!lineOpen) return;
		// A zero-bar line (possible on unvalidated drafts/curated data with a
		// bars: 0 section) must not emit a stray empty chord-voice bar — but
		// the dangling [V:M] open must still be newline-terminated or the next
		// section's boxed P: label concatenates onto it.
		if (endBar <= lineStartBar) {
			tokens.push('\n');
			lineOpen = false;
			return;
		}
		tokens.push('\n[V:H]');
		// Push each segment token individually while interleaving the exact
		// same ' ' (between segments), ' | ' (between bars) and trailing ' |'
		// separators the join produced, so the emitted string is byte-identical
		// — and record a chord slot per segment token.
		for (let b = lineStartBar; b < endBar; b++) {
			if (b > lineStartBar) tokens.push(' | ');
			const { tokens: segTokens, slots } = chordBar(b * barDuration, pickupPrefixByAbsBar.get(b) ?? 0);
			const { sectionIdx, bar } = absBarToSection(b);
			for (let s = 0; s < segTokens.length; s++) {
				if (s > 0) tokens.push(' ');
				pendingChordSlots.push({
					tokenIndex: tokens.length,
					sectionIdx,
					bar,
					beat: slots[s].beat,
					chord: slots[s].chord
				});
				tokens.push(segTokens[s]);
			}
		}
		tokens.push(' |');
		tokens.push('\n');
		lineOpen = false;
	}

	let deferredPickupBarline = false;
	for (let secIdx = 0; secIdx < sheet.sections.length; secIdx++) {
		const sec = sheet.sections[secIdx];
		currentSectionIdx = secIdx;
		const sectionEnd = sec.bars * barDuration;
		const prevSec = secIdx > 0 ? sheet.sections[secIdx - 1] : null;
		const pickup = sectionPickup[secIdx];
		const prefix = sectionPrefix[secIdx];
		// Bars of this section that fill no layout column: the partial first bar.
		const partial = pickup ? 1 : 0;
		const pickupOnly = isPickupOnly(secIdx);
		const placement: EndingPlacement = placeEndingSection(
			{ bars: sec.bars, ending: sec.ending, pickupBar: pickup !== null },
			prevSec
				? { bars: prevSec.bars, ending: prevSec.ending, pickupBar: sectionPickup[secIdx - 1] !== null }
				: null,
			endingState,
			barsPerLine
		);
		if (sec.ending === 2 && sec.endingAtLeftMargin) placement.alignUnderFirstEnding = false;
		lineColumn = placement.startColumn;

		if (placement.startsNewLine) {
			lastSystemIsStackedEnding = placement.alignUnderFirstEnding && columnsOf(sec) <= barsPerLine;
			flushLine(sectionBaseBars);
			// Section prelude: part label between systems. Blank labels (front
			// matter) get no marker and don't disturb the consecutive-duplicate
			// suppression. abcjs draws a part label only at a line start, so an
			// unlabeled pickup-only section opens its shared system with the boxed letter
			// of the section it leads INTO (NotationDisplay then nudges the box
			// over that section's first bar).
			const labelSection = pickupOnly && !sec.label.trim() ? sheet.sections[secIdx + 1] : sec;
			lineLabelSection = labelSection;
			const labelOf = labelSection?.label ?? '';
			if (labelOf.trim() !== '') {
				if (labelOf !== previousLabel || labelSection?.labelExplicit) {
					tokens.push(`P:${labelOf}\n`);
				}
				previousLabel = labelOf;
			}
			openLine(sectionBaseBars);
		} else {
			if (deferredPickupBarline) {
				// The pickup's barline IS this repeat: a thin bar before |: would
				// print two barlines. Close the pickup's span on the |: itself and
				// restamp the printed bar count past the anacrusis.
				tokens.push(' |:');
				closeBarSpan(tokens.length - 1);
				if (secIdx === 1) tokens.push('[I:setbarnb 1]');
			}
			tokens.push(' ');
			if (sec.label.trim() !== '') {
				if (prevSec && isPickupOnly(secIdx - 1) && sec !== lineLabelSection &&
					(sec.label !== previousLabel || sec.labelExplicit)) tokens.push(`[P:${sec.label}]`);
				previousLabel = sec.label;
			}
		}
		if (sec.repeatStart && !deferredPickupBarline) tokens.push('|:');
		// A stacked [2] opens on a barline as [1] did; the alignment pass moves
		// it under [1]'s, where the bar the ending replaces begins. Without it
		// the ending's first bar ran from the key signature. A repeat sign
		// already is that barline (|:|[2 printed two).
		else if (placement.alignUnderFirstEnding || (sec.ending === 2 && sec.endingAtLeftMargin)) tokens.push('|');
		if (sec.ending) tokens.push(`[${sec.ending}`);
		// The section body always opens at bar 0 (section-local offsets start
		// at 0); the span begins after the |: / | / [n decorations above.
		openBarSpan(secIdx, 0);

		// ── Gap-fill: every bar renders, melody or not (invisible in this
		// voice — visible rests come from the chord voice) ──────────────
		const inputNotes: Note[] = [];
		const inputSources: (number | null)[] = [];
		// A pickup section's silent prefix is never engraved: the cursor
		// opens where the printed bar does, stored rests inside the prefix
		// (the editor writes the lead-in back as one) are dropped, and a rest
		// straddling the boundary is clipped to the printed span.
		let cursor = prefix;
		for (let i = 0; i < sec.notes.length; i++) {
			const n = sec.notes[i];
			const off = fractionToFloat(n.offset);
			const end = off + fractionToFloat(n.duration);
			if (prefix > 0 && n.pitch === null && off < prefix - 1e-9) {
				if (end > cursor + 1e-9) {
					inputNotes.push({ pitch: null, duration: approxToFraction(end - cursor), offset: approxToFraction(cursor) });
					inputSources.push(null);
					cursor = end;
				}
				continue;
			}
			if (off > cursor + 1e-9) {
				inputNotes.push({ pitch: null, duration: approxToFraction(off - cursor), offset: approxToFraction(cursor) });
				inputSources.push(null);
			}
			inputNotes.push(n);
			inputSources.push(flattenedNoteBase + i);
			cursor = Math.max(cursor, off + fractionToFloat(n.duration));
		}
		if (sectionEnd > cursor + 1e-9) {
			inputNotes.push({ pitch: null, duration: approxToFraction(sectionEnd - cursor), offset: approxToFraction(cursor) });
			inputSources.push(null);
		}
		flattenedNoteBase += sec.notes.length;

		const { display, sourceMap, sourceEndMap } = mergeConsecutiveRests(inputNotes, sheet.timeSignature, options.preserveRestBoundaries);
		const elements: DisplayElement[] = display.map((note: Note, k: number): DisplayElement => {
			// A merged display rest can cover several input elements — gaps
			// (inputSources null) and stored rests interleaved. Anchor it to
			// the stored elements it covers: first as the click/delete target,
			// last to close the highlight range. All-gap coverage → unanchored.
			const lo = sourceMap[k];
			const hi = sourceEndMap[k];
			let sourceIndex: number | null = null;
			let sourceIndexEnd: number | null = null;
			if (lo !== null && hi !== null) {
				for (let s = lo; s <= hi; s++) {
					const src = inputSources[s];
					if (src !== null) {
						if (sourceIndex === null) sourceIndex = src;
						sourceIndexEnd = src;
					}
				}
			}
			return {
				note,
				sourceIndex,
				sourceIndexEnd,
				harmony: sec.harmony
			};
		});

		// ── Bar-structured emission (mirrors the phrase loop's beam/triplet rules) ──
		let barState = initBarState(keySigAccidentals);
		let prevBar = 0;
		let prevPosInBar = 0;
		let prevDuration: Fraction = [1, 8];

		for (let i = 0; i < elements.length; /* increment varies */) {
			const el = elements[i];
			const offset = fractionToFloat(el.note.offset);
			const bar = Math.floor(offset / barDuration + 1e-9);
			const posInBar = offset - bar * barDuration;

			if (i > 0) {
				if (bar > prevBar) {
					tokens.push(' |');
					closeBarSpan(tokens.length - 1);
					// abcjs counts the anacrusis as bar 1; restamp so the next
					// system prints the number the chart's reader expects.
					if (secIdx === 0 && partial && prevBar === 0) tokens.push('[I:setbarnb 1]');
					// lineColumn + bar: an inline-flowed section (a first ending
					// continuing the body's line) enters mid-line, so breaks track
					// the ABSOLUTE column, not the section-local bar. A partial
					// first bar fills no column, and the step out of it never breaks.
					if (bar > partial && (lineColumn + bar - partial) % barsPerLine === 0) {
						flushLine(sectionBaseBars + bar);
						openLine(sectionBaseBars + bar);
						// A system this wrap opens is never the stacked [2]'s.
						lastSystemIsStackedEnding = false;
					} else {
						tokens.push(' ');
					}
					barState = initBarState(keySigAccidentals);
					openBarSpan(secIdx, bar);
				} else {
					const minDur = shorterFraction(el.note.duration, prevDuration);
					const groupDur = getBeamGroupDuration(sheet.timeSignature, minDur);
					const group = Math.floor(posInBar / groupDur + 1e-9);
					const prevGroup = Math.floor(prevPosInBar / groupDur + 1e-9);
					const beam = el.note.beamFromPrevious;
					if (beam === 'break' || (beam !== 'join' && group !== prevGroup)) tokens.push(' ');
				}
			}

			// Complete triplet group: 3 consecutive same-duration triplet notes
			// or rests with contiguous offsets.
			const tripBase = getTripletBase(el.note.duration);
			if (tripBase !== null && i + 2 < elements.length &&
				sameDuration(elements[i + 1].note.duration, el.note.duration) &&
				sameDuration(elements[i + 2].note.duration, el.note.duration)) {

				const tripDur = fractionToFloat(el.note.duration);
				const off0 = fractionToFloat(elements[i].note.offset);
				const off1 = fractionToFloat(elements[i + 1].note.offset);
				const off2 = fractionToFloat(elements[i + 2].note.offset);

				// A group never crosses a barline: the third member must start in
				// the first one's bar, or its barline and bar anchor are lost.
				if (Math.abs(off1 - off0 - tripDur) < 1e-9 && Math.abs(off2 - off1 - tripDur) < 1e-9 &&
					Math.floor(off2 / barDuration + 1e-9) === bar) {
					tokens.push('(3');
					for (let j = 0; j < 3; j++) {
						if (j > 0 && elements[i + j].note.beamFromPrevious === 'break') tokens.push(' ');
						emitElement(elements[i + j], tripBase, barState);
					}
					prevBar = Math.floor(off2 / barDuration + 1e-9);
					prevPosInBar = off2 - prevBar * barDuration;
					prevDuration = elements[i + 2].note.duration;
					i += 3;
					continue;
				}
			}

			emitElement(el, el.note.duration, barState);
			prevBar = bar;
			prevPosInBar = posInBar;
			prevDuration = el.note.duration;
			i += 1;
		}

		// ── Section close: barline decoration ────────────────────────────
		// abcjs only sets endEnding (volta right hook + close) on NON-thin
		// barlines while inEnding. Intermediate bars stay ' |' (thin); the
		// section closer must be thick/double/repeat so [1]/[2] close cleanly.
		const isLast = secIdx === sheet.sections.length - 1;
		const next = isLast ? null : sheet.sections[secIdx + 1];
		// A pickup leading into a |: takes that repeat as its barline (emitted
		// by the next section's open, which also closes this bar's span).
		deferredPickupBarline = pickupOnly && !sec.repeatEnd && !next?.ending && next?.repeatStart === true;
		if (deferredPickupBarline) {
			// nothing: the next section's ' |:' closes this bar
		} else if (sec.repeatEnd) {
			// First ending typically ends the repeat back to the start.
			tokens.push(' :|');
		} else if (sec.ending === 1 || sec.ending === 2) {
			// Any volta section with no repeat barline still needs a non-thin
			// closer so abcjs gives the [1]/[2] bracket its right hook and a real
			// barline (not an open-ended bracket line). Without this a first
			// ending (ending === 1 && !repeatEnd) would fall through to the thin
			// ' |' below and its volta would never close — the same regression the
			// second-ending case was added to prevent. Final section uses
			// thin-thick; otherwise a double bar into the next section/ending.
			tokens.push(isLast ? ' |]' : ' ||');
		} else if (isLast) {
			tokens.push(' |]');
		} else if (pickupOnly || next?.ending) {
			// A pickup flows into the form with a thin bar; an approach into a
			// first ending likewise (the ending starts next).
			tokens.push(' |');
		} else {
			tokens.push(' ||');
		}
		if (!deferredPickupBarline) {
			closeBarSpan(tokens.length - 1); // the section's last bar closes here
			if (secIdx === 0 && pickupOnly) tokens.push('[I:setbarnb 1]');
		}

		endingState = advanceEndingLayout(
			{ bars: sec.bars, ending: sec.ending, pickupBar: pickup !== null },
			placement,
			endingState,
			barsPerLine
		);
		sectionBaseBars += sec.bars;
	}
	flushLine(sectionBaseBars);

	// A stacked [2] is engraved on a full-width system and slid under [1]
	// after render. Mid-tune, abcjs justifies its system like any other; at
	// the end of the tune it is the LAST system, which `%%stretchlast 0` left
	// at its natural width — the staff stopped two bars in and the slid bars
	// floated past its end (Mankunku Blues, 2026-10-25).
	if (lastSystemIsStackedEnding && !options.stretchLast) {
		headerLines[headerLines.indexOf('%%stretchlast 0')] = '%%stretchlast 1';
	}

	// ── Anchor char-offset resolution across all tokens (incl. newlines) ──
	const headerStr = headerLines.join('\n');
	const bodyStart = headerStr.length + 1;
	const tokenStarts: number[] = new Array(tokens.length);
	let charCursor = 0;
	for (let t = 0; t < tokens.length; t++) {
		tokenStarts[t] = charCursor;
		charCursor += tokens[t].length;
	}
	const noteAnchors: NoteAnchor[] = pendingAnchors.map(({ tokenIndex, ...fields }): NoteAnchor => ({
		startChar: bodyStart + tokenStarts[tokenIndex],
		endChar: bodyStart + tokenStarts[tokenIndex] + tokens[tokenIndex].length,
		...fields
	}));
	const gapAnchors: GapAnchor[] = pendingGapAnchors.map(({ tokenIndex, ...fields }): GapAnchor => ({
		startChar: bodyStart + tokenStarts[tokenIndex],
		endChar: bodyStart + tokenStarts[tokenIndex] + tokens[tokenIndex].length,
		...fields
	}));
	const barAnchors: BarAnchor[] = pendingBarAnchors.map(
		({ startTokenIndex, barlineTokenIndex, sectionIdx, bar }) => ({
			startChar: bodyStart + tokenStarts[startTokenIndex],
			endChar: bodyStart + tokenStarts[barlineTokenIndex] + tokens[barlineTokenIndex].length,
			sectionIdx,
			bar
		})
	);
	const chordSlotAnchors: ChordSlotAnchor[] = pendingChordSlots.map(
		({ tokenIndex, sectionIdx, bar, beat, chord }) => ({
			startChar: bodyStart + tokenStarts[tokenIndex],
			endChar: bodyStart + tokenStarts[tokenIndex] + tokens[tokenIndex].length,
			sectionIdx,
			bar,
			beat,
			chord
		})
	);

	return {
		abc: headerStr + '\n' + tokens.join(''),
		noteAnchors,
		barAnchors,
		chordSlotAnchors,
		gapAnchors
	};
}

/** Generate an ABC string from a tune, discarding the click-anchor map. */
export function tuneToAbc(
	sheet: Tune,
	instrument?: InstrumentConfig,
	options: TuneAbcOptions = {}
): string {
	return tuneToAbcWithMap(sheet, instrument, options).abc;
}
