import { describe, expect, it } from 'vitest';
import { cleanTuningSamples, type TuningSample } from '$lib/scoring/tuning';
import { STEADY_TAKES, summarizeTuning, tuningSummaryMessage } from '$lib/scoring/tuning-summary';
import type { DetectedNote } from '$lib/types/audio';
import type { NoteResult } from '$lib/types/scoring';

/** A matched note whose detection can be made unreliable per test. */
function note(pitch: number, cents: number, overrides: Partial<DetectedNote> = {}): NoteResult {
	return {
		expected: { pitch, offset: [0, 1], duration: [1, 4] },
		detected: { midi: pitch, cents, onsetTime: 0, duration: 0.4, clarity: 0.98, ...overrides },
		pitchScore: 1, rhythmScore: 1, missed: false, extra: false
	};
}

/** `count` takes of one note at the given cents (cycled). */
function takes(midi: number, cents: number[], count = cents.length): TuningSample[] {
	return Array.from({ length: count }, (_, i) => ({ midi, cents: cents[i % cents.length] }));
}

describe('clean tuning samples', () => {
	it('keeps the octave each note was played in', () => {
		expect(cleanTuningSamples([note(62, 3), note(74, 24)])).toEqual([
			{ midi: 62, cents: 3 },
			{ midi: 74, cents: 24 }
		]);
	});

	it.each([
		{ clarity: 0.8 }, { duration: 0.05 }, { ghost: true as const },
		{ cents: NaN }, { cents: 51 }, { midi: 61 }
	])('drops what the sharp/flat cue drops: %j', overrides => {
		expect(cleanTuningSamples([note(60, 12, overrides)])).toEqual([]);
	});

	it('drops extras, misses and rests', () => {
		expect(cleanTuningSamples([
			{ ...note(64, 22), extra: true },
			{ ...note(65, 22), missed: true, detected: null },
			{ ...note(67, 22), expected: { pitch: null, offset: [0, 1], duration: [1, 4] } }
		])).toEqual([]);
	});
});

describe('session tuning summary', () => {
	it('is empty before any clean note', () => {
		expect(summarizeTuning([])).toEqual({ notes: [], centre: null });
	});

	it('lists only the notes played, low to high, with each octave on its own', () => {
		const summary = summarizeTuning([...takes(74, [24]), ...takes(62, [3]), ...takes(67, [8])]);
		expect(summary.notes.map(n => n.midi)).toEqual([62, 67, 74]);
	});

	it('reads a note by its median and the middle half of its takes', () => {
		const [d] = summarizeTuning(takes(62, [2, 4, 6, 8, 30])).notes;
		expect(d).toEqual({ midi: 62, count: 5, median: 6, q1: 4, q3: 8, steady: true });
	});

	it(`calls a note steady from ${STEADY_TAKES} takes, and gives fewer no spread`, () => {
		const [few, steady] = summarizeTuning([...takes(60, [10, 14]), ...takes(62, [10, 12, 14])]).notes;
		expect(few).toEqual({ midi: 60, count: 2, median: 12, q1: null, q3: null, steady: false });
		expect(steady).toMatchObject({ count: 3, median: 12, steady: true });
	});

	it('centres on the steady notes, one vote each, so a much-played note cannot drag it', () => {
		const summary = summarizeTuning([
			...takes(60, [30], 40),
			...takes(62, [8], 3),
			...takes(64, [10], 3),
			...takes(65, [12], 3),
			...takes(67, [-40], 1)
		]);
		expect(summary.centre).toBe(11);
	});

	it(`has no centre until ${STEADY_TAKES} notes are steady`, () => {
		expect(summarizeTuning([...takes(60, [10], 3), ...takes(62, [10], 3), ...takes(64, [10], 2)]).centre)
			.toBeNull();
	});
});

describe('paused tuning message', () => {
	it.each([1, 3, 10])('explains what is missing after %i readings of one note', count => {
		const { centre } = summarizeTuning(takes(60, [12], count));
		expect(tuningSummaryMessage(centre)).toBe(
			'Your tuning centre needs three different notes with at least three clean readings each.'
		);
	});

	it.each([
		[-10.5, 'You are flat.'], [-10, 'You are slightly flat.'], [-5.5, 'You are slightly flat.'],
		[-5.4, 'Your centre is in tune.'], [0, 'Your centre is in tune.'], [5, 'Your centre is in tune.'],
		[5.5, 'You are slightly sharp.'], [10, 'You are slightly sharp.'], [11, 'You are sharp.']
	] as const)('matches the rounded fader band at %s cents', (offset, message) => {
		expect(tuningSummaryMessage(offset)).toBe(message);
	});

	it('describes the centre without claiming that every pitch is in tune', () => {
		const { centre } = summarizeTuning([
			...takes(60, [-20], 3), ...takes(62, [1], 3), ...takes(64, [22], 3)
		]);
		expect(tuningSummaryMessage(centre)).toBe('Your centre is in tune.');
	});
});
