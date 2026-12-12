import { RHYTHM_CHANGES } from '$lib/data/tunes/rhythm-changes';
import type { Tune } from '$lib/types/tune';
import type { Note } from '$lib/types/music';

const opening = RHYTHM_CHANGES.sections[0];
const run: Note[] = [67, 70, 72, 75, 74, 72, 69, 65, 64, 62].map((pitch, i) =>
	({ pitch, offset: [8 + i, 8], duration: [1, 8] }));

/** The run releases on beat two of bar 3. The tenor rests through bar 4. */
export const RHYTHM_REPLY: Tune = {
	id: 'scenario-rhythm-reply', title: 'Rhythm Changes · Snare reply', key: RHYTHM_CHANGES.key,
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['rhythm-changes'],
	sections: [{ label: 'Solo', bars: opening.bars, harmony: opening.harmony, notes: [
		...opening.notes.filter(n => n.offset[0] / n.offset[1] < 1), ...run,
		...opening.notes.filter(n => n.offset[0] / n.offset[1] >= 4)
	] }]
};
