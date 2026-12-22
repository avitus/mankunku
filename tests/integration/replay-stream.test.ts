import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { PitchDetector } from 'pitchy';
import { createReplayReader } from '$lib/audio/replay-reader';
import { replaySamples, type ReplayOptions, type ReplayResult } from '$lib/audio/replay';
import { createOctaveStabilizer, detectFrame, type FrameOptions, type PitchReading, type ReadingStream } from '$lib/audio/pitch-frame';
import { resolveRepeatedOctaveAttacks } from '$lib/audio/repeated-octave-attacks';
import { samePitchStretches } from '$lib/audio/note-segmenter';
import { findLevelNotches, findUpperNotches, type StretchNotch } from '$lib/audio/level-notch';
import { createOnsetState, processOnsetFrame } from '$lib/audio/onset-core';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { INSTRUMENTS } from '$lib/types/instruments';
import { loadWavFixture } from '../helpers/audio-fixtures';

/**
 * The reader that takes a recording in pieces (replay-reader.ts) against
 * the replay it replaced (2026-12-21).
 *
 * `replayWhole` below is `replaySamples` as it stood before the reader: the
 * attack detector over the whole recording, then each pass of the pitch
 * detector over all of it, then the scans. It is kept here, not in the app,
 * so that this comparison can never become the new code against itself.
 *
 * Every recording in both corpora is read both ways. The reader gets the
 * samples in pieces of uneven size, is made to hold and then catch up, and
 * is given samples past the end as the capture gives them. The result must
 * be the old one, value for value: every field of every reading, every
 * onset, every notch, every other frame phase.
 */
const RECORDINGS = readdirSync(new URL('../fixtures/recordings', import.meta.url)).filter((f) => f.endsWith('.wav')).map((f) => `recordings/${f}`);
const RECORDER = readdirSync(new URL('../fixtures/recorder-baseline', import.meta.url)).filter((f) => f.endsWith('.wav')).map((f) => `recorder-baseline/${f}`);

/** `replaySamples` as it was before 2026-12-21: one piece, pass after pass. */
function replayWhole(channel: Float32Array, sampleRate: number, opts: ReplayOptions = {}): ReplayResult {
	const totalSamples = channel.length;
	const fftSize = opts.fftSize ?? 4096;
	const hopSize = opts.hopSize ?? Math.max(1, Math.round(sampleRate / 60));
	const detector = PitchDetector.forFloat32Array(fftSize);
	const frameOpts: FrameOptions = {
		sampleRate,
		windowAnchor: opts.windowAnchor,
		clarityThreshold: opts.clarityThreshold,
		minFrequency: opts.minFrequency,
		maxFrequency: opts.maxFrequency,
		lockBands: opts.lockBands
	};
	const onsetState = createOnsetState(sampleRate);
	const onsets: number[] = [];
	const block = new Float32Array(128);
	for (let start = 0; start + 128 <= totalSamples; start += 128) {
		for (let i = 0; i < 128; i++) block[i] = channel[start + i];
		const time = (start + 128) / sampleRate;
		const event = processOnsetFrame(block, onsetState, time);
		if (event) onsets.push(event.time);
	}
	const window = new Float32Array(fftSize);
	/** One pass of the pitch detector over the whole recording, its first frame `lead` samples in. */
	const readFrom = (lead: number): ReadingStream => {
		const stabilizer = createOctaveStabilizer();
		const readings: PitchReading[] = [];
		const weakReadings: PitchReading[] = [];
		let nextOnsetIdx = 0;
		for (let start = lead; start + fftSize <= totalSamples; start += hopSize) {
			const time = (opts.windowAnchor === 'end' ? start + fftSize : start) / sampleRate;
			while (nextOnsetIdx < onsets.length && onsets[nextOnsetIdx] <= time) {
				stabilizer.reset();
				nextOnsetIdx++;
			}
			for (let i = 0; i < fftSize; i++) window[i] = channel[start + i];
			const { reading, weakReading } = detectFrame(window, time, detector, stabilizer, frameOpts);
			if (reading) readings.push(reading);
			else if (weakReading) weakReadings.push(weakReading);
		}
		return { readings: resolveRepeatedOctaveAttacks(readings), weakReadings };
	};
	const { readings: resolved, weakReadings } = readFrom(0);
	const phases = Math.max(1, Math.floor(opts.votePhases ?? 1));
	const alternates: ReadingStream[] = [];
	for (let j = 1; j < phases; j++) alternates.push(readFrom(Math.round((j * hopSize) / phases)));
	const windowCentre = ((opts.windowAnchor === 'end' ? -1 : 1) * fftSize) / sampleRate / 2;
	const notches: StretchNotch[] = [];
	const lead = hopSize / sampleRate;
	for (const stretch of samePitchStretches(resolved, windowCentre)) {
		for (const notch of [...findLevelNotches(channel, sampleRate, [stretch]), ...findUpperNotches(channel, sampleRate, [{ ...stretch, lead }])]) {
			notches.push({
				...notch,
				time: notch.time - windowCentre,
				stretchEnd: stretch.end - windowCentre + Math.min(0, windowCentre)
			});
		}
	}
	return {
		readings: resolved,
		weakReadings,
		onsets,
		notches,
		...(phases > 1 ? { alternates } : {}),
		duration: totalSamples / sampleRate,
		sampleRate
	};
}

