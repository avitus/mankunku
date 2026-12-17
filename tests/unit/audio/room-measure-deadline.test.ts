/**
 * The Listen check's deadline is a moment on the audio clock, and only that
 * clock may end the check.
 *
 * Release PR #329, 2026-12-16: `speaker-room.spec.ts` sometimes never lit the
 * cancellation lamp. The verifier has 0.4 s between the end of its capture and
 * the scoring deadline. That deadline was enforced with one wall-clock timer
 * armed before the capture. When the computer cannot render audio in time, the
 * audio clock stops while the wall clock runs on: up to 0.44 s over one capture,
 * with two browsers in the sandbox. Every lost moment came out of the 0.4 s, and
 * checks were abandoned with 0.27 s still to go before the deadline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/audio/audio-context', () => ({ getMasterGain: vi.fn(), getNativeAudioContext: vi.fn() }));

import { measure } from '$lib/audio/room-calibration';
import type { RoomFilter } from '$lib/audio/room-filter';

const RATE = 44100;
/** A three-second Listen: 2.41 s of capture, then 0.4 s for the verifier. */
const START = 0.04;
const FRAMES = Math.round(2.41 * RATE);
const CAPTURE_END = START + FRAMES / RATE;
const DEADLINE = CAPTURE_END + 0.4;
const filter: RoomFilter = { left: Float32Array.of(1), right: Float32Array.of(1) };
const check = { accepted: true, failure: null };

/** Where the audio clock stops and for how long, in seconds of wall time. */
let stall = { at: 0, seconds: 0 };
/** How long the verifier works on a capture; undefined means it never answers. */
let verifierSeconds: number | undefined;

/** Wall-clock time in seconds. */
const wall = (): number => performance.now() / 1000;
/** Rendered audio time: the wall clock less whatever the stall has cost so far. */
const audio = (): number => wall() - Math.min(stall.seconds, Math.max(0, wall() - stall.at));
const ctx = { /** The audio clock, stall included. */ get currentTime() { return audio(); }, sampleRate: RATE, destination: {} } as unknown as AudioContext;
const node = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode;

/** Delivers each half of its samples when the audio clock reaches the end of it. */
class CaptureNode {
	port: { onmessage?: (event: { data: Float32Array[] }) => void; close(): void } = { /** Nothing to close. */ close() {} };
	constructor() {
		if (!Number.isFinite(stall.seconds)) return;
		for (const end of [START + FRAMES / RATE / 2, CAPTURE_END]) setTimeout(() =>
			this.port.onmessage?.({ data: [new Float32Array(1), new Float32Array(1), new Float32Array(1)] }),
			(end + stall.seconds) * 1000);
	}
	/** Nothing to connect: the samples come from the timers above. */
	connect(): void {}
	/** Nothing to disconnect. */
	disconnect(): void {}
}
class Verifier {
	onmessage?: (event: { data: object }) => void;
	/** Answer the whole capture after `verifierSeconds`; the opening half gets no answer. */
	postMessage({ opening }: { opening?: boolean }): void {
		if (!opening && verifierSeconds !== undefined) setTimeout(() => this.onmessage?.({ data: { check } }), verifierSeconds * 1000);
	}
	/** Nothing to stop. */
	terminate(): void {}
}

/** Run one Listen check to its end, noting both clocks when it settles. */
async function listen(): Promise<{ outcome: unknown; audioTime: number; wallTime: number }> {
	const settled = measure(ctx, node, node, START * RATE, FRAMES, DEADLINE, new AbortController().signal, filter)
		.catch((error: Error) => error.message)
		.then((outcome) => ({ outcome, audioTime: audio(), wallTime: wall() }));
	await vi.advanceTimersByTimeAsync(30_000);
	return settled;
}

beforeEach(() => {
	vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	vi.stubGlobal('AudioWorkletNode', CaptureNode);
	vi.stubGlobal('Worker', Verifier);
	stall = { at: 0, seconds: 0 };
	verifierSeconds = 0.2;
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('the Listen check on a computer that drops audio', () => {
	it('takes an answer that arrives before the deadline on the audio clock', async () => {
		stall = { at: 1, seconds: 0.27 };
		const { outcome, audioTime } = await listen();
		expect(audioTime).toBeLessThan(DEADLINE);
		expect(outcome).toEqual({ check });
	});

	it.each([0, 0.27])('gives up at the deadline on the audio clock when the verifier is silent (%s s lost)', async (seconds) => {
		stall = { at: 1, seconds };
		verifierSeconds = undefined;
		const { outcome, audioTime } = await listen();
		expect(outcome).toBe('Room measurement timed out');
		// Play opens 0.15 s after the deadline, so ending late matters as much.
		expect(audioTime).toBeGreaterThanOrEqual(DEADLINE - 1e-6);
		expect(audioTime).toBeLessThan(DEADLINE + 0.02);
	});

	it('still ends when the audio clock has stopped for good', async () => {
		stall = { at: 1, seconds: Infinity };
		const { outcome, wallTime } = await listen();
		expect(outcome).toBe('Room measurement timed out');
		expect(wallTime).toBeLessThan(10);
	});
});
