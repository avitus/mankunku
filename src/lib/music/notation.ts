import type { ChordQuality, HarmonicSegment, Mode, Note, Phrase, PitchClass } from '$lib/types/music';
import { PITCH_CLASSES } from '$lib/types/music';
import type { InstrumentConfig } from '$lib/types/instruments';
import { midiToPitchClass, midiToOctave, fractionToFloat } from './intervals';
import { concertToWritten, concertKeyToWritten, transposePitchClass } from './transposition';
import { noteArticulationPrefix } from './articulation-abc';
import { getScale } from './scales';
import { relativeMajor } from './keys';
import { lickMode } from './mode';

// Compatibility exports for editors and existing callers.
export { durationToAbc, getTripletBase, sameDuration, shorterFraction, getBeamGroupDuration, approxToFraction, mergeConsecutiveRests } from './rhythm-notation';
import { durationToAbc, prepareRhythmNotation, rhythmGroups } from './rhythm-notation';

/** Note letter names A–G */
type NoteLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

/** ABC accidental prefix applied by a key signature */
type KeySigAccidental = '^' | '_';

/** Map of note letters to their key-signature accidentals */
export type KeySigMap = Partial<Record<NoteLetter, KeySigAccidental>>;

/**
 * ABC notation generation from Phrase data.
 *
 * ABC is a text-based music notation format that abcjs renders to SVG.
 * Reference: https://abcnotation.com/wiki/abc:standard:v2.1
 */

const ABC_NOTE_NAMES_SHARP = ['C', '^C', 'D', '^D', 'E', 'F', '^F', 'G', '^G', 'A', '^A', 'B'];
const ABC_NOTE_NAMES_FLAT = ['C', '_D', 'D', '_E', 'E', 'F', '_G', 'G', '_A', 'A', '_B', 'B'];

// ─── Chord-aware enharmonic spelling ─────────────────────────────────────

