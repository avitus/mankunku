import { it, expect } from 'vitest';
import { CaptureRate, type RateReading } from '$lib/audio/capture-rate';

/** The same noise sequence as the Mac test. Mix in independent room noise
 * without changing levels after the first second. */
function room(scale: number, noise: number, seconds: number = 8): RateReading[] {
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
	// A still weaker changing rate may go unconfirmed, but it must never
	// be reported as normal by grouping reflections.
	expect(room(scale, 2.7).every(r => r.scale === null || r.scale === scale)).toBe(true);
});

it('leaves a buried signal inconclusive', () => {
	expect(room(1, 40).every(r => r.scale === null)).toBe(true);
});

/** Simulate competing room paths and the measured level step from Test E.
 * Only the timing and approximate dB change came from the Mac report. */
function reflectedRoom(dropout: boolean): RateReading[] {
	const rate = 44100;
	const meter = new CaptureRate(rate);
	const n = meter.frames;
	let seed = 1481;
	/** Keep the signal and background reproducible across both runs. */
	function random(): number {
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		return seed * 2e-11;
	}
	const out = Float32Array.from({ length: rate * 32 }, random);
	const input = Float32Array.from(out, (_, i) => {
		const k = i - Math.round(rate * 0.089);
		const missing = dropout && i >= 16 * rate && i < 20 * rate;
		const echo = missing ? 0 : (out[k] ?? 0) + 0.98 * (out[k - 93] ?? 0) + 0.6 * (out[k - 52] ?? 0);
		const low = i >= 6.4 * rate;
		return (echo + random() * (low ? 2.7 : 2.7 * 0.9)) * (low ? 0.03 : 0.09);
	});
	const rows = [];
	for (let i = 0; i < out.length; i += n) {
		rows.push(meter.push(out.subarray(i, i + n), input.subarray(i, i + n)));
	}
	return rows;
}

it('keeps coverage when the strongest reflection changes and the mic level drops', () => {
	const rows = reflectedRoom(false);
	const matches = rows.flatMap((r, i) => r.scale === 1 ? [i] : []);
	expect(rows.every(r => !r.scale || r.scale === 1)).toBe(true);
	expect(rows.some(r => r.grouped && r.strength! < 11)).toBe(true);
	expect(matches.length).toBeGreaterThanOrEqual(96);
	expect(matches[0]).toBeLessThan(7);
	expect(matches.at(-1)).toBeGreaterThanOrEqual(155);
	expect(matches.every((index, i) => !i || index - matches[i - 1] < 5)).toBe(true);
});

it('never fills a missing return with earlier matches and requires fresh support on recovery', () => {
	const rows = reflectedRoom(true);
	expect(rows.slice(75, 80).some(r => r.grouped)).toBe(true);
	expect(rows.slice(80, 100).every(r => r.scale === null)).toBe(true);
	expect(rows.slice(100, 102).every(r => !r.grouped)).toBe(true);
	expect(rows.slice(102).some(r => r.grouped)).toBe(true);
});
