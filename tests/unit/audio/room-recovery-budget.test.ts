/**
 * A delayed speaker return must be settled before the verifier spends its
 * budget fitting a correction to it.
 *
 * Release PR #327, 2026-12-14: `speaker-room.spec.ts`'s delayed ear-training
 * take timed out on every CI attempt. The Listen check has 0.4 s between the
 * end of its capture and the scoring deadline. With the return 80 ms late, the
 * near-calibration check found a pitched alignment worth 1.3 dB, so the
 * verifier fitted a cue-local correction to the whole cue and another to its
 * closing half before it tried the delayed return at all: 248-282 ms in the
 * sandbox beside one other browser, of which the recovery itself was 29 ms,
 * and over the deadline on CI.
 */
import { describe, expect, it, vi } from 'vitest';

const fits = vi.hoisted(() => ({ calls: 0 }));
vi.mock('$lib/audio/room-refinement', async (original) => {
	const real = await original<typeof import('$lib/audio/room-refinement')>();
	return {
		...real,
		/** The real fit, counted. */
		fitRoomCorrection: (...args: Parameters<typeof real.fitRoomCorrection>) => {
			fits.calls++;
			return real.fitRoomCorrection(...args);
		}
	};
});

import { predictRoom, verifyRoom, type RoomFilter, type RoomSamples } from '$lib/audio/room-filter';

const RATE = 44100;
/** The capture a three-second Listen leaves room for. */
const CAPTURE_SECONDS = 2.41;

/**
 * The e2e room: two speaker paths of equal level, and a band of looped noise
 * under a steady pitch, which is what gives a wrong delay something to cancel.
 */
function room(): { filter: RoomFilter; capture: (lag: number) => RoomSamples } {
	const frames = Math.round(RATE * CAPTURE_SECONDS);
	const loop = new Float32Array(RATE);
	let seed = 14893;
	for (let i = 0; i < RATE; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		loop[i] = 0.22 * (seed / 2147483648 - 1);
	}
	const band = Float32Array.from(
		{ length: frames + RATE },
		(_, i) => loop[i % RATE] + 0.3 * Math.sin((2 * Math.PI * 173 * i) / RATE)
	);
	const filter = {
		left: new Float32Array(Math.round(RATE * 0.15)),
		right: new Float32Array(Math.round(RATE * 0.15))
	};
	filter.left[Math.round(RATE * 0.045)] = 0.35;
	filter.right[Math.round(RATE * 0.073)] = 0.35;
	const returned = predictRoom(filter, band, band);
	/** What the microphone hears when the speakers' return arrives `lag` frames late. */
	const capture = (lag: number): RoomSamples => ({
		rate: RATE,
		left: band.subarray(RATE, RATE + frames),
		right: band.subarray(RATE, RATE + frames),
		mic: returned.slice(RATE - lag, RATE - lag + frames)
	});
	return { filter, capture };
}

describe('delayed speaker return and the verification budget', () => {
	it('recovers an 80 ms delay without first fitting a correction to it', () => {
		const { filter, capture } = room();
		const lag = Math.round(RATE * 0.08);
		fits.calls = 0;
		const result = verifyRoom(capture(lag), filter, undefined, true);
		expect(result.check).toMatchObject({ accepted: true, offset: lag, recoveredDelaySamples: lag });
		expect(result.correction).toBeUndefined();
		expect(fits.calls).toBe(0);
	});

	it('holds the premise: near calibration, that delayed cue is worth fitting', () => {
		// With too little audio to nominate a delay, the same return goes down
		// the near-calibration path, and that path fits a correction. So the
		// test above fails when the recovery comes last.
		const { filter, capture } = room();
		const full = capture(Math.round(RATE * 0.08));
		const frames = Math.round(RATE * 1.9);
		const short = { rate: RATE, mic: full.mic.subarray(0, frames), left: full.left.subarray(0, frames), right: full.right.subarray(0, frames) };
		fits.calls = 0;
		const result = verifyRoom(short, filter, undefined, true);
		expect(result.check?.recoveredDelaySamples).toBeUndefined();
		expect(fits.calls).toBeGreaterThan(0);
	});

	it('leaves a return near calibration to the ordinary check', () => {
		const { filter, capture } = room();
		fits.calls = 0;
		const result = verifyRoom(capture(0), filter, undefined, true);
		expect(result.check).toMatchObject({ accepted: true, offset: 0 });
		expect(result.check?.recoveredDelaySamples).toBeUndefined();
		expect(fits.calls).toBe(0);
	});
});
