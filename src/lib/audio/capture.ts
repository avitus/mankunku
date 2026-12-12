/**
 * Microphone capture setup.
 *
 * Pipeline: getUserMedia → MediaStreamSource → AnalyserNode (for pitch)
 *                                            → AudioWorkletNode (for onset)
 *           NOT connected to destination (no feedback loop).
 */

import type { MicPermissionState } from '$lib/types/audio';
import { recordSpeakerCheck } from '$lib/diagnostics/speaker-checks';
import { initAudio } from './audio-context';
import { beginPracticeRoom, releaseRoomGraph, roomCorrectionEnabled, setRoomActive } from './room-scoring-state.svelte';

export interface MicCapture {
	stream: MediaStream;
	source: MediaStreamAudioSourceNode;
	analyser: AnalyserNode;
	context: AudioContext;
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

/** Open an independent microphone graph, owned by its caller. */
export async function openMicrophone(signal?: AbortSignal): Promise<MicCapture> {
	const audioCtx = await initAudio();
	signal?.throwIfAborted();

	const stream = await navigator.mediaDevices.getUserMedia({
		audio: {
			echoCancellation: false,
			noiseSuppression: false,
			autoGainControl: false
		}
	});

	try {
		signal?.throwIfAborted();
		const source = audioCtx.createMediaStreamSource(stream);
		const analyser = audioCtx.createAnalyser();
		analyser.fftSize = 4096;
		analyser.smoothingTimeConstant = 0;
		source.connect(analyser);
		return { stream, source, analyser, context: audioCtx };
	} catch (error) {
		for (const track of stream.getTracks()) track.stop();
		throw error;
	}
}

/** Release the exact microphone graph opened by its owner. */
export function closeMicrophone(current: MicCapture): void {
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
