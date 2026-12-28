import { describe, expect, it } from 'vitest';
import { SpectrumReader, comparisonWarning } from '$lib/audio/spectrum';

/** A fundamental plus a known partial. The seventh of 440 Hz is above 2.5 kHz. */
function tone(rate = 48000, hz = 440, harmonic = 0, gain = 0.2): Float32Array {
	return Float32Array.from({ length: rate * 2 }, (_, i) => {
		const phase = 2 * Math.PI * hz * i / rate;
		return gain * (Math.sin(phase) + harmonic * Math.sin(7 * phase));
	});
}

/** Read the same known tone as a continuous clip. */
function measure(rate = 48000, hz = 440, harmonic = 0, gain = 0.2) {
	const result = new SpectrumReader(rate).push(tone(rate, hz, harmonic, gain));
	if (!result) throw new Error('Expected a sustained tone');
	return result;
}

describe('soprano spectrum', () => {
	for (const rate of [44100, 48000, 96000]) {
		it(`measures amplitude centroid and high-band power independently of gain at ${rate} Hz`, () => {
			const plain = measure(rate);
			const rich = measure(rate, 440, 0.5);
			const quiet = measure(rate, 440, 0.5, 0.03);
			expect(plain.centroid).toBeCloseTo(440, -1);
			expect(rich.hz).toBeCloseTo(440, 0);
			expect(rich.centroid).toBeCloseTo((440 + 0.5 * 3080) / 1.5, -1);
			expect(rich.highPercent).toBeCloseTo(20, 1);
			expect(quiet.centroid).toBeCloseTo(rich.centroid, 2);
			expect(quiet.highPercent).toBeCloseTo(rich.highPercent, 2);
			expect(Math.max(...rich.db)).toBeCloseTo(0);
			expect(quiet.levelDb).toBeLessThan(rich.levelDb - 15);
		});
	}

	it('leaves out silence, a false start and the attack across arbitrary chunk boundaries', () => {
		const reader = new SpectrumReader(44100);
		expect(reader.push(new Float32Array(44100))).toBeNull();
		expect(reader.push(tone(44100, 330).slice(0, 22050))).toBeNull();
		expect(reader.push(tone(44100, 440, 0.5).slice(0, 4096))).toBeNull();
		const steady = tone(44100);
		let result = null;
		for (let i = 0; !result && i < steady.length; i += 735) result = reader.push(steady.subarray(i, i + 735));
		expect(result?.centroid).toBeCloseTo(440, -1);
		expect(result?.highPercent).toBeLessThan(0.1);
		expect(result!.samples.length).toBeGreaterThan(44100);
	});

	it('rejects silence, short notes, noise and overloaded input', () => {
		const reader = new SpectrumReader(48000);
		expect(reader.push(tone(48000, 440, 0, 0.0001))).toBeNull();
		expect(reader.push(tone().slice(0, 48000))).toBeNull();
		let seed = 43;
		const noise = Float32Array.from({ length: 96000 }, () => ((seed = Math.imul(seed, 16807)) / 2 ** 31) * 0.1);
		expect(reader.push(noise)).toBeNull();
		expect(reader.push(tone(48000, 440, 0, 1))).toBeNull();
		expect(reader.overload).toBe(true);
	});

	it('withholds a ranking across pitches or large dynamic changes', () => {
		const a = measure();
		expect(comparisonWarning([a, measure(48000, 445, 0.4)])).toBe('');
		expect(comparisonWarning([a, measure(48000, 466)])).toMatch(/same note/i);
		expect(comparisonWarning([a, measure(48000, 440, 0, 0.08)])).toMatch(/level/i);
	});
});

it('matches the replay level of quiet and loud recordings and fades their edges', async () => {
	const { audition } = await import('$lib/audio/spectrum-input');
	const { decodeWavMono16 } = await import('$lib/audio/wav');
	for (const gain of [0.03, 0.5]) {
		const take = measure(48000, 349.23, 0.2, gain);
		const { samples, sampleRate } = decodeWavMono16(await audition(take).arrayBuffer());
		expect(sampleRate).toBe(48000);
		expect(samples.length).toBe(take.samples.length);
		expect(samples[0]).toBe(0);
		expect(samples.at(-1)).toBe(0);
		const meanSquare = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
		expect(10 * Math.log10(meanSquare)).toBeCloseTo(-21, 1);
	}
});
