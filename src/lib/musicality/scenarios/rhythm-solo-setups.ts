import { RHYTHM_CHANGES } from '$lib/data/tunes/rhythm-changes';
import { addFractions, fractionToFloat, reduceFraction } from '$lib/music/intervals';
import type { Note } from '$lib/types/music';
import type { Tune, TuneSection } from '$lib/types/tune';

export const SETUP_SOLO_RECIPE = { tempo: 168, swing: 0.62, seed: 7, chorusBars: 32, choruses: 2 } as const;

/** One bar of the written solo: its loudness, then [start eighth, length in eighths, concert MIDI]. */
type Bar = readonly [velocity: number, ...notes: (readonly [start: number, eighths: number, midi: number])[]];

/**
 * Two choruses of Rhythm Changes written to arrive at each new section in a
 * different way. The first chorus drives into the bridge, fades out of it and
 * stops three and a half bars before the top. The second comes back at an even
 * level, drives into the bridge and again into the last A, then winds down
 * into the head. No bar
 * has more than five attacks, which keeps the dense-line rule out of the
 * comparison.
 */
const SOLO: readonly (readonly Bar[])[] = [
	[
		// A: a plain, easy statement low in the horn
		[74, [1, 1, 62], [2, 2, 65], [4, 2, 62], [6, 2, 58]],
		[74, [0, 3, 60], [4, 1, 63], [5, 3, 65]],
		[76, [1, 1, 62], [2, 2, 65], [4, 2, 67], [7, 1, 65]],
		[74, [0, 2, 63], [2, 2, 60], [4, 4, 62]],
		[76, [0, 2, 65], [3, 1, 63], [4, 2, 65], [6, 2, 68]],
		[76, [0, 3, 67], [4, 1, 64], [5, 3, 67]],
		[74, [1, 1, 65], [2, 2, 62], [4, 2, 65], [6, 2, 62]],
		[74, [0, 3, 63], [4, 2, 60], [6, 2, 63]],
		// A: louder, higher and busier with every bar, driving into the bridge
		[96, [0, 2, 70], [2, 1, 67], [3, 3, 65], [7, 1, 67]],
		[100, [0, 2, 70], [2, 2, 72], [4, 1, 69], [5, 3, 72]],
		[104, [1, 1, 69], [2, 2, 72], [4, 2, 74], [6, 2, 71]],
		[108, [0, 2, 72], [2, 1, 70], [3, 1, 72], [4, 4, 75]],
		[114, [0, 2, 75], [2, 2, 72], [4, 2, 74], [6, 2, 70]],
		[118, [0, 1, 70], [1, 2, 75], [3, 1, 72], [5, 1, 73], [6, 2, 76]],
		[122, [0, 2, 75], [2, 2, 72], [4, 1, 70], [5, 1, 72], [6, 2, 75]],
		[124, [0, 2, 70], [2, 1, 72], [3, 1, 74], [4, 1, 72], [5, 3, 74]],
		// B: one long descent that fades to a held low note
		[114, [0, 4, 74], [5, 1, 72], [6, 2, 69]],
		[106, [0, 2, 66], [2, 2, 69], [4, 4, 72]],
		[96, [1, 1, 71], [2, 2, 67], [4, 4, 65]],
		[86, [0, 3, 62], [4, 4, 59]],
		[76, [2, 2, 58], [4, 4, 60]],
		[68, [0, 4, 55], [6, 2, 58]],
		[62, [2, 2, 57], [4, 4, 53]],
		[58, [0, 6, 51]],
		// A: a few quiet notes, then nothing from the middle of bar 29
		[56, [2, 2, 53], [4, 4, 58]],
		[56, [1, 1, 55], [2, 4, 51]],
		[54, [4, 2, 53], [6, 2, 57]],
		[54, [0, 4, 55]],
		[52, [0, 2, 56], [2, 2, 53]],
		[0], [0], [0]
	],
	[
		// A: back in at an even level, with a breath before the climb
		[76, [2, 2, 58], [4, 2, 62], [6, 2, 65]],
		[78, [0, 3, 63], [4, 4, 60]],
		[80, [1, 1, 62], [2, 2, 65], [4, 4, 67]],
		[82, [0, 2, 67], [2, 2, 63], [4, 2, 65], [7, 1, 67]],
		[82, [0, 3, 68], [3, 1, 65], [4, 4, 70]],
		[80, [0, 2, 67], [2, 2, 70], [5, 3, 67]],
		[72, [1, 1, 62], [2, 2, 65], [4, 4, 62]],
		[70, [0, 4, 60], [6, 2, 63]],
		// A: the climb, driving into the bridge
		[94, [0, 2, 70], [2, 1, 67], [3, 1, 70], [4, 4, 74]],
		[98, [0, 2, 72], [2, 2, 75], [4, 1, 72], [5, 3, 69]],
		[100, [1, 1, 69], [2, 1, 72], [3, 1, 74], [4, 4, 71]],
		[102, [0, 2, 72], [2, 2, 75], [4, 2, 72], [6, 2, 69]],
		[104, [0, 1, 72], [1, 3, 75], [5, 1, 72], [6, 2, 74]],
		[106, [0, 2, 75], [2, 2, 73], [4, 2, 76], [6, 2, 73]],
		[108, [0, 2, 75], [2, 1, 72], [3, 1, 74], [4, 2, 75], [6, 2, 72]],
		[110, [0, 2, 74], [2, 1, 70], [3, 1, 72], [4, 1, 72], [5, 3, 74]],
		// B: a breath, then harder still, driving into the last A
		[98, [0, 3, 66], [4, 2, 69], [6, 2, 72]],
		[100, [0, 2, 74], [2, 2, 72], [4, 4, 69]],
		[104, [1, 1, 67], [2, 2, 71], [4, 2, 74], [6, 2, 71]],
		[108, [0, 2, 74], [2, 2, 76], [4, 1, 74], [5, 3, 71]],
		[112, [0, 2, 72], [2, 2, 76], [4, 2, 74], [6, 2, 72]],
		[116, [0, 1, 70], [1, 3, 76], [5, 1, 72], [6, 2, 76]],
		[124, [0, 2, 75], [2, 2, 74], [4, 1, 72], [5, 1, 74], [6, 2, 75]],
		[127, [0, 2, 74], [2, 1, 72], [3, 1, 74], [4, 2, 75], [6, 2, 72]],
		// A: the peak, then a wind-down to a held note, handing back to the head
		[116, [0, 2, 74], [2, 2, 70], [4, 2, 67], [6, 2, 65]],
		[108, [0, 3, 63], [4, 1, 65], [5, 3, 69]],
		[100, [1, 1, 65], [2, 2, 69], [4, 4, 67]],
		[92, [0, 3, 63], [4, 4, 60]],
		[82, [2, 2, 60], [4, 4, 56]],
		[72, [0, 4, 55], [6, 2, 58]],
		[64, [2, 2, 55], [4, 4, 53]],
		[58, [0, 6, 58]]
	]
];

