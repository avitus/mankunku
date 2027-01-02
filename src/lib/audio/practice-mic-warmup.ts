import { scopeLifetime } from '$lib/persistence/user-scope';
import { watchPracticeReset } from '$lib/persistence/practice-reset';
import { getNativeAudioContext } from './audio-context';
import { microphoneConstraints } from './microphone-constraints';
import { needsMicStabilization, observeMicClock } from './mic-stabilization';

interface WarmInput {
	stream: MediaStream;
	context: AudioContext;
	ready: () => boolean;
}

/** One setup visit owns an unattached stream. Only Start can connect a
 * source, after instrument decoding. No recording, analyser or score runs here. */
export class PracticeMicWarmup {
	private owner?: AbortController;
	private pending?: Promise<WarmInput | undefined>;
	private stream?: MediaStream;

	/** Only an explicit browser grant permits a speculative open. */
	start(): void {
		if (this.owner || document.hidden || !needsMicStabilization(navigator)) return;
		this.owner = new AbortController();
		const { signal } = this.owner;
		const account = scopeLifetime();
		const reset = watchPracticeReset();
		/** Release only this visit's unclaimed input. */
		const cancel = () => this.cancel();
		const idle = setTimeout(cancel, 90_000);
		signal.addEventListener('abort', () => clearTimeout(idle), { once: true });
		account.addEventListener('abort', cancel, { signal });
		window.addEventListener('storage', () => { if (reset()) cancel(); }, { signal });
		window.addEventListener('pagehide', cancel, { signal });
		document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, { signal });
		void this.prepare(signal).catch(() => {
			// Optional setup must never block the normal Start path.
			if (!signal.aborted) cancel();
		});
	}

	/** Use the very same audio clock as practice. A direct page load can
	 * need a gesture to resume it, even with microphone permission. */
	private async prepare(signal: AbortSignal): Promise<void> {
		const permission = await navigator.permissions.query({ name: 'microphone' as PermissionName });
		if (signal.aborted) return;
		if (permission.state !== 'granted') return this.cancel();
		permission.addEventListener('change', () => {
			if (permission.state !== 'granted') this.cancel();
		}, { signal });
		const context = await getNativeAudioContext();
		if (signal.aborted || permission.state !== 'granted') return;
		/** A blocked autoplay attempt can be retried on the next gesture. */
		const resume = () => {
			if (context.state === 'suspended') void context.resume().catch(() => {});
		};
		window.addEventListener('click', resume, { signal, capture: true });
		window.addEventListener('keydown', resume, { signal, capture: true });
		resume();
		this.pending = navigator.mediaDevices.getUserMedia(microphoneConstraints()).then(stream => {
			if (signal.aborted) {
				for (const track of stream.getTracks()) track.stop();
				return;
			}
			this.stream = stream;
			resume();
			const ready = observeMicClock(context);
			const timer = setInterval(ready, 100);
			signal.addEventListener('abort', () => clearInterval(timer), { once: true });
			return { stream, context, ready };
		}).catch(() => {
			if (!signal.aborted) this.cancel();
			return undefined;
		});
	}

	/** Consume once, joining an in-flight grant instead of opening a second
	 * stream. A disconnected device falls back to a fresh microphone. */
	async take(signal?: AbortSignal): Promise<WarmInput | undefined> {
		const owner = this.owner;
		if (!owner || !this.pending || signal?.aborted) {
			this.cancel();
			return;
		}
		// getUserMedia itself cannot be cancelled. Let Stop finish immediately
		// and leave the late stream for prepare() to close.
		signal?.addEventListener('abort', () => this.cancel(), { signal: owner.signal });
		const cancelled = new Promise<undefined>(resolve => {
			owner.signal.addEventListener('abort', () => resolve(undefined), { once: true });
		});
		const input = await Promise.race([this.pending, cancelled]);
		if (owner.signal.aborted) return;
		if (input?.stream.getAudioTracks()[0]?.readyState !== 'live') {
			this.cancel();
			return;
		}
		this.stream = undefined;
		this.cancel();
		return input;
	}

	/** Leave setup, time out, or retire the current account. Late grants
	 * see the aborted signal and release themselves. */
	cancel(): void {
		this.owner?.abort();
		this.owner = undefined;
		this.stream?.getTracks().forEach(track => track.stop());
		this.stream = undefined;
		this.pending = undefined;
	}
}
