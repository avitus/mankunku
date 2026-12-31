import { concertToWritten, writtenToConcert } from '$lib/music/transposition';
import { frequencyToMidi, midiToNoteName } from '$lib/music/intervals';
import { INSTRUMENTS } from '$lib/types/instruments';
import { comparisonWarning, type SpectrumHorn, type SpectrumTake } from './spectrum';

// Both B♭ saxes have the same written range. Stay above the bell keys and below the palm keys.
export const GUIDE = [62, 69, 74, 79, 84] as const;
export const FREE = 0;
export const SLOTS = ['A', 'B', 'C'] as const;
export const READY_MS = 5000;

export type NoteTakes = (SpectrumTake | null)[];
export type Comparison = { names: string[]; notes: Record<number, NoteTakes> };

/** Give each written note three independent slots, including the free comparison. */
export function emptyComparison(): Comparison {
	return {
		names: SLOTS.map(() => ''),
		notes: Object.fromEntries([...GUIDE, FREE].map(midi => [midi, SLOTS.map(() => null)]))
	};
}

/** Convert a measured concert frequency to this horn's written label. */
export function writtenNote(hz: number, horn: SpectrumHorn): string {
	return midiToNoteName(concertToWritten(Math.round(frequencyToMidi(hz)), INSTRUMENTS[horn])).replace('b', '♭').replace('#', '♯');
}

/** A target is checked at concert pitch, including the octave. */
export function concertTarget(midi: number, horn: SpectrumHorn): number | undefined {
	return midi === FREE ? undefined : writtenToConcert(midi, INSTRUMENTS[horn]);
}

/** Start with the selected note, wrap once and never overwrite a different completed take. */
export function capturePlan(notes: Comparison['notes'], slot: number, midi: number): number[] {
	if (midi === FREE || notes[midi][slot]) return [midi];
	const start = GUIDE.findIndex(note => note === midi);
	return [...GUIDE.slice(start), ...GUIDE.slice(0, start)].filter(note => !notes[note][slot]);
}

/** Rank complete sets only. Check levels across mouthpieces at each pitch. */
export function guideSummary(notes: Comparison['notes']): {
	counts: number[];
	averages: { i: number; warmth: number }[];
	warning: string;
} {
	const counts = SLOTS.map((_, i) => GUIDE.filter(note => notes[note][i]).length);
	const complete = counts.flatMap((count, i) => count === GUIDE.length ? [i] : []);
	const averages = complete.map(i => ({
		i, warmth: Math.round(GUIDE.reduce((sum, note) => sum + notes[note][i]!.warmth, 0) / GUIDE.length)
	}));
	for (const note of GUIDE) {
		const warning = comparisonWarning(complete.map(i => notes[note][i]!));
		if (warning) return { counts, averages: [], warning: midiToNoteName(note) + ' · ' + warning };
	}
	const inputs = new Set(complete.flatMap(i => GUIDE.map(note => notes[note][i]!.inputKey)).filter(Boolean));
	if (inputs.size > 1) return { counts, averages: [], warning: 'Use one mic input and channel for the five notes.' };
	return { counts, averages: averages.sort((a, b) => b.warmth - a.warmth), warning: '' };
}
