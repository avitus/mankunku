/**
 * What a Listen check can work out from the first half of its capture is worked
 * out while the second half is still being recorded.
 *
 * Release PR #329, 2026-12-16: with the CPU shared, `speaker-room.spec.ts`
 * still missed the lamp after the deadline was put on the audio clock. All the
 * verifier's work waited for the end of the capture. The check of a silent cue
 * took 0.6–0.9 s and left the next one exactly the 0.4 s before the scoring
 * deadline, and a cue that needs a correction fitted to it could not be answered
 * in that. Two thirds of the cues that production verified needed more than the
 * saved calibration. The delay, the level and the fitted correction are read
 * from the first half alone; the second half only judges them.
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ fits: 0, samplesTransformed: 0 }));
vi.mock('$lib/audio/room-refinement', async (original) => {
	const real = await original<typeof import('$lib/audio/room-refinement')>();
	return {
		...real,
		/** The real fit, counted. */
		fitRoomCorrection: (...args: Parameters<typeof real.fitRoomCorrection>) => {
			work.fits++;
			return real.fitRoomCorrection(...args);
		}
	};
});
vi.mock('fft.js', async (original) => {
	const { default: Real } = await original<{ default: new (size: number) => Record<string, (...args: unknown[]) => unknown> & { size: number } }>();
	/** The real transform, counting the samples it goes over: a clock that no busy computer can move. */
	class Counted extends Real {
		/** Count, then run the real forward transform. */
		realTransform(...args: unknown[]): unknown { work.samplesTransformed += this.size; return super.realTransform(...args); }
		/** Count, then run the real inverse transform. */
		inverseTransform(...args: unknown[]): unknown { work.samplesTransformed += this.size; return super.inverseTransform(...args); }
	}
	return { default: Counted };
});

import { learnRoomSession, openingFrames, predictRoom, prepareOpening, verifyRoom, type RoomFilter, type RoomSamples, type RoomSession, type RoomTimingCheck } from '$lib/audio/room-filter';

const RATE = 44100;
const FRAMES = Math.round(RATE * 2.41);

/** Repeatable noise, as the e2e room plays. */
function noise(length: number, seed: number, level: number): Float32Array {
	return Float32Array.from({ length }, () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return level * (seed / 2147483648 - 1);
	});
}

/**
 * A stereo cue in a room that has changed since its calibration. `dulled` takes
 * the top off the speakers' return, so the saved response makes attacks louder
 * and only a corrected one verifies; 0 leaves the room as it was.
 */
