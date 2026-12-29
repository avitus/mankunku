import type { Fraction, PitchClass } from '$lib/types/music';
import type { ChordEvidence } from '$lib/music/chord-evidence';
import { addFractions, compareFractions, fractionToFloat, subtractFractions } from '$lib/music/intervals';
import { transposePitchClass, pitchClassInterval } from '$lib/music/transposition';
import type { FlattenedTune } from './flatten';
import type { Cornerstone, MajorRegion } from './harmonic-analysis';
import type { DetectedProgression } from './progression-detector';

export interface SecondaryDominant {
	segmentIndices: number[];
	resolutionIndex: number;
	targetKey: PitchClass;
	targetDegree: 'ii' | 'iii' | 'IV' | 'V' | 'vi';
}

export interface ContextualMajorRegion extends MajorRegion {
	secondaryDominants: SecondaryDominant[];
}

const DEGREES = [0, 2, 4, 5, 7, 9, 11];
const TARGETS: Readonly<Record<number, SecondaryDominant['targetDegree']>> = {
	2: 'ii', 4: 'iii', 5: 'IV', 7: 'V', 9: 'vi'
};

/** A written dominant seventh whose chromatic tones are explained by its core. */
function supportedDominant(chord: ChordEvidence | null, scale: Set<PitchClass>): boolean {
	if (!chord) return false;
	const core = [0, 4, 7, 10].map(interval => transposePitchClass(chord.root, interval));
	return core.every(pitch => chord.pitchClasses.includes(pitch)) &&
		chord.pitchClasses.every(pitch => scale.has(pitch) || core.includes(pitch));
}

export interface DominantChain {
	key: PitchClass;
	segmentIndices: number[];
	dominant: SecondaryDominant;
	tonicIndex: number;
	viaTurnaround: boolean;
}

/**
 * A sounded major I confirms V/V → V7, either immediately or via an existing
 * iii–VI7–ii–V7–I. Only the arriving I may open the next section. A cyclic
 * practice match cannot supply an arrival missing from this performance.
 */
export function dominantChains(flat: FlattenedTune, order: number[], evidence: (ChordEvidence | null)[],
	progressions: DetectedProgression[], barLength: number, boundaries: number[]): DominantChain[] {
	const result: DominantChain[] = [];
	const turns = new Map<number, DetectedProgression>();
	for (const p of progressions) {
		if (!p.wrapsAround && (p.type === 'iii-VI-ii-V-I' || p.type === 'iii-VI-ii-V-I-long')) {
			turns.set(p.segmentIndices[0], p);
		}
	}
	const offset = (position: number): Fraction => flat.harmony[order[position]].startOffset;
	const connected = (right: number): boolean =>
		compareFractions(addFractions(offset(right - 1), flat.harmony[order[right - 1]].duration), offset(right)) === 0;

	for (let i = 1; i + 1 < order.length; i++) {
		const applied = evidence[order[i - 1]], fifth = evidence[order[i]];
		if (!applied?.dominantSeventh || !fifth?.dominantSeventh ||
			pitchClassInterval(fifth.root, applied.root) !== 7 || !connected(i)) continue;

		const key = transposePitchClass(fifth.root, 5);
		const scale = new Set(DEGREES.map((step: number): PitchClass => transposePitchClass(key, step)));
		// Count all consecutive pieces of each dominant before testing brevity and spelling.
		let start = i - 1, end = i + 1;
		const continues = (position: number, root: PitchClass): boolean => {
			const chord = evidence[order[position]];
			return chord?.root === root && chord.dominantSeventh;
		};
		while (start > 0 && continues(start - 1, applied.root) && connected(start)) start--;
		while (end < order.length && continues(end, fifth.root) && connected(end)) end++;
		if (end === order.length || !connected(end) ||
			fractionToFloat(subtractFractions(offset(i), offset(start))) > barLength) continue;
		const pair = order.slice(start, end);
		if (!pair.every((index: number): boolean => supportedDominant(evidence[index], scale))) continue;

		const turn = turns.get(order[end]);
		if (turn && (turn.localKey !== key || turn.segmentIndices.some((index: number): boolean => !evidence[index]))) continue;
		// A practice template can accept I7. Only a written major tonic confirms this reading.
		const tonicPosition = turn ? order.indexOf(turn.slots.at(-1)!.segmentIndices[0], end) : end;
		const tonicIndex = order[tonicPosition];
		const isTonic = (position: number): boolean => {
			const chord = evidence[order[position]];
			return !!chord?.majorTonic && chord.root === key && chord.pitchClasses.every((p: PitchClass): boolean => scale.has(p));
		};
		if (!isTonic(tonicPosition)) continue;
		const entrance = fractionToFloat(offset(start));
		const arrival = fractionToFloat(offset(tonicPosition));
		if (boundaries.some((b: number): boolean => b > entrance && b < arrival)) continue;
		let after = tonicPosition + 1;
		while (after < order.length && isTonic(after) && connected(after) &&
			!boundaries.includes(fractionToFloat(offset(after)))) after++;

		result.push({ key, segmentIndices: order.slice(start, after),
			dominant: { segmentIndices: order.slice(start, i), resolutionIndex: order[i], targetKey: fifth.root, targetDegree: 'V' },
			tonicIndex, viaTurnaround: !!turn });
	}
	return result;
}

