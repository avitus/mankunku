import { describe, expect, it } from 'vitest';
import { CaptureRate, type RateReading } from '$lib/audio/capture-rate';

/** Non-repeating broadband reference. A repeated click alone can give ambiguous delays. */
function stimulus(length: number): Float32Array {
	let state = 123456;
	return Float32Array.from({ length }, () => {
		state = Math.imul(state, 1664525) + 1013904223 | 0;
		return state * 1e-10;
	});
}

/** Render a room return that can change rate halfway through a held note. */
function measure(scales: number[], rate: number = 44100, delay: number = 0.95, unrelated: boolean = false): RateReading[] {
	const tracker = new CaptureRate(rate);
	const n = tracker.frames;
	const source = stimulus(n * scales.length);
	const mic = new Float32Array(source.length);
	let pos = -delay * rate;
	for (let i = 0; i < mic.length; i++) {
		const j = Math.floor(pos);
		const echo = (source[j] ?? 0) * (1 - pos + j) + (source[j + 1] ?? 0) * (pos - j);
		mic[i] = Math.sin(i * 2 * Math.PI * 349 / rate) * 0.3 +
			(unrelated ? 0 : 0.1 * echo + 0.03 * (source[j - 120] ?? 0));
		pos += 1 / scales[Math.floor(i / n)];
	}
	return scales.map((_, i) => tracker.push(
		source.subarray(n * i, n * (i + 1)),
		mic.subarray(n * i, n * (i + 1))
	));
}

describe('microphone speed against the output clock', () => {
	it.each([44100, 48000, 96000])('recognizes compression and expansion even with a long delay at %i Hz', rate => {
		for (const scale of [0.95, 1.05]) {
			const samples = measure(Array(18).fill(scale), rate);
			expect(samples.some(s => s.scale === scale)).toBe(true);
		}
	});
	it('recovers during a note and does not turn a fixed delay or a wrong pitch into a speed fault', () => {
		const readings = measure([...Array(10).fill(0.95), ...Array(10).fill(1)]);
		expect(readings[9].scale).toBe(0.95);
		expect(readings.at(-1)?.scale).toBe(1);
		expect(measure(Array(18).fill(1)).every(r => !r.scale || r.scale === 1)).toBe(true);
		expect(measure(Array(18).fill(1), 48000, 0.4, true).every(r => !r.scale)).toBe(true);
	});
	it('does not reject a single changed block, a silent output, or a silent mic', () => {
		const short = measure([...Array(8).fill(1), 0.95, ...Array(8).fill(1)]);
		expect(short.every(r => !r.scale || r.scale === 1)).toBe(true);
		const detector = new CaptureRate(48000);
		const silent = new Float32Array(detector.frames);
		const playing = stimulus(detector.frames);
		for (let i = 0; i < 10; i++) {
			expect(detector.push(silent, playing).scale).toBeNull();
		}
		for (let i = 0; i < 10; i++) {
			expect(detector.push(playing, silent).scale).toBeNull();
		}
	});
});