function room(dulled: number): { filter: RoomFilter; samples: RoomSamples } {
	/** Sample `i` of a steady 173 Hz tone. */
	const tone = (i: number): number => 0.12 * Math.sin((2 * Math.PI * 173 * i) / RATE);
	const left = noise(FRAMES + RATE, 14893, 0.075).map((x, i) => x + tone(i));
	const right = noise(FRAMES + RATE, 991, 0.075).map((x, i) => x + tone(i));
	const taps = Math.round(RATE * 0.15);
	const filter = { left: new Float32Array(taps), right: new Float32Array(taps) };
	filter.left[Math.round(RATE * 0.045)] = 0.35;
	filter.right[Math.round(RATE * 0.073)] = 0.35;
	const returned = predictRoom(filter, left, right);
	let low = 0;
	const mic = returned.map((x) => {
		low += 0.22 * (x - low);
		return (1 - dulled) * x + dulled * low;
	});
	return { filter, samples: { rate: RATE, left: left.slice(RATE), right: right.slice(RATE), mic: mic.slice(RATE) } };
}
/** The samples of a capture in `[from, to)`. */
const part = (samples: RoomSamples, from: number, to?: number): RoomSamples => ({
	rate: samples.rate, mic: samples.mic.slice(from, to), left: samples.left.slice(from, to), right: samples.right.slice(from, to)
});
/** Verify in one piece, then in two, returning each answer and the work each left for after the capture. */
function bothWays(samples: RoomSamples, filter: RoomFilter, session?: RoomSession) {
	work.fits = work.samplesTransformed = 0;
	const whole = verifyRoom(samples, filter, session, true);
	const before = { ...work };
	const opening = prepareOpening(part(samples, 0, openingFrames(filter, FRAMES)), filter, session);
	const early = work.fits - before.fits;
	work.fits = work.samplesTransformed = 0;
	const split = verifyRoom(samples, filter, session, true, opening);
	return { whole, split, early, before, after: { ...work } };
}
/** The same verdict, to far better than any gate can tell. */
function expectSame(split: RoomTimingCheck | null, whole: RoomTimingCheck | null): void {
	expect(split).not.toBeNull();
	expect(split!).toMatchObject({ offset: whole!.offset, broadbandOffset: whole!.broadbandOffset, accepted: whole!.accepted, failure: whole!.failure });
	for (const key of ['gain', 'reduction', 'transientReduction', 'validationGain'] as const) expect(split![key]).toBeCloseTo(whole![key], 2);
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('the first half of a Listen capture', () => {
	it('settles a fitted correction before the capture ends', () => {
		const { filter, samples } = room(0.8);
		const { whole, split, early, before, after } = bothWays(samples, filter);
		expect(whole.check).toMatchObject({ accepted: true, initial: { failure: 'attacks' } });
		expect(before.fits).toBe(1);
		expectSame(split.check, whole.check);
		expect(split.correction).toBeDefined();
		expect(early).toBe(1);
		expect(after.fits).toBe(0);
		expect(after.samplesTransformed).toBeLessThan(before.samplesTransformed / 4);
	});

	it('settles the response learned on earlier cues the same way', () => {
		const { filter, samples } = room(0.8);
		const session = learnRoomSession(samples, filter, 0)!;
		const { whole, split, before, after } = bothWays(samples, filter, session);
		expect(whole.check).toMatchObject({ accepted: true, sessionCues: 1 });
		expectSame(split.check, whole.check);
		expect(split.check!.sessionCues).toBe(1);
		expect(after.samplesTransformed).toBeLessThan(before.samplesTransformed / 1.9);
	});

	it('fits nothing when the saved calibration already holds', () => {
		const { filter, samples } = room(0);
		const { whole, split, early, before, after } = bothWays(samples, filter);
		expect(whole.check).toMatchObject({ accepted: true, offset: 0 });
		expectSame(split.check, whole.check);
		expect(early).toBe(0);
		expect(after.samplesTransformed).toBeLessThan(before.samplesTransformed / 1.9);
	});

	it('judges on the second half: a room that changes there is still rejected', () => {
		const { filter, samples } = room(0.8);
		samples.mic.set(noise(FRAMES, 5, 0.1).subarray(openingFrames(filter, FRAMES)), openingFrames(filter, FRAMES));
		const { whole, split } = bothWays(samples, filter);
		expect(whole.check!.accepted).toBe(false);
		expectSame(split.check, whole.check);
		expect(split.correction).toBeUndefined();
	});

	it('reaches the verifier from the worklet while the rest is being recorded', async () => {
		const { filter, samples } = room(0.8);
		const opening = openingFrames(filter, FRAMES);
		// The real worklet, on a hand-turned clock.
		type Processor = { port: object; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };
		const parts: { data: Float32Array[]; frame: number }[] = [];
		let construct!: new (options: object) => Processor;
		const scope = {
			currentFrame: 0,
			registerProcessor: (_: string, ctor: typeof construct) => { construct = ctor; },
			AudioWorkletProcessor: class { port = { postMessage: (data: Float32Array[]) => parts.push({ data, frame: scope.currentFrame }) }; },
			Float32Array, Array, Math
		};
		runInNewContext(readFileSync(new URL('../../../src/lib/audio/room-calibration-worklet.js', import.meta.url), 'utf8'), scope);
		const start = 300;
		const node = new construct({ processorOptions: { start, frames: FRAMES, opening } });
		/** One 128-sample render block of `x` at context frame `at`. */
		const block = (x: Float32Array, at: number): Float32Array => Float32Array.from({ length: 128 }, (_, i) => x[at + i - start] ?? 0);
		let running = true;
		for (; running; scope.currentFrame += 128) {
			const at = scope.currentFrame;
			running = node.process([[block(samples.mic, at)], [block(samples.left, at), block(samples.right, at)]], [[new Float32Array(128)]]);
		}
		expect(parts.map((p) => p.data[0].length)).toEqual([opening, FRAMES - opening]);
		expect(parts[0].frame).toBeLessThanOrEqual(start + opening);
		for (const [channel, side] of (['mic', 'left', 'right'] as const).entries()) {
			const joined = [...parts[0].data[channel], ...parts[1].data[channel]];
			expect(joined.every((x, i) => x === samples[side][i])).toBe(true);
		}

		// The real worker, fed those two parts.
		const replies: { check?: RoomTimingCheck; correction?: RoomFilter; samples?: RoomSamples }[] = [];
		const self: { onmessage?: (event: { data: object }) => void; postMessage: (data: object) => void } = { postMessage: (data) => replies.push(data) };
		vi.stubGlobal('self', self);
		await import('$lib/audio/room-calibration-worker');
		/** A capture part as the page posts it to the worker. */
		const message = ([mic, left, right]: Float32Array[]): object => ({ mic, left, right, rate: RATE, filter });
		work.fits = 0;
		self.onmessage!({ data: { ...message(parts[0].data), opening: true } });
		expect(replies).toEqual([]);
		expect(work.fits).toBe(1);
		self.onmessage!({ data: { ...message(parts[1].data), retryClosing: true } });
		expect(work.fits).toBe(1);
		expect(replies).toHaveLength(1);
		expect(replies[0].check).toMatchObject({ accepted: true });
		expect(replies[0].samples!.mic).toEqual(samples.mic);
	});
});
