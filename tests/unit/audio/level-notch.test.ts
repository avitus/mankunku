import { describe, it, expect } from 'vitest';
import {
	findLevelNotches,
	findUpperNotches,
	isTonguedNotch,
	NOTCH_CLEAR_DB,
	NOTCH_SLIGHT_DB,
	UPPER_NOTCH_DB,
	UPPER_NOTCH_MIN_WIDTH,
	type LevelNotch
} from '$lib/audio/level-notch';
import { replaySamples } from '$lib/audio/replay';

const RATE = 44100;
const PITCH = 220;

/** A reed-like tone: ten partials falling off, with a gain curve over time. */
function tone(seconds: number, gain: (t: number) => number = () => 1, pitch = PITCH): Float32Array {
	const out = new Float32Array(Math.round(seconds * RATE));
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		let v = 0;
		for (let h = 1; h <= 10; h++) v += Math.sin(2 * Math.PI * pitch * h * t + h) / h;
		out[i] = 0.2 * v * gain(t);
	}
	return out;
}

/** A gain that dips `db` under 1 around `at`, a raised cosine `width` seconds wide. */
function notchGain(at: number, db: number, width: number) {
	const floor = 10 ** (-db / 20);
	return (t: number) => {
		const x = Math.abs(t - at) / (width / 2);
		return x >= 1 ? 1 : 1 - (1 - floor) * 0.5 * (1 + Math.cos(Math.PI * x));
	};
}

/** A burst of noise, all of it far over the horn's band unless `broadband`. */
function addClick(samples: Float32Array, at: number, level: number, broadband = false): Float32Array {
	const out = Float32Array.from(samples);
	const start = Math.round(at * RATE);
	let seed = 12345;
	let previous = 0;
	for (let i = 0; i < Math.round(0.004 * RATE); i++) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		const noise = seed / 0x3fffffff - 1;
		// The first difference of noise sits at the top of the spectrum.
		out[start + i] += level * (broadband ? noise : (noise - previous) / 2);
		previous = noise;
	}
	return out;
}

const whole = { start: 0.1, end: 1.4, frequency: PITCH };

describe('findLevelNotches: the level of the horn band, followed in the samples', () => {
	it('finds no notch in a steady tone', () => {
		expect(findLevelNotches(tone(1.5), RATE, [whole])).toEqual([]);
	});

	it('finds a 6 dB notch of 40 ms where it is and as deep as it is', () => {
		const [notch, ...rest] = findLevelNotches(tone(1.5, notchGain(0.7, 6, 0.08)), RATE, [whole]);
		expect(rest).toEqual([]);
		expect(notch.time).toBeCloseTo(0.7, 2);
		expect(notch.depth).toBeGreaterThan(5);
		expect(notch.depth).toBeLessThan(6.5);
		expect(notch.width).toBeGreaterThan(0.025);
		expect(notch.width).toBeLessThan(0.06);
		expect(notch.toneBefore).toBeGreaterThan(0.98);
		expect(notch.toneAfter).toBeGreaterThan(0.98);
		expect(Math.abs(notch.step)).toBeLessThan(0.5);
	});

	it('reads the same notch wherever the first sample falls', () => {
		const samples = tone(1.5, notchGain(0.7, 6, 0.08));
		const reference = findLevelNotches(samples, RATE, [whole])[0];
		for (const skip of [147, 294, 441, 588]) {
			const lead = skip / RATE;
			const [notch] = findLevelNotches(samples.subarray(skip), RATE, [{ ...whole, start: whole.start - lead, end: whole.end - lead }]);
			expect(Math.abs(notch.depth - reference.depth)).toBeLessThan(0.2);
			expect(Math.abs(notch.time + lead - reference.time)).toBeLessThan(0.002);
		}
	});

	it('reads the same notch when the stretch starts or ends a frame apart', () => {
		const samples = tone(1.5, notchGain(0.7, 6, 0.08));
		const reference = findLevelNotches(samples, RATE, [whole])[0];
		for (const shift of [-0.017, 0.017]) {
			const [notch] = findLevelNotches(samples, RATE, [{ ...whole, start: whole.start + shift, end: whole.end + shift }]);
			expect(Math.abs(notch.depth - reference.depth)).toBeLessThan(0.2);
			expect(Math.abs(notch.time - reference.time)).toBeLessThan(0.002);
		}
	});

	it('does not take a click over the band for a notch', () => {
		expect(findLevelNotches(addClick(tone(1.5), 0.7, 1.5), RATE, [whole])).toEqual([]);
	});

	it('reports the transient a click leaves on a notch, and none on a notch alone', () => {
		const notched = tone(1.5, notchGain(0.7, 2.5, 0.07));
		const [alone] = findLevelNotches(notched, RATE, [whole]);
		const [under] = findLevelNotches(addClick(notched, 0.698, 0.6, true), RATE, [whole]);
		expect(alone.transient).toBeGreaterThan(0.95);
		expect(under.transient).toBeLessThan(0.75);
		expect(under.transientBase).toBeGreaterThan(0.95);
	});

	it('does not report a note that fades and stays down', () => {
		const fading = tone(1.5, (t) => (t < 0.7 ? 1 : Math.max(0.05, 1 - (t - 0.7) * 8)));
		expect(findLevelNotches(fading, RATE, [whole]).filter(isTonguedNotch)).toEqual([]);
	});

	it('does not report audio the stream lost', () => {
		const samples = tone(1.5);
		samples.fill(0, Math.round(0.7 * RATE), Math.round(0.71 * RATE));
		expect(findLevelNotches(samples, RATE, [whole])).toEqual([]);
	});

	it('judges nothing within a tenth of a second of a stretch end', () => {
		const samples = tone(1.5, notchGain(0.7, 6, 0.08));
		expect(findLevelNotches(samples, RATE, [{ start: 0.1, end: 0.75, frequency: PITCH }])).toEqual([]);
		expect(findLevelNotches(samples, RATE, [{ start: 0.65, end: 1.4, frequency: PITCH }])).toEqual([]);
	});

	it('leaves 3 dB of vibrato alone', () => {
		const vibrato = tone(1.5, (t) => 10 ** ((1.5 * Math.sin(2 * Math.PI * 5 * t)) / 20));
		expect(findLevelNotches(vibrato, RATE, [whole]).filter(isTonguedNotch)).toEqual([]);
	});
});

