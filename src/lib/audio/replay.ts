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

import type { FrameOptions, PitchReading, ReadingStream } from './pitch-frame';
import type { StretchNotch } from './level-notch';
import { createReplayReader } from './replay-reader';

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

/**
 * Replay one decoded channel, including PCM transferred to an analysis worker.
 *
 * Since 2026-12-21 this is the reader that takes a recording in pieces
 * (replay-reader.ts), given the whole recording at once: the attack
 * detector over all of it, one pass of the pitch detector per frame phase,
 * the octave-attack pass, the stretches and the two sample scans, as
 * before, and the same values (tests/integration/replay-stream.test.ts keeps
 * the old code and compares).
 */
export async function replaySamples(
	channel: Float32Array,
	sampleRate: number,
	opts: ReplayOptions = {}
): Promise<ReplayResult> {
	const reader = await createReplayReader(sampleRate, opts, { capacity: channel.length });
	reader.push(channel);
	return reader.finish();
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
