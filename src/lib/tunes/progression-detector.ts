import type { Fraction, HarmonicSegment, PitchClass } from '$lib/types/music';
import type { ChordProgressionType } from '$lib/types/lick-practice';
import type { Tune } from '$lib/types/tune';
import type { FlattenedTune } from './flatten';
import { addFractions, compareFractions, fractionToFloat, subtractFractions } from '$lib/music/intervals';
import { pitchClassInterval, transposePitchClass } from '$lib/music/transposition';
import { scaleDegreeOf, type ScaleDegree } from '$lib/music/scale-degree';
import {
	DOMINANT_QUALITIES,
	PROGRESSION_SHAPES,
	type ProgressionShape,
	type ShapeSlot
} from '$lib/data/progression-shapes';

/**
 * Runtime detection of known chord-progression shapes (`PROGRESSION_SHAPES`)
 * inside a flattened tune's harmony. Timeline-agnostic: pass the notation-order
 * flatten for chart annotations or the `expandRepeats` flatten for playback
 * scheduling — segment indices in the results refer to whichever `harmony`
 * array was scanned. One detection is not a table shape: a tonic blues region
 * (`tonicBluesRegions`, inside `detectProgressions`).
 */

export interface DetectedSlot {
	/** Template-space `startOffset` of the mirrored `PROGRESSION_TEMPLATES` chord. */
	templateOffset: Fraction;
	/** Indices into the scanned harmony array; length > 1 when a run coalesced. */
	segmentIndices: number[];
	/** Absolute tune offset of the slot's first segment, whole-note units. */
	startOffset: Fraction;
}

export interface DetectedProgression {
	type: ChordProgressionType;
	/** One entry per shape slot, in slot order. */
	slots: DetectedSlot[];
	/** Flat concatenation of the slots' segment indices. */
	segmentIndices: number[];
	/** Concert local tonic the shape bound to (e.g. Bb inside an F tune). */
	localKey: PitchClass;
	/** `localKey` labeled against the tune's global key (label '4' = "the IV key"). */
	tuneKeyDegree: ScaleDegree;
	/** Absolute start, whole-note units. */
	startOffset: Fraction;
	/** Total span in whole-note units; loop-extended when `wrapsAround`. */
	duration: Fraction;
	/** 0-based bar of the first segment. */
	startBar: number;
	/** Exclusive end bar; exceeds the form's `totalBars` when `wrapsAround` (mod to display). */
	endBarExclusive: number;
	/** True when trailing slot(s) matched by wrapping to the top of the form. */
	wrapsAround: boolean;
}

export interface DetectOptions {
	/** Treat the form as looping so trailing slots may resolve at offset 0. Default true. */
	cyclic?: boolean;
	/** The chart can show one-bar ii–Vs whose changes fall off the half-bar practice grid. */
	allowUnevenIiV?: boolean;
	/** Restrict detection to a subset of shapes. Default: all. */
	types?: readonly ChordProgressionType[];
}

const EPSILON = 1e-9;
const ZERO: Fraction = [0, 1];

/**
 * Selection priority: most specific shapes first. Shared with
 * `selectNonOverlapping` and the session planner's window selection.
 */
export const SHAPE_PRIORITY: Record<ChordProgressionType, number> = {
	// Five-chord iii-VI-ii-V-I is the most specific shape: it wins ties over the
	// turnaround and the ii-V-I it embeds. Duration already favours it (4 bars vs
	// the embedded cadence's ~1½), so this only settles equal-length overlaps.
	'iii-VI-ii-V-I': 0,
	'iii-VI-ii-V-I-long': 0,
	turnaround: 0,
	'turnaround-short': 0,
	'ii-V-I-major-long': 1,
	'ii-V-I-minor-long': 1,
	'ii-V-I-major': 2,
	'ii-V-I-minor': 2,
	blues: 3,
	'major-vamp': 4,
	'minor-vamp': 4,
	'dominant-vamp': 4
};

/** Semitones from the tonic up to the bVII, the blues tonic's neighbour chord. */
const BLUES_NEIGHBOUR_OFFSET = 10;
/** A bVII7 held longer than this is somewhere the tune went, not a neighbour. */
const BLUES_NEIGHBOUR_MAX_BARS = 1;
/** The single-chord `blues` shape's own minimum, kept for the region. */
const BLUES_REGION_MIN_BARS = 1;
/** Template offset of the `blues` template's only chord. */
const BLUES_TEMPLATE_OFFSET: Fraction = [0, 1];

