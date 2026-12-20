import { describe, it, expect } from 'vitest';
import { getPhraseEndTicks, getHandoffTicks, getPhraseDuration } from '$lib/audio/playback';
import type { Phrase } from '$lib/types/music';

const PPQ = 192;

function makePhrase(notes: Phrase['notes'], harmonyBars: number): Phrase {
	return {
		id: 'test',
		name: 'Test Phrase',
		tags: [],
		timeSignature: [4, 4],
		key: 'C',
		notes,
		harmony: [
			{
				chord: { root: 'C', quality: '7' },
				scaleId: 'blues.minor',
				startOffset: [0, 1],
				duration: [harmonyBars, 1]
			}
		],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: harmonyBars },
		category: 'blues',
		source: 'curated'
	};
}

// Melody ends at beat 5 (bar 2 beat 2) over a 2-bar vamp — the bbn-004 shape.
const shortMelodyLongVamp = makePhrase(
	[
		{ pitch: 65, duration: [1, 4], offset: [0, 1] },
		{ pitch: 66, duration: [1, 4], offset: [1, 4] },
		{ pitch: 67, duration: [1, 2], offset: [1, 2] },
		{ pitch: 67, duration: [1, 4], offset: [1, 1] }
	],
	2
);

describe('getPhraseEndTicks', () => {
	it('defaults to whole-bar semantics: harmony extent rounded up, plus a 1-beat margin', () => {
		expect(getPhraseEndTicks(shortMelodyLongVamp, PPQ)).toBe(2 * 4 * PPQ + PPQ);
	});

	it('resolveAtMelodyEnd ends 1 beat after the last melody note, ignoring the vamp tail', () => {
		// Melody ends at beat 5 → 5 * PPQ + 1-beat margin.
		expect(getPhraseEndTicks(shortMelodyLongVamp, PPQ, true)).toBe(5 * PPQ + PPQ);
	});

	it('the two modes agree when the melody fills the harmony bars exactly', () => {
		const fullBar = makePhrase([{ pitch: 60, duration: [1, 1], offset: [0, 1] }], 1);
		expect(getPhraseEndTicks(fullBar, PPQ, true)).toBe(getPhraseEndTicks(fullBar, PPQ));
	});

	it('falls back to whole-bar semantics for a harmony-only phrase', () => {
		const harmonyOnly = makePhrase([], 2);
		expect(getPhraseEndTicks(harmonyOnly, PPQ, true)).toBe(2 * 4 * PPQ + PPQ);
	});

	it('ignores trailing rests — melody end is the last sounding note', () => {
		const withTrailingRest = makePhrase(
			[
				{ pitch: 65, duration: [1, 4], offset: [0, 1] },
				{ pitch: null, duration: [3, 4], offset: [1, 4] }
			],
			2
		);
		// Sounding melody ends at beat 1; the 3-beat rest doesn't delay the handoff.
		expect(getPhraseEndTicks(withTrailingRest, PPQ, true)).toBe(1 * PPQ + PPQ);
	});

	it('falls back to whole-bar semantics when the melody is all rests', () => {
		const allRests = makePhrase([{ pitch: null, duration: [1, 1], offset: [0, 1] }], 2);
		expect(getPhraseEndTicks(allRests, PPQ, true)).toBe(2 * 4 * PPQ + PPQ);
	});

	it('counts bars from the melody when it outruns the harmony', () => {
		// One-bar harmony under a melody that runs into bar 2: whole-bar
		// semantics round the MELODY extent up, not only the harmony's.
		const overrun = makePhrase([{ pitch: 60, duration: [1, 2], offset: [1, 1] }], 1);
		expect(getPhraseEndTicks(overrun, PPQ)).toBe(2 * 4 * PPQ + PPQ);
	});

	it('sizes bars by the declared meter', () => {
		// Four beats of harmony is two bars of 3/4, not one bar of 4/4.
		const waltz: Phrase = { ...makePhrase([], 1), timeSignature: [3, 4] };
		expect(getPhraseEndTicks(waltz, PPQ)).toBe(2 * 3 * PPQ + PPQ);
	});
});

describe('getHandoffTicks', () => {
	const BAR = 4 * PPQ;

	it('opens the window half a beat before the bar line when the last note is held to it (2026-12-19 Triplet Blues Up)', () => {
		// A triplet on beat 1 and a note held for seven beats: the answer
		// starts on the next downbeat, and one beat after the last note is
		// beat 2 of that bar. The take lost its whole opening triplet.
		const tripletBluesUp = makePhrase(
			[
				{ pitch: 51, duration: [1, 12], offset: [0, 1] },
				{ pitch: 54, duration: [1, 12], offset: [1, 12] },
				{ pitch: 56, duration: [1, 12], offset: [1, 6] },
				{ pitch: 58, duration: [7, 4], offset: [1, 4] }
			],
			2
		);
		expect(getHandoffTicks(tripletBluesUp, PPQ)).toBe(2 * BAR - PPQ / 2);
		// The melody is still cleaned up a beat after it ends.
		expect(getPhraseEndTicks(tripletBluesUp, PPQ, true)).toBe(2 * BAR + PPQ);
	});

	it('never opens the window later than half a beat before the next bar line', () => {
		for (const endBeat of [2.5, 3, 3.5, 4]) {
			const phrase = makePhrase([{ pitch: 60, duration: [endBeat, 4], offset: [0, 1] }], 1);
			expect(getHandoffTicks(phrase, PPQ)).toBe(BAR - PPQ / 2);
		}
	});

	it('keeps the beat after the last note when that comes sooner', () => {
		// Ends at beat 5 of 8: a beat later is still well inside bar 2.
		expect(getHandoffTicks(shortMelodyLongVamp, PPQ)).toBe(5 * PPQ + PPQ);
		const twoBeats = makePhrase([{ pitch: 60, duration: [1, 2], offset: [0, 1] }], 1);
		expect(getHandoffTicks(twoBeats, PPQ)).toBe(2 * PPQ + PPQ);
	});

	it('measures the bar by the declared meter', () => {
		const waltz: Phrase = { ...makePhrase([{ pitch: 60, duration: [3, 4], offset: [0, 1] }], 1), timeSignature: [3, 4] };
		expect(getHandoffTicks(waltz, PPQ)).toBe(3 * PPQ - PPQ / 2);
	});

	it('is the whole-bar end when nothing sounds', () => {
		const harmonyOnly = makePhrase([], 2);
		expect(getHandoffTicks(harmonyOnly, PPQ)).toBe(getPhraseEndTicks(harmonyOnly, PPQ, true));
	});
});

describe('getPhraseDuration', () => {
	it('is the latest note end in seconds, whichever note that is', () => {
		// The last array entry is not the latest-ending note.
		const phrase = makePhrase(
			[
				{ pitch: 60, duration: [1, 1], offset: [0, 1] }, // ends beat 4
				{ pitch: 62, duration: [1, 4], offset: [1, 4] } // ends beat 2
			],
			1
		);
		expect(getPhraseDuration(phrase, 120)).toBeCloseTo(4 * 0.5, 10);
		expect(getPhraseDuration(phrase, 60)).toBeCloseTo(4 * 1.0, 10);
	});

	it('lasts through a trailing rest', () => {
		const phrase = makePhrase(
			[
				{ pitch: 60, duration: [1, 4], offset: [0, 1] },
				{ pitch: null, duration: [1, 4], offset: [1, 4] }
			],
			1
		);
		expect(getPhraseDuration(phrase, 120)).toBeCloseTo(2 * 0.5, 10);
	});
});
