import { describe, expect, it } from 'vitest';
import { SpectrumReader, type SpectrumTake } from '$lib/audio/spectrum';
import { capturePlan, concertTarget, emptyComparison, FREE, GUIDE, guideSummary, writtenNote } from '$lib/audio/spectrum-guide';

describe('guided mouthpiece comparison', () => {
	for (const horn of ['soprano-sax', 'tenor-sax'] as const) {
		it('requires the written pitch and octave on ' + horn, () => {
			const targets = horn === 'tenor-sax' ? [48, 55, 60, 65, 70] : [60, 67, 72, 77, 82];
			expect(GUIDE.map(note => concertTarget(note, horn))).toEqual(targets);
			expect(concertTarget(FREE, horn)).toBeUndefined();
			const reader = new SpectrumReader(48000, horn, targets[0]);
			const hz = horn === 'tenor-sax' ? 130.81 : 261.63;
			/** Play an octave above the target, then the correct pitch. */
			const tone = (ratio: number) => Float32Array.from({ length: 96000 }, (_, i) => 0.1 * Math.sin(2 * Math.PI * hz * ratio * i / 48000));
			expect(reader.push(tone(2))).toBeNull();
			expect(reader.offTarget).toBe(true);
			expect(reader.progress).toBe(0);
			const take = reader.push(tone(1));
			expect(writtenNote(take!.hz, horn)).toBe('D4');
		});
	}

	const take = { warmth: 50, inputKey: 'mic', levelDb: -15, hz: 392 } as SpectrumTake;
	it('skips complete notes when continuing, and never chains a retake or a free take', () => {
		const { notes } = emptyComparison();
		notes[69][0] = take;
		expect(capturePlan(notes, 0, 74)).toEqual([74, 79, 84, 62]);
		expect(capturePlan(notes, 0, 69)).toEqual([69]);
		expect(capturePlan(notes, 1, 62)).toEqual(GUIDE);
		expect(capturePlan(notes, 1, FREE)).toEqual([FREE]);
	});

	it('ranks equal-weight complete sets only and checks like pitches for fair comparisons', () => {
		const { notes } = emptyComparison();
		for (const note of GUIDE) notes[note][0] = take;
		notes[62][1] = { ...take, warmth: 90 };
		expect(guideSummary(notes).counts).toEqual([5, 1, 0]);
		expect(guideSummary(notes).averages).toEqual([{ i: 0, warmth: 50 }]);
		for (const note of GUIDE.slice(1)) notes[note][1] = take;
		expect(guideSummary(notes).averages).toEqual([{ i: 1, warmth: 58 }, { i: 0, warmth: 50 }]);
		notes[69][1] = { ...take, levelDb: -24 };
		expect(guideSummary(notes).warning).toMatch(/A4 .*6 dB/);
		expect(guideSummary(notes).averages).toEqual([]);
		notes[69][1] = { ...take, inputKey: 'other' };
		expect(guideSummary(notes).warning).toMatch(/different mic/);
		notes[69][0] = notes[69][1];
		expect(guideSummary(notes).warning).toMatch(/one mic/);
	});
});