export interface MajorKeyTransition {
	from: PitchClass;
	to: PitchClass;
	/** Present when the transition also splits a reserved minor-arrival cornerstone. */
	arrival?: Cornerstone;
	/** From the dominant up to the start of the incoming compatible region. */
	leadInIndices: number[];
	dominant: SecondaryDominant;
}

/** A fully spelled augmented dominant resolving to a minor degree of a major key. */
export function augmentedDominantTarget(chord: ChordEvidence, target: ChordEvidence, key: PitchClass) {
	const degree = TARGETS[pitchClassInterval(key, target.root)];
	if ((degree !== 'ii' && degree !== 'iii' && degree !== 'vi') || pitchClassInterval(target.root, chord.root) !== 7 ||
		![3, 7].every(step => target.pitchClasses.includes(transposePitchClass(target.root, step)))) return;
	if (chord.pitchClasses.length === 4 &&
		[0, 4, 8, 10].every(step => chord.pitchClasses.includes(transposePitchClass(chord.root, step)))) return degree;
}

/** A brief V/ii, V/iii or V/vi can introduce a new key after a different cadenced tonic. */
export function augmentedKeyTransitions(flat: FlattenedTune, order: number[], evidence: (ChordEvidence | null)[],
	regions: MajorRegion[], boundaries: number[], barLength: number): MajorKeyTransition[] {
	const transitions: MajorKeyTransition[] = [];
	const position = new Map(order.map((index, n) => [index, n]));
	const offset = (i: number) => fractionToFloat(flat.harmony[i].startOffset);
	const contiguous = (left: number, right: number) => compareFractions(
		addFractions(flat.harmony[left].startOffset, flat.harmony[left].duration), flat.harmony[right].startOffset) === 0;
	const cadenced = regions.filter(r => r.evidence.cadences.length);
	for (const incoming of cadenced) {
		const resolutionIndex = incoming.segmentIndices[0];
		const target = evidence[resolutionIndex]!;
		const end = position.get(resolutionIndex)!;
		if (end < 2 || offset(incoming.evidence.cadences[0][1]) - offset(resolutionIndex) > 4 * barLength) continue;
		let start = end - 1;
		const dominant = evidence[order[start]];
		if (!dominant || !contiguous(order[start], resolutionIndex)) continue;
		const targetDegree = augmentedDominantTarget(dominant, target, incoming.key);
		if (!targetDegree) continue;
		const departure = incoming.segmentIndices.find(i => evidence[i]!.root !== target.root);
		if (departure === undefined || offset(departure) - offset(resolutionIndex) > barLength) continue;
		// Count all contiguous pieces of the same sounding dominant before testing its duration.
		while (start > 0) {
			const previous = evidence[order[start - 1]];
			if (previous?.root !== dominant.root || previous.pitchClasses.join() !== dominant.pitchClasses.join() ||
				!contiguous(order[start - 1], order[start])) break;
			start--;
		}
		if (start === 0 || !contiguous(order[start - 1], order[start])) continue;
		const entrance = offset(order[start]);
		const before = order[start - 1];
		if (offset(resolutionIndex) - entrance > barLength ||
			boundaries.some(b => b > offset(before) && b <= offset(resolutionIndex))) continue;
		const outgoing = cadenced.find(r => r.key !== incoming.key && r.segmentIndices.at(-1) === before &&
			r.evidence.tonicSegmentIndices.includes(before) && entrance - offset(r.evidence.cadences.at(-1)![1]) <= 4 * barLength);
		if (!outgoing) continue;
		const leadInIndices = order.slice(start, end);
		transitions.push({ from: outgoing.key, to: incoming.key, leadInIndices, dominant: {
			segmentIndices: leadInIndices, resolutionIndex, targetKey: target.root, targetDegree
		} });
	}
	return transitions;
}

