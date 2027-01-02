/**
 * Lick library loader — indexes curated licks for fast querying.
 *
 * Supports filtering by category, difficulty level, key, and text search.
 * Licks are stored in concert C and transposed at query time.
 */

import type { Phrase, PhraseCategory, PitchClass, ScaleDefinition } from '$lib/types/music';
import type { InstrumentConfig } from '$lib/types/instruments';
import type { ScaleType } from '$lib/tonality/tonality';
import { isLickCompatible, isProgressionLick } from '$lib/tonality/scale-compatibility';
import { PITCH_CLASSES } from '$lib/types/music';
import { ALL_CURATED_LICKS } from '$lib/data/licks/index';
import { getUserLicksLocal } from '$lib/persistence/user-licks';
import { getStolenLicksLocal } from '$lib/persistence/community';
import { getScale } from '$lib/music/scales';
import { realizeScale } from '$lib/music/keys';
import { lickMode } from '$lib/music/mode';
import { nameAdaptedCombination } from './combiner';

/** Pre-built index for fast querying */
const byId = new Map<string, Phrase>();

// Build index on module load
for (const lick of ALL_CURATED_LICKS) {
	byId.set(lick.id, lick);
}

/** Get all licks in the library (curated + user-recorded + stolen-from-community) */
export function getAllLicks(): Phrase[] {
	// Dedup within the user cache by id. The cloud Map-merge collapses same-id
	// rows on signed-in clients, but anonymous/offline clients never run it, so
	// a stray duplicate row could otherwise render as two cards (and collide in
	// the id-keyed {#each} that lists them). Keep the first occurrence.
	const seen = new Set<string>();
	const userLicks = getUserLicksLocal().filter((l) => {
		if (seen.has(l.id)) return false;
		seen.add(l.id);
		return true;
	});
	const stolen = getStolenLicksLocal();
	// Dedup in the unlikely event the same id appears in both caches
	// (self-stealing is blocked by DB policy, but the guard is cheap).
	const stolenDeduped = stolen.filter((l) => !seen.has(l.id));
	return [...ALL_CURATED_LICKS, ...userLicks, ...stolenDeduped];
}

/**
 * True when the id belongs to the built-in curated catalog (as opposed to a
 * user-recorded or community-adopted lick). Backed by the module-load index,
 * so lookups are O(1).
 */
export function isCuratedLickId(id: string): boolean {
	return byId.has(id);
}

/** Get a single lick by ID */
export function getLickById(id: string): Phrase | undefined {
	return (
		byId.get(id) ??
		getUserLicksLocal().find((l) => l.id === id) ??
		getStolenLicksLocal().find((l) => l.id === id)
	);
}

/**
 * Strip a trailing `_<KEY>` transposition suffix (where KEY is one of the 12
 * pitch classes) from a lick id, if present. Transposition (via
 * `transposeLick` / `transposeLickForTonality`) appends that suffix, so
 * same-lick variants dedupe on this value.
 */
export function baseLickId(id: string): string {
	const idx = id.lastIndexOf('_');
	if (idx < 0) return id;
	const suffix = id.slice(idx + 1);
	return PITCH_CLASSES.includes(suffix as PitchClass) ? id.slice(0, idx) : id;
}

/**
 * Resolve a possibly-transposed phrase id back to a base lick.
 *
 * Stored session results carry `_<key>`-suffixed ids, so direct lookup fails.
 * This helper tries the id verbatim first, then strips the suffix and
 * retries. Returns undefined if neither hits.
 */
export function getBaseLickFromId(id: string): Phrase | undefined {
	const direct = getLickById(id);
	if (direct) return direct;
	const base = baseLickId(id);
	return base === id ? undefined : getLickById(base);
}

/** Fallback low range when caller doesn't specify (preserves legacy central-range behavior) */
const FALLBACK_RANGE_LOW = 60;
/** Fallback high range — tenor sax concert Eb5 (written F6) */
const FALLBACK_RANGE_HIGH = 75;

/** The written treble stave, first line E4 to top line F5: where a line reads most easily. */
const STAVE_WRITTEN_LOW = 64;
const STAVE_WRITTEN_HIGH = 77;

/**
 * How far apart two octaves' discomfort can be and still count as equally
 * comfortable, leaving the stave to choose. 3 keeps the stave out of every clear
 * call: across Andy's 18 licks it changes only Basis of Everything (2.1 apart),
 * and Summertime, 4.9 apart, stays in the octave it was entered in.
 */