/**
 * A reed-like tone at 350 Hz whose partials from the third up follow `high`
 * and the first two `low`: a tongue resting on the reed takes the high ones
 * first, and the band's filter still passes some of what lies under 1.5 kHz.
 */
function twoBandTone(seconds: number, high: (t: number) => number, low: (t: number) => number = () => 1): Float32Array {
	const pitch = 350;
	const out = new Float32Array(Math.round(seconds * RATE));
	for (let i = 0; i < out.length; i++) {
		const t = i / RATE;
		let v = 0;
		for (let h = 1; h <= 12; h++) v += (Math.sin(2 * Math.PI * pitch * h * t + h) / h) * (h >= 3 ? high(t) : low(t));
		out[i] = 0.2 * v;
	}
	return out;
}

describe('findUpperNotches: the level above 1.5 kHz, followed in the samples', () => {
	const stretch = { start: 0.1, end: 1.4, frequency: 350 };

	it('finds no notch in a steady tone', () => {
		expect(findUpperNotches(twoBandTone(1.5, () => 1), RATE, [stretch])).toEqual([]);
	});

	it('finds the high partials falling 12 dB and coming back while the note holds its level', () => {
		const samples = twoBandTone(1.5, notchGain(0.7, 12, 0.08));
		const [notch, ...rest] = findUpperNotches(samples, RATE, [stretch]);
		expect(rest).toEqual([]);
		expect(notch.upper).toBe(true);
		expect(notch.time).toBeCloseTo(0.7, 2);
		expect(notch.depth).toBeGreaterThan(10);
		expect(notch.depth).toBeLessThan(12.5);
		expect(notch.width).toBeGreaterThan(0.025);
		expect(notch.width).toBeLessThan(0.06);
		expect(Math.abs(notch.step)).toBeLessThan(0.5);
		expect(isTonguedNotch(notch)).toBe(true);
		// The level of the whole band hardly moves: no level notch is a tongue there.
		expect(findLevelNotches(samples, RATE, [stretch]).filter(isTonguedNotch)).toEqual([]);
	});

	it('reads the same notch wherever the first sample falls', () => {
		const samples = twoBandTone(1.5, notchGain(0.7, 12, 0.08));
		const reference = findUpperNotches(samples, RATE, [stretch])[0];
		for (const skip of [147, 294, 441, 588]) {
			const lead = skip / RATE;
			const [notch] = findUpperNotches(samples.subarray(skip), RATE, [{ ...stretch, start: stretch.start - lead, end: stretch.end - lead }]);
			expect(Math.abs(notch.depth - reference.depth)).toBeLessThan(0.3);
			expect(Math.abs(notch.time + lead - reference.time)).toBeLessThan(0.003);
		}
	});

	it('reports a shallower dip of the high partials, which is no tongue', () => {
		const [notch] = findUpperNotches(twoBandTone(1.5, notchGain(0.7, 7, 0.08)), RATE, [stretch]);
		expect(notch.depth).toBeGreaterThan(6);
		expect(notch.depth).toBeLessThan(UPPER_NOTCH_DB);
		expect(isTonguedNotch(notch)).toBe(false);
	});

	it('does not take a note that is ending for a tongue', () => {
		// The high partials dip and come back while the whole note falls 12 dB and stays there.
		/** Drop both bands by 12 dB at the start of the release. */
		const ending = (t: number) => (t < 0.7 ? 1 : 0.25);
		const samples = twoBandTone(1.5, (t) => notchGain(0.7, 12, 0.08)(t) * ending(t), ending);
		expect(findUpperNotches(samples, RATE, [stretch]).filter(isTonguedNotch)).toEqual([]);
	});

	it('judges nothing within a tenth of a second of a stretch end', () => {
		const samples = twoBandTone(1.5, notchGain(0.7, 12, 0.08));
		expect(findUpperNotches(samples, RATE, [{ ...stretch, end: 0.75 }])).toEqual([]);
		expect(findUpperNotches(samples, RATE, [{ ...stretch, start: 0.65 }])).toEqual([]);
	});
});

