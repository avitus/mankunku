import { II_V_I_VI_LOOP } from '$lib/audio/backing-lab-presets';
import { reduceFraction } from '$lib/music/intervals';
import type { Note } from '$lib/types/music';
import type { Tune } from '$lib/types/tune';
import { syntheticSoloBars, syntheticSoloScore } from '../synthetic-sax';

const notes: Note[] = [];
for (const { beat, beats, midi } of syntheticSoloScore) {
	// The audio gate includes the space between tongued eighths. Engrave the musical length.
	const writtenBeats = Number.isInteger(beats * 4) ? beats : Math.round(beats * 2) / 2;
	let start = beat;
	const end = beat + writtenBeats;
	while (start < end) {
		const next = Math.min(end, (Math.floor(start / 4) + 1) * 4);
		notes.push({ pitch: midi, offset: reduceFraction(start * 4, 16),
			duration: reduceFraction((next - start) * 4, 16), ...(next < end && { tied: true }) });
		start = next;
	}
}

export const SYNTHETIC_SAX_TUNE: Tune = {
	id: 'scenario-synthetic-sax', title: 'Synthetic sax solo', key: 'C', timeSignature: [4, 4],
	backingStyle: 'swing', source: 'musicality', tags: [],
	sections: [{ label: 'Solo', bars: syntheticSoloBars, notes,
		harmony: Array.from({ length: syntheticSoloBars }, (_, bar) => ({
			...II_V_I_VI_LOOP[bar % II_V_I_VI_LOOP.length], startOffset: [bar, 1]
		})) }]
};
