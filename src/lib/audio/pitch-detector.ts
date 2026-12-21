/**
 * Pitch detection using Pitchy (McLeod Pitch Method).
 *
 * Runs in a requestAnimationFrame loop at ~60fps.
 * Reads time-domain data from the AnalyserNode and returns
 * frequency + clarity for each frame.
 *
 * The per-frame math lives in `pitch-frame.ts` and is shared with
 * the offline replay harness.
 */

import {
	createOctaveStabilizer,
	detectFrame,
	type HarmonicLockBands,
	type OctaveStabilizer,
	type PitchReading
} from './pitch-frame';
import { createFreshSampleReader, type CeilingMonitor } from './input-ceiling';
import { resolveRepeatedOctaveAttacks } from './repeated-octave-attacks';

export type { PitchReading } from './pitch-frame';

type PitchyModule = typeof import('pitchy');

let pitchy: PitchyModule | null = null;

async function loadPitchy(): Promise<PitchyModule> {
	if (!pitchy) pitchy = await import('pitchy');
	return pitchy;
}

export interface PitchDetectorHandle {
	/** Start the detection loop */
	start: () => void;
	/** Stop the detection loop */
	stop: () => void;
	/** Get all readings collected so far */
	getReadings: () => PitchReading[];
	/**
	 * Sub-threshold frames collected so far (`PitchReading.weak`), in time
	 * order — the evidence the segmenter's ghost-note pass reads inside the
	 * holes of `getReadings()`. Never mixed into that stream.
	 */
	getWeakReadings: () => PitchReading[];
	/** Clear collected readings (confident and weak) */
	clear: () => void;
	/**
	 * How many frames the detector has read since `start()`, with or without
	 * a pitch, and the capture time of the last one: its frame rate over the
	 * take, for the take's timing record (score-timing.ts).
	 */
	getFrameStats: () => { frames: number; seconds: number };
	/**
	 * Queue a reset of the octave stabilizer. The reset is applied at the
	 * start of the next rAF tick, so an in-flight `detect()` call sees a
	 * coherent state. Used by onset plumbing to warm up each note
	 * independently (Phase 4b).
	 *
	 * @param time Ignored in Phase 1; retained for API stability so callers
	 *             can thread the onset timestamp through once onset wiring
	 *             lands.
	 */
	resetOctaveStateAt: (time: number) => void;
}

export interface PitchDetectorOptions {
	/**
	 * A monitor for the microphone sitting at its limit (input-ceiling.ts).
	 * The page owns it, so it outlives a detector made per take. The detector
	 * hands it each sample once: an analyser returns its newest `fftSize`
	 * samples on every frame and frames overlap, so only what arrived since
	 * the frame before is pushed (the whole window after a stall longer than
	 * it, nothing on the first frame).
	 */
	inputCeiling?: CeilingMonitor;
	/**
	 * The played instrument's harmonic-lock bands (`harmonicLockBandsFor`): a
	 * note read an octave or a twelfth high is corrected only where that
	 * instrument has the note underneath. Every page that scores a player
	 * passes it.
	 */
	lockBands?: HarmonicLockBands;
}

/**
 * Create a pitch detector bound to an AnalyserNode.
 *
 * @param analyser - AnalyserNode from mic capture
 * @param onPitch - Callback fired on each frame with the current reading (or null if below threshold)
 *                  Second argument is the raw clarity value (always provided for UI feedback)
 */
export async function createPitchDetector(
	analyser: AnalyserNode,
	onPitch: (reading: PitchReading | null, rawClarity: number) => void,
	options: PitchDetectorOptions = {}
): Promise<PitchDetectorHandle> {
	const Pitchy = await loadPitchy();

	const sampleRate = analyser.context.sampleRate;
	const bufferSize = analyser.fftSize;
	const buffer = new Float32Array(bufferSize);
	const detector = Pitchy.PitchDetector.forFloat32Array(bufferSize);

	const readings: PitchReading[] = [];
	const weakReadings: PitchReading[] = [];
	let running = false;
	let animFrameId: number | null = null;
	let recordingStartTime = 0;
	let stabilizer: OctaveStabilizer = createOctaveStabilizer();
	let pendingReset = false;
	let frames = 0;
	let lastFrameTime = 0;
	/** Each sample to `inputCeiling` once, though the analyser's windows overlap. */
	const freshSamples = createFreshSampleReader(sampleRate, bufferSize);

	/**
	 * One rAF tick: apply a queued stabilizer reset, analyse the analyser's
	 * current window, file the frame as a reading or a weak reading, report
	 * it, and schedule the next tick.
	 */
	function detect() {
		if (!running) return;

		if (pendingReset) {
			stabilizer.reset();
			pendingReset = false;
		}

		analyser.getFloatTimeDomainData(buffer);
		const now = analyser.context.currentTime;
		const time = now - recordingStartTime;
		frames++;
		lastFrameTime = time;
		if (options.inputCeiling) {
			const fresh = freshSamples(buffer, now);
			if (fresh) options.inputCeiling.push(fresh);
		}

		// `time` is read AFTER getFloatTimeDomainData, so the analyser's window
		// is the fftSize samples ENDING at it — unlike replay, which timestamps
		// a window by its start. See FrameOptions.windowAnchor.
		const { reading, rawClarity, weakReading } = detectFrame(buffer, time, detector, stabilizer, {
			sampleRate,
			windowAnchor: 'end',
			lockBands: options.lockBands
		});

		if (reading) {
			readings.push(reading);
			onPitch(reading, rawClarity);
		} else {
			if (weakReading) weakReadings.push(weakReading);
			onPitch(null, rawClarity);
		}

		animFrameId = requestAnimationFrame(detect);
	}

	return {
		/** Begin a fresh capture: zero the clock, empty both streams, reset the stabilizer. */
		start() {
			if (running) return;
			running = true;
			recordingStartTime = analyser.context.currentTime;
			readings.length = 0;
			weakReadings.length = 0;
			frames = 0;
			lastFrameTime = 0;
			stabilizer.reset();
			pendingReset = false;
			freshSamples.restart();
			detect();
		},
		stop() {
			running = false;
			if (animFrameId !== null) {
				cancelAnimationFrame(animFrameId);
				animFrameId = null;
			}
		},
		getReadings: () => resolveRepeatedOctaveAttacks(readings),
		getWeakReadings: () => weakReadings,
		getFrameStats: () => ({ frames, seconds: lastFrameTime }),
		/** Empty the confident and the weak streams without stopping. */
		clear() {
			readings.length = 0;
			weakReadings.length = 0;
		},
		resetOctaveStateAt(_time: number) {
			pendingReset = true;
		}
	};
}