/**
 * Split a minor arrival between two independently cadenced major keys. The
 * outgoing collection supplies the approach and the incoming one its target.
 * Both refer to concrete occurrences on the same performed timeline.
 */
export function majorKeyTransitions(
	flat: FlattenedTune, evidence: (ChordEvidence | null)[], regions: MajorRegion[],
	arrivals: Cornerstone[], continuations: ContextualMajorRegion[], barLength: number
): MajorKeyTransition[] {
	const transitions: MajorKeyTransition[] = [];
	const offset = (i: number) => fractionToFloat(flat.harmony[i].startOffset);
	for (const arrival of arrivals) {
		if (arrival.kind !== 'minor-arrival' || arrival.wrapsAround) continue;
		const target = arrival.localKey;
		const indices = arrival.segmentIndices;
		const approachRoot = transposePitchClass(target, 2);
		const dominantRoot = transposePitchClass(target, 7);
		const approach = indices.filter(i => evidence[i]?.root === approachRoot);
		const dominant = indices.filter(i => evidence[i]?.root === dominantRoot);
		const resolution = indices.filter(i => evidence[i]?.root === target);
		if (!approach.length || !dominant.length || !resolution.length ||
			approach.length + dominant.length + resolution.length !== indices.length) continue;
		// Confirm the sounded minor thirds and perfect fifths even on imports
		// whose playback quality approximates a different written chord.
		if (![...approach, ...resolution].every(i => [3, 7].every(interval =>
			evidence[i]!.pitchClasses.includes(transposePitchClass(evidence[i]!.root, interval))))) continue;
		const entrance = offset(dominant[0]);
		const lastTarget = resolution[resolution.length - 1];
		const targetDuration = offset(lastTarget) + fractionToFloat(flat.harmony[lastTarget].duration) - offset(resolution[0]);
		if (offset(resolution[0]) - entrance > barLength || targetDuration > barLength) continue;
		if (continuations.some(r => r.secondaryDominants.some(d => d.resolutionIndex === resolution[0]))) continue;
		const outgoing = regions.filter(r => r.segmentIndices.at(-1) === approach.at(-1) &&
			approach.every(i => r.segmentIndices.includes(i)) &&
			r.evidence.cadences.some(([, tonic]) => entrance - offset(tonic) <= 4 * barLength));
		// A section boundary may divide one contiguous target chord. The
		// cadenced region can begin on any part of that same resolution.
		const incoming = regions.filter(r => resolution.includes(r.segmentIndices[0]) &&
			r.segmentIndices.includes(lastTarget) &&
			r.evidence.cadences.some(([, tonic]) => offset(tonic) - offset(resolution[0]) <= 4 * barLength));
		if (outgoing.length !== 1 || incoming.length !== 1 || outgoing[0].key === incoming[0].key) continue;
		const to = incoming[0].key;
		const degree = TARGETS[pitchClassInterval(to, target)];
		if (degree !== 'ii' && degree !== 'iii' && degree !== 'vi') continue;
		const scale = new Set(DEGREES.map(interval => transposePitchClass(to, interval)));
		if (!dominant.every(i => supportedDominant(evidence[i], scale))) continue;
		const earlyTarget = resolution.slice(0, resolution.indexOf(incoming[0].segmentIndices[0]));
		if (!earlyTarget.every(i => evidence[i]!.pitchClasses.every(pitch => scale.has(pitch)))) continue;
		transitions.push({ from: outgoing[0].key, to, arrival, leadInIndices: [...dominant, ...earlyTarget], dominant: {
			segmentIndices: dominant, resolutionIndex: resolution[0], targetKey: target, targetDegree: degree
		} });
	}
	return transitions;
}

/**
 * Continue an established major center through successive brief applied dominants when
 * each diatonic resolution promptly rejoins the preceding harmonic vocabulary.
 * Conservative contextual interpretation only: strict collections and exercise
 * reservations are supplied unchanged by harmonic-analysis.
 */
