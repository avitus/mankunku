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

	it('withholds a ranking across channels even at the same pitch and level', () => {
		const a = { ...measure(), inputKey: 'ua:1' };
		expect(comparisonWarning([a, { ...a, inputKey: 'ua:2' }])).toMatch(/different mic inputs/i);
		expect(comparisonWarning([a, { ...a }])).toBe('');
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

describe('live long tones', () => {
	for (const rate of [44100, 48000, 96000]) {
		it(`retains the low tenor B-flat fundamental at ${rate} Hz`, () => {
			const take = new SpectrumReader(rate, 'tenor-sax').push(tone(rate, 103.83, 0.5));
			expect(take?.hz).toBeCloseTo(103.83, 0);
			expect(take?.centroid).toBeCloseTo(103.83 * 3, -1);
		});
	}

	it('recognises a quiet sustained note and leaves its spectrum at the recorded level', () => {
		const quiet = measure(48000, 440, 0.5, 0.002);
		expect(quiet.levelDb).toBeLessThan(-50);
		expect(quiet.centroid).toBeCloseTo(1320, -1);
	});

	it('tracks a breathy soprano with light vibrato and isolated unclear frames', () => {
		let phase = 0, seed = 928;
		const samples = Float32Array.from({ length: 96000 }, (_, i) => {
			const time = i / 48000;
			phase += 2 * Math.PI * 349.23 * 2 ** (33 * Math.sin(2 * Math.PI * 5 * time) / 1200) / 48000;
			const noise = (seed = Math.imul(seed, 16807)) / 2 ** 31;
			if (i >= 2048 * 15 && i < 2048 * 16) return noise * 0.01;
			return 0.03 * (Math.sin(phase) + 0.6 * Math.sin(phase * 2) + 0.8 * noise);
		});
		const take = new SpectrumReader(48000).push(samples);
		expect(take).not.toBeNull();
		expect(Math.abs(take!.hz - 349.23)).toBeLessThan(3);
		expect(take!.levelDb).toBeLessThan(-25);
	});

	it('keeps a live spectrum even when the signal is outside the soprano range', () => {
		const reader = new SpectrumReader(48000);
		expect(reader.push(tone(48000, 110))).toBeNull();
		expect(reader.hz).toBe(0);
		expect(reader.db.length).toBeGreaterThan(100);
		expect(reader.feedback).toMatch(/110 Hz/);
	});

	it('does not combine separate half notes or a changing pitch into a long tone', () => {
		const reader = new SpectrumReader(48000);
		for (const hz of [440, 466, 440, 440]) {
			expect(reader.push(tone(48000, hz).slice(0, 36000))).toBeNull();
			if (hz === 440) expect(reader.push(new Float32Array(12000))).toBeNull();
		}
	});
});

describe('warmth', () => {
	it('matches the measured low and high energy and rewards a lower centroid', () => {
		const plain = measure();
		const rich = measure(48000, 440, 0.5);
		const bright = measure(48000, 440, 1);
		expect(plain.warmth).toBeCloseTo(100, 0);
		expect(rich.lowPercent).toBeCloseTo(80, 1);
		expect(rich.highPercent).toBeCloseTo(20, 1);
		expect(rich.warmth).toBeCloseTo(45 * (1 - Math.log2(3) / 3) + 30 * (1 - Math.sqrt(0.2)) + 20, 1);
		expect(bright.warmth).toBeLessThan(rich.warmth);
		expect(bright.warmth).toBeGreaterThan(0);
		expect(measure(48000, 440, 0.5, 0.02).warmth).toBeCloseTo(rich.warmth, 2);
	});

	it('groups the first three harmonics separately from the fourth at equal gain', () => {
		/** Both partials stay below the fixed 2.5 kHz band. */
		function partial(harmonic: number) {
			const samples = tone(48000, 349.23);
			for (let i = 0; i < samples.length; i++) samples[i] += 0.1 * Math.sin(2 * Math.PI * 349.23 * harmonic * i / 48000);
			return new SpectrumReader(48000).push(samples)!;
		}
		const third = partial(3), fourth = partial(4);
		expect(third.lowPercent).toBeCloseTo(100, 1);
		expect(fourth.lowPercent).toBeCloseTo(80, 1);
		expect(third.warmth).toBeGreaterThan(fourth.warmth);
	});

	it('keeps live and recorded readings aligned on either horn and clears invalid signals', () => {
		for (const horn of ['tenor-sax', 'soprano-sax'] as const) {
			const hz = horn === 'tenor-sax' ? 174.61 : 349.23;
			const samples = tone(48000, hz, 0.5);
			const reader = new SpectrumReader(48000, horn);
			const take = new SpectrumReader(48000, horn).push(samples)!;
			const frame = samples.slice(0, reader.size);
			expect(reader.snapshot(frame, 0)?.warmth).toBeCloseTo(take.warmth, 0);
			expect(reader.snapshot(new Float32Array(reader.size), 65)).toBeNull();
			expect(reader.snapshot(tone(48000, hz, 0, 1).subarray(0, reader.size), 130)).toBeNull();
			expect(reader.snapshot(frame, 195)?.warmth).toBeCloseTo(take.warmth, 0);
			expect(reader.progress).toBe(0);
		}
	});

	it('tracks changes past the recording limit and preserves the reference across breaths only on the same note', async () => {
		const { WarmthTracker } = await import('$lib/audio/spectrum-live');
		const tracker = new WarmthTracker();
		const start = measure(48000, 440, 0.5);
		const warm = measure();
		const changed = measure(48000, 349.23);
		let now = 0;
		/** Advance a sustained tone on the monitor clock. */
		function hold(tone: typeof start, count = 20) {
			let reading = null;
			for (let i = 0; i < count; i++) reading = tracker.update(tone, now += 70);
			return reading!;
		}
		expect(hold(start, 2)).toBeNull();
		expect(tracker.compare(hold(start))).toBe('At reference');
		expect(tracker.compare(hold(warm, 300))).toMatch(/warmer/);
		expect(tracker.update(null, now += 70)).toBeNull();
		expect(tracker.compare(hold(warm))).toMatch(/warmer/);
		expect(tracker.compare(hold({ ...warm, levelDb: -48 }))).toMatch(/volume/);
		expect(tracker.compare(hold(changed, 6))).toMatch(/Setting/);
		expect(tracker.compare(hold(changed))).toBe('At reference');
		expect(tracker.compare(hold(measure(48000, 349.23, 0.5)))).toMatch(/brighter/);
	});
});

describe('live spectrum window', () => {
	it('averages linear bins and power over the last 500 ms before computing the score', () => {
		const reader = new SpectrumReader(48000);
		// Both partials land exactly on FFT bins. One out of five windows has a seventh at half amplitude.
		const plain = tone(48000, 375).slice(0, reader.size);
		const bright = tone(48000, 375, 0.5).slice(0, reader.size);
		const seventh = 2625 / reader.binHz;
		const baseline = reader.snapshot(plain, 0)!;
		for (const ms of [65, 140, 245]) reader.snapshot(plain, ms);
		const blend = reader.snapshot(bright, 300)!;
		expect(reader.db[seventh]).toBeCloseTo(-20, 1);
		expect(blend.highPercent).toBeCloseTo(100 * 0.25 / 5.25, 1);
		expect(blend.warmth).toBeLessThan(baseline.warmth);
		expect(blend.warmth).toBeGreaterThan(measure(48000, 375, 0.5).warmth);
		for (const ms of [400, 620, 799]) reader.snapshot(plain, ms);
		expect(reader.db[seventh]).toBeGreaterThan(-20);
		expect(reader.snapshot(plain, 800)?.warmth).toBeCloseTo(baseline.warmth, 1);
		expect(reader.db[seventh]).toBe(-60);
	});

	it('drops old bins on silence, overload, a new note or a long gap', () => {
		const reader = new SpectrumReader(48000);
		const rich = tone(48000, 375, 0.5).slice(0, reader.size);
		const plain = tone(48000, 375).slice(0, reader.size);
		const invalid = [new Float32Array(reader.size), tone(48000, 375, 0, 1).slice(0, reader.size)];
		for (const sample of invalid) {
			reader.snapshot(rich, 0);
			expect(reader.snapshot(sample, 65)).toBeNull();
			expect(reader.snapshot(plain, 130)?.warmth).toBeCloseTo(100, 0);
		}
		reader.snapshot(rich, 200);
		expect(reader.snapshot(tone(48000, 500).slice(0, reader.size), 265)?.warmth).toBeCloseTo(100, 0);
		reader.snapshot(rich, 330);
		expect(reader.snapshot(plain, 1000)?.warmth).toBeCloseTo(100, 0);
	});
});