const COMFORT_NEAR_TIE = 3;

/** The octave shifts tried for a line unless the caller names its own. */
const DEFAULT_OCTAVE_SHIFTS: readonly number[] = [-3, -2, -1, 0, 1, 2, 3];

/**
 * A note's discomfort: 0 at the centre of the range, 100 at either extreme,
 * rising with the fourth power of the distance so a note near the edge costs
 * far more than one halfway there (6). A square would not do: across octaves
 * the mean of squares differs only by the distance of the line's mean, which is
 * the midpoint ranking again.
 */
function noteDiscomfort(note: number, rangeLow: number, rangeHigh: number): number {
	const halfRange = (rangeHigh - rangeLow) / 2 || 1;
	return 100 * ((note - (rangeLow + rangeHigh) / 2) / halfRange) ** 4;
}

/**
 * Find the octave shift that places a line best on the player's instrument
 * (Andy, 2026-11-04: "more on the comfortable part of the instrument range.
 * Notes are more comfortable further away from the extremes"). The octaves with
 * the most notes in range are the candidates; the least average discomfort
 * wins, and the written stave settles only a gap within `COMFORT_NEAR_TIE`.
 *
 * Without `transposition` (concert → written) the stave is unknown and the
 * caller gets the older midpoint ranking, as tune charts and the editor's key
 * change do. An instrument whose centre sits under the treble stave
 * (guitar, trombone, bass, voice: every instrument is drawn on the treble stave)
 * keeps the stave first, since comfort would put its lines on ledger lines
 * (guitar's on-stave share across the catalog falls from 75% to 18%). A full tie
 * keeps the lower shift.
 */
export function bestOctaveShift(
	midiNotes: number[],
	rangeLow: number,
	rangeHigh: number,
	transposition?: number,
	octaves: readonly number[] = DEFAULT_OCTAVE_SHIFTS
): number {
	if (midiNotes.length === 0) return 0;

	const mid = (rangeLow + rangeHigh) / 2;
	const staveLow = transposition == null ? null : STAVE_WRITTEN_LOW - transposition;
	const staveHigh = transposition == null ? null : STAVE_WRITTEN_HIGH - transposition;

	/** Count and rank one octave placement of the line. */
	const rate = (shift: number) => {
		const shifted = midiNotes.map((note) => note + shift * 12);
		const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
		return {
			shift,
			inRange: shifted.filter((note) => note >= rangeLow && note <= rangeHigh).length,
			onStave:
				staveLow === null || staveHigh === null
					? 0
					: shifted.filter((note) => note >= staveLow && note <= staveHigh).length,
			discomfort: average(shifted.map((note) => noteDiscomfort(note, rangeLow, rangeHigh))),
			midpointDistance: Math.abs(average(shifted) - mid)
		};
	};

	// In ascending order, so the stable sorts below keep the lower shift on a full tie.
	let candidates = octaves.map(rate);
	let mostInRange = Math.max(...candidates.map((c) => c.inRange));

	// Three octaves either way reach every instrument's default range. A singer's
	// chosen top can be as low as E3, and a line stored near the top of the
	// keyboard then needs a fourth. Look further only when the usual shifts
	// leave notes outside the range, and take a further octave only when it
	// brings more of them in, so every placement the usual shifts could already
	// make stays as it was.
	if (octaves === DEFAULT_OCTAVE_SHIFTS && mostInRange < midiNotes.length) {
		const from = Math.ceil((rangeLow - Math.max(...midiNotes)) / 12);
		const to = Math.floor((rangeHigh - Math.min(...midiNotes)) / 12);
		const further = [];
		for (let shift = from; shift <= to; shift++) {
			if (!octaves.includes(shift)) further.push(rate(shift));
		}
		const best = Math.max(mostInRange, ...further.map((c) => c.inRange));
		if (best > mostInRange) {
			candidates = [...candidates, ...further].sort((a, b) => a.shift - b.shift);
			mostInRange = best;
		}
	}
	const onHorn = candidates.filter((c) => c.inRange === mostInRange);

	if (staveLow === null || mid < staveLow) {
		return [...onHorn].sort(
			(a, b) => b.onStave - a.onStave || a.midpointDistance - b.midpointDistance
		)[0].shift;
	}

	const leastDiscomfort = Math.min(...onHorn.map((c) => c.discomfort));
	return onHorn
		.filter((c) => c.discomfort <= leastDiscomfort + COMFORT_NEAR_TIE)
		.sort((a, b) => b.onStave - a.onStave || a.discomfort - b.discomfort)[0].shift;
}

