/**
 * Offline replay of a captured audio buffer through the same pitch +
 * onset pipeline used by the live path.
 *
 * Deterministic: same buffer in → same readings/onsets out, because
 * there is no rAF jitter and no AudioWorklet scheduling.
 *
 * Used by:
 *   - tests/integration/pitch-replay.test.ts (regression fixture)
 *   - post-hoc rescore in the record / practice / lick-practice flows
 *     (authoritative score is computed from the saved recording, not
 *     the noisy live readings)
 *   - /diagnostics "Pitch Replay" panel
 */

import {
	createOctaveStabilizer,
	detectFrame,
	type FrameOptions,
	type PitchReading,
	type ReadingStream
} from './pitch-frame';
import { resolveRepeatedOctaveAttacks } from './repeated-octave-attacks';
import { samePitchStretches } from './note-segmenter';
import { findLevelNotches, findUpperNotches, type StretchNotch } from './level-notch';
import {
	createOnsetState,
	processOnsetFrame
} from './onset-core';

/** AudioWorklet render quantum — onsets are detected per 128-sample block */
const WORKLET_BLOCK_SIZE = 128;

export interface ReplayOptions {
	/** Samples between successive pitch frames (default: sampleRate / 60, matches live 60fps) */
	hopSize?: number;
	/** Window size for pitch detection (default: 4096 — matches AnalyserNode.fftSize) */
	fftSize?: number;
	/** The live recorder timestamps each analyser window at its end. */
	windowAnchor?: FrameOptions['windowAnchor'];
	clarityThreshold?: number;
	minFrequency?: number;
	maxFrequency?: number;
	/** The played instrument's harmonic-lock bands (`harmonicLockBandsFor`). */
	lockBands?: FrameOptions['lockBands'];
	/**
	 * How many frame phases to read the take at, the first sample's included
	 * (default 1). The others start evenly spaced fractions of a hop later and
	 * come back as `ReplayResult.alternates`, for the segmenter's vote
	 * (phase-vote.ts). Each is one more pass of the pitch detector.
	 */
	votePhases?: number;
}

export interface ReplayResult {
	readings: PitchReading[];
	/** Sub-threshold frames (`PitchReading.weak`) — the live detector's `getWeakReadings()`. */
	weakReadings: PitchReading[];
	onsets: number[];
	/**
	 * Notches in the horn-band level inside each stretch of one pitch, and
	 * in the level of the band above 1.5 kHz (marked `upper`), read from the
	 * samples with no frame grid (level-notch.ts), on the readings' clock. The segmenter's evidence for a tongued repeat on the paths that
	 * hold the samples.
	 */
	notches: StretchNotch[];
	/**
	 * The take read at the other frame phases, on the same clock; present
	 * when `votePhases` asked for more than one.
	 */
	alternates?: ReadingStream[];
	duration: number;
	sampleRate: number;
}

type PitchyModule = typeof import('pitchy');

let pitchyModulePromise: Promise<PitchyModule> | null = null;

function loadPitchy(): Promise<PitchyModule> {
	if (!pitchyModulePromise) pitchyModulePromise = import('pitchy');
	return pitchyModulePromise;
}

/**
 * Minimal AudioBuffer-like contract used by the replay harness.
 * Real browsers supply a full AudioBuffer; tests pass a shim.
 */
interface AudioBufferLike {
	sampleRate: number;
	length: number;
	numberOfChannels: number;
	duration: number;
	getChannelData(channel: number): Float32Array;
}

/**
 * Replay through the detection pipeline.
 *
 * Deterministic: produces the same readings/onsets for the same input.
 * Time base starts at 0.
 */
export async function replayFromAudioBuffer(
	buffer: AudioBufferLike,
	opts: ReplayOptions = {}
): Promise<ReplayResult> {
	return replaySamples(buffer.getChannelData(0), buffer.sampleRate, opts);
}

/** Replay one decoded channel, including PCM transferred to an analysis worker. */
export async function replaySamples(
	channel: Float32Array,
	sampleRate: number,
	opts: ReplayOptions = {}
): Promise<ReplayResult> {
	const Pitchy = await loadPitchy();
	const totalSamples = channel.length;

	const fftSize = opts.fftSize ?? 4096;
	const hopSize = opts.hopSize ?? Math.max(1, Math.round(sampleRate / 60));

	const detector = Pitchy.PitchDetector.forFloat32Array(fftSize);
	const frameOpts: FrameOptions = {
		sampleRate,
		windowAnchor: opts.windowAnchor,
		clarityThreshold: opts.clarityThreshold,
		minFrequency: opts.minFrequency,
		maxFrequency: opts.maxFrequency,
		lockBands: opts.lockBands
	};

	// ─── Onsets ──────────────────────────────────
	// Computed first so the pitch loop can reset the octave stabilizer at
	// each note boundary (Phase 4b). Matches the worklet's 128-sample block
	// granularity so timestamps line up with the live path. Worklet
	// currentTime starts at the context's clock; in replay we start at 0.
	const onsetState = createOnsetState(sampleRate);
	const onsets: number[] = [];
	const block = new Float32Array(WORKLET_BLOCK_SIZE);

	for (let start = 0; start + WORKLET_BLOCK_SIZE <= totalSamples; start += WORKLET_BLOCK_SIZE) {
		for (let i = 0; i < WORKLET_BLOCK_SIZE; i++) block[i] = channel[start + i];
		const time = (start + WORKLET_BLOCK_SIZE) / sampleRate;
		const event = processOnsetFrame(block, onsetState, time);
		if (event) onsets.push(event.time);
	}

	// ─── Pitch readings ──────────────────────────
	// Reset the stabilizer when we cross an onset so each note warms up
	// independently; no cross-note octave leak.
	const window = new Float32Array(fftSize);
	/** One pass of the pitch detector, its first frame `lead` samples in. */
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

	// From a reading's time to the centre of its window on the samples' clock.
	const windowCentre = ((opts.windowAnchor === 'end' ? -1 : 1) * fftSize) / sampleRate / 2;
	const notches: StretchNotch[] = [];
	// A stretch starts at the centre of the first frame that read its pitch, and
	// that frame could have fallen up to one hop earlier: `lead` tells the upper
	// band's scan so (level-notch.ts, REATTACK_*).
	const lead = hopSize / sampleRate;
	for (const stretch of samePitchStretches(resolved, windowCentre)) {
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
		readings: resolved,
		weakReadings,
		onsets,
		notches,
		...(phases > 1 ? { alternates } : {}),
		duration: totalSamples / sampleRate,
		sampleRate
	};
}

/** Decode a historical recording at the context rate. The creator owns cleanup. */
export async function decodeRecordingBlob(blob: Blob, context?: BaseAudioContext): Promise<AudioBuffer> {
	const bytes = await blob.arrayBuffer();
	if (context) return context.decodeAudioData(bytes);
	const Context = globalThis.AudioContext ??
		(globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!Context) return new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
	const owned = new Context();
	try {
		return await owned.decodeAudioData(bytes);
	} finally {
		await owned.close();
	}
}

/** Decode and replay a general audio blob at the supplied context's rate. */
export async function replayFromBlob(blob: Blob, context?: BaseAudioContext, opts?: ReplayOptions): Promise<ReplayResult> {
	return replayFromAudioBuffer(await decodeRecordingBlob(blob, context), opts);
}
