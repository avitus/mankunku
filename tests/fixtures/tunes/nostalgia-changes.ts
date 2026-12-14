import type { HarmonicSegment, PitchClass } from '../../../src/lib/types/music';
import type { Tune } from '../../../src/lib/types/tune';
import { seg, section, sheet } from '../../helpers/tune-fixtures';

/**
 * The changes of a twelve-bar blues whose tonic is a two-chord vamp, as the
 * production chart of "Nostalgia in Times Square" stores them (concert F,
 * read 2026-12-12). Changes only: no melody is kept here.
 *
 *   | F7 Eb7 | F7 Eb7 | F7 Eb7 | F7 Eb7 |
 *   | Ab-7 Db7 | Ab-7 Db7 | F7 Eb7 | F7 Eb7 |
 *   | D-7 G7 | C-7 F7 | Bb-7 Eb7 | N.C. |
 *
 * No tonic chord lasts a whole bar, so the single-chord `blues` shape finds
 * nothing in bars 1-4 and 7-8.
 */
const HALF_BAR_PAIRS: readonly (readonly [PitchClass, HarmonicSegment['chord']['quality'], PitchClass])[] = [
	['F', '7', 'Eb'],
	['F', '7', 'Eb'],
	['F', '7', 'Eb'],
	['F', '7', 'Eb'],
	['Ab', 'min7', 'Db'],
	['Ab', 'min7', 'Db'],
	['F', '7', 'Eb'],
	['F', '7', 'Eb'],
	['D', 'min7', 'G'],
	['C', 'min7', 'F'],
	['Bb', 'min7', 'Eb']
];

export const NOSTALGIA_CHANGES: Tune = sheet({
	id: 'nostalgia-changes',
	title: 'Vamp Blues Changes',
	key: 'F',
	sections: [
		section({
			label: '',
			bars: 12,
			harmony: HALF_BAR_PAIRS.flatMap(([first, quality, second], bar) => [
				seg(first, quality, [bar * 2, 2], [1, 2]),
				seg(second, '7', [bar * 2 + 1, 2], [1, 2])
			])
		})
	]
});