/** A concert-pitch lead sheet can use any whole octave, independent of a player's range. */
export function trebleStaffOctaveShift(notes: number[]): number {
	return bestOctaveShift(notes, STAVE_WRITTEN_LOW, STAVE_WRITTEN_HIGH, undefined,
		[-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6]);
}

/**
 * Transpose a phrase to a target key.
 *
 * Computes the interval from the lick's current key to the target key
 * and shifts every pitched note and harmony root by that interval,
 * then applies an octave adjustment to keep notes within instrument range —
 * and, given the instrument's `transposition` (concert → written), in its
 * comfortable part (`bestOctaveShift`).
 */
export function transposeLick(
	lick: Phrase,
	targetKey: PitchClass,
	rangeLow?: number,
	rangeHigh?: number,
	transposition?: number
): Phrase {
	const sourceIdx = PITCH_CLASSES.indexOf(lick.key);
	const targetIdx = PITCH_CLASSES.indexOf(targetKey);
	const semitones = ((targetIdx - sourceIdx) % 12 + 12) % 12;

	// No transposition and no custom range — return as-is
	if (semitones === 0 && rangeLow == null && rangeHigh == null) return lick;

	// Collect pitched notes to determine optimal octave placement
	const pitchedNotes = lick.notes
		.map((n) => n.pitch)
		.filter((p): p is number => p !== null)
		.map((p) => p + semitones);

	const low = rangeLow ?? FALLBACK_RANGE_LOW;
	const high = rangeHigh ?? FALLBACK_RANGE_HIGH;
	const octaveShift = bestOctaveShift(pitchedNotes, low, high, transposition);
	const totalShift = semitones + octaveShift * 12;

	// No pitch change needed
	if (semitones === 0 && octaveShift === 0) return lick;

	const transposePC = (pc: PitchClass): PitchClass =>
		PITCH_CLASSES[(PITCH_CLASSES.indexOf(pc) + semitones) % 12];

	return {
		...lick,
		id: `${lick.id}_${targetKey}`,
		key: targetKey,
		notes: lick.notes.map((n) => ({
			...n,
			pitch: n.pitch !== null ? n.pitch + totalShift : null
		})),
		harmony: lick.harmony.map((h) => ({
			...h,
			chord: {
				...h.chord,
				root: transposePC(h.chord.root),
				bass: h.chord.bass ? transposePC(h.chord.bass) : undefined
			}
		}))
	};
}

/** A chosen vocal range takes priority over keeping the line on the treble staff.
 * Omit the staff reference so bestOctaveShift ranks by the singer's midpoint. */
export function lickStaffTransposition(instrument: InstrumentConfig): number | undefined {
	return instrument.preferRangeCenter ? undefined : instrument.transpositionSemitones;
}

/**
 * Fit a lick onto a player's instrument without changing its key.
 *
 * A community or stolen lick is stored in its AUTHOR's register: a tenor
 * player's line sits around concert C3–C4, which a soprano (written = concert
 * + 2, lowest written Bb3) cannot play — written for the soprano it reads an
 * octave under the horn. This is the same-key octave fit the lick detail page
 * already applies through `transposeLick` — in range, then away from the
 * extremes (`bestOctaveShift`) — so the community desk's staff,
 * its Listen, the book's Listen and the detail page all put a lick in ONE
 * register. `rangeHigh` is the player's effective highest note, a setting
 * beside the instrument. The id is kept: the fit changes nothing the lick is
 * referred to by (selection, favorites, the book, the detail link). A lick
 * already placed comes back as the same object.
 */
export function fitLickToRange(lick: Phrase, instrument: InstrumentConfig, rangeHigh: number): Phrase {
	const fitted = transposeLick(
		lick, lick.key, instrument.concertRangeLow, rangeHigh, lickStaffTransposition(instrument)
	);
	return fitted === lick ? lick : { ...fitted, id: lick.id };
}

