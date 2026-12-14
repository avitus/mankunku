import { addFractions, fractionToFloat } from '$lib/music/intervals';
import { transposePitchClass } from '$lib/music/transposition';
import type { ChordEvidence } from '$lib/music/chord-evidence';
import type { PitchClass } from '$lib/types/music';
import type { FlattenedTune } from './flatten';
import type { Cornerstone } from './harmonic-analysis';

export interface MinorCenter {
	key: PitchClass;
	/** Confirmed iiø–V–i, including the tonic's entire written duration. */
	segmentIndices: number[];
}

/**
 * Collect the confirmed minor cadences on the performed timeline: a iiø · V · i
 * whose chord tones are all in evidence. The caller settles any overlap with
 * a relative major.
 */
export function minorCenters(flat: FlattenedTune, evidence: (ChordEvidence | null)[],
	cornerstones: Cornerstone[], barLength: number): MinorCenter[] {
	const harmony = flat.harmony;
	/** A chord's start, in whole notes. */
	const offset = (i: number) => fractionToFloat(harmony[i].startOffset);
	/** Where a chord ends, as a fraction of a whole note. */
	const endOf = (i: number) => addFractions(harmony[i].startOffset, harmony[i].duration);
	/** True when the chord at `i` is known and holds every one of these intervals above its root. */
	const hasTones = (i: number, intervals: number[]) => {
		const chord = evidence[i];
		return chord && intervals.every(step => chord.pitchClasses.includes(transposePitchClass(chord.root, step)));
	};
	const cadences: MinorCenter[] = [];
	for (const event of cornerstones) {
		if (event.kind !== 'progression') continue;
		const d = event.detection;
		if (d.wrapsAround || (d.type !== 'ii-V-I-minor-long' && d.type !== 'ii-V-I-minor') || d.slots.length !== 3) continue;
		const [ii, dominant, tonic] = d.slots;
		if (!ii.segmentIndices.every(i => hasTones(i, [3, 6, 10])) ||
			!dominant.segmentIndices.every(i => hasTones(i, [4, 10])) ||
			!tonic.segmentIndices.every(i => hasTones(i, [3, 7]))) continue;
		// A short pickup to vi can be a major-key turnaround. Require a held
		// destination for the short approach.
		if (d.type === 'ii-V-I-minor' &&
			fractionToFloat(endOf(tonic.segmentIndices.at(-1)!)) - offset(tonic.segmentIndices[0]) <= barLength) continue;
		cadences.push({ key: d.localKey, segmentIndices: d.segmentIndices });
	}

	return cadences;
}
