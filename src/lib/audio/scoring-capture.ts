import { getNativeAudioContext } from './audio-context';
import { encodeWavMono16 } from './wav';
import { nativeMicrophoneInput } from './room-scoring-state.svelte';
import { loadWorklet } from './load-worklet';

const contexts = new WeakMap<AudioContext, AudioContext>();

/** Load before practice begins so opening a timed window needs no await. */
export async function prepareScoringCapture(context: AudioContext, signal?: AbortSignal): Promise<void> {
	const native = await getNativeAudioContext(context);
	await loadWorklet(native, new URL('./scoring-capture-worklet.js', import.meta.url), signal);
	contexts.set(context, native);
}

/** The microphone capture of one take. */
export interface ScoringAudio {
	/** The capture as a 16-bit WAV: what is saved. */
	blob: Blob;
	/** The capture's own samples, before the WAV rounded them. */
	samples: Float32Array;
	sampleRate: number;
}

export interface ScoringCapture {
	start(contextTime: number): void;
	stop(contextTime: number): Promise<ScoringAudio | null>;
	dispose(): void;
}

/** Samples in each chunk a capture posts while it runs, when a caller asks for chunks: 46 ms at 44.1 kHz. */
export const SCORING_CHUNK_SAMPLES = 2048;

/**
 * Capture unity-gain mic PCM only; failure leaves the live mic score intact.
 *
 * With `onChunk` the capture also hands on its samples while it runs, in
 * chunks of `SCORING_CHUNK_SAMPLES` with each chunk's place in the
 * recording, until `stop` is called. They are a copy for a reader that
 * follows the take; the recording `stop` resolves with is the capture.
 */
export function createScoringCapture(
	source: MediaStreamAudioSourceNode,
	context: AudioContext,
	onChunk?: (chunk: Float32Array, offset: number) => void
): ScoringCapture | null {
	const native = contexts.get(context);
	if (!native) return null;
	return createMonoCapture(native, nativeMicrophoneInput(native, source), onChunk);
}

/** Tap a native mono feed, including a single output of an interface channel splitter. */
export function createMonoCapture(
	native: AudioContext,
	mic: AudioNode,
	onChunk?: (chunk: Float32Array, offset: number) => void,
	output = 0
): ScoringCapture {
	const node = new AudioWorkletNode(native, 'scoring-capture', { channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] });
	try {
		if (output) mic.connect(node, output);
		else mic.connect(node);
		node.connect(native.destination);
	} catch (error) {
		try { mic.disconnect(node); } catch { /* connection may have failed */ }
		node.disconnect();
		node.port.close();
		throw error;
	}
	let disposed = false;
	let failed = false;
	let finish: ((audio: ScoringAudio | null) => void) | undefined;
	let pending: Promise<ScoringAudio | null> | undefined;
	node.onprocessorerror = () => { failed = true; finish?.(null); };
	node.port.onmessage = ({ data }) => {
		// A chunk is not the capture's answer, and none is wanted once it has been told to stop.
		if (data.chunk) {
			if (!pending && !disposed) onChunk?.(data.chunk, data.offset);
			return;
		}
		if (data.failed) { failed = true; finish?.(null); return; }
		try {
			finish?.(data.samples?.length
				? { blob: new Blob([encodeWavMono16(data.samples, native.sampleRate)], { type: 'audio/wav' }), samples: data.samples, sampleRate: native.sampleRate }
				: null);
		} catch { failed = true; finish?.(null); }
	};
	return {
		/** Tell the worklet which frame is the recording's first, and whether to post chunks as it goes. */
		start(contextTime) {
			if (!disposed) {
				node.port.postMessage({
					type: 'start',
					frame: Math.round(contextTime * native.sampleRate),
					...(onChunk ? { chunk: SCORING_CHUNK_SAMPLES } : {})
				});
			}
		},
		/** Tell the worklet which frame ends the recording and wait up to a second for it; null if it never answers. */
		stop(contextTime) {
			if (pending) return pending;
			if (disposed || failed) return Promise.resolve(null);
			pending = new Promise(resolve => {
				const timeout = setTimeout(() => finish?.(null), 1000);
				finish = audio => { clearTimeout(timeout); finish = undefined; resolve(audio); };
				node.port.postMessage({ type: 'stop', frame: Math.round(contextTime * native.sampleRate) });
			});
			return pending;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			finish?.(null);
			node.port.postMessage({ type: 'dispose' });
			try { mic.disconnect(node); } catch { /* mic may already be stopped */ }
			node.disconnect();
			node.port.close();
		}
	};
}
