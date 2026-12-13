import { addFractions, compareFractions, fractionToFloat } from '$lib/music/intervals';
import { transposePitchClass } from '$lib/music/transposition';
import type { ChordEvidence } from '$lib/music/chord-evidence';
import type { PitchClass } from '$lib/types/music';
import type { FlattenedTune } from './flatten';
import type { Cornerstone } from './harmonic-analysis';
import type { DetectedProgression } from './progression-detector';

export interface MinorCenter {
	key: PitchClass;
	/** Confirmed iiø–V–i, including the tonic's entire written duration. */
	segmentIndices: number[];
	/** Brief excursion from i through a lower minor chord back to the next iiø. */
	excursion: number[];
}

/** Resolve relative-major overlaps on the performed timeline before projecting repeats. */
export function minorCenters(flat: FlattenedTune, order: number[], evidence: (ChordEvidence | null)[],
	cornerstones: Cornerstone[], barLength: number): MinorCenter[] {
	const harmony = flat.harmony;
	const position = new Map(order.map((index, n) => [index, n]));
	const offset = (i: number) => fractionToFloat(harmony[i].startOffset);
	const endOf = (i: number) => addFractions(harmony[i].startOffset, harmony[i].duration);
	const hasTones = (i: number, intervals: number[]) => {
		const chord = evidence[i];
		return chord && intervals.every(step => chord.pitchClasses.includes(transposePitchClass(chord.root, step)));
	};
	const cadences: DetectedProgression[] = [];
	for (const event of cornerstones) {
		if (event.kind !== 'progression') continue;
		const d = event.detection;
		if (d.wrapsAround || (d.type !== 'ii-V-I-minor-long' && d.type !== 'ii-V-I-minor') || d.slots.length !== 3) continue;
		const [ii, dominant, tonic] = d.slots;
		if (!ii.segmentIndices.every(i => hasTones(i, [3, 6, 10])) ||
			!dominant.segmentIndices.every(i => hasTones(i, [4, 10])) ||
			!tonic.segmentIndices.every(i => hasTones(i, [3, 7]))) continue;
		// A short pickup to vi can be a major-key turnaround. Require a held
		// destination for short approaches, and let established turnarounds win.
		if (d.type === 'ii-V-I-minor' &&
			fractionToFloat(endOf(tonic.segmentIndices.at(-1)!)) - offset(tonic.segmentIndices[0]) <= barLength) continue;
		cadences.push(d);
	}

	// A minor tonic can double as the ii of a descending sequence. Only carry
	// its center through the sequence when the same minor cadence returns.
	function excursionAfter(left: DetectedProgression, right?: DetectedProgression): number[] {
		if (!right || left.localKey !== right.localKey) return [];
		const first = left.slots[2].segmentIndices[0];
		const next = right.segmentIndices[0];
		if (offset(next) - offset(first) > 2 * barLength ||
			flat.sectionMap.some(s => s.barOffset * barLength > offset(first) && s.barOffset * barLength <= offset(next))) return [];
		const arrival = cornerstones.find(c => c.kind === 'minor-arrival' && !c.wrapsAround &&
			c.segmentIndices[0] === first && c.localKey === transposePitchClass(left.localKey, -2));
		if (!arrival) return [];
		const path = order.slice(position.get(first), position.get(next));
		if (path.length <= arrival.segmentIndices.length || path.some((i, n) =>
			compareFractions(endOf(i), harmony[path[n + 1] ?? next].startOffset) !== 0)) return [];
		const lower = transposePitchClass(left.localKey, -2);
		const connector = transposePitchClass(lower, 5);
		for (const i of arrival.segmentIndices) {
			const root = evidence[i]?.root;
			if (root === left.localKey || root === lower) {
				if (!hasTones(i, [3, 7, 10])) return [];
			} else if (!hasTones(i, [4, 10])) return [];
		}
		const link = path.slice(arrival.segmentIndices.length);
		if (!link.every(i => evidence[i]?.root === connector && hasTones(i, [4, 10]))) return [];
		return path;
	}

	return cadences.map((cadence, i) => ({
		key: cadence.localKey, segmentIndices: cadence.segmentIndices, excursion: excursionAfter(cadence, cadences[i + 1])
	}));
}
