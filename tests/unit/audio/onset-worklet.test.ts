import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	ENERGY_SMOOTHING,
	ONSET_THRESHOLD,
	MIN_ONSET_INTERVAL,
	SILENCE_THRESHOLD,
	SETTLE_FRAMES,
	SILENCE_DECAY,
	BLOCK_SIZE,
	PLACEMENT_MAJORITY,
	createOnsetState,
	createPlacementState,
	judgePlacementBlock,
	processOnsetFrame,
	type PlacementState
} from '$lib/audio/onset-core';

/**
 * Tests for the onset detection algorithm.
 *
 * The AudioWorkletProcessor wrapper in `onset-worklet.ts` can't be
 * instantiated in node, but its entire algorithm lives in `onset-core.ts`
 * as pure functions. We exercise those directly.
 */

const SR = 44100;

/** Create a frame of silence */
function silentFrame(size = 128): Float32Array {
	return new Float32Array(size);
}

/** Create a frame with constant amplitude */
function constantFrame(amplitude: number, size = 128): Float32Array {
	const frame = new Float32Array(size);
	frame.fill(amplitude);
	return frame;
}

/** MIN_ONSET_INTERVAL in samples, as the detector counts it. */
const INTERVAL = Math.round(MIN_ONSET_INTERVAL * SR);

/** One block of `samples` from `start` through one placement: the detector as it stood before 2026-12-17. `time` is the block's end in seconds. */
function placementBlock(samples: Float32Array, start: number, state: PlacementState, time: number): boolean {
	let hfc = 0;
	let energy = 0;
	for (let i = 0; i < BLOCK_SIZE; i++) {
		const s = samples[start + i];
		energy += s * s;
		hfc += Math.abs(s) * (i + 1);
	}
	return judgePlacementBlock(energy / BLOCK_SIZE, hfc / BLOCK_SIZE, state, Math.round(time * SR), INTERVAL);
}

/** Evaluate the first block of the frame at the supplied time. */
function block(frame: Float32Array, state: PlacementState, time: number): boolean {
	return placementBlock(frame, 0, state, time);
}

/** Every onset the detector finds in `samples`, fed a render quantum at a time, on the samples' own clock. */
function onsetsIn(samples: Float32Array, lead = 0): number[] {
	const state = createOnsetState(SR);
	const out: number[] = [];
	for (let start = 0; start + BLOCK_SIZE <= samples.length; start += BLOCK_SIZE) {
		const event = processOnsetFrame(samples.subarray(start, start + BLOCK_SIZE), state, (start + BLOCK_SIZE) / SR);
		if (event) out.push(event.time + lead);
	}
	return out;
}

/** The onsets one placement finds: the detector reading blocks that start `placement` samples in. */
function placementOnsets(samples: Float32Array, placement: number): number[] {
	const state = createPlacementState();
	const out: number[] = [];
	for (let start = placement; start + BLOCK_SIZE <= samples.length; start += BLOCK_SIZE) {
		const time = (start + BLOCK_SIZE) / SR;
		if (placementBlock(samples, start, state, time)) out.push(time);
	}
	return out;
}

/**
 * A low D (147 Hz, one cycle 300 samples, over two blocks) with a
 * reed-like pulse in each cycle, which swells by `gain` over 25 ms from
 * 0.3 s. A block holds less than half a cycle, so its level depends on
 * whether the pulse fell in it.
 */
function swellingLowNote(gain: number): Float32Array {
	const samples = new Float32Array(Math.round(0.6 * SR));
	for (let i = 0; i < samples.length; i++) {
		const t = i / SR;
		let wave = 0;
		for (let h = 1; h <= 10; h++) wave += Math.cos(2 * Math.PI * h * 147 * t) / 10;
		const level = t < 0.3 ? 1 : t < 0.325 ? 1 + ((gain - 1) * (t - 0.3)) / 0.025 : gain;
		samples[i] = 0.24 * level * wave;
	}
	return samples;
}

