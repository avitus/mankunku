import { addFractions, fractionToFloat, reduceFraction } from '$lib/music/intervals';
import type { Note } from '$lib/types/music';
import type { Tune, TuneSection } from '$lib/types/tune';
import { FLY_ME_TO_THE_MOON } from './fly-me-to-the-moon';

export const KEYS_ANSWER_RECIPE = { tempo: 120, swing: 0.62, seed: 35, chorusBars: 32, choruses: 2 } as const;

/** One bar of the written solo: its loudness, then [start eighth, length in eighths, concert MIDI]. */
type Bar = readonly [velocity: number, ...notes: (readonly [start: number, eighths: number, midi: number])[]];

/**
 * Two choruses of Fly Me to the Moon written in clear phrases with a breath
 * after each. A phrase ends on a one-beat note that stops by beat three, and the
 * sax stays out until beat four of the next bar. That breath is where the piano
 * can answer. Every phrase but one ends on a note that also belongs to the next
 * bar's chord, so the piano can put that note on top. The exception is the G
 * sharp in bar 7 of the first chorus, over E7 going to A minor.
 *
 * The last note of a phrase is kept to a beat: the sampled sax rings on for
 * about a third of a second after a longer one, too late for the band to hear
 * the breath before it commits the next bar.
 *
 * The second chorus runs in eighth notes from bar 12 to bar 16, the one dense
 * passage, and lands on a high E in bar 17. Every other bar has five attacks
 * at most.
 */
const SOLO: readonly (readonly Bar[])[] = [
	[
		// A
		[84, [1, 1, 64], [2, 2, 67], [4, 2, 69], [6, 2, 72]],
		[84, [0, 3, 69], [4, 1, 65], [5, 3, 62]],
		[86, [0, 2, 65], [2, 2, 62]], // ends on D
		[86, [6, 1, 64], [7, 1, 67]],
		[88, [0, 2, 69], [2, 1, 67], [3, 3, 65], [7, 1, 64]],
		[88, [0, 2, 62], [2, 2, 65], [4, 2, 69], [6, 2, 71]],
		[90, [0, 2, 71], [2, 2, 68]], // ends on G sharp, which the next chord does not hold
		[88, [6, 1, 64], [7, 1, 61]],
		[90, [0, 3, 62], [4, 1, 65], [5, 3, 69]],
		[90, [1, 1, 67], [2, 2, 71], [4, 2, 74], [6, 2, 71]],
		[92, [0, 2, 72], [2, 2, 67]], // ends on G
		[90, [6, 2, 69]],
		[92, [0, 2, 65], [2, 2, 69], [4, 2, 72], [6, 2, 69]],
		[92, [0, 3, 71], [4, 1, 67], [5, 3, 65]],
		[94, [1, 1, 64], [2, 2, 67], [4, 2, 71], [6, 2, 72]],
		[96, [0, 2, 74], [2, 2, 71], [4, 2, 68], [6, 2, 71]],
		// B: the phrase carries over the double bar and ends in its first bar
		[94, [0, 2, 74], [2, 2, 72]], // ends on C
		[92, [6, 1, 69], [7, 1, 72]],
		[94, [0, 2, 74], [2, 1, 71], [3, 3, 67], [7, 1, 65]],
		[94, [0, 3, 64], [4, 2, 67], [6, 2, 72]],
		[94, [0, 1, 72], [1, 1, 71], [2, 2, 69]], // ends on A
		[92, [6, 2, 65]],
		[94, [0, 2, 64], [2, 2, 68], [4, 2, 71], [6, 2, 74]],
		[94, [0, 3, 72], [4, 2, 69], [6, 2, 73]],
		[92, [0, 2, 74], [2, 2, 69]], // ends on A
		[90, [6, 1, 67], [7, 1, 69]],
		[90, [0, 2, 71], [2, 2, 67], [4, 2, 64], [6, 2, 67]],
		[90, [0, 3, 69], [4, 1, 67], [5, 3, 64]],
		[88, [0, 1, 65], [1, 1, 64], [2, 2, 62]], // ends on D
		[88, [6, 1, 62], [7, 1, 65]],
		[88, [0, 2, 67], [2, 2, 64], [4, 4, 60]],
		[86, [2, 2, 64], [4, 2, 67], [6, 2, 69]]
	],
	[
		// A
		[90, [0, 3, 72], [4, 1, 69], [5, 3, 67]],
		[90, [0, 2, 65], [2, 2, 69]], // ends on A
		[92, [6, 1, 67], [7, 1, 71]],
		[94, [0, 2, 74], [2, 2, 72], [4, 1, 71], [5, 3, 67]],
		[94, [1, 1, 69], [2, 2, 72], [4, 2, 76], [6, 2, 72]],
		[96, [0, 2, 71], [2, 2, 74]], // ends on D
		[96, [6, 1, 68], [7, 1, 71]],
		[98, [0, 2, 72], [2, 2, 76], [4, 2, 72], [6, 2, 73]],
		[98, [0, 2, 74], [2, 1, 72], [3, 3, 69], [7, 1, 65]],
		[100, [0, 1, 67], [1, 1, 69], [2, 2, 71]], // ends on B
		[102, [6, 1, 67], [7, 1, 71]],
		// the dense passage: five bars of eighth notes, climbing
		[106, [0, 1, 73], [1, 1, 76], [2, 1, 73], [3, 1, 69], [4, 1, 67], [5, 1, 69], [6, 1, 73], [7, 1, 76]],
		[110, [0, 1, 74], [1, 1, 72], [2, 1, 69], [3, 1, 65], [4, 1, 62], [5, 1, 65], [6, 1, 69], [7, 1, 72]],
		[114, [0, 1, 71], [1, 1, 74], [2, 1, 71], [3, 1, 67], [4, 1, 65], [5, 1, 67], [6, 1, 71], [7, 1, 74]],
		[118, [0, 1, 76], [1, 1, 74], [2, 1, 72], [3, 1, 71], [4, 1, 67], [5, 1, 71], [6, 1, 72], [7, 1, 74]],
		[122, [0, 1, 74], [1, 1, 71], [2, 1, 69], [3, 1, 65], [4, 1, 68], [5, 1, 71], [6, 1, 74], [7, 1, 72]],
		// B: the line lands on a high E, then winds down
		[120, [0, 2, 74], [2, 2, 76]], // ends on E
		[110, [6, 2, 74]],
		[108, [0, 2, 71], [2, 2, 67], [4, 1, 65], [5, 3, 62]],
		[104, [1, 1, 64], [2, 2, 67], [4, 4, 64]],
		[100, [0, 2, 60], [2, 2, 57]], // ends on A
		[96, [6, 1, 62], [7, 1, 65]],
		[96, [0, 2, 68], [2, 2, 71], [4, 2, 68], [6, 2, 65]],
		[92, [0, 2, 64], [2, 2, 60]], // ends on C
		[88, [6, 1, 65], [7, 1, 69]],
		[86, [0, 3, 67], [4, 1, 65], [5, 3, 62]],
		[84, [1, 1, 64], [2, 2, 67], [4, 4, 62]],
		[82, [0, 2, 61], [2, 2, 64]], // ends on E
		[80, [6, 2, 62]],
		[78, [0, 2, 65], [2, 2, 62], [4, 4, 59]],
		[76, [0, 6, 60]],
		[0]
	]
];

