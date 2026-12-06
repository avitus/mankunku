import { MANKUNKU_BLUES } from '$lib/data/tunes/mankunku-blues';
import type { Tune } from '$lib/types/tune';
import type { Note } from '$lib/types/music';

export type CallVersion = 'opening' | 'ending' | 'rhythm';
export const EXCHANGE_TEMPO = 104;
export const EXCHANGE_SWING = 0.62;

/** Authored input to the practice sampler. The listener never receives this score. */
export function bluesCallNotes(version: CallVersion) {
	const pitches = [72, 70, 68, version === 'ending' ? 65 : 74];
	const eighths = [0, 1, version === 'rhythm' ? 3 : 2, 4];
	return [1, 3].flatMap(bar => pitches.map((pitch, i): Note => ({
		pitch, offset: [bar * 8 + eighths[i], 8],
		duration: i === 1 || i === 2 ? [3, 32] : [1, 8]
	})));
}

const body = MANKUNKU_BLUES.sections.find(section => section.repeatStart)!;
export const FOUR_NOTE_EXCHANGE: Tune = {
	...MANKUNKU_BLUES, id: 'blues-four-note-exchange', title: 'Mankunku Blues · Four-note exchange',
	sections: [{ label: 'Solo', bars: 7, notes: bluesCallNotes('opening'),
		harmony: body.harmony.filter(s => s.startOffset[0] / s.startOffset[1] < 7) }]
};
