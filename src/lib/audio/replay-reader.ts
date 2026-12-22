/**
 * The replay of a recording, taking its samples as they come (2026-12-21).
 *
 * `replaySamples` read a finished recording: the attack detector over all
 * of it, then one pass of the pitch detector per frame phase, then the
 * sample scans. By December the passes took about a second for a five-second
 * Ear Training take, all of it after the player had stopped.
 *
 * Nothing in a pass needs audio that has not been played yet. A frame is a
 * function of its own samples, the attacks found at or before its time and
 * its pass's octave stabilizer; the attack detector reads the samples in
 * order. So this reader is handed samples in pieces and reads as far as they
 * allow: every attack block that is whole, then every frame of every pass
 * whose window is whole and whose attacks are known. Only `finish` needs the
 * end: the frames still unread, the octave-attack pass, the stretches and
 * the two sample scans.
 *
 * The result is what the one-piece replay gave, value for value
 * (tests/integration/replay-stream.test.ts holds the old code beside this
 * and compares them over both recording corpora). `replaySamples` is now
 * this reader given the whole recording at once.
 *
 * A caller may have pushed samples past where the recording turns out to
 * end (the capture posts its chunks before it is told to stop). `finish`
 * takes the true length and keeps what a replay of exactly that many
 * samples holds: an attack by its block (the whole block inside the
 * recording, whatever the attack's own time), a frame by its window.
 */

import {
	createOctaveStabilizer,
	detectFrame,
	type FrameOptions,
	type OctaveStabilizer,
	type PitchReading,
	type ReadingStream
} from './pitch-frame';
import { resolveRepeatedOctaveAttacks } from './repeated-octave-attacks';
import { samePitchStretches } from './note-segmenter';
import { findLevelNotches, findUpperNotches, type StretchNotch } from './level-notch';
import { createOnsetState, processOnsetFrame } from './onset-core';
import type { ReplayOptions, ReplayResult } from './replay';

/** AudioWorklet render quantum: onsets are detected per 128-sample block. */
const WORKLET_BLOCK_SIZE = 128;

type PitchyModule = typeof import('pitchy');

let pitchyModule: PitchyModule | null = null;

/**
 * Pitchy, loaded once. Only a module that loaded is kept: after a failed
 * load the next reader asks again, as `createPitchDetector` does.
 */
async function loadPitchy(): Promise<PitchyModule> {
	if (!pitchyModule) pitchyModule = await import('pitchy');
	return pitchyModule;
}

/** One pass of the pitch detector: the take at one frame phase. */
interface Pass {
	/** Where its next frame starts. */
	next: number;
	stabilizer: OctaveStabilizer;
	/** The next attack that has not yet reset its stabilizer. */
	nextOnset: number;
	readings: PitchReading[];
	/** The sample each reading's frame started on. */
	readingStarts: number[];
	weakReadings: PitchReading[];
	weakStarts: number[];
}

export interface ReplayReader {
	/** Samples held. */
	readonly length: number;
	/**
	 * Samples read so far, in whole attack blocks from the start: 0 for as long
	 * as the reader only holds. A test reads it to tell holding from reading.
	 */
	readonly consumed: number;
	/** Append samples, and read as far as they allow unless the reader is holding. */
	push(chunk: Float32Array): void;
	/** Stop holding: read what is held, and read each later push as it comes. */
	read(): void;
	/** Whether what is held and `recording` are the same samples as far as both go. */
	matches(recording: Float32Array): boolean;
	/**
	 * The recording ends at `total` samples (all that are held, by default):
	 * read what is left and return what a one-piece replay of those samples
	 * returns. The reader is spent afterwards.
	 */
	finish(total?: number): ReplayResult;
}

export interface ReplayReaderOptions {
	/** Only store samples until `read()` is called. */
	hold?: boolean;
	/** Samples to make room for at the start. */
	capacity?: number;
}

