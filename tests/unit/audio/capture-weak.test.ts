import { it, expect } from 'vitest';
import { CaptureRate } from '$lib/audio/capture-rate';

/** The same noise sequence as the Mac test. Mix in independent room noise
 * without changing levels after the first second. */
function room(scale: number, noise: number, seconds = 8) {
	const hz = 44100;
	const tracker = new CaptureRate(hz);
	const n = tracker.frames;
	const size = seconds * hz;
	let seed = 1481;
	const out = Float32Array.from({ length: size }, () => {
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		return seed * 2e-11;
	});
	const delay = scale === 0.95 ? 0.65 : 0.089;
	const input = Float32Array.from({ length: size }, (_, i) => {
		const at = i / scale - delay * hz;
		const k = Math.floor(at);
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		return (seed * 2e-11 * noise + (out[k] ?? 0) * (1 - at + k) +
			(out[k + 1] ?? 0) * (at - k) + 0.4 * (out[k - 235] ?? 0)) * 0.03;
	});
	const rows = [];
	for (let i = 0; i + n <= size; i += n) {
		rows.push(tracker.push(out.subarray(i, i + n), input.subarray(i, i + n)));
	}
	return rows;
}

it('keeps a weak 89 ms speaker return visible after the output history fills', () => {
	// The full-history search alone loses all 30 later blocks at this SNR.
	const rows = room(1, 2.4);
	const matches = rows.slice(10).filter(r => r.scale === 1);
	expect(matches.length).toBeGreaterThanOrEqual(27);
	expect(matches.every(r => r.delayMs === 89)).toBe(true);
	expect(rows.every(r => r.scale === null || r.scale === 1)).toBe(true);
});

it.each([0.95, 1.05])('tracks a weak moving return across window boundaries at %s', scale => {
	const later = room(scale, 1.55).slice(12);
	expect(later.filter(r => r.scale === scale).length).toBeGreaterThan(12);
	expect(later.every(r => r.scale === null || r.scale === scale)).toBe(true);
});

it('leaves a buried signal inconclusive', () => {
	expect(room(1, 40).every(r => r.scale === null)).toBe(true);
});
