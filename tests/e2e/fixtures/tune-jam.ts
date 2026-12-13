/**
 * Tunes seeded by tune-jam.spec.ts and tune-jam-lick-practice.spec.ts.
 *
 * Those tests were one file, tune-jam.spec.ts, until 2026-12-13. CI hands
 * whole spec files to nodes and that one kept a node busy about three
 * minutes, so it was split in two. A new jam test goes in a new spec file
 * rather than growing either of those.
 */
export const jamTune = {
	id: 'e2e-jam', title: 'Jam Form', key: 'C', timeSignature: [4, 4], tags: [], source: 'user',
	sections: [{ label: 'A', bars: 2,
		notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }, { pitch: 64, offset: [1, 1], duration: [1, 1] }],
		harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [0, 1], duration: [2, 1] }]
	}]
};

/** Chords only; bar 1 changes on beat 3 and again on the and of 4. */
const chord = (root: string, quality: string, startOffset: number[], duration: number[]) =>
	({ chord: { root, quality }, scaleId: 'major.mixolydian', startOffset, duration });
export const anticipationTune = { id: 'e2e-anticipation', title: 'Anticipated Chord', key: 'F', timeSignature: [4, 4],
	tags: [], source: 'user', sections: [{ label: 'A', bars: 2, notes: [], harmony: [
		chord('Bb', 'min7', [0, 1], [1, 2]), chord('Eb', '7', [1, 2], [3, 8]), chord('F', 'maj6', [7, 8], [9, 8])
	] }] };