/** A reader for one recording at `sampleRate`. */
export async function createReplayReader(
	sampleRate: number,
	opts: ReplayOptions = {},
	{ hold = false, capacity = 1 << 16 }: ReplayReaderOptions = {}
): Promise<ReplayReader> {
	const Pitchy = await loadPitchy();

	const fftSize = opts.fftSize ?? 4096;
	const hopSize = opts.hopSize ?? Math.max(1, Math.round(sampleRate / 60));
	const endStamped = opts.windowAnchor === 'end';
	const phases = Math.max(1, Math.floor(opts.votePhases ?? 1));
	const detector = Pitchy.PitchDetector.forFloat32Array(fftSize);
	const frameOpts: FrameOptions = {
		sampleRate,
		windowAnchor: opts.windowAnchor,
		clarityThreshold: opts.clarityThreshold,
		minFrequency: opts.minFrequency,
		maxFrequency: opts.maxFrequency,
		lockBands: opts.lockBands
	};

	let samples = new Float32Array(Math.max(1, capacity));
	let length = 0;
	let holding = hold;

	// ─── Attacks ─────────────────────────────────
	// Read first, in the worklet's 128-sample blocks from sample zero, so each
	// pass can reset its stabilizer at a note boundary and the times line up
	// with the live path.
	let onsetState = createOnsetState(sampleRate);
	let onsets: number[] = [];
	/** The sample each attack's block ended on. */
	let onsetBlockEnds: number[] = [];
	/** Where the next block starts. */
	let onsetNext = 0;
	const block = new Float32Array(WORKLET_BLOCK_SIZE);

	// ─── Pitch readings ──────────────────────────
	// One pass per frame phase, the first from sample zero and the others
	// evenly spaced fractions of a hop later (phase-vote.ts).
	const window = new Float32Array(fftSize);
	/** A fresh pass for each phase. */
	const makePasses = (): Pass[] =>
		Array.from({ length: phases }, (_, j) => ({
			next: j === 0 ? 0 : Math.round((j * hopSize) / phases),
			stabilizer: createOctaveStabilizer(),
			nextOnset: 0,
			readings: [],
			readingStarts: [],
			weakReadings: [],
			weakStarts: []
		}));
	let passes = makePasses();

	/** Read every whole attack block within `limit` samples. */
	function readAttacks(limit: number): void {
		for (; onsetNext + WORKLET_BLOCK_SIZE <= limit; onsetNext += WORKLET_BLOCK_SIZE) {
			for (let i = 0; i < WORKLET_BLOCK_SIZE; i++) block[i] = samples[onsetNext + i];
			const time = (onsetNext + WORKLET_BLOCK_SIZE) / sampleRate;
			const event = processOnsetFrame(block, onsetState, time);
			if (event) {
				onsets.push(event.time);
				onsetBlockEnds.push(onsetNext + WORKLET_BLOCK_SIZE);
			}
		}
	}

	/**
	 * Read every frame whose window lies within `limit` samples. A frame
	 * needs every attack at or before its time, and an attack can be found
	 * anywhere in the block that holds that time: unless this is the `final`
	 * read, a frame waits for that block. (A frame stamped at its window's
	 * start never waits: its block lies inside its window.)
	 */
	function readFrames(limit: number, final: boolean): void {
		for (const pass of passes) {
			for (; pass.next + fftSize <= limit; pass.next += hopSize) {
				const start = pass.next;
				const stamp = endStamped ? start + fftSize : start;
				if (!final && onsetNext < stamp) break;
				const time = stamp / sampleRate;
				// Reset the stabilizer when we cross an onset so each note warms
				// up independently; no cross-note octave leak.
				while (pass.nextOnset < onsets.length && onsets[pass.nextOnset] <= time) {
					pass.stabilizer.reset();
					pass.nextOnset++;
				}
				for (let i = 0; i < fftSize; i++) window[i] = samples[start + i];
				const { reading, weakReading } = detectFrame(window, time, detector, pass.stabilizer, frameOpts);
				if (reading) {
					pass.readings.push(reading);
					pass.readingStarts.push(start);
				} else if (weakReading) {
					pass.weakReadings.push(weakReading);
					pass.weakStarts.push(start);
				}
			}
		}
	}

	/** Forget everything read: the samples stay. */
	function unread(): void {
		onsetState = createOnsetState(sampleRate);
		onsets = [];
		onsetBlockEnds = [];
		onsetNext = 0;
		passes = makePasses();
	}

	return {
		/** Samples held so far, read or not. */
		get length() {
			return length;
		},

		/** How far the attack pass has read, which every frame pass follows. */
		get consumed() {
			return onsetNext;
		},

		/** Store `chunk` after what is held, growing the buffer as needed, and read on unless holding. */
		push(chunk) {
			if (length + chunk.length > samples.length) {
				const grown = new Float32Array(Math.max(samples.length * 2, length + chunk.length));
				grown.set(samples.subarray(0, length));
				samples = grown;
			}
			samples.set(chunk, length);
			length += chunk.length;
			if (!holding) {
				readAttacks(length);
				readFrames(length, false);
			}
		},

		/** Stop holding and read everything held: the catch-up when the player comes in. */
		read() {
			holding = false;
			readAttacks(length);
			readFrames(length, false);
		},

		/** Compare what is held with `recording`, sample for sample, over the length both have. */
		matches(recording) {
			const shared = Math.min(length, recording.length);
			for (let i = 0; i < shared; i++) if (samples[i] !== recording[i]) return false;
			return true;
		},

		/**
		 * Read the tail up to `total`, drop every attack and frame a replay of
		 * exactly that many samples would not hold, then run the passes that
		 * need the whole take: the octave-attack pass, the stretches and the
		 * two sample scans.
		 */
		finish(total = length) {
			if (total > length) throw new Error(`The recording ends at ${total} samples and only ${length} were given.`);
			// With frames stamped at their window's end, an attack found in a
			// block that straddles the end can have reset a frame that is kept.
			// Read again from the start, as if no more had ever been given.
			if (total < length && endStamped) unread();
			holding = false;
			readAttacks(total);
			readFrames(total, true);

			const keptOnsets = onsets.filter((_, i) => onsetBlockEnds[i] <= total);
			const streams: ReadingStream[] = passes.map((pass) => ({
				readings: resolveRepeatedOctaveAttacks(pass.readings.filter((_, i) => pass.readingStarts[i] + fftSize <= total)),
				weakReadings: pass.weakReadings.filter((_, i) => pass.weakStarts[i] + fftSize <= total)
			}));
			const [first, ...alternates] = streams;
			const channel = samples.subarray(0, total);

			// From a reading's time to the centre of its window on the samples' clock.
			const windowCentre = ((endStamped ? -1 : 1) * fftSize) / sampleRate / 2;
			const notches: StretchNotch[] = [];
			// A stretch starts at the centre of the first frame that read its pitch, and
			// that frame could have fallen up to one hop earlier: `lead` tells the upper
			// band's scan so (level-notch.ts, REATTACK_*).
			const lead = hopSize / sampleRate;
			for (const stretch of samePitchStretches(first.readings, windowCentre)) {
				for (const notch of [...findLevelNotches(channel, sampleRate, [stretch]), ...findUpperNotches(channel, sampleRate, [{ ...stretch, lead }])]) {
					notches.push({
						...notch,
						time: notch.time - windowCentre,
						// The attack detector stamps the next note's onset on the samples'
						// clock, which runs ahead of end-stamped readings.
						stretchEnd: stretch.end - windowCentre + Math.min(0, windowCentre)
					});
				}
			}

			return {
				readings: first.readings,
				weakReadings: first.weakReadings,
				onsets: keptOnsets,
				notches,
				...(phases > 1 ? { alternates } : {}),
				duration: total / sampleRate,
				sampleRate
			};
		}
	};
}