/** A repeatable source of whole numbers from 1 to `max`. */
function dice(seed: number) {
	let state = seed >>> 0;
	return (max: number): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return 1 + (state % max);
	};
}

/** Give `reader` the samples from `from` to `to` in pieces of 1 to `largest` samples. */
function feed(reader: { push(chunk: Float32Array): void }, channel: Float32Array, from: number, to: number, roll: (max: number) => number, largest = 5000): void {
	for (let at = from; at < to; ) {
		const size = Math.min(roll(largest), to - at);
		reader.push(channel.slice(at, at + size));
		at += size;
	}
}

/** A seed of its own for each recording. */
const seedOf = (name: string): number => [...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7);

describe('a recording read in pieces is the recording read whole', () => {
	it.each([...RECORDINGS, ...RECORDER])('%s', async (file) => {
		const { channel, sampleRate } = loadWavFixture(file);
		const roll = dice(seedOf(file));

		// Two frame phases, the pieces uneven.
		const two: ReplayOptions = { votePhases: 2 };
		const pieces = await createReplayReader(sampleRate, two);
		feed(pieces, channel, 0, channel.length, roll);
		expect(pieces.finish()).toEqual(replayWhole(channel, sampleRate, two));

		// One phase: held until half-way, then caught up, then given up to 4096
		// samples more than the recording turns out to hold.
		const total = channel.length - roll(4096);
		const half = Math.floor(total / 2);
		const held = await createReplayReader(sampleRate, {}, { hold: true });
		feed(held, channel, 0, half, roll);
		held.read();
		feed(held, channel, half, channel.length, roll);
		expect(held.finish(total)).toEqual(replayWhole(channel.subarray(0, total), sampleRate));
	}, 120_000);
});

describe('five frame phases, in the capture\'s own 2048-sample chunks', () => {
	it.each([
		['recordings/2026-12-18-step-up-blue.wav', 'soprano-sax'],
		['recordings/2026-12-20-blues-walk-down.wav', 'tenor-sax'],
		['recordings/2026-12-12-up-to-the-seventh.wav', 'tenor-sax']
	] as const)('%s', async (file, instrument) => {
		const { channel, sampleRate } = loadWavFixture(file);
		const opts: ReplayOptions = { votePhases: 5, lockBands: harmonicLockBandsFor(INSTRUMENTS[instrument]) };
		const whole = replayWhole(channel, sampleRate, opts);
		expect(whole.alternates).toHaveLength(4);
		const reader = await createReplayReader(sampleRate, opts);
		for (let at = 0; at < channel.length; at += 2048) reader.push(channel.slice(at, at + 2048));
		expect(reader.finish()).toEqual(whole);
		// And the app's own entry point is the reader given everything at once.
		expect(await replaySamples(channel, sampleRate, opts)).toEqual(whole);
	}, 120_000);
});