function segEnd(seg: HarmonicSegment): Fraction {
	return addFractions(seg.startOffset, seg.duration);
}

function sameChord(a: HarmonicSegment, b: HarmonicSegment): boolean {
	return a.chord.root === b.chord.root && a.chord.quality === b.chord.quality;
}

/** Detect every progression shape in a flattened tune's harmony, overlaps included, sorted by start. `cyclic` lets a match wrap from the end of the form to its top. */
export function detectProgressions(
	flat: FlattenedTune,
	tune: Pick<Tune, 'key' | 'timeSignature'>,
	options: DetectOptions = {}
): DetectedProgression[] {
	const { cyclic = true, types } = options;
	const harmony = flat.harmony;
	if (harmony.length === 0) return [];

	const barFloat = tune.timeSignature[0] / tune.timeSignature[1];
	const formEnd: Fraction = [tune.timeSignature[0] * flat.totalBars, tune.timeSignature[1]];

	// Scan a stably-sorted view so out-of-order imported harmony still scans
	// correctly; emitted indices always refer to the original array.
	const order = harmony
		.map((_, i) => i)
		.sort((a, b) => compareFractions(harmony[a].startOffset, harmony[b].startOffset) || a - b);

	const contiguous = (prev: HarmonicSegment, next: HarmonicSegment): boolean =>
		compareFractions(segEnd(prev), next.startOffset) === 0;

	/** A run head is a segment that does not continue an identical contiguous chord. */
	const isRunHead = (pos: number): boolean => {
		if (pos === 0) return true;
		const prev = harmony[order[pos - 1]];
		const here = harmony[order[pos]];
		return !(sameChord(prev, here) && contiguous(prev, here));
	};

	/** Match one shape with its first slot at scan position `start`; null when a required slot fails. */
	const matchShapeAt = (shape: ProgressionShape, start: number): DetectedProgression | null => {
		let pos = start;
		let wrapped = false;
		let uneven = false;
		let localTonic: PitchClass | null = null;
		let prevEnd: Fraction | null = null;
		const slotRecords: DetectedSlot[] = [];

		for (const slot of shape.slots) {
			// An optional slot that fails ends the match at the previous slot
			// instead of rejecting it — restore the cursor and any wrap the
			// positioning step just committed, since nothing was consumed.
			const posBefore = pos;
			const wrappedBefore = wrapped;
			const fail = (): DetectedProgression | null | 'stop' => {
				if (!slot.optional || slotRecords.length === 0) return null;
				pos = posBefore;
				wrapped = wrappedBefore;
				return 'stop';
			};
			let outcome: DetectedProgression | null | 'stop' = null;

			// Position the cursor at this slot's first segment: exactly contiguous
			// with the previous slot, or — once, when cyclic — wrapped to the top
			// of the form after consuming the final segment.
			if (prevEnd !== null) {
				const atCursor = pos < order.length ? harmony[order[pos]] : null;
				if (atCursor === null || compareFractions(atCursor.startOffset, prevEnd) !== 0) {
					const canWrap =
						cyclic &&
						!wrapped &&
						pos >= order.length &&
						compareFractions(prevEnd, formEnd) === 0 &&
						compareFractions(harmony[order[0]].startOffset, ZERO) === 0;
					if (!canWrap) {
						outcome = fail();
						if (outcome === 'stop') break;
						return null;
					}
					pos = 0;
					wrapped = true;
				}
			}
			if (wrapped && pos >= start) {
				outcome = fail();
				if (outcome === 'stop') break;
				return null;
			}
			const first = harmony[order[pos]];

			if (localTonic === null) {
				localTonic = transposePitchClass(first.chord.root, -slot.rootOffset);
				if (shape.requireTonicIsTuneKey && localTonic !== tune.key) return null;
			} else if (pitchClassInterval(localTonic, first.chord.root) !== slot.rootOffset) {
				outcome = fail();
				if (outcome === 'stop') break;
				return null;
			}
			if (!slot.qualities.includes(first.chord.quality)) {
				outcome = fail();
				if (outcome === 'stop') break;
				return null;
			}

			// Consume the maximal same-chord contiguous run. Coalescing never
			// crosses the wrap boundary — only advancing to a new slot may wrap.
			const segmentIndices = [order[pos]];
			let runEnd = segEnd(first);
			let next = pos + 1;
			while (
				next < order.length &&
				(!wrapped || next < start) &&
				sameChord(harmony[order[next]], first) &&
				compareFractions(harmony[order[next]].startOffset, runEnd) === 0
			) {
				segmentIndices.push(order[next]);
				runEnd = segEnd(harmony[order[next]]);
				next++;
			}

			const runBars =
				(fractionToFloat(runEnd) - fractionToFloat(first.startOffset)) / barFloat;
			const exceedsMaximum = slot.maxBars !== undefined && runBars > slot.maxBars + EPSILON;
			if (exceedsMaximum && options.allowUnevenIiV && shape.type === 'ii-V-I-major' && runBars <= 0.75 + EPSILON) {
				uneven = true;
			} else if (
				(slot.minBars !== undefined && runBars < slot.minBars - EPSILON) ||
				exceedsMaximum ||
				(slot.maxBarsExclusive !== undefined && runBars >= slot.maxBarsExclusive - EPSILON)
			) {
				outcome = fail();
				if (outcome === 'stop') break;
				return null;
			}

			if (uneven && slotRecords.length === 1) {
				const pairBars = (fractionToFloat(runEnd) - fractionToFloat(slotRecords[0].startOffset)) / barFloat;
				if (wrapped || Math.abs(pairBars - 1) > EPSILON) return null;
			}
			slotRecords.push({
				templateOffset: slot.templateOffset,
				segmentIndices,
				startOffset: first.startOffset
			});
			prevEnd = runEnd;
			pos = next;
		}

		const startOffset = slotRecords[0].startOffset;
		const end = wrapped ? addFractions(formEnd, prevEnd!) : prevEnd!;
		const duration = subtractFractions(end, startOffset);
		return {
			type: shape.type,
			slots: slotRecords,
			segmentIndices: slotRecords.flatMap((s) => s.segmentIndices),
			localKey: localTonic!,
			tuneKeyDegree: scaleDegreeOf(localTonic!, tune.key),
			startOffset,
			duration,
			startBar: Math.floor(fractionToFloat(startOffset) / barFloat + EPSILON),
			endBarExclusive: Math.ceil(fractionToFloat(end) / barFloat - EPSILON),
			wrapsAround: wrapped
		};
	};

	const shapes = types
		? PROGRESSION_SHAPES.filter((s) => types.includes(s.type))
		: PROGRESSION_SHAPES;

	/**
	 * The tonic area of a blues whose I7 is a vamp (2026-12-12, a chart that
	 * writes F7 Eb7 in every tonic bar): a stretch that starts on the tune-key
	 * I7 and alternates with its bVII7 neighbour. The tonic's blues scale fits
	 * both chords — over the bVII7 it is that chord's 9, 11, 5, 13 and root —
	 * so the stretch is ONE `blues` detection, where the single-chord shape
	 * finds nothing because no I7 lasts a bar. The slot table cannot say
	 * "these two chords, any number of times", hence a pass of its own.
	 *
	 * The neighbour has to come back to the I7 at least once: I7 bVII7 moving
	 * on is a descending line, not a vamp. A trailing neighbour belongs to an
	 * established vamp. Nothing here wraps the form, and a region with no
	 * neighbour in it is left to the single-chord shape. Those detections
	 * stay beside the region (a bar-long I7 inside it is still a place for a
	 * one-bar dominant lick); the region is the longer window and wins the
	 * overlap for a blues lick.
	 */
	const tonicBluesRegions = (): DetectedProgression[] => {
		interface Run {
			segmentIndices: number[];
			chord: HarmonicSegment['chord'];
			start: Fraction;
			end: Fraction;
		}
		const runs: Run[] = [];
		for (let pos = 0; pos < order.length; pos++) {
			const segment = harmony[order[pos]];
			const run = runs[runs.length - 1];
			if (run && !isRunHead(pos)) {
				run.segmentIndices.push(order[pos]);
				run.end = segEnd(segment);
			} else {
				runs.push({
					segmentIndices: [order[pos]],
					chord: segment.chord,
					start: segment.startOffset,
					end: segEnd(segment)
				});
			}
		}
		/** Length of a span, in bars. */
		const bars = (from: Fraction, to: Fraction): number =>
			(fractionToFloat(to) - fractionToFloat(from)) / barFloat;
		/** True for a dominant chord on the tune's key: the blues tonic. */
		const isTonic = (run: Run): boolean =>
			run.chord.root === tune.key && DOMINANT_QUALITIES.includes(run.chord.quality);
		/** True for a bVII7 held no longer than a bar: the tonic's neighbour chord. */
		const isNeighbour = (run: Run): boolean =>
			pitchClassInterval(tune.key, run.chord.root) === BLUES_NEIGHBOUR_OFFSET &&
			DOMINANT_QUALITIES.includes(run.chord.quality) &&
			bars(run.start, run.end) <= BLUES_NEIGHBOUR_MAX_BARS + EPSILON;

		const regions: DetectedProgression[] = [];
		for (let first = 0; first < runs.length; first++) {
			if (!isTonic(runs[first])) continue;
			let last = first;
			let returned = false;
			while (last + 1 < runs.length && compareFractions(runs[last].end, runs[last + 1].start) === 0) {
				const next = runs[last + 1];
				const afterTonic = isTonic(runs[last]);
				if (isTonic(next)) returned ||= !afterTonic;
				else if (!(afterTonic && isNeighbour(next))) break;
				last++;
			}
			const startOffset = runs[first].start;
			const end = runs[last].end;
			if (returned && bars(startOffset, end) >= BLUES_REGION_MIN_BARS - EPSILON) {
				const segmentIndices = runs.slice(first, last + 1).flatMap((run) => run.segmentIndices);
				regions.push({
					type: 'blues',
					slots: [{ templateOffset: BLUES_TEMPLATE_OFFSET, segmentIndices, startOffset }],
					segmentIndices,
					localKey: tune.key,
					tuneKeyDegree: scaleDegreeOf(tune.key, tune.key),
					startOffset,
					duration: subtractFractions(end, startOffset),
					startBar: Math.floor(fractionToFloat(startOffset) / barFloat + EPSILON),
					endBarExclusive: Math.ceil(fractionToFloat(end) / barFloat - EPSILON),
					wrapsAround: false
				});
			}
			first = last;
		}
		return regions;
	};

	const results: DetectedProgression[] = [];
	for (const shape of shapes) {
		for (let start = 0; start < order.length; start++) {
			if (!isRunHead(start)) continue;
			const det = matchShapeAt(shape, start);
			if (det) results.push(det);
		}
	}
	if (!types || types.includes('blues')) results.push(...tonicBluesRegions());

	return results.sort(
		(a, b) =>
			compareFractions(a.startOffset, b.startOffset) ||
			SHAPE_PRIORITY[a.type] - SHAPE_PRIORITY[b.type] ||
			a.type.localeCompare(b.type) ||
			// Same start and type: a blues region before the I7 bar it opens on.
			compareFractions(b.duration, a.duration)
	);
}

