import { describe, expect, it } from 'vitest';
import { dragTempo } from '$lib/ui/tempo-drag';

describe('tempo dial drag', () => {
	it('gives multiples of five a wider landing area in both directions', () => {
		for (const direction of [-1, 1]) {
			const values = Array.from({ length: 15 }, (_, i) =>
				dragTempo(120, direction * i, false)
			);
			expect(values).toEqual(
				[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 5].map(n => 120 + direction * n)
			);
		}
	});

	it('can reach every whole tempo and restart there without rounding it away', () => {
		const sweep = Array.from({ length: 561 }, (_, pixels) => dragTempo(40, pixels, false));
		expect([...new Set(sweep)]).toEqual(Array.from({ length: 201 }, (_, i) => 40 + i));
		for (let bpm = 40; bpm <= 240; bpm++) {
			expect(dragTempo(bpm, 0, false)).toBe(bpm);
			expect(dragTempo(bpm, 14, false)).toBe(bpm + 5);
			expect(dragTempo(bpm, -14, false)).toBe(bpm - 5);
		}
	});

	it('spaces all tempos evenly during a fine drag', () => {
		for (let n = -6; n <= 6; n++) {
			expect(dragTempo(132, n * 5, true)).toBe(132 + n);
		}
	});
});
