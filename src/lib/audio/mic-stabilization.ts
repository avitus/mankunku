/** Limit the workaround to Safari on macOS. Desktop-mode iPads can also say Macintosh. */
export function needsMicStabilization(browser: Pick<Navigator, 'platform' | 'userAgent' | 'maxTouchPoints'>): boolean {
	return browser.platform.startsWith('Mac') && browser.maxTouchPoints < 2 &&
		/Macintosh.*AppleWebKit\/.*Version\/.*Safari\//.test(browser.userAgent) &&
		!/Mobile\/|Chrome\/|Chromium\//.test(browser.userAgent);
}

/** A short steady interval between the two Mac route changes is a false start.
 * Span the three-second device release, then require recent evidence of progress. */
export class MicClock {
	private previous = 0;
	private since = 0;
	private lag = 0;

	/** Both times are milliseconds relative to getUserMedia resolving. */
	ready(wall: number, audio: number, running: boolean): boolean {
		const lag = wall - audio;
		if (!running || wall - this.previous > 300 || Math.abs(lag - this.lag) > 25) {
			this.since = wall;
			this.lag = lag;
		}
		this.previous = wall;
		return wall >= 4200 && wall - this.since >= 900;
	}
}

type PlaybackClock = Pick<AudioContext, 'currentTime' | 'state'>;

/** Observe the shared playback clock from mic readiness, including any time
 * spent choosing settings. Always sample again just before attachment. */
export function observeMicClock(context: PlaybackClock) {
	const wall = performance.now();
	const audio = context.currentTime;
	const clock = new MicClock();
	return () => clock.ready(performance.now() - wall, (context.currentTime - audio) * 1000, context.state === 'running');
}

/** Distinguish a route failure from permission denial and offline sample loading. */
export class MicStartupError extends Error {
	constructor() {
		super('Microphone timing didn’t settle. Keep this tab active and try again.');
	}
}

/** Wait with the track open but no Web Audio source queue. Return the actual wait for diagnostics. */
export async function stabilizeMicrophone(
	context: PlaybackClock,
	track: MediaStreamTrack,
	signal?: AbortSignal,
	onWaiting?: () => void,
	observed?: () => boolean
): Promise<number> {
	signal?.throwIfAborted();
	if (!needsMicStabilization(navigator)) return 0;
	if (track.readyState !== 'live' || context.state === 'closed') throw new MicStartupError();
	const ready = observed ?? observeMicClock(context);
	if (ready()) return 0;
	const start = performance.now();
	onWaiting?.();
	return new Promise<number>((resolve, reject) => {
		/** Release the poll even if Stop wins while the clock is frozen. */
		function cleanup(): void {
			clearInterval(timer);
			signal?.removeEventListener('abort', abort);
		}
		/** Propagate Stop to the stream owner for track cleanup. */
		function abort(): void {
			cleanup();
			reject(signal?.reason);
		}
		const timer = setInterval(() => {
			const elapsed = performance.now() - start;
			if (elapsed >= 10000 || track.readyState !== 'live' || context.state === 'closed') {
				cleanup();
				reject(new MicStartupError());
			} else if (ready()) {
				cleanup();
				resolve(Math.round(elapsed));
			}
		}, 100);
		signal?.addEventListener('abort', abort, { once: true });
		if (signal?.aborted) abort();
	});
}