const [body, firstEnding, secondEnding, bridge, lastA] = RHYTHM_CHANGES.sections;
/** Join a six-bar A to its two-bar ending as one eight-bar section. */
const joined = (ending: TuneSection): Pick<TuneSection, 'harmony' | 'notes'> => ({
	harmony: [...body.harmony, ...ending.harmony.map(segment => ({ ...segment, startOffset: addFractions([body.bars, 1], segment.startOffset) }))],
	notes: [...body.notes, ...ending.notes.map(note => ({ ...note, offset: addFractions([body.bars, 1], note.offset) }))]
});
/** The 32-bar chorus as four plain eight-bar sections: A, A, B, A. */
const CHORUS: readonly TuneSection[] = [
	{ label: 'A', bars: 8, ...joined(firstEnding) },
	{ label: 'A', bars: 8, ...joined(secondEnding) },
	{ label: 'B', bars: bridge.bars, harmony: bridge.harmony, notes: bridge.notes },
	{ label: 'A', bars: lastA.bars, harmony: lastA.harmony, notes: lastA.notes }
];

/** The written solo, one list of notes for each chorus, in concert Bb. */
export const SETUP_SOLO_CHORUSES: readonly (readonly Note[])[] = SOLO.map(chorus =>
	chorus.flatMap(([velocity, ...notes], bar) => notes.map(([start, eighths, pitch]): Note => ({
		pitch, velocity, offset: reduceFraction(bar * 8 + start, 8), duration: reduceFraction(eighths, 8)
	}))));

/** The notes of one written chorus that fall in a section, counted from the section's first bar. */
function sectionNotes(chorus: readonly Note[], fromBar: number, bars: number): Note[] {
	return chorus.filter(note => { const at = fractionToFloat(note.offset); return at >= fromBar && at < fromBar + bars; })
		.map(note => ({ ...note, offset: addFractions(note.offset, [-fromBar, 1]) }));
}

/** One chorus of the chart with a solo chorus written over it. */
export function soloSections(chorus: readonly Note[], name: string): TuneSection[] {
	let fromBar = 0;
	return CHORUS.map(section => {
		const start = fromBar;
		fromBar += section.bars;
		return { ...section, label: `${name} · ${section.label}`, notes: sectionNotes(chorus, start, section.bars) };
	});
}

export const SETUP_SOLO_BARS = SETUP_SOLO_RECIPE.chorusBars * SETUP_SOLO_RECIPE.choruses;

/** The whole solo is one 64-bar pass, so the form puts no head on either side of it. */
export const RHYTHM_SOLO_SETUPS: Tune = {
	id: 'scenario-rhythm-solo-setups', title: 'Rhythm Changes · Setting up the soloist', key: RHYTHM_CHANGES.key,
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['rhythm-changes'],
	sections: SETUP_SOLO_CHORUSES.flatMap((chorus, index) => soloSections(chorus, 'Solo ' + (index + 1)))
};

/**
 * The same solo inside a whole performance: the head, the two solo choruses and
 * the head again. The chart is one 32-bar chorus with the written head. The sax
 * plays only the solo choruses.
 */
export const RHYTHM_LISTENING_BAND: Tune = {
	id: 'scenario-rhythm-listening-band', title: 'Rhythm Changes · The drummer sets up the sax', key: RHYTHM_CHANGES.key,
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['rhythm-changes'],
	sections: CHORUS.map(section => ({ ...section }))
};
