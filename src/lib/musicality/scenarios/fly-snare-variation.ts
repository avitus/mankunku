import type { Note } from '$lib/types/music';
import type { Tune } from '$lib/types/tune';
import { FLY_ME_TO_THE_MOON } from './fly-me-to-the-moon';

// Four two-bar calls. Each line resolves on the downbeat of its second bar
// and releases on beat two, leaving space for a short kit answer.
const lines = [
	[64, 67, 69, 72, 71, 69, 67, 64, 65],
	[67, 71, 74, 77, 76, 74, 71, 67, 64],
	[69, 72, 76, 74, 72, 69, 67, 65, 62],
	[68, 71, 74, 77, 76, 74, 71, 68, 69]
];
const notes = lines.flatMap((line, pair) => line.map((pitch, i): Note => ({
	pitch, offset: [pair * 16 + i, 8], duration: i === 8 ? [1, 4] : [1, 8]
})));

export const FLY_SNARE_VARIATION: Tune = {
	id: 'scenario-fly-snare-variation', title: 'Fly Me to the Moon · Varied snare replies',
	key: FLY_ME_TO_THE_MOON.key, timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['swing'],
	sections: [{ label: 'Solo', bars: 8, notes,
		harmony: FLY_ME_TO_THE_MOON.sections[0].harmony.filter(h => h.startOffset[0] / h.startOffset[1] < 8) }]
};