/** Whether a list of onsets holds one in the swell. */
const inSwell = (onsets: number[]): boolean => onsets.some((t) => t > 0.29 && t < 0.36);

// ─── Tests ────────────────────────────────────────────────────

describe('onset detection at one block placement', () => {
	describe('silence handling', () => {
		it('does not trigger onset on silence', () => {
			const state = createPlacementState();
			for (let i = 0; i < 20; i++) {
				expect(block(silentFrame(), state, i * 0.003)).toBe(false);
			}
		});

		it('decays smoothed energy during silence', () => {
			const state = createPlacementState();
			state.smoothedEnergy = 1.0;
			state.frameCount = 10;

			block(silentFrame(), state, 0);
			expect(state.smoothedEnergy).toBeCloseTo(0.95, 2);

			block(silentFrame(), state, 0.003);
			expect(state.smoothedEnergy).toBeLessThan(0.95);
		});
	});

	describe('EMA settling', () => {
		it('does not trigger onsets during first 5 frames', () => {
			const state = createPlacementState();
			const loud = constantFrame(0.5);

			for (let i = 0; i < 5; i++) {
				expect(block(loud, state, i * 0.003)).toBe(false);
			}
			expect(state.frameCount).toBe(5);
		});

		it('sets smoothedEnergy to HFC during settling period', () => {
			const state = createPlacementState();
			const frame = constantFrame(0.1);

			block(frame, state, 0);
			expect(state.smoothedEnergy).toBeGreaterThan(0);
		});
	});

	describe('onset triggering', () => {
		it('detects onset when energy jumps after quiet period', () => {
			const state = createPlacementState();
			// Amplitude must produce energy above SILENCE_THRESHOLD (0.001)
			// 0.04^2 = 0.0016 > 0.001
			const quiet = constantFrame(0.04);
			const loud = constantFrame(0.3);

			// Settle with quiet frames
			for (let i = 0; i < 10; i++) {
				block(quiet, state, i * 0.003);
			}

			// Loud frame should trigger onset
			expect(block(loud, state, 0.1)).toBe(true);
		});

		it('respects cooldown between onsets', () => {
			const state = createPlacementState();
			const quiet = constantFrame(0.04);
			const loud = constantFrame(0.5);

			// Settle
			for (let i = 0; i < 10; i++) {
				block(quiet, state, i * 0.003);
			}

			// First onset
			expect(block(loud, state, 0.1)).toBe(true);

			// Reset EMA to something low so ratio would be high again
			state.smoothedEnergy = 0.001;

			// Too soon — within MIN_ONSET_INTERVAL (60ms)
			expect(block(loud, state, 0.12)).toBe(false);

			// After cooldown
			state.smoothedEnergy = 0.001;
			expect(block(loud, state, 0.2)).toBe(true);
		});

		it('does not trigger when ratio is below threshold', () => {
			const state = createPlacementState();
			const steady = constantFrame(0.1);

			// Settle with same volume
			for (let i = 0; i < 10; i++) {
				block(steady, state, i * 0.003);
			}

			// Same volume frame — ratio should be ~1, well below threshold of 3
			expect(block(steady, state, 0.1)).toBe(false);
			expect(ONSET_THRESHOLD).toBeGreaterThan(1);
		});
	});
});