/**
 * Greedy non-overlapping selection for session planning: the LONGER
 * progression always wins an overlap (a jazz-practice rule — a longer stretch
 * of harmony is the better practice target), with shape specificity
 * (turnaround > long ii-V-I > short ii-V-I > blues > vamps) breaking duration
 * ties. Kept only when the segment set is disjoint from everything already
 * kept (segment-set disjointness stays correct for wrapped windows).
 *
 * Mid-bar abutted cadences (Body & Soul: minor ii-V-I ending mid-bar, major
 * ii-V-I starting the same half-bar) share no segments and are BOTH kept —
 * their windows open sequentially. Chart bands clip to each progression's
 * time span so the shared bar is split, not double-painted.
 *
 * Result is re-sorted into chart order. Deterministic regardless of input order.
 */
export function selectNonOverlapping(
	detections: readonly DetectedProgression[]
): DetectedProgression[] {
	const ranked = [...detections].sort(
		(a, b) =>
			fractionToFloat(b.duration) - fractionToFloat(a.duration) ||
			SHAPE_PRIORITY[a.type] - SHAPE_PRIORITY[b.type] ||
			compareFractions(a.startOffset, b.startOffset) ||
			a.type.localeCompare(b.type)
	);
	const used = new Set<number>();
	const kept: DetectedProgression[] = [];
	for (const det of ranked) {
		if (det.segmentIndices.some((i) => used.has(i))) continue;
		for (const i of det.segmentIndices) used.add(i);
		kept.push(det);
	}
	return kept.sort(
		(a, b) =>
			compareFractions(a.startOffset, b.startOffset) ||
			SHAPE_PRIORITY[a.type] - SHAPE_PRIORITY[b.type] ||
			a.type.localeCompare(b.type)
	);
}