/**
 * The bars in which a phrase ends early enough to be answered, one-based within
 * each chorus. The piano's answer, when it comes, is at the top of the next bar.
 */
export const KEYS_ANSWER_PHRASE_ENDS: readonly (readonly number[])[] = [
	[3, 7, 11, 17, 21, 25, 29],
	[2, 6, 10, 17, 21, 24, 28]
];

/** The dense passage, one-based bars of the second chorus. */
export const KEYS_ANSWER_DENSE_BARS = [12, 13, 14, 15, 16] as const;

/** The written solo, one list of notes for each chorus, in concert C. */
export const KEYS_ANSWER_CHORUSES: readonly (readonly Note[])[] = SOLO.map(chorus =>
	chorus.flatMap(([velocity, ...notes], bar) => notes.map(([start, eighths, pitch]): Note => ({
		pitch, velocity, offset: reduceFraction(bar * 8 + start, 8), duration: reduceFraction(eighths, 8)
	}))));

/** The notes of one written chorus that fall in a section, counted from the section's first bar. */
function sectionNotes(chorus: readonly Note[], fromBar: number, bars: number): Note[] {
	return chorus.filter(note => { const at = fractionToFloat(note.offset); return at >= fromBar && at < fromBar + bars; })
		.map(note => ({ ...note, offset: addFractions(note.offset, [-fromBar, 1]) }));
}

/** One chorus of the chart with a solo chorus written over it. */
function soloSections(chorus: readonly Note[], name: string): TuneSection[] {
	let fromBar = 0;
	return FLY_ME_TO_THE_MOON.sections.map(section => {
		const start = fromBar;
		fromBar += section.bars;
		return { ...section, label: `${name} · ${section.label}`, notes: sectionNotes(chorus, start, section.bars) };
	});
}

export const KEYS_ANSWER_BARS = KEYS_ANSWER_RECIPE.chorusBars * KEYS_ANSWER_RECIPE.choruses;

/** The whole solo is one 64-bar pass, so the form puts no head on either side of it. The sax recording is rendered from it. */
export const FLY_KEYS_ANSWER: Tune = {
	id: 'scenario-fly-keys-answer', title: 'Fly Me to the Moon · The solo the piano answers', key: FLY_ME_TO_THE_MOON.key,
	timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['swing'],
	sections: KEYS_ANSWER_CHORUSES.flatMap((chorus, index) => soloSections(chorus, 'Solo ' + (index + 1)))
};

/**
 * The same solo inside a whole performance: the head, the two solo choruses and
 * the head again. The chart is one 32-bar chorus with the written head. The sax
 * plays only the solo choruses.
 */
export const FLY_LISTENING_BAND: Tune = {
	id: 'scenario-fly-listening-band', title: 'Fly Me to the Moon · The piano answers the sax', key: FLY_ME_TO_THE_MOON.key,
	composer: FLY_ME_TO_THE_MOON.composer, timeSignature: [4, 4], backingStyle: 'swing', source: 'musicality', tags: ['swing'],
	sections: FLY_ME_TO_THE_MOON.sections.map(section => ({ ...section }))
};
