import { initAudio, getAudioContext, getReplayGain } from './audio-context';

const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
const routed = new WeakSet<HTMLMediaElement>();
const pendingPlayback = new WeakMap<HTMLMediaElement, () => void>();
/** Route a media element through the same listening master, once per element. */
export async function connectMediaPlayback(element: HTMLMediaElement): Promise<void> {
	return routeMediaPlayback(element);
}

/** Prepare every route, including cached sources; an owner can cancel before allocation. */
async function routeMediaPlayback(element: HTMLMediaElement, prepare?: () => boolean): Promise<void> {
	await initAudio();
	const context = await getAudioContext();
	await context.resume();
	if (prepare && !prepare()) return;
	attachMediaSource(context, element);
}

/**
 * Make the element's one media source and connect it to the replay bus,
 * each at most once for an element.
 */
function attachMediaSource(context: AudioContext, element: HTMLMediaElement): void {
	if (!sources.has(element)) {
		sources.set(element, context.createMediaElementSource(element));
	}
	if (!routed.has(element)) {
		sources.get(element)!.connect(getReplayGain());
		routed.add(element);
	}
}

/** Cancel pending Play even when routing has already paused the native element. */
export function pauseMediaPlayback(element: HTMLMediaElement): void {
	pendingPlayback.get(element)?.();
	element.pause();
}

/** Stop and detach a replay element so a completed take does not retain its graph. */
export function disconnectMediaPlayback(element: HTMLMediaElement): void {
	pauseMediaPlayback(element);
	sources.get(element)?.disconnect();
	routed.delete(element);
}

// Bound the compressed input we decode in memory. A minute at 128 kb/s
// fits here. Longer recordings can stream through the existing player.
const maxDecodeBytes = 1024 * 1024;

/** Detach both completion paths even if starting the source fails. */
async function playUntilEnded(
	source: AudioBufferSourceNode | HTMLAudioElement, signal: AbortSignal, start: () => void | Promise<void>
): Promise<void> {
	let finish!: () => void;
	try {
		await new Promise<void>((resolve, reject) => {
			finish = resolve;
			signal.addEventListener('abort', finish);
			source.onended = finish;
			if ('onerror' in source) source.onerror = () => reject(source.error);
			start()?.catch(reject);
		});
	} finally {
		signal.removeEventListener('abort', finish);
		source.onended = null;
		if ('onerror' in source) source.onerror = null;
	}
}

/** Play a saved mix through Master until it ends or its owner cancels.
 * Avoid putting Safari into media playback mode between practice runs.
 * Native controls elsewhere still own their media elements. */
export async function playRecordedTake(blob: Blob, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	const context = await initAudio();
	if (signal.aborted) return;
	await context.resume();
	if (signal.aborted) return;

	let buffer: AudioBuffer | undefined;
	if (blob.size <= maxDecodeBytes) {
		try {
			const bytes = await blob.arrayBuffer();
			if (signal.aborted) return;
			buffer = await context.decodeAudioData(bytes);
		} catch {
			// Some formats are playable only by the browser's media decoder.
		}
		if (signal.aborted) return;
	}

	if (buffer) {
		const source = context.createBufferSource();
		source.buffer = buffer;
		try {
			source.connect(getReplayGain());
			await playUntilEnded(source, signal, () => source.start());
			if (signal.aborted) source.stop();
		} finally {
			source.disconnect();
		}
		return;
	}

	const element = new Audio();
	const url = URL.createObjectURL(blob);
	try {
		attachMediaSource(context, element);
		element.src = url;
		await playUntilEnded(element, signal, () => element.play());
	} finally {
		disconnectMediaPlayback(element);
		URL.revokeObjectURL(url);
	}
}

/** Native controls retain transport; silence the element until Master owns its output. */
export function mixAudio(element: HTMLMediaElement): { destroy(): void } {
	let destroyed = false;
	let connected = false;
	let pending = false;
	let wantsPlayback = false;
	let internalPauses = 0;
	const cancelPending = () => { wantsPlayback = false; };
	pendingPlayback.set(element, cancelPending);
	/** Ignore only pause events caused by this action's routing preparation. */
	const pauseForRouting = () => {
		if (!element.paused) internalPauses++;
		element.pause();
	};
	/** Retain a user Pause even when initialization has not finished. */
	const paused = () => {
		if (internalPauses > 0) internalPauses--;
		else wantsPlayback = false;
	};
	const initialVolume = element.volume;
	element.volume = 0;
	/** A late rejection belongs to this action, never to a replacement owner. */
	const failed = (error: unknown) => {
		if (destroyed) return;
		pauseMediaPlayback(element);
		console.warn('Audio playback unavailable', error);
	};
	/** Attach or resume the shared output before native playback becomes audible. */
	const play = () => {
		if (element.paused) return; // A queued Play may already have been canceled.
		wantsPlayback = true;
		if (pending) return;
		if (connected) {
			void routeMediaPlayback(element, () => !destroyed)
				.catch(failed);
			return;
		}
		pending = true;
		pauseForRouting();
		void routeMediaPlayback(element, () => {
			if (destroyed) return false;
			pauseForRouting();
			// Restore volume while paused, before the source owns the output.
			// Leave the element's native mute setting under the user's control.
			element.volume = initialVolume;
			return true;
		}).then(async () => {
			if (destroyed) return;
			connected = true;
			if (wantsPlayback) await element.play();
		}).catch(failed).finally(() => { pending = false; });
	};
	element.addEventListener('play', play);
	element.addEventListener('pause', paused);
	return {
		/** Cancel pending routing and release this element's audio connection. */
		destroy() {
			destroyed = true;
			element.removeEventListener('play', play);
			element.removeEventListener('pause', paused);
			disconnectMediaPlayback(element);
			if (!connected) element.volume = initialVolume;
			if (pendingPlayback.get(element) === cancelPending) pendingPlayback.delete(element);
		}
	};
}