/** Musical letter sequence for interval arithmetic (wraps G → A). */
const LETTER_SEQUENCE: NoteLetter[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const LETTER_NATURAL_PC: Record<NoteLetter, number> = {
	C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11
};

const MINOR_THIRD_QUALITIES: ReadonlySet<ChordQuality> = new Set([
	'min7', 'min6', 'minMaj7', 'min7b5', 'dim7', 'dim'
]);
const FLAT_FIVE_QUALITIES: ReadonlySet<ChordQuality> = new Set([
	'min7b5', 'dim7', 'dim', '7alt'
]);
const SHARP_FIVE_QUALITIES: ReadonlySet<ChordQuality> = new Set(['aug', 'aug7']);
/** The one quality whose ninth semitone is a seventh (bb7), not a sixth. */
const DIMINISHED_SEVENTH_QUALITIES: ReadonlySet<ChordQuality> = new Set(['dim7']);

/**
 * Preferred enharmonic spelling of a chromatic note against the chord that
 * governs it — the third of A7 is C#, never Db; the minor third of C-7 is
 * Eb, never D#. Uses proper interval spelling (letter steps from the chord
 * root), and returns null when the note has no single-accidental spelling
 * relative to the chord (natural letters, or spellings needing double
 * accidentals) so the caller falls back to the key signature.
 */
export function chordSpellingPreference(
	midi: number,
	root: string,
	quality: ChordQuality
): 'sharp' | 'flat' | null {
	const pc = midiToPitchClass(midi);
	if (pc !== 1 && pc !== 3 && pc !== 6 && pc !== 8 && pc !== 10) return null;

	// The root may be a display spelling ('G#', 'Gb') rather than a canonical
	// pitch class — derive its pc from letter + accidental so the letter
	// arithmetic follows the spelling the reader actually sees.
	const rootLetter = root[0] as NoteLetter;
	const rootNatural = LETTER_NATURAL_PC[rootLetter];
	if (rootNatural === undefined) return null;
	const accidental = root[1] === '#' ? 1 : root[1] === 'b' ? -1 : 0;
	const rootPc = (rootNatural + accidental + 12) % 12;
	const interval = (pc - rootPc + 12) % 12;

	// Semitone interval → letter steps above the root letter. Quality decides
	// the ambiguous degrees: b3 vs #9, b5 vs #11, #5 vs b13.
	const steps = [
		0, 1, 1,
		MINOR_THIRD_QUALITIES.has(quality) ? 2 : 1,
		2, 3,
		FLAT_FIVE_QUALITIES.has(quality) ? 4 : 3,
		4,
		SHARP_FIVE_QUALITIES.has(quality) ? 4 : 5,
		5, 6, 6
	][interval];
	// A diminished seventh chord's ninth semitone is its seventh (bb7 — E°7's
	// Db, never C#), named by the sixth's letter only when the seventh's would
	// need a double flat (Db°7's Cbb is printed Bb).
	const candidates =
		interval === 9 && DIMINISHED_SEVENTH_QUALITIES.has(quality) ? [6, steps] : [steps];

	for (const step of candidates) {
		const letter = LETTER_SEQUENCE[(LETTER_SEQUENCE.indexOf(rootLetter) + step) % 7];
		const diff = (pc - LETTER_NATURAL_PC[letter] + 12) % 12;
		if (diff === 1) return 'sharp';
		if (diff === 11) return 'flat';
	}
	return null;
}

/** Semitones above the root for each diatonic degree 1–7 (major-scale frame). */
const DEGREE_SEMITONES = [0, 2, 4, 5, 7, 9, 11];

/**
 * The three intervals the chord tier cannot spell from the quality alone —
 * b3 vs #9, b5 vs #11, #5 vs b13. `chordSpellingPreference` guesses them
 * from quality sets; a declared scale settles them.
 */
const AMBIGUOUS_CHORD_INTERVALS: ReadonlySet<number> = new Set([3, 6, 8]);

/**
 * Preferred enharmonic spelling of a chromatic note under the SCALE a
 * segment declares, rooted where the chord is. The chord tier spells
 * every interval from the root by letter arithmetic, but three degrees
 * are ambiguous by quality alone (b3/#9, b5/#11, #5/b13) and it guesses
 * them. A declared scale is the author's answer to exactly that
 * question — a blues line over C7 carries Eb and Gb, not the #9 and #11
 * the dominant quality would suggest — so this tier settles ONLY those
 * three degrees and abstains (null) everywhere else: white keys, pitches
 * outside the scale, any other interval, and degree labels whose letter
 * would need a double accidental. It deliberately never lets a
 * theoretical mode label respell an unambiguous chord tone: the altered
 * scale calls the major third "b4", and the third of E7alt is still G#.
 *
 * `root` is a display spelling ('Gb', 'F#', 'Eb'), read letter-first like
 * `chordSpellingPreference`, so the degree letters follow what the reader
 * sees.
 */
export function scaleSpellingPreference(
	midi: number,
	root: string,
	degrees: readonly string[]
): 'sharp' | 'flat' | null {
	const pc = midiToPitchClass(midi);
	if (pc !== 1 && pc !== 3 && pc !== 6 && pc !== 8 && pc !== 10) return null;

	const rootLetter = root[0] as NoteLetter;
	const rootNatural = LETTER_NATURAL_PC[rootLetter];
	if (rootNatural === undefined) return null;
	const rootAccidental = root[1] === '#' ? 1 : root[1] === 'b' ? -1 : 0;
	const rootPc = (rootNatural + rootAccidental + 12) % 12;
	const interval = (pc - rootPc + 12) % 12;
	if (!AMBIGUOUS_CHORD_INTERVALS.has(interval)) return null;

	for (const label of degrees) {
		const m = /^([b#]*)([1-7])$/.exec(label);
		if (!m) continue;
		const degree = Number(m[2]);
		let alter = 0;
		for (const c of m[1]) alter += c === '#' ? 1 : -1;
		if ((DEGREE_SEMITONES[degree - 1] + alter + 12) % 12 !== interval) continue;

		// The label's letter decides: a single sharp or flat of it spells the
		// pitch; a natural or double accidental means the scale has no
		// single-accidental name for it here, so the chord tier keeps the call.
		const letter = LETTER_SEQUENCE[(LETTER_SEQUENCE.indexOf(rootLetter) + degree - 1) % 7];
		const diff = (pc - LETTER_NATURAL_PC[letter] + 12) % 12;
		if (diff === 1) return 'sharp';
		if (diff === 11) return 'flat';
		return null;
	}
	return null;
}

/** Everything the enharmonic policy consults for one pitch. */
export interface SpellingContext {
	/** The note's own override (`Note.spelling`). */
	explicit?: 'sharp' | 'flat';
	/** Key signature of the DISPLAY key. */
	keySig: KeySigMap;
	/** Declared scale, rooted at the chord (or at the key when there is no chord). */
	scale?: { root: string; degrees: readonly string[] } | null;
	/** Governing chord, root as a display spelling. */
	chord?: { root: string; quality: ChordQuality } | null;
	/** Key-side default: flats in flat keys. */
	defaultFlats: boolean;
}

/**
 * The single enharmonic policy, shared by the chart renderer and the
 * note-name display so a session's note list spells what its chart showed.
 * Priority: explicit choice > the enharmonic the key signature already
 * covers (no accidental needed — a C# in D major must not print as Db) >
 * the declared scale (settles b3/#9, b5/#11, #5/b13) > diatonic-to-the-
 * governing-chord > key-side default.
 */
export function resolveUseFlats(midi: number, ctx: SpellingContext): boolean {
	if (ctx.explicit === 'flat') return true;
	if (ctx.explicit === 'sharp') return false;
	const sigPref = signatureSpelling(midiToPitchClass(midi), ctx.keySig);
	if (sigPref) return sigPref === 'flat';
	const scalePref = ctx.scale ? scaleSpellingPreference(midi, ctx.scale.root, ctx.scale.degrees) : null;
	if (scalePref) return scalePref === 'flat';
	const chordPref = ctx.chord ? chordSpellingPreference(midi, ctx.chord.root, ctx.chord.quality) : null;
	if (chordPref) return chordPref === 'flat';
	return ctx.defaultFlats;
}

export interface SpellingContextArgs {
	/** Written-pitch key the names are read in. */
	displayKey: PitchClass;
	/** Phrase harmony in CONCERT pitch; the chord governing `offset` spells the note. */
	harmony?: readonly HarmonicSegment[] | null;
	/** Phrase-relative offset in whole notes; omit when no chord applies. */
	offset?: number | null;
	/** Concert → written shift for chord roots (0 for concert instruments). */
	transpositionSemitones?: number;
	/**
	 * Tonal frame when no chord governs: this scale rooted at the key, with
	 * the chord it implies (its first `chordApplications` entry). This is what
	 * lets a key with no signature spell "true to the key".
	 */
	scaleId?: string | null;
	/** The note's own override (`Note.spelling`). */
	explicit?: 'sharp' | 'flat';
	/** Major or minor reading of `displayKey` (default major). */
	mode?: Mode;
}

/**
 * The spelling frame the chart uses for one note, built from the same
 * inputs wherever a pitch is named — so a session's note list spells what
 * its chart showed. The chord and its declared scale are judged at WRITTEN
 * pitch (roots shifted by `transpositionSemitones`, then respelled for the
 * display key), matching the printed chord symbols.
 */
export function spellingContextAt(args: SpellingContextArgs): SpellingContext {
	const { displayKey, explicit } = args;
	const mode: Mode = args.mode ?? 'major';
	const keySig: KeySigMap = signatureAccidentalsFor(displayKey, mode);
	const defaultFlats = signatureFlatsFor(displayKey, mode);

	const seg =
		args.harmony && args.offset != null ? governingSegment(args.harmony, args.offset) : null;
	if (seg) {
		const root = displayPitchClass(
			transposePitchClass(seg.chord.root, args.transpositionSemitones ?? 0),
			displayKey,
			mode
		);
		const scaleDef = getScale(seg.scaleId);
		return {
			explicit,
			keySig,
			scale: scaleDef ? { root, degrees: scaleDef.degrees } : null,
			chord: { root, quality: seg.chord.quality },
			defaultFlats
		};
	}

	// No chord governs. A minor key with no declared scale still has a tonal
	// frame — harmonic minor rooted at the tonic (chordApplications[0] is
	// minMaj7), which spells the leading tone sharp and the b6 flat. The major
	// path has no implied frame, so no existing major spelling moves.
	const frameScaleId =
		args.scaleId ?? (mode === 'minor' ? 'harmonic-minor.harmonic-minor' : undefined);
	const scaleDef = frameScaleId ? getScale(frameScaleId) : undefined;
	const impliedQuality = scaleDef?.chordApplications[0];
	return {
		explicit,
		keySig,
		scale: scaleDef ? { root: displayKey, degrees: scaleDef.degrees } : null,
		chord: impliedQuality ? { root: displayKey, quality: impliedQuality } : null,
		defaultFlats
	};
}

/**
 * The chord governing a note offset: the last change at or before it.
 * Segments are change points — a chord rules until the next one.
 */
export function governingSegment(
	harmony: readonly HarmonicSegment[],
	offset: number
): HarmonicSegment | null {
	let governing: HarmonicSegment | null = null;
	for (const seg of harmony) {
		if (fractionToFloat(seg.startOffset) <= offset + 1e-9) {
			if (!governing || fractionToFloat(seg.startOffset) >= fractionToFloat(governing.startOffset)) {
				governing = seg;
			}
		}
	}
	return governing;
}

/** Keys that conventionally use flats */
export const FLAT_KEYS: PitchClass[] = ['F', 'Bb', 'Eb', 'Ab', 'Db'];

/**
 * Key signature accidentals: maps each key to the set of note letters ('A'–'G')
 * that are sharped or flatted in that key signature.
 *
 * The value for each letter name is the ABC accidental prefix applied by the key
 * signature: '^' for sharp, '_' for flat, '=' for natural. Notes matching the
 * key signature should be written without an explicit accidental; notes that
 * differ require an explicit accidental (including '=' for naturals that cancel
 * a key-sig sharp or flat).
 */
export const KEY_SIG_ACCIDENTALS: Partial<Record<PitchClass, KeySigMap>> = {
	// Sharp keys — keyed by letter name that the key signature alters
	'C':  {},
	'G':  { F: '^' },
	'D':  { F: '^', C: '^' },
	'A':  { F: '^', C: '^', G: '^' },
	'E':  { F: '^', C: '^', G: '^', D: '^' },
	'B':  { F: '^', C: '^', G: '^', D: '^', A: '^' },
	'F#': { F: '^', C: '^', G: '^', D: '^', A: '^', E: '^' },

	// Flat keys
	'F':  { B: '_' },
	'Bb': { B: '_', E: '_' },
	'Eb': { B: '_', E: '_', A: '_' },
	'Ab': { B: '_', E: '_', A: '_', D: '_' },
	'Db': { B: '_', E: '_', A: '_', D: '_', G: '_' },
};

/**
 * Eb minor is drawn with SIX FLATS (its relative major is Gb, which the
 * canonical pitch-class map spells F#). The other eleven minor tonics use
 * their relative major's signature straight from `KEY_SIG_ACCIDENTALS`.
 */
const EB_MINOR_SIGNATURE: KeySigMap = { B: '_', E: '_', A: '_', D: '_', G: '_', C: '_' };

/** Minor tonics whose conventional name is the sharp-side spelling (G# minor, C# minor). */
const MINOR_TONIC_RESPELL: Partial<Record<PitchClass, string>> = { Ab: 'G#', Db: 'C#' };

/** The key signature drawn for `key` read in `mode`. */
export function signatureAccidentalsFor(key: PitchClass, mode: Mode = 'major'): KeySigMap {
	if (mode === 'minor') {
		if (key === 'Eb') return EB_MINOR_SIGNATURE;
		return KEY_SIG_ACCIDENTALS[relativeMajor(key)] ?? {};
	}
	return KEY_SIG_ACCIDENTALS[key] ?? {};
}

/** Key-side default: flats iff the drawn signature is a flat signature. */
export function signatureFlatsFor(key: PitchClass, mode: Mode = 'major'): boolean {
	if (mode === 'minor') {
		if (key === 'Eb') return true;
		return FLAT_KEYS.includes(relativeMajor(key));
	}
	return FLAT_KEYS.includes(key);
}

/** Short display key label: "D", "D-", "Eb-", "G#-", "C#-". */
export function keyLabel(writtenKey: PitchClass, mode: Mode = 'major'): string {
	return keyChipLabel(writtenKey, mode);
}

/** Chord-symbol-style key chip: "D", "D-", "Eb-", "G#-" — minor takes the jazz "-" suffix. */
export function keyChipLabel(writtenKey: PitchClass, mode: Mode = 'major'): string {
	if (mode === 'minor') return `${MINOR_TONIC_RESPELL[writtenKey] ?? writtenKey}-`;
	return writtenKey;
}

/** Prose key label: "D minor", "G# minor", "F major". */
export function keyLabelLong(writtenKey: PitchClass, mode: Mode = 'major'): string {
	const tonic = mode === 'minor' ? (MINOR_TONIC_RESPELL[writtenKey] ?? writtenKey) : writtenKey;
	return `${tonic} ${mode}`;
}

/** The ABC `K:` field — abcjs reads "Dm", "Ebm" (via Gb), "G#m", "C#m". */
export function abcKeyField(writtenKey: PitchClass, mode: Mode = 'major'): string {
	if (mode === 'minor') return `${MINOR_TONIC_RESPELL[writtenKey] ?? writtenKey}m`;
	return writtenKey;
}

/** Black-key pitch class → the letter each enharmonic spelling uses. */
export const SHARP_LETTER: Record<number, keyof KeySigMap> = { 1: 'C', 3: 'D', 6: 'F', 8: 'G', 10: 'A' };
export const FLAT_LETTER: Record<number, keyof KeySigMap> = { 1: 'D', 3: 'E', 6: 'G', 8: 'A', 10: 'B' };

/**
 * The enharmonic spelling of a black-key pitch class that the key signature
 * already covers (no accidental needed), or null when neither spelling is in
 * the signature. A C# in D major must not print as Db: respelling a
 * signature-covered note forces a needless accidental plus naturals.
 */
export function signatureSpelling(pc: number, sig: KeySigMap): 'sharp' | 'flat' | null {
	const sl = SHARP_LETTER[pc];
	const fl = FLAT_LETTER[pc];
	if (sl && sig[sl] === '^') return 'sharp';
	if (fl && sig[fl] === '_') return 'flat';
	return null;
}

/**
 * When a natural note from the chromatic table conflicts with the key signature,
 * this maps the letter to its enharmonic flat-above spelling.
 * E.g., in K:Gb (6 flats), B (pc 11) should be Cb since the key sig flats C.
 */
const ENHARMONIC_FLAT_RESPELL: Partial<Record<NoteLetter, NoteLetter>> = {
	B: 'C',  // B natural → Cb
	E: 'F',  // E natural → Fb
};

/**
 * Per-bar accidental state. Tracks the "currently displayed" accidental for
 * each letter name in the current bar. Initialized from the key signature at
 * the start of each bar; updated as explicit accidentals are emitted.
 *
 * Classical notation rule: once an accidental is shown on a letter name in a
 * bar, it persists to the end of that bar for subsequent notes on the same
 * letter. We use this state to decide whether an explicit accidental is
 * needed on each note.
 */
export type BarAccidentalState = Record<NoteLetter, '^' | '_' | '=' | ''>;

export function initBarState(keySigAccidentals: KeySigMap): BarAccidentalState {
	const letters: NoteLetter[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
	const state = {} as BarAccidentalState;
	for (const l of letters) state[l] = keySigAccidentals[l] ?? '';
	return state;
}

/**
 * Convert a MIDI note to ABC notation pitch string, respecting key signature
 * and bar-level accidental persistence.
 *
 * ABC notation rule: when a key signature is active, notes that belong to the
 * key are written without accidentals. Accidentals are only written for
 * chromatic alterations (notes outside the key), including naturals that cancel
 * a key-signature sharp/flat. Additionally, once an accidental is displayed
 * on a letter within a bar, it persists to subsequent notes on that letter
 * until the bar line — so if a later note on the same letter reverts to the
 * key-sig value, we must emit an explicit accidental to cancel the persisting
 * one.
 *
 * Mutates `barState` to reflect the accidental that will be "in effect" on the
 * returned letter after this note is rendered.
 *
 * ABC octave convention: C = middle C (C4), c = C5, c' = C6, C, = C3
 */
export function midiToAbcPitch(
	midi: number,
	useFlats: boolean,
	keySigAccidentals: KeySigMap,
	barState: BarAccidentalState,
	showAccidental = false
): string {
	const pc = midiToPitchClass(midi);
	let octave = midiToOctave(midi);
	const noteNames = useFlats ? ABC_NOTE_NAMES_FLAT : ABC_NOTE_NAMES_SHARP;
	const name = noteNames[pc];

	// Extract the raw accidental and letter from the chromatic note name
	let rawAccidental = name.startsWith('^') || name.startsWith('_') ? name[0] : '';
	let letter = name.replace(/[\^_=]/, '');
	let keySigAcc = keySigAccidentals[letter as NoteLetter] ?? '';

	// Enharmonic respelling: when a natural note's letter is flatted by the key
	// sig, check if the note should be spelled as the next-letter-flat instead.
	// E.g., in K:Gb (6 flats), B (pc 11) → Cb since the key sig flats C.
	if (rawAccidental === '' && keySigAcc === '_') {
		const above = ENHARMONIC_FLAT_RESPELL[letter as NoteLetter];
		if (above && (keySigAccidentals[above] ?? '') === '_') {
			letter = above;
			rawAccidental = '_';
			keySigAcc = '_';
			if (above === 'C') octave += 1; // B→C crosses octave boundary
		}
	}

	// The "target accidental" is what this note actually sounds as:
	// - If rawAccidental is non-empty, that's explicit.
	// - Otherwise the note is natural ('').
	// A natural that cancels a key-sig sharp/flat is represented as '=' here.
	const target: '^' | '_' | '=' | '' =
		rawAccidental !== ''
			? (rawAccidental as '^' | '_')
			: keySigAcc !== ''
				? '='
				: '';

	// Compare against the currently-displayed accidental for this letter.
	const current = barState[letter as NoteLetter];
	let accidental: string;
	if (target === current) {
		// An explicitly printed reminder still appears on this note.
		accidental = showAccidental ? (target || '=') : '';
	} else {
		// Emit the explicit mark. '=' is ABC's natural sign.
		accidental = target === '' ? '=' : target;
		barState[letter as NoteLetter] = target;
	}

	if (octave >= 5) {
		// Lowercase + apostrophes for octave 5+
		const ticks = "'".repeat(octave - 5);
		return `${accidental}${letter.toLowerCase()}${ticks}`;
	} else if (octave === 4) {
		// Uppercase, no modifier
		return `${accidental}${letter}`;
	} else {
		// Uppercase + commas for octave 3 and below
		const commas = ','.repeat(4 - octave);
		return `${accidental}${letter}${commas}`;
	}
}

/**
 * Anchor that maps a note or rest element in the rendered ABC back to its
 * source-array index. Consumed by NotationDisplay's clickListener to resolve
 * a click on the staff to a `phrase.notes[]` index.
 */
export interface NoteAnchor {
	/** Character index in the ABC string where this note's token begins. */
	startChar: number;
	/** Character index just past the end of this note's token. */
	endChar: number;
	/** Index into the original `phrase.notes` array. */
	sourceIndex: number;
	/** Present (true) when this anchor covers a rest element. */
	rest?: true;
	/**
	 * A display rest that swallowed a run of source rests anchors the whole
	 * run: `sourceIndex` is the first (the representative click/delete
	 * target) and this is the last. Absent for single-source anchors.
	 */
	sourceIndexEnd?: number;
	/**
	 * Absolute whole-note offset of this note across the flattened tune, as a
	 * float. Populated only on the tune path (`tuneToAbcWithMap`); the phrase
	 * path leaves it undefined.
	 */
	offset?: number;
	/** This note starts a glissando into the NEXT pitched note. */
	gliss?: boolean;
}

/**
 * Generate an ABC notation string from a Phrase, alongside a list of anchors
 * pointing each emitted element — pitched note or rest — back at a source
 * index. A merged display rest is anchored to a REPRESENTATIVE source rest
 * (the first one it overlaps), with `sourceIndexEnd` closing the range when
 * the segment swallowed several.
 *
 * Inserts barlines at bar boundaries, groups notes within beats for proper
 * beam grouping, merges consecutive rests, and emits ABC (3-style triplet
 * groups for consecutive triplet notes.
 *
 * @param phrase - The phrase to render
 * @param instrument - If provided, transposes to written pitch
 * @param defaultLength - ABC L: field value, default [1, 8] (eighth note)
 */
export function phraseToAbcWithMap(
	phrase: Phrase,
	instrument?: InstrumentConfig,
	defaultLength: [number, number] = [1, 8],
	preserveRestBoundaries: boolean = false
): { abc: string; noteAnchors: NoteAnchor[] } {
	const displayKey = instrument
		? concertKeyToWritten(phrase.key, instrument)
		: phrase.key;
	// Minor licks are keyed by their TONIC; the mode decides the drawn
	// signature (relative major, six flats for Eb minor) and the K: field.
	const mode = lickMode(phrase);
	const keySigAccidentals: KeySigMap = signatureAccidentalsFor(displayKey, mode);

	const beatsPerBar = phrase.timeSignature[0];
	const beatUnit = phrase.timeSignature[1];
	// Duration of one bar in whole notes (e.g. 4/4 = 1.0)
	const barDuration = beatsPerBar / beatUnit;

	// Preprocess: merge consecutive rests into standard groupings.
	// `sourceMap[k]` maps display index k back to the original `phrase.notes`
	// index — for merged rest segments, the first overlapping source rest.
	const { display: displayNotes, sourceMap, sourceEndMap } = prepareRhythmNotation(phrase.notes, phrase.timeSignature, {
		preserveRestBoundaries,
		start: phrase.difficulty.pickupBars && phrase.notes.length ? fractionToFloat(phrase.notes[0].offset) : 0
	});

	// Per-bar accidental state — reset when crossing a barline below
	let barState: BarAccidentalState = initBarState(keySigAccidentals);

	/** Spell one display fragment using its source attack's harmonic context. */
	function renderNote(note: Note, duration: [number, number], sourceIndex: number | null): string {
		if (note.pitch === null) {
			return `z${durationToAbc(duration, defaultLength)}`;
		}
		const midi = instrument ? concertToWritten(note.pitch, instrument) : note.pitch;
		// Spelling follows the shared policy (`resolveUseFlats`): explicit >
		// key signature > the segment's declared scale > governing chord >
		// key-side default. The chord and scale are judged at WRITTEN pitch
		// so transposed display stays consistent with the printed symbols.
		const noteUseFlats = resolveUseFlats(
			midi,
			spellingContextAt({
				displayKey,
				mode,
				harmony: phrase.harmony,
				// A tied continuation keeps its attack's spelling across a chord change.
				offset: fractionToFloat(sourceIndex === null ? note.offset : phrase.notes[sourceIndex].offset),
				transpositionSemitones: instrument?.transpositionSemitones ?? 0,
				explicit: note.spelling
			})
		);
		const pitch = midiToAbcPitch(midi, noteUseFlats, keySigAccidentals, barState, note.showAccidental);
		const art = noteArticulationPrefix(note);
		const tieSuffix = note.tied ? '-' : '';
		return `${art}${pitch}${durationToAbc(duration, defaultLength)}${tieSuffix}`;
	}

	// ABC header
	const headerLines: string[] = [
		`X:1`,
		`T:${phrase.name}`,
		`M:${phrase.timeSignature[0]}/${phrase.timeSignature[1]}`,
		`L:${defaultLength[0]}/${defaultLength[1]}`,
		`K:${abcKeyField(displayKey, mode)}`,
	];

	// Body assembly: each token-and-anchor pair lets us compute the final
	// character offset of every anchored element in the assembled ABC string.
	const tokens: string[] = [];
	// Pending anchors carry source indices keyed by the eventual token index.
	const pendingAnchors: Array<{
		tokenIndex: number;
		sourceIndex: number;
		rest?: true;
		sourceIndexEnd?: number;
	}> = [];

	/** Attach each display fragment to the original editor selection before emitting it. */
	function emitElement(displayIdx: number, duration: [number, number]): void {
		const note = displayNotes[displayIdx];
		const source = sourceMap[displayIdx];
		if (source !== null) {
			const pending: (typeof pendingAnchors)[number] = {
				tokenIndex: tokens.length,
				sourceIndex: source
			};
			if (note.pitch === null) {
				pending.rest = true;
				const end = sourceEndMap[displayIdx];
				if (end !== null && end !== source) pending.sourceIndexEnd = end;
			}
			pendingAnchors.push(pending);
		}
		tokens.push(renderNote(note, duration, source));
	}

	let prevBar = 0;
	for (const group of rhythmGroups(displayNotes, phrase.timeSignature)) {
		if (group.bar > prevBar) {
			for (let b = prevBar; b < group.bar; b++) tokens.push(' |');
			tokens.push(' ');
			barState = initBarState(keySigAccidentals);
		} else if (group.breakBeam) tokens.push(' ');
		if (group.prefix) tokens.push(group.prefix);
		for (let j = 0; j < group.durations.length; j++) {
			if (j > 0 && displayNotes[group.from + j].beamFromPrevious === 'break') tokens.push(' ');
			emitElement(group.from + j, group.durations[j]);
		}
		prevBar = group.bar;
	}

	tokens.push(' |]');

	// Translate token-index anchors into absolute character offsets.
	const headerStr = headerLines.join('\n');
	const bodyStart = headerStr.length + 1; // +1 for the newline before the body
	const tokenStarts: number[] = new Array(tokens.length);
	let cursor = 0;
	for (let t = 0; t < tokens.length; t++) {
		tokenStarts[t] = cursor;
		cursor += tokens[t].length;
	}
	const noteAnchors: NoteAnchor[] = pendingAnchors.map(({ tokenIndex, ...fields }) => ({
		startChar: bodyStart + tokenStarts[tokenIndex],
		endChar: bodyStart + tokenStarts[tokenIndex] + tokens[tokenIndex].length,
		...fields
	}));

	const abc = headerStr + '\n' + tokens.join('');
	return { abc, noteAnchors };
}

/**
 * Generate an ABC notation string from a Phrase. Thin wrapper around
 * `phraseToAbcWithMap` that discards the click-anchor map for callers that
 * only need the rendered text.
 */
export function phraseToAbc(
	phrase: Phrase,
	instrument?: InstrumentConfig,
	defaultLength: [number, number] = [1, 8]
): string {
	return phraseToAbcWithMap(phrase, instrument, defaultLength).abc;
}

/**
 * Respell a pitch class for chord display in a given key context.
 * In flat keys, F# displays as Gb so chord roots stay consistent
 * (e.g. Dbmaj7 → Gbmaj7 → Ab7 rather than Dbmaj7 → F#maj7 → Ab7).
 * In sharp keys, a canonical flat name that is DIATONIC to the key is
 * spelled the way the key spells it (G#-7b5 in A, D#-7 in E) — chromatic
 * roots keep their flat names (Bb7 in A major stays Bb7).
 */
const SHARP_RESPELL: Partial<Record<PitchClass, string>> = {
	Db: 'C#',
	Eb: 'D#',
	Ab: 'G#',
	Bb: 'A#'
};

function isSharpKey(key: PitchClass): boolean {
	const sig = KEY_SIG_ACCIDENTALS[key];
	return sig !== undefined && Object.values(sig).includes('^');
}

const MAJOR_SCALE_STEPS = [0, 2, 4, 5, 7, 9, 11];

function isDiatonic(pc: PitchClass, key: PitchClass): boolean {
	const keyPc = PITCH_CLASSES.indexOf(key);
	const target = PITCH_CLASSES.indexOf(pc);
	return MAJOR_SCALE_STEPS.some((s) => (keyPc + s) % 12 === target);
}

export function displayPitchClass(pc: PitchClass, keyContext: PitchClass, mode: Mode = 'major'): string {
	if (mode === 'minor') {
		// Eb minor is drawn with six flats: keep every flat name, respell F# → Gb.
		if (keyContext === 'Eb') return pc === 'F#' ? 'Gb' : pc;
		keyContext = relativeMajor(keyContext);
	}
	if (pc === 'F#' && FLAT_KEYS.includes(keyContext)) return 'Gb';
	const sharp = SHARP_RESPELL[pc];
	if (sharp && isSharpKey(keyContext) && isDiatonic(pc, keyContext)) return sharp;
	return pc;
}

/**
 * Convert a single MIDI note to a display-friendly note name.
 * Returns e.g. "C4", "Bb3", "F#5".
 *
 * Second argument controls accidental spelling:
 *   - boolean → explicit `useFlats` (true = "Db", false = "C#")
 *   - string  → a key name (e.g. "A", "Bb"); spelled through the shared
 *               policy (`resolveUseFlats`) — key signature, then the
 *               optional `scaleId`'s degrees and the chord that scale
 *               implies (its first `chordApplications` entry, rooted at
 *               the key), then the key-side default (flats iff the key is
 *               in `FLAT_KEYS`).
 *
 * The scale is what makes a key with no signature spell "true to the
 * key": written C alone says nothing about Bb vs A#, but C blues does.
 */
export function midiToDisplayName(
	midi: number,
	useFlatsOrKey: boolean | string = true,
	scaleId?: string,
	mode?: Mode
): string {
	const NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
	const NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
	let useFlats: boolean;
	if (typeof useFlatsOrKey === 'boolean') {
		useFlats = useFlatsOrKey;
	} else {
		useFlats = resolveUseFlats(
			midi,
			spellingContextAt({ displayKey: useFlatsOrKey as PitchClass, scaleId, mode })
		);
	}
	const names = useFlats ? NAMES_FLAT : NAMES_SHARP;
	return `${names[midiToPitchClass(midi)]}${midiToOctave(midi)}`;
}
