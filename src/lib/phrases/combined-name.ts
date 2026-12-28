import type { RhythmPattern, ScalePattern } from '$lib/types/combinatorial';
import { PITCH_CLASSES, type PitchClass } from '$lib/types/music';
import { CHORD_DEFINITIONS } from '$lib/music/chords';
import { realizeScale } from '$lib/music/keys';
import { getScale } from '$lib/music/scales';
import { scaleDegreeOf } from '$lib/music/scale-degree';

const SEVENTHS = [
	['maj7', 'Maj7'], ['7', 'Dominant 7'], ['min7', 'Min7'],
	['minMaj7', 'Minor-Major 7'], ['min7b5', 'Half-Diminished 7'], ['dim7', 'Diminished 7']
] as const;

/** Require the actual ordered intervals, including register. A folded or
 * doubled note can have the right pitch class without being an arpeggio. */
function seventhName(notes: number[], root: number): string | undefined {
	if (notes.length !== 4) return;
	const descending = notes[0] > notes[3];
	const ascending = descending ? [...notes].reverse() : notes;
	if (ascending[0] % 12 !== root) return;
	for (const [quality, name] of SEVENTHS) {
		if (CHORD_DEFINITIONS[quality].intervals.every((n, i) => ascending[i] - ascending[0] === n)) {
			return name + ' Arpeggio' + (descending ? ' Down' : '');
		}
	}
}

export interface Combination {
	shape: ScalePattern;
	rhythm: RhythmPattern;
	/** Complete pattern in concert C, including every displaced pass. */
	reference: number[];
}

/** A generic contour can survive a mode change, e.g. a run with a raised fourth. */
function keepsContour(id: string, notes: number[], root: number, pcs: number[]): boolean {
	/** Check neighbouring scale degrees as well as pitch direction. */
	const run = (line: number[], direction: number): boolean => line.every((p, i) => i === 0 || (
		Math.sign(p - line[i - 1]) === direction &&
		pcs.indexOf(p % 12) - pcs.indexOf(line[i - 1] % 12) === direction
	));
	switch (id) {
		case 'sp-scale-run-up': return run(notes, 1);
		case 'sp-scale-run-down': return run(notes, -1);
		case 'sp-min-run-up': return notes[2] - notes[0] === 3 && run(notes, 1);
		case 'sp-encl-above': return notes[0] > notes[2] && notes[1] < notes[2];
		case 'sp-arp-scale-down':
			return [3, 4].includes(notes[1] - notes[0]) && notes[2] - notes[0] === 7 &&
				notes[1] === notes[4] && run(notes.slice(2), -1);
		case 'sp-min-arp-resolve':
		case 'sp-arp-resolve':
			return (id === 'sp-arp-resolve' || notes[1] - notes[0] === 3) &&
				!!seventhName(notes.slice(0, 4), root) && notes[4] === notes[2];
		default:
			return false;
	}
}

/** Name the ordered prompt after realization, snapping and range fitting.
 * The backing chord and the source scale describe the accompaniment. */
export function combinationName(
	{ shape, rhythm, reference }: Combination, pitches: number[], key: PitchClass, scaleId: string
): string {
	const size = shape.degrees.length;
	const passes = pitches.length / size;
	const root = PITCH_CLASSES.indexOf(key);
	const shift = pitches[0] - reference[0];
	/** Compare intervals after one transposition of the entire pattern. */
	const matches = (notes: number[]): boolean =>
		(shift - root) % 12 === 0 && notes.every((p, i) => p - reference[i] === shift);
	const first = pitches.slice(0, size);
	const repeated = pitches.every((p, i) => p === first[i % size]);

	// A sequence of sevenths can change chord quality even in the native
	// scale. Name the opening arpeggio and show the actual following cell.
	if (!repeated && matches(pitches) && !seventhName(first, root)) {
		return `${shape.name} Sequence x${passes} / ${rhythm.name}`;
	}

	const scale = getScale(scaleId);
	const pcs = scale ? realizeScale(key, scale.intervals) : [];
	/** Prefer the adapted scale’s own names for its degrees. */
	const degree = (pitch: number): string =>
		scale?.degrees[pcs.indexOf(pitch % 12)] ?? scaleDegreeOf(PITCH_CLASSES[pitch % 12], key).label;
	/** Use a chord name when the cell spells a seventh chord. */
	const describe = (cell: number[]): string => seventhName(cell, root) ?? cell.map(degree).join('-');

	let melody = matches(first) || keepsContour(shape.id, first, root, pcs) ? shape.name : describe(first);
	if (passes > 1 && repeated) {
		melody += ` x${passes}`;
	} else {
		for (let start = size; start < pitches.length; start += size) {
			melody += ' → ' + describe(pitches.slice(start, start + size));
		}
	}
	return melody + ' / ' + rhythm.name;
}