describe('onset detection at every placement at once', () => {
	it('returns null for empty input', () => {
		const state = createOnsetState(SR);
		expect(processOnsetFrame(new Float32Array(0), state, 0)).toBeNull();
	});

	it('finds nothing in silence or in a steady level', () => {
		expect(onsetsIn(new Float32Array(SR))).toEqual([]);
		// The first blocks of a stream settle each placement and find nothing.
		expect(onsetsIn(constantFrame(0.1, SR))).toEqual([]);
	});

	it('finds an attack once, on the sample that completes the majority', () => {
		const samples = constantFrame(0.04, SR);
		const attack = Math.round(0.5 * SR);
		samples.fill(0.4, attack);
		const onsets = onsetsIn(samples);
		expect(onsets).toHaveLength(1);
		// Each placement finds it in the block that first holds enough of it;
		// the 65th does so within a block of the attack.
		expect(onsets[0]).toBeGreaterThan(attack / SR);
		expect(onsets[0]).toBeLessThan((attack + BLOCK_SIZE) / SR);
		// The time is a sample's, not a block boundary's.
		expect(Number.isInteger(Math.round(onsets[0] * SR * 1e6) / 1e6)).toBe(true);
	});

	it('finds two notes separated by silence, and not the second inside the cooldown', () => {
		const samples = new Float32Array(SR);
		const first = Math.round(0.2 * SR);
		samples.fill(0.3, first, Math.round(0.4 * SR));
		samples.fill(0.3, Math.round(0.7 * SR));
		const onsets = onsetsIn(samples);
		expect(onsets).toHaveLength(2);
		expect(onsets[1] - onsets[0]).toBeCloseTo(0.5, 2);

		// A second jump 30 ms after the first belongs to the same onset.
		const close = constantFrame(0.04, SR);
		close.fill(0.2, first, first + Math.round(0.03 * SR));
		close.fill(0.9, first + Math.round(0.03 * SR));
		expect(MIN_ONSET_INTERVAL).toBeGreaterThan(0.03);
		expect(onsetsIn(close)).toHaveLength(1);
	});

	/**
	 * What the detector was changed for (2026-12-17). On a low note a block
	 * is shorter than a cycle, so whether a swell reaches the threshold at
	 * one placement depends on where its blocks fall.
	 */
	describe('a swell on a low note', () => {
		const gains = [1.3, 1.5, 1.7, 2, 2.5, 4];
		const takes = gains.map((gain) => {
			const samples = swellingLowNote(gain);
			let finding = 0;
			for (let p = 0; p < BLOCK_SIZE; p++) if (inSwell(placementOnsets(samples, p))) finding++;
			return { gain, samples, finding };
		});

		it('one placement answers differently from another on the same samples', () => {
			// Without this the tests below could not fail.
			const split = takes.filter((take) => take.finding > 0 && take.finding < BLOCK_SIZE);
			expect(split.length).toBeGreaterThan(0);
			// And the swells cover both sides of the majority.
			expect(takes.some((take) => take.finding > PLACEMENT_MAJORITY * BLOCK_SIZE)).toBe(true);
			expect(takes.some((take) => take.finding <= PLACEMENT_MAJORITY * BLOCK_SIZE)).toBe(true);
		});

		it.each(takes)('gain $gain: an onset exactly when more than half the placements find one ($finding of 128)', ({ samples, finding }) => {
			expect(inSwell(onsetsIn(samples))).toBe(finding > PLACEMENT_MAJORITY * BLOCK_SIZE);
		});

		it.each(takes)('gain $gain: the same onsets wherever the blocks fall', ({ samples }) => {
			// Past the first tenth of a second, where a stream that starts later
			// has not settled yet.
			/** Exclude detections during the first tenth of a second of warmup. */
			const settled = (onsets: number[]) => onsets.filter((t) => t > 0.1);
			const reference = settled(onsetsIn(samples));
			for (const skip of [1, 19, 38, 57, 76, 100, 127, 147, 294, 441, 588]) {
				const shifted = settled(onsetsIn(samples.subarray(skip), skip / SR));
				expect(shifted, `skip ${skip}`).toHaveLength(reference.length);
				shifted.forEach((t, i) => expect(t, `skip ${skip}`).toBeCloseTo(reference[i], 6));
			}
		});
	});

	it('gives the same onsets however the samples are handed over', () => {
		const samples = swellingLowNote(4);
		const whole = onsetsIn(samples);
		const state = createOnsetState(SR);
		const out: number[] = [];
		// Uneven pieces, as a host with another quantum would hand them.
		const sizes = [128, 64, 200, 1, 512, 77];
		let start = 0;
		for (let k = 0; start < samples.length; k++) {
			const end = Math.min(samples.length, start + sizes[k % sizes.length]);
			const event = processOnsetFrame(samples.subarray(start, end), state, end / SR);
			if (event) out.push(event.time);
			start = end;
		}
		expect(out).toHaveLength(whole.length);
		out.forEach((t, i) => expect(t).toBeCloseTo(whole[i], 9));
	});
});

