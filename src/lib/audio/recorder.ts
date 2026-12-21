import { MICROPHONE_RECORDING_GAIN } from './mixer-policy';
/**
 * Capture separate scoring and playback audio. Microphone PCM goes to the
 * scorer; MediaRecorder preserves microphone + pre-master program audio.
 */

import { createScoringCapture, type ScoringAudio, type ScoringCapture } from './scoring-capture';
import type { RecorderTiming } from './capture-timing';

/** Attenuate raw mic signal (~-8 dB) so it balances with the metronome/playback mix. */
const MIC_RECORDING_GAIN = MICROPHONE_RECORDING_GAIN;

export interface RecordedAudio {
	/** Microphone plus pre-master program output, for listening. */
	blob: Blob;
	/** Microphone only, aligned to start(contextTime); null on capture failure. */
	scoringBlob: Blob | null;
	/** The microphone capture with its own samples beside the WAV; null on capture failure. */
	scoring: ScoringAudio | null;
}

/** The two recordings of a take, each as soon as it has stopped. */
export interface RecordedParts {
	/** Microphone plus pre-master program output, for listening. */
	playback: Promise<Blob>;
	/** The microphone capture; null on capture failure. */
	scoring: Promise<ScoringAudio | null>;
}

export interface RecorderOptions {
	/** The microphone capture's samples while it runs (`createScoringCapture`'s `onChunk`). */
	onScoringChunk?: (chunk: Float32Array, offset: number) => void;
}

export interface RecorderHandle {
	/** Begin this single-use take. Create a fresh handle for another take. */
	start(contextTime?: number): void;
	/** Stop both captures and return the playback mix and microphone scoring WAV. */
	stop(): Promise<RecordedAudio>;
	/**
	 * Stop both captures and hand each back when it is ready: the microphone
	 * capture does not wait for the MediaRecorder. `stop()` is both together.
	 */
	stopParts(): RecordedParts;
	/** Disconnect recording nodes from the audio graph. Safe to call multiple times. */
	dispose(): void;
	/**
	 * When the latest `start()` ran and when the recorder's own `start` event
	 * fired, on the audio and page clocks — diagnostic evidence for where the
	 * recording's first sample sits (capture-timing.ts). Null before `start()`.
	 */
	timing(): RecorderTiming | null;
}

/**
 * Preferred MIME type for recording. WebM/Opus on Chrome/Firefox,
 * MP4/AAC on Safari. Falls back to browser default.
 */
function preferredMimeType(): string {
	if (typeof MediaRecorder === 'undefined') return '';
	if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
	if (MediaRecorder.isTypeSupported('audio/mp4')) return 'audio/mp4';
	return '';
}

/**
 * Create a recorder that mixes the mic input and pre-master program (metronome)
 * into a single audio stream.
 *
 * Both sources are connected to a MediaStreamDestinationNode via fan-out —
 * existing connections (mic→analyser, programGain→speakers) are unaffected.
 */
export function createRecorder(
	micSource: MediaStreamAudioSourceNode,
	programGain: GainNode,
	audioCtx: AudioContext,
	options: RecorderOptions = {}
): RecorderHandle {
	const dest = audioCtx.createMediaStreamDestination();
	const micGain = audioCtx.createGain();
	micGain.gain.value = MIC_RECORDING_GAIN;
	micSource.connect(micGain);
	micGain.connect(dest);
	programGain.connect(dest);

	let scoring: ScoringCapture | null = null;
	try { scoring = createScoringCapture(micSource, audioCtx, options.onScoringChunk); }
	catch (error) { console.warn('Microphone scoring capture unavailable:', error); }
	let mediaRecorder: MediaRecorder | null = null;
	let chunks: Blob[] = [];
	let disposed = false;
	let hasStarted = false;
	let timing: RecorderTiming | null = null;
	let stopping: Promise<RecordedAudio> | null = null;
	let parts: RecordedParts | null = null;
	const now = () => ({ contextTime: audioCtx.currentTime, performanceNowMs: performance.now() });

	/** Tell both captures to stop, once, and hand each back when it is ready. */
	function stopParts(): RecordedParts {
		// stopAll can arrive while a completed window is still saving. Share
		// the pending stop rather than replacing the recorder's callback.
		if (parts) return parts;
		const recorder = mediaRecorder;
		if (!recorder) return { playback: Promise.resolve(new Blob([], { type: 'audio/webm' })), scoring: Promise.resolve(null) };
		const scoringAudio = scoring?.stop(audioCtx.currentTime) ?? Promise.resolve(null);
		const playbackAudio = new Promise<Blob>((resolve) => {
			if (recorder.state === 'inactive') {
				resolve(new Blob([], { type: 'audio/webm' }));
				return;
			}
			recorder.onstop = () => {
				const blob = new Blob(chunks, { type: recorder.mimeType });
				chunks = [];
				mediaRecorder = null;
				resolve(blob);
			};
			recorder.stop();
		});
		const stopped: RecordedParts = { playback: playbackAudio, scoring: scoringAudio };
		parts = stopped;
		void Promise.allSettled([playbackAudio, scoringAudio]).then(() => {
			if (parts === stopped) parts = null;
		});
		return stopped;
	}

	return {
		start(contextTime = audioCtx.currentTime) {
			if (disposed) return;
			if (hasStarted) throw new Error('Recorder handles are single-use. Create a new recorder for each take.');
			hasStarted = true;
			chunks = [];
			const mimeType = preferredMimeType();
			const recorder = new MediaRecorder(
				dest.stream,
				mimeType ? { mimeType } : undefined
			);
			mediaRecorder = recorder;
			recorder.ondataavailable = (e) => {
				if (e.data.size > 0) chunks.push(e.data);
			};
			const started: RecorderTiming = {
				mimeType: recorder.mimeType || mimeType,
				startCall: now(),
				startEvent: null
			};
			timing = started;
			recorder.onstart = () => {
				started.startEvent = now();
			};
			scoring?.start(contextTime);
			recorder.start();
		},

		stopParts,

		/** Both recordings together, once each has stopped. A call made while one is pending shares it. */
		stop(): Promise<RecordedAudio> {
			if (stopping) return stopping;
			const { playback, scoring: scoringAudio } = stopParts();
			stopping = Promise.all([playback, scoringAudio])
				.then(([blob, audio]) => ({ blob, scoringBlob: audio?.blob ?? null, scoring: audio }))
				.finally(() => { stopping = null; });
			return stopping;
		},

		timing() {
			return timing;
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			scoring?.dispose();
			try { micSource.disconnect(micGain); } catch { /* already disconnected */ }
			try { micGain.disconnect(dest); } catch { /* already disconnected */ }
			try { programGain.disconnect(dest); } catch { /* already disconnected */ }
		}
	};
}
