import { MANKUNKU_BLUES } from '$lib/data/tunes/mankunku-blues';
import { addFractions } from '$lib/music/intervals';
import type { Note } from '$lib/types/music';
import type { Tune } from '$lib/types/tune';

export const DRUM_SPACE_RECIPE = { tempo: 120, swing: 0.62, seed: 83 } as const;

// One solo chorus over the published F blues, using its turnaround ending.
const body = MANKUNKU_BLUES.sections.find(section => section.repeatStart)!;
const ending = MANKUNKU_BLUES.sections.find(section => section.ending === 1)!;
const notes: Note[] = [
	{ pitch: 65, offset: [1, 8], duration: [1, 4] },
	{ pitch: 69, offset: [1, 2], duration: [1, 4] },
	...[65, 68, 70, 72, 74, 72, 70, 68, 65, 67, 69, 72, 75, 72, 69, 67]
		.map((pitch, i): Note => ({ pitch, offset: [8 + i, 8], duration: [1, 8] })),
	{ pitch: 65, offset: [3, 1], duration: [1, 2] },
	{ pitch: 68, offset: [4, 1], duration: [1, 2] },
	{ pitch: 65, offset: [5, 1], duration: [3, 4] },
	...body.notes.filter(note => note.offset[0] / note.offset[1] >= 6),
	{ pitch: 65, offset: [10, 1], duration: [3, 4] },
	{ pitch: 67, offset: [11, 1], duration: [1, 4] },
	{ pitch: 64, offset: [23, 2], duration: [1, 4] }
];

export const BLUES_DRUM_SPACE: Tune = {
	id: 'scenario-blues-drum-space', title: 'Mankunku Blues · Drum response', key: 'F',
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['blues'],
	sections: [{ label: 'Solo', bars: 12, notes, harmony: [...body.harmony, ...ending.harmony.map(segment => ({
		...segment, startOffset: addFractions([10, 1], segment.startOffset)
	}))] }]
};