describe('isTonguedNotch', () => {
	/** A clear notch in a clean tone, with the given measures changed. */
	const notch = (over: Partial<LevelNotch>): LevelNotch => ({
		time: 1, depth: 7, width: 0.04, step: 0, level: 0, toneBefore: 0.99, toneAfter: 0.99,
		transient: 0.98, transientBase: 0.99, ...over
	});

	it('takes a clear notch in a note', () => {
		expect(isTonguedNotch(notch({ depth: NOTCH_CLEAR_DB }))).toBe(true);
		expect(isTonguedNotch(notch({ depth: NOTCH_CLEAR_DB - 0.1 }))).toBe(false);
	});

	it('takes a slight notch only under a transient, and only at a tongue\'s length', () => {
		const slight = { depth: NOTCH_SLIGHT_DB + 0.3, width: 0.035, transient: 0.4 };
		expect(isTonguedNotch(notch(slight))).toBe(true);
		expect(isTonguedNotch(notch({ ...slight, transient: 0.81 }))).toBe(false); // a wobble, nothing on it
		expect(isTonguedNotch(notch({ ...slight, width: 0.012 }))).toBe(false); // a kick on a held note
		expect(isTonguedNotch(notch({ ...slight, width: 0.09 }))).toBe(false); // a breath pulse
		expect(isTonguedNotch(notch({ ...slight, depth: NOTCH_SLIGHT_DB - 0.1 }))).toBe(false);
		expect(isTonguedNotch(notch({ ...slight, transientBase: 0.9 }))).toBe(false); // a tone already broken
	});

	it('takes a notch of the upper band by that band\'s own line and length', () => {
		const upper = { upper: true as const, depth: UPPER_NOTCH_DB, width: UPPER_NOTCH_MIN_WIDTH };
		expect(isTonguedNotch(notch(upper))).toBe(true);
		expect(isTonguedNotch(notch({ ...upper, depth: UPPER_NOTCH_DB - 0.1 }))).toBe(false); // the ripple after a tongue
		expect(isTonguedNotch(notch({ ...upper, width: 0.004 }))).toBe(false); // a blip
		expect(isTonguedNotch(notch({ ...upper, step: -8 }))).toBe(false); // the note is ending
		expect(isTonguedNotch(notch({ ...upper, toneAfter: 0.5 }))).toBe(false);
	});

	it('refuses a notch that is not in a note', () => {
		expect(isTonguedNotch(notch({ toneBefore: 0.7 }))).toBe(false);
		expect(isTonguedNotch(notch({ toneAfter: 0.5 }))).toBe(false);
		expect(isTonguedNotch(notch({ step: -8 }))).toBe(false); // the note is ending
		expect(isTonguedNotch(notch({ level: -14 }))).toBe(false); // a tail already
	});
});

describe('replaySamples: notches ride with the readings', () => {
	it('puts a tongued notch on the readings\' clock, the same at every frame phase', async () => {
		const samples = tone(1.5, notchGain(0.7, 8, 0.08));
		const times: number[] = [];
		for (const skip of [0, 294, 588]) {
			for (const windowAnchor of [undefined, 'end'] as const) {
				const replay = await replaySamples(samples.subarray(skip), RATE, { windowAnchor });
				const tongued = replay.notches.filter(isTonguedNotch);
				expect(tongued).toHaveLength(1);
				// Back onto the samples' clock: half a window from the stamp.
				const centre = ((windowAnchor === 'end' ? -1 : 1) * 4096) / RATE / 2;
				times.push(tongued[0].time + centre + skip / RATE);
				expect(tongued[0].stretchEnd).toBeGreaterThan(tongued[0].time);
			}
		}
		for (const time of times) expect(Math.abs(time - 0.7)).toBeLessThan(0.004);
	});

	it('hands on a notch of the upper band beside the level\'s, marked', async () => {
		const replay = await replaySamples(twoBandTone(1.5, notchGain(0.7, 12, 0.08)), RATE);
		const tongued = replay.notches.filter(isTonguedNotch);
		expect(tongued).toHaveLength(1);
		expect(tongued[0].upper).toBe(true);
		expect(Math.abs(tongued[0].time + 4096 / RATE / 2 - 0.7)).toBeLessThan(0.004);
	});

	it('reports none on a held tone', async () => {
		const replay = await replaySamples(tone(1.5), RATE);
		expect(replay.notches).toEqual([]);
	});
});