/**
 * The worklet is plain JS that Vite ships as a raw asset, so it cannot
 * import onset-core.ts — it re-declares the algorithm, and every doc says the
 * two are "kept in sync". A drift only ever fails in a browser, so pin the
 * sync here, on the source text.
 */
describe('onset-worklet.js stays in sync with onset-core.ts', () => {
	const audioDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'lib', 'audio');
	const worklet = readFileSync(join(audioDir, 'onset-worklet.js'), 'utf8');
	const core = readFileSync(join(audioDir, 'onset-core.ts'), 'utf8');

	it('declares the same eight constants', () => {
		/** The numeric value of a top-level `const NAME = …;` in the worklet source. */
		const constant = (name: string): number => {
			const m = worklet.match(new RegExp(`^const ${name} = ([^;]+);`, 'm'));
			expect(m, `${name} missing from the worklet`).not.toBeNull();
			return Number(m![1]);
		};
		expect(constant('ENERGY_SMOOTHING')).toBe(ENERGY_SMOOTHING);
		expect(constant('ONSET_THRESHOLD')).toBe(ONSET_THRESHOLD);
		expect(constant('MIN_ONSET_INTERVAL')).toBe(MIN_ONSET_INTERVAL);
		expect(constant('SILENCE_THRESHOLD')).toBe(SILENCE_THRESHOLD);
		expect(constant('SETTLE_FRAMES')).toBe(SETTLE_FRAMES);
		expect(constant('SILENCE_DECAY')).toBe(SILENCE_DECAY);
		expect(constant('BLOCK_SIZE')).toBe(BLOCK_SIZE);
		expect(constant('PLACEMENT_MAJORITY')).toBe(PLACEMENT_MAJORITY);
	});

	it.each(['createPlacementState', 'createOnsetState', 'judgePlacementBlock', 'processOnsetFrame'])(
		're-implements %s token for token (types and comments aside)',
		(name) => {
			/** The brace-balanced body of the function in either source text. */
			const bodyOf = (src: string): string => {
				const start = src.indexOf(`function ${name}(`);
				expect(start).toBeGreaterThanOrEqual(0);
				// Past the parameter list, so a default value or a type in it is not taken for the body.
				let depth = 0;
				let close = -1;
				for (let i = src.indexOf('(', start); i < src.length; i++) {
					if (src[i] === '(') depth++;
					else if (src[i] === ')' && --depth === 0) {
						close = i;
						break;
					}
				}
				const open = src.indexOf('{', close);
				depth = 0;
				for (let i = open; i < src.length; i++) {
					if (src[i] === '{') depth++;
					else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
				}
				throw new Error('unbalanced braces');
			};
			/** Strip comments, the TS annotations and whitespace so the two bodies compare token for token. */
			const normalize = (body: string): string =>
				body
					.replace(/\/\*[\s\S]*?\*\//g, '')
					.replace(/\/\/[^\n]*/g, '')
					.replace(/:\s*(Float32Array|OnsetState|PlacementState|number|boolean|OnsetEvent \| null)\b/g, '')
					.replace(/\s+/g, ' ')
					.trim();
			expect(normalize(bodyOf(worklet))).toBe(normalize(bodyOf(core)));
		}
	);

	it('hands the detector the context sample rate and the time at the end of each block', () => {
		expect(worklet).toContain('createOnsetState(sampleRate)');
		expect(worklet).toContain('processOnsetFrame(input, this.state, currentTime + input.length / sampleRate)');
	});
});
