/**
 * Microphone capture setup.
 *
 * Pipeline: getUserMedia → MediaStreamSource → AnalyserNode (for pitch)
 *                                            → AudioWorkletNode (for onset)
 *           NOT connected to destination (no feedback loop).
 */

import type { MicPermissionState } from '$lib/types/audio';
import { recordSpeakerCheck } from '$lib/diagnostics/speaker-checks';
import { getMasterGain, getNativeAudioContext, initAudio } from './audio-context';
import { monitorCaptureRate, prepareRateMonitor } from './capture-rate-monitor';
import { microphoneConstraints } from './microphone-constraints';
import { stabilizeMicrophone } from './mic-stabilization';
import type { PracticeMicWarmup } from './practice-mic-warmup';
import { beginPracticeRoom, rawMicrophoneInput, releaseRoomGraph, roomCorrectionEnabled, setRoomActive } from './room-scoring-state.svelte';

export interface MicCapture {
	stream: MediaStream;
	source: MediaStreamAudioSourceNode;
	analyser: AnalyserNode;
	context: AudioContext;
	/** The end time of a confirmed fault, or null if the active checker failed. */
	onRateFault?: (end: number | null) => void;
	rateMonitor?: AbortController;
	/** Wait for results from all complete blocks before committing a score. */
	drainRate?: (since?: number) => Promise<boolean>;
}

/**
 * Check current microphone permission without prompting.
 *
 * Only returns 'granted' if we're certain; defaults to 'prompt' otherwise.
 * The permissions.query API can report 'denied' even when the user hasn't
 * been prompted (e.g. macOS hasn't granted browser-level mic access yet),
 * so we treat that as 'prompt' and let the actual getUserMedia call
 * trigger the real permission flow.
 */
export async function checkMicPermission(): Promise<MicPermissionState> {
	if (!navigator.mediaDevices?.getUserMedia) return 'unavailable';

	try {
		const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
		return status.state === 'granted' ? 'granted' : 'prompt';
	} catch {
		// permissions.query not supported for mic in some browsers
		return 'prompt';
	}
}

/** Permission alone must not wait for a playback clock or start a scoring graph. */
export async function requestMicPermission(): Promise<void> {
	const stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints());
	for (const track of stream.getTracks()) track.stop();
}

/** Open an independent microphone graph, owned by its caller. */
export async function openMicrophone(
	signal?: AbortSignal,
	checkRate: boolean = false,
	onWaiting?: () => void,
	warmup?: PracticeMicWarmup
): Promise<MicCapture> {
	const audioCtx = await initAudio();
	signal?.throwIfAborted();
	let native: AudioContext | undefined;
	if (checkRate) {
		try {
			const context = await getNativeAudioContext(audioCtx);
			await prepareRateMonitor(context, signal);
			native = context;
		} catch (error) {
			signal?.throwIfAborted();
			console.warn('Microphone speed check unavailable', error);
		}
	}

	const warm = warmup && await warmup.take(signal);
	if (!warm) signal?.throwIfAborted();
	const stream = warm?.stream ?? await navigator.mediaDevices.getUserMedia(microphoneConstraints());

	try {
		// The rate monitor is optional. Route stabilization must still run
		// if this browser failed to load its worklet.
		if (checkRate) {
			const context = native ?? audioCtx;
			await stabilizeMicrophone(context, stream.getAudioTracks()[0], signal, onWaiting,
				warm?.context === context ? warm.ready : undefined);
		}
		signal?.throwIfAborted();
		const source = audioCtx.createMediaStreamSource(stream);
		const analyser = audioCtx.createAnalyser();
		analyser.fftSize = 4096;
		analyser.smoothingTimeConstant = 0;
		source.connect(analyser);
		const capture: MicCapture = { stream, source, analyser, context: audioCtx };
		if (native) {
			try {
				const master = getMasterGain() as GainNode & { _nativeAudioNode?: GainNode };
				capture.rateMonitor = new AbortController();
				capture.drainRate = monitorCaptureRate(native, rawMicrophoneInput(native, source), master._nativeAudioNode ?? master,
					({ scale, end }) => {
						if (scale && scale !== 1) capture.onRateFault?.(end);
					}, capture.rateMonitor.signal, undefined, () => {
						// Future takes can run without the optional monitor. The
						// current one lost evidence and must be retried.
						capture.drainRate = undefined;
						capture.onRateFault?.(null);
					});
			} catch (error) {
				console.warn('Microphone speed check unavailable', error);
			}
		}
		return capture;
	} catch (error) {
		for (const track of stream.getTracks()) track.stop();
		throw error;
	}
}

/** Release the exact microphone graph opened by its owner. */
export function closeMicrophone(current: MicCapture): void {
	current.rateMonitor?.abort();
	for (const track of current.stream.getTracks()) track.stop();
	releaseRoomGraph(current.source);
	current.source.disconnect();
}

/** Attach a matching saved profile for scored practice. */
export async function preparePracticeRoom(current: MicCapture, backing = false): Promise<void> {
	beginPracticeRoom(current.source);
	if (!roomCorrectionEnabled(backing)) {
		void recordSpeakerCheck({ at: new Date().toISOString(), stage: 'practice', result: 'disabled', rate: current.context.sampleRate });
		return;
	}
	try {
		const { calibrateRoom } = await import('./room-calibration');
		if (current.stream.getAudioTracks()[0]?.readyState === 'live') await calibrateRoom(current, { mode: 'practice' });
	} catch (error) {
		console.warn('Speaker calibration unavailable', error);
		if (current.stream.getAudioTracks()[0]?.readyState === 'live') {
			setRoomActive(current.source, false);
			void recordSpeakerCheck({ at: new Date().toISOString(), stage: 'practice', result: 'unavailable', rate: current.context.sampleRate });
		}
	}
}
