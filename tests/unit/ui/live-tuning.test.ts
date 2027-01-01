import { describe, expect, it } from 'vitest';
import { createLiveTuning } from '$lib/ui/live-tuning';

/** A detector clock in milliseconds, including the starting frame. */
function player(step = 10) {
	const read = createLiveTuning();
	let ms = 0;
	return {
		/** Hold one tuning offset for `duration` ms, frame by frame; returns the last value shown. */
		play(cents: number, duration: number): number | null {
			const end = ms + duration;
			let value = read({ cents, time: ms / 1000 });
			while (ms < end) {
				ms += step;
				value = read({ cents, time: ms / 1000 });
			}
			return value;
		},
		rest: (): number | null => read(null)
	};
}

describe('live tuning', () => {
	for (const sign of [1, -1]) {
		it(`requires sustained drift, then holds through the dead band (sign ${sign})`, () => {
			const p = player();
			expect(p.play(sign * 10, 190)).toBeNull();
			expect(p.rest()).toBeNull();
			expect(p.play(sign * 10, 10)).toBe(sign * 10);
			expect(p.play(sign * 7, 2000)).toBe(sign * 7);
			expect(p.rest()).toBe(sign * 7);
			expect(p.play(0, 400)).not.toBeNull();
			expect(p.play(0, 200)).toBeNull();
			expect(p.play(sign * 9, 2000)).toBeNull();
		});
	}

	it('averages on the audio clock, independent of frame rate', () => {
		for (const step of [10, 25, 50]) {
			const p = player(step);
			expect(p.play(20, 2100)).toBe(20);
			// After one time constant, 1/e of the original offset remains.
			expect(p.play(0, 350)).toBe(7);
			expect(p.play(-20, 350)).toBe(-10);
		}
	});

	it('resists vibrato and isolated attacks, and never counts silence as in tune', () => {
		const p = player();
		expect(p.play(50, 10)).toBeNull();
		for (let i = 0; i < 20; ++i) expect(p.play(i % 2 ? -14 : 14, 80)).toBeNull();
		expect(p.play(-14, 1200)).toBe(-14);
		expect(p.play(0, 500)).not.toBeNull();
		expect(p.rest()).not.toBeNull();
		expect(p.play(-14, 100)).not.toBeNull();
		expect(p.play(0, 400)).not.toBeNull();
		expect(p.play(0, 200)).toBeNull();
	});

	it('does not count a stalled frame or a new take clock as evidence', () => {
		const read = createLiveTuning();
		for (const time of [0, 2, 4, 0, 0.02]) expect(read({ time, cents: 24 })).toBeNull();
	});
});
