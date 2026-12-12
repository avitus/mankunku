import { MANKUNKU_BLUES } from '$lib/data/tunes/mankunku-blues';
import { addFractions, reduceFraction } from '$lib/music/intervals';
import type { Note } from '$lib/types/music';
import type { Tune, TuneSection } from '$lib/types/tune';

export const SOLO_ARC_RECIPE = { tempo: 132, swing: 0.62, seed: 83, chorusBars: 12, choruses: 3 } as const;

/** One bar of the written solo: its loudness, then [start eighth, length in eighths, concert MIDI]. */
type Bar = readonly [velocity: number, ...notes: (readonly [start: number, eighths: number, midi: number])[]];

/**
 * Three choruses of F blues written to go against the shape a band reads from
 * the form. In a whole performance the form builds through the middle solo
 * chorus and winds down in the last one. This solo opens with a firm statement
 * in the middle of the horn, drops to a whisper for the middle chorus and
 * climbs to the top of the horn in the last. No bar has more than four
 * attacks, which keeps the dense-line rule out of the comparison even when the
 * listener counts one too many.
 */
const SOLO: readonly (readonly Bar[])[] = [
	[
		[90, [0, 2, 65], [3, 1, 68], [4, 2, 70], [6, 2, 68]],
		[90, [0, 3, 65], [4, 1, 63], [5, 3, 65]],
		[92, [1, 1, 65], [2, 2, 68], [4, 2, 70], [7, 1, 72]],
		[92, [0, 4, 72], [5, 1, 70], [6, 2, 68]],
		[94, [0, 2, 70], [2, 1, 68], [3, 3, 65], [7, 1, 63]],
		[92, [0, 2, 65], [3, 1, 68], [4, 4, 70]],
		[94, [1, 1, 72], [2, 2, 70], [4, 2, 68], [6, 2, 65]],
		[92, [0, 3, 69], [4, 1, 67], [5, 3, 65]],
		[94, [0, 2, 67], [2, 2, 70], [5, 1, 69], [6, 2, 67]],
		[92, [0, 2, 64], [2, 2, 67], [4, 4, 70]],
		[94, [0, 3, 69], [3, 1, 65], [4, 2, 68], [6, 2, 65]],
		[90, [0, 4, 67], [5, 3, 60]]
	],
	[
		[50, [3, 2, 60], [5, 3, 57]],
		[50, [1, 1, 56], [2, 4, 58]],
		[48, [6, 2, 53]],
		[50, [0, 3, 55], [4, 4, 58]],
		[52, [2, 1, 58], [3, 1, 60], [4, 4, 62]],
		[50, [2, 2, 59], [5, 3, 56]],
		[48, [0, 4, 57]],
		[48, [4, 2, 54], [6, 2, 57]],
		[52, [0, 2, 58], [3, 1, 57], [4, 4, 55]],
		[50, [2, 2, 58], [5, 3, 52]],
		[48, [0, 6, 53]],
		[54, [6, 1, 60], [7, 1, 63]]
	],
	[
		[92, [0, 3, 65], [3, 1, 63], [4, 2, 60], [7, 1, 63]],
		[96, [0, 2, 65], [2, 1, 62], [3, 3, 58], [7, 1, 60]],
		[100, [0, 1, 63], [1, 3, 65], [5, 1, 68], [6, 2, 65]],
		[104, [0, 2, 67], [2, 2, 63], [4, 1, 65], [5, 3, 69]],
		[108, [1, 1, 68], [2, 3, 70], [5, 1, 65], [6, 2, 70]],
		[112, [0, 1, 68], [1, 1, 71], [2, 2, 74], [5, 3, 71]],
		[114, [0, 4, 72], [5, 1, 69], [6, 2, 72]],
		[116, [1, 1, 69], [2, 1, 72], [3, 1, 75], [4, 4, 74]],
		[118, [0, 2, 74], [2, 2, 72], [4, 2, 74], [6, 2, 70]],
		[118, [0, 1, 72], [1, 3, 75], [5, 1, 72], [6, 2, 70]],
		[120, [0, 3, 72], [3, 1, 69], [4, 4, 75]],
		[120, [0, 2, 74], [2, 2, 70], [4, 1, 72], [5, 3, 75]]
	]
];

const body = MANKUNKU_BLUES.sections.find(section => section.repeatStart)!;
const ending = MANKUNKU_BLUES.sections.find(section => section.ending === 1)!;
const harmony = [...body.harmony, ...ending.harmony.map(segment => ({
	...segment, startOffset: addFractions([10, 1], segment.startOffset)
}))];

/** The written solo, one list of notes for each chorus, in concert F. */
export const SOLO_ARC_CHORUSES: readonly (readonly Note[])[] = SOLO.map(chorus =>
	chorus.flatMap(([velocity, ...notes], bar) => notes.map(([start, eighths, pitch]): Note => ({
		pitch, velocity, offset: reduceFraction(bar * 8 + start, 8), duration: reduceFraction(eighths, 8)
	}))));

const sections: TuneSection[] = SOLO_ARC_CHORUSES.map((notes, index) => ({
	label: 'Solo ' + (index + 1), bars: SOLO_ARC_RECIPE.chorusBars, harmony, notes: [...notes]
}));

/** The whole solo is one 36-bar pass, so the form puts no head on either side of it. */
export const BLUES_SOLO_ARC: Tune = {
	id: 'scenario-blues-solo-arc', title: 'Mankunku Blues · Following the soloist', key: 'F',
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['blues'], sections
};

export const SOLO_ARC_BARS = SOLO_ARC_RECIPE.chorusBars * SOLO_ARC_RECIPE.choruses;

/**
 * The same solo inside a whole performance: the head, the three solo choruses
 * and the head again. The chart is one 12-bar chorus with the written head.
 * The sax plays only the solo choruses.
 */
export const BLUES_LISTENING_BAND: Tune = {
	id: 'scenario-blues-listening-band', title: 'Mankunku Blues · The band follows the sax', key: 'F',
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['blues'],
	sections: [{ label: 'Blues', bars: SOLO_ARC_RECIPE.chorusBars, harmony,
		notes: [...body.notes, ...ending.notes.map(note => ({ ...note, offset: addFractions([10, 1], note.offset) }))] }]
};