export function contextualMajorRegions(
	flat: FlattenedTune, order: number[], evidence: (ChordEvidence | null)[],
	regions: MajorRegion[], barLength: number, sectionBoundaries: number[]
): ContextualMajorRegion[] {
	const harmony = flat.harmony;
	const endOf = (index: number) => addFractions(harmony[index].startOffset, harmony[index].duration);
	/** A section, gap or repeat-context boundary cannot be explained away. */
	const adjacent = (left: number, right: number): boolean =>
		compareFractions(endOf(left), harmony[right].startOffset) === 0 &&
		!sectionBoundaries.some(boundary => boundary > fractionToFloat(harmony[left].startOffset) &&
			boundary <= fractionToFloat(harmony[right].startOffset));
	const position = new Map(order.map((index, i) => [index, i]));
	const result: ContextualMajorRegion[] = [];
	const coveredThrough = new Map<PitchClass, number>();
	for (const region of regions) {
		if (!region.evidence.cadences.length || fractionToFloat(region.duration) < 2 * barLength) continue;
		if (position.get(region.segmentIndices[0])! <= (coveredThrough.get(region.key) ?? -1)) continue;
		const scale = new Set(DEGREES.map(degree => transposePitchClass(region.key, degree)));
		const fits = (index: number): boolean => !!evidence[index]?.pitchClasses.every(pitch => scale.has(pitch));
		const segmentIndices = [...region.segmentIndices];
		const secondaryDominants: SecondaryDominant[] = [];
		let preceding = region.segmentIndices;
		let cursor = position.get(preceding.at(-1)!)! + 1;
		while (cursor < order.length) {
			const dominantIndex = order[cursor];
			const dominant = evidence[dominantIndex];
			if (!dominant || fits(dominantIndex) || !adjacent(preceding.at(-1)!, dominantIndex)) break;
			if (!supportedDominant(dominant, scale)) break;
			const dominantIndices = [dominantIndex];
			// Repeated notation segments of the same sounding chord count as one event.
			while (++cursor < order.length) {
				const index = order[cursor];
				const next = evidence[index];
				if (!next || next.root !== dominant.root || next.pitchClasses.join() !== dominant.pitchClasses.join() ||
					!adjacent(dominantIndices.at(-1)!, index)) break;
				dominantIndices.push(index);
			}
			if (fractionToFloat(subtractFractions(endOf(dominantIndices.at(-1)!), harmony[dominantIndex].startOffset)) > barLength) break;
			const resolutionIndex = order[cursor];
			const resolution = evidence[resolutionIndex];
			if (!resolution || !fits(resolutionIndex) || !adjacent(dominantIndices.at(-1)!, resolutionIndex) ||
				pitchClassInterval(resolution.root, dominant.root) !== 7) break;
			const degree = pitchClassInterval(region.key, resolution.root);
			const targetDegree = TARGETS[degree];
			const third = [2, 4, 9].includes(degree) ? 3 : 4;
			if (!targetDegree || ![0, third, 7].every(interval => resolution.pitchClasses.includes(transposePitchClass(resolution.root, interval)))) break;
			const tail = [resolutionIndex];
			while (++cursor < order.length && fits(order[cursor]) && adjacent(tail.at(-1)!, order[cursor])) tail.push(order[cursor]);
			// Each excursion must return to the vocabulary heard immediately before it.
			const previousRoots = new Set(preceding.map(index => evidence[index]!.root));
			const sharedRoots = new Set<PitchClass>();
			let heardHome = false;
			for (const index of tail) {
				if (fractionToFloat(subtractFractions(harmony[index].startOffset, harmony[resolutionIndex].startOffset)) > 2 * barLength) break;
				const root = evidence[index]!.root;
				if (root === region.key || root === transposePitchClass(region.key, 7)) heardHome = true;
				if (root !== resolution.root && previousRoots.has(root)) sharedRoots.add(root);
			}
			if (!heardHome || sharedRoots.size < 2 ||
				fractionToFloat(subtractFractions(endOf(tail.at(-1)!), harmony[resolutionIndex].startOffset)) < barLength) break;
			segmentIndices.push(...dominantIndices, ...tail);
			secondaryDominants.push({ segmentIndices: dominantIndices, resolutionIndex, targetKey: resolution.root, targetDegree });
			preceding = tail;
		}
		if (secondaryDominants.length) {
			const last = segmentIndices.at(-1)!;
			result.push({ ...region, segmentIndices, duration: subtractFractions(endOf(last), region.startOffset), secondaryDominants });
			coveredThrough.set(region.key, position.get(last)!);
		}
	}
	return result;
}