/**
 * Cumulative semitone offsets for each mode of the major scale.
 * Mode 1 (Ionian) = 0, Mode 2 (Dorian) = 2, etc.
 * Used to find the parent major key: parentKey = modalRoot - offset.
 */
const MAJOR_MODE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];

/** Categories where licks span multi-chord progressions — use parent-key transposition */
export const PROGRESSION_CATEGORIES: ReadonlySet<PhraseCategory> = new Set<PhraseCategory>([
	'ii-V-I-major', 'ii-V-I-minor', 'short-ii-V-I-major', 'short-ii-V-I-minor',
	'V-I-major', 'V-I-minor', 'rhythm-changes'
]);

/**
 * Transpose a lick for a given tonality (key + scale).
 *
 * Minor cadence licks (a progression lick — `isProgressionLick` — whose `lickMode` is
 * minor) are keyed by their TONIC — curated ii-V-i licks are written in C
 * MINOR — so they transpose tonic → tonality root under any tonality and are
 * never snapped: the lick's own harmony is the context. (The parent-major
 * hop below assumes `lick.key` is the parent major, which is true for modal
 * licks stored in C but sent a C-minor lick to F MINOR under a "D minor"
 * tonality.)
 *
 * For major-family modes with multi-chord progressions (ii-V-I, V-I, rhythm
 * changes), transposes to the parent major key so chord relationships are
 * preserved. E.g. A Dorian ii-V-I → parent G major. A phrase declared over one
 * chord is not a progression, whatever its category (the combiner files such
 * phrases under ii-V-I categories).
 *
 * For single-chord modal licks (pentatonic, blues category, etc.),
 * transposes directly to the modal root and snaps to the scale.
 * E.g. G Dorian root-second → G as root, notes snapped to G Dorian; an Ionian
 * lick's 4th becomes Lydian's #4 (see `snapLickToScale`).
 *
 * For non-major scales (blues, melodic minor, etc.), transposes to the key
 * then snaps out-of-scale notes to the nearest scale tone.
 */
export function transposeLickForTonality(
	lick: Phrase,
	key: PitchClass,
	scaleId: string,
	rangeLow?: number,
	rangeHigh?: number,
	transposition?: number
): Phrase {
	const scaleDef = getScale(scaleId);
	let result: Phrase;

	if (isProgressionLick(lick) && lickMode(lick) === 'minor') {
		// Tonic-keyed minor cadence: tonic → tonality root, no snap.
		const transposed = transposeLick(lick, key, rangeLow, rangeHigh, transposition);
		result = { ...transposed, id: `${lick.id}_${key}`, key };
	} else if (scaleDef?.family === 'major' && scaleDef.mode !== null) {
		if (isProgressionLick(lick)) {
			// Multi-chord progressions: transpose to parent major key
			const keyIdx = PITCH_CLASSES.indexOf(key);
			const parentIdx = ((keyIdx - MAJOR_MODE_OFFSETS[scaleDef.mode - 1]) % 12 + 12) % 12;
			const parentKey = PITCH_CLASSES[parentIdx];
			const transposed = transposeLick(lick, parentKey, rangeLow, rangeHigh, transposition);
			result = { ...transposed, id: `${lick.id}_${key}`, key };
		} else {
			// Single-chord modal licks: transpose to modal root, snap to scale
			const transposed = transposeLick(lick, key, rangeLow, rangeHigh, transposition);
			result = snapNotesToScale(transposed, key, scaleId, rangeHigh);
		}
	} else {
		// Non-major scales: transpose to key, then snap to scale
		const transposed = transposeLick(lick, key, rangeLow, rangeHigh, transposition);
		result = snapNotesToScale(transposed, key, scaleId, rangeHigh);
	}

	// Final safety clamp: shift notes down as many octaves as needed
	if (rangeHigh != null) {
		result = {
			...result,
			notes: result.notes.map(n => {
				if (n.pitch !== null && n.pitch > rangeHigh) {
					let p = n.pitch;
					while (p > rangeHigh) p -= 12;
					p = Math.max(p, 0);
					return { ...n, pitch: p };
				}
				return n;
			})
		};
	}

	return withPromptName(result, scaleId);
}

function withPromptName(phrase: Phrase, scaleId: string): Phrase {
	return phrase.source === 'combined'
		? nameAdaptedCombination(phrase, baseLickId(phrase.id), scaleId)
		: phrase;
}

