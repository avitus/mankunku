import type { Tune } from '../../../src/lib/types/tune';

/**
 * The tune with a first and second ending that tune-jam-endings.spec.ts and
 * tune-jam-endings-lick-practice.spec.ts both seed.
 *
 * Those tests were one file, tune-jam-endings.spec.ts, until 2026-12-13. CI
 * hands whole spec files to nodes and that one kept a node busy about three
 * minutes, so it was split in two. A new endings test goes in a new spec
 * file rather than growing either of those.
 */
export const endings: Tune = {
	id: 'jam-endings', title: 'Jam Endings', key: 'C', timeSignature: [4, 4], tags: [], source: 'user',
	sections: [
		{ label: 'Body', bars: 2, repeatStart: true,
			notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }],
			harmony: [{ chord: { root: 'C', quality: 'maj7' }, startOffset: [0, 1], duration: [2, 1], scaleId: 'major.ionian' }] },
		{ label: 'Turnaround', bars: 1, ending: 1, repeatEnd: true,
			notes: [{ pitch: 67, offset: [0, 1], duration: [1, 1] }],
			harmony: [{ chord: { root: 'G', quality: '7' }, startOffset: [0, 1], duration: [1, 1], scaleId: 'major.mixolydian' }] },
		{ label: 'Finish', bars: 2, ending: 2,
			notes: [{ pitch: 65, offset: [0, 1], duration: [2, 1] }],
			harmony: [{ chord: { root: 'F', quality: 'maj7' }, startOffset: [0, 1], duration: [2, 1], scaleId: 'major.ionian' }] }
	]
};
