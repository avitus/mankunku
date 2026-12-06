import { MANKUNKU_BLUES } from '$lib/data/tunes/mankunku-blues';
import { buildPerformanceForm } from '$lib/audio/performance-form';
import { tuneToPhrase } from '$lib/tunes/to-phrase';
import type { Note } from '$lib/types/music';

export type CallVersion = 'opening' | 'ending' | 'rhythm';
export const EXCHANGE_TEMPO = 104;
export const EXCHANGE_SWING = 0.62;

/** Authored input to the practice sampler. The listener never receives this score. */
export function bluesCall(version: CallVersion, entries: readonly number[] = [1, 3]) {
	const body = MANKUNKU_BLUES.sections.find(section => section.repeatStart)!;
	const pitches = [72, 70, 68, version === 'ending' ? 65 : 74];
	const eighths = [0, 1, version === 'rhythm' ? 3 : 2, 4];
	const notes = entries.flatMap(bar => pitches.map((pitch, i): Note => ({
		pitch, offset: [bar * 8 + eighths[i], 8],
		duration: i === 1 || i === 2 ? [3, 32] : [1, 8]
	})));
	const bars = 7;
	const phrase = tuneToPhrase({ ...MANKUNKU_BLUES, id: 'blues-four-note-exchange',
		sections: [{ label: 'Solo', bars, notes, harmony: body.harmony.filter(s => s.startOffset[0] / s.startOffset[1] < bars) }] });
	phrase.performanceForm = buildPerformanceForm({ totalBars: bars, sectionMap: phrase.sectionMap ?? [],
		choruses: [{ role: 'solo', startBar: 0, endBarExclusive: bars }] });
	return phrase;
}