/**
 * Snap a MIDI pitch to the nearest scale tone, preferring downward (flat)
 * when equidistant. Returns the adjusted MIDI value.
 */
function snapMidiToScale(midi: number, scalePCs: Set<number>, rangeHigh?: number): number {
	const pc = midi % 12;
	if (scalePCs.has(pc)) return midi;

	for (let offset = 1; offset <= 6; offset++) {
		const below = ((pc - offset) % 12 + 12) % 12;
		const above = (pc + offset) % 12;
		if (scalePCs.has(below)) return Math.max(midi - offset, 0);
		if (scalePCs.has(above)) {
			let snapped = midi + offset;
			// If snapping up pushes past the ceiling, shift down an octave
			if (rangeHigh != null && snapped > rangeHigh) snapped -= 12;
			return Math.max(snapped, 0);
		}
	}
	return midi;
}

/** Whether a scale is one of the seven modes of the major scale. */
function isMajorMode(scale: ScaleDefinition | undefined): scale is ScaleDefinition {
	return scale?.family === 'major' && scale.mode !== null && scale.intervals.length === 7;
}

/**
 * A lick written in a mode of the major scale keeps each note's DEGREE in a
 * seven-note target whose every degree lies within a semitone of the lick's —
 * another major mode, or the melodic minor (Aeolian with a raised 6 and 7).
 * Returns the mapper, or null when the lick does not declare one major mode,
 * on the target key, over a single chord — and the mapper returns null for a
 * note that is no degree of the lick's scale (a chromatic passing tone).
 */
function sameDegreeMapper(
	lick: Phrase, key: PitchClass, target: ScaleDefinition, rangeHigh?: number
): ((midi: number) => number | null) | null {
	if (target.intervals.length !== 7 || lick.harmony.length !== 1) return null;
	const [segment] = lick.harmony;
	const source = getScale(segment.scaleId);
	if (!isMajorMode(source) || segment.chord.root !== key) return null;
	const root = PITCH_CLASSES.indexOf(key);
	// Semitones above the root, degree by degree (`intervals` holds the steps).
	const from = realizeScale('C', source.intervals);
	const to = realizeScale('C', target.intervals);
	if (from.some((semitones, degree) => Math.abs(to[degree] - semitones) > 1)) return null;
	return (midi) => {
		const degree = from.indexOf((((midi - root) % 12) + 12) % 12);
		if (degree < 0) return null;
		const mapped = midi + to[degree] - from[degree];
		return rangeHigh != null && mapped > rangeHigh ? mapped - 12 : mapped;
	};
}

/**
 * Snap a transposed lick to fit a target scale.
 *
 * A lick declared in one mode of the major scale, adapted on the same root to
 * another mode or to the melodic minor, keeps each note's degree: an Ionian
 * 4th becomes Lydian's #4, an Aeolian b6 Dorian's 6, an Aeolian b7 the melodic
 * minor's 7. Nearest-tone snapping (downward on a tie) got those wrong
 * whenever the target RAISES a degree — C Lydian turned "F E" into "E E" and
 * never played its F# (2026-10-07). Every other note, and every other pair of
 * scales (blues, pentatonic, bebop, ...), snaps to the nearest scale tone.
 */
export function snapLickToScale(lick: Phrase, key: PitchClass, scaleId: string, rangeHigh?: number): Phrase {
	return withPromptName(snapNotesToScale(lick, key, scaleId, rangeHigh), scaleId);
}

function snapNotesToScale(lick: Phrase, key: PitchClass, scaleId: string, rangeHigh?: number): Phrase {
	const scaleDef = getScale(scaleId);
	if (!scaleDef) return lick;

	const scalePCs = new Set(realizeScale(key, scaleDef.intervals));

	const pitchedNotes = lick.notes.filter(n => n.pitch !== null);
	const allInScale = pitchedNotes.every(n => scalePCs.has(n.pitch! % 12));
	if (allInScale) return lick;

	const sameDegree = sameDegreeMapper(lick, key, scaleDef, rangeHigh);
	return {
		...lick,
		notes: lick.notes.map(n => ({
			...n,
			pitch: n.pitch !== null
				? sameDegree?.(n.pitch) ?? snapMidiToScale(n.pitch, scalePCs, rangeHigh)
				: null
		}))
	};
}