describe('frames stamped at their window\'s end, as the recorder reads', () => {
	it.each(RECORDER.slice(0, 6))('%s', async (file) => {
		const { channel, sampleRate } = loadWavFixture(file);
		const roll = dice(seedOf(file) + 1);
		const opts: ReplayOptions = { windowAnchor: 'end' };
		const reader = await createReplayReader(sampleRate, opts);
		feed(reader, channel, 0, channel.length, roll);
		expect(reader.finish()).toEqual(replayWhole(channel, sampleRate, opts));

		// Past the end, an attack in the block that straddles it could have
		// reset a frame that is kept: the reader reads again from the start.
		const total = channel.length - roll(4096);
		const over = await createReplayReader(sampleRate, opts);
		feed(over, channel, 0, channel.length, roll);
		expect(over.finish(total)).toEqual(replayWhole(channel.subarray(0, total), sampleRate, opts));
	}, 120_000);
});

describe('an attack in the block that straddles the end', () => {
	/**
	 * A quiet tone, then a loud one that begins five samples into the block
	 * the recording ends in. The attack detector declares it some eighty
	 * samples later: before the recording's end, in a block the recording
	 * does not hold whole. A replay of exactly the recording never reads that
	 * block. A reader that was given a few samples more has read it.
	 */
	const sampleRate = 44100;
	const blockStart = 128 * 400;
	const total = blockStart + 120;
	const signal = new Float32Array(blockStart + 4096);
	for (let i = 0; i < signal.length; i++) {
		signal[i] = (i < blockStart + 5 ? 0.1 : 0.9) * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
	}

	it('is found when the block is whole, at a time inside the recording', () => {
		const longer = replayWhole(signal.subarray(0, blockStart + 128), sampleRate);
		const late = longer.onsets.filter((t) => t > blockStart / sampleRate);
		expect(late).toHaveLength(1);
		expect(late[0]).toBeLessThan(total / sampleRate);
	});

	it('is not in a replay that ends inside the block, however much more the reader was given', async () => {
		const whole = replayWhole(signal.subarray(0, total), sampleRate);
		expect(whole.onsets.filter((t) => t > blockStart / sampleRate)).toEqual([]);
		const reader = await createReplayReader(sampleRate);
		reader.push(signal);
		expect(reader.finish(total)).toEqual(whole);
	});
});

describe('the reader\'s own bookkeeping', () => {
	const { channel, sampleRate } = loadWavFixture('recordings/2026-12-12-up-to-the-seventh.wav');

	/** The samples a reader has read once it has read every whole attack block of `held`. */
	const wholeBlocks = (held: number): number => Math.floor(held / 128) * 128;

	it('holds: nothing is read until it is told to', async () => {
		const reader = await createReplayReader(sampleRate, {}, { hold: true });
		const half = channel.length >> 1;
		reader.push(channel.subarray(0, half));
		expect(reader.length).toBe(half);
		// Held and not read: a reader that ignored `hold` would have read all of it.
		expect(reader.consumed).toBe(0);
		reader.read();
		expect(reader.consumed).toBe(wholeBlocks(half));
		// From here on each push is read as it comes.
		reader.push(channel.subarray(half));
		expect(reader.consumed).toBe(wholeBlocks(channel.length));
		expect(reader.finish()).toEqual(replayWhole(channel, sampleRate));
	});

	it('does not hold unless asked to: samples are read as they are pushed', async () => {
		const reader = await createReplayReader(sampleRate);
		reader.push(channel.subarray(0, 30000));
		expect(reader.consumed).toBe(wholeBlocks(30000));
	});

	it('matches a recording as far as both go, and not one that differs in a sample', async () => {
		const reader = await createReplayReader(sampleRate, {}, { hold: true });
		reader.push(channel.slice(0, 30000));
		expect(reader.matches(channel)).toBe(true);
		expect(reader.matches(channel.subarray(0, 20000))).toBe(true);
		const other = channel.slice();
		other[12345] += 1 / 32768;
		expect(reader.matches(other)).toBe(false);
		other[12345] = channel[12345];
		other[40000] += 0.5;
		expect(reader.matches(other)).toBe(true);
	});

	it('refuses an end past what it was given', async () => {
		const reader = await createReplayReader(sampleRate);
		reader.push(channel.slice(0, 5000));
		expect(() => reader.finish(5001)).toThrow('5001');
	});
});
