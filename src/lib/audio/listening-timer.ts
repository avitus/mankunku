import { listeningDeadline } from './capture-window';
import type { PitchReading } from './pitch-frame';

/** The least silence that ends a take, seconds. */
export const SILENCE_SECONDS = 2;

/**
 * How long a take may go without a confident reading before it ends: two
 * seconds, or one bar where a bar is longer (`barSeconds`; two seconds when
 * that is not a positive, finite number).
 *
 * It was two seconds at every tempo until 2026-12-21. A player may rest a
 * bar before answering: in the Ear Training takes saved to 2026-12-19, all at
 * 100 BPM, the answer comes a bar later after 237 of the 524 calls that run
 * to within a beat and a half of their bar line. A faint trace of the band
 * can begin a take before the player does (149 of 651 takes began on one),
 * and the silence was then counted from the trace. At 100 BPM the answer
 * arrived with 0.3 s to spare at the least; a bar is 2.4 s there, and longer
 * than the limit at any tempo under 120 BPM, so under about 95 BPM such an
 * answer came after the take had ended. Andy, 2026-12-21: "Yes, a full bar".
 *
 * With a bar of silence allowed, an answer a bar later arrives in time after
 * a call that runs to its bar line: the entrance is listened for a beat and
 * 0.07 s after that line (`entranceListeningStart`), so a trace can begin a
 * take no sooner, and the answer is heard a bar and about 0.15 s after the
 * line. After a call that ends a beat or more before its bar line the
 * entrance is listened for sooner, and a trace at that first instant can
 * leave a bar-later answer a tenth of a second or more late; in the same
 * takes the player answers such calls on the next downbeat (119 of 126).
 *
 * The cost is to a take that is given up: it ends a bar after its last
 * reading where it ended two seconds after it, or when its own time runs
 * out, whichever comes first.
 */
export function silenceLimitSeconds(barSeconds: number): number {
	return Number.isFinite(barSeconds) && barSeconds > SILENCE_SECONDS ? barSeconds : SILENCE_SECONDS;
}

/** What a take's timer is told beyond its start and its time. */
export interface ListeningTimerOptions {
	/**
	 * From when the page listened for the entrance (`entranceListeningStart`).
	 * Readings before it (the call's own last note, when the capture opened on
	 * it) take no part in moving the phrase timer. The arm instant when absent.
	 */
	listenFrom?: number;
	/** The silence that ends the take, seconds (`silenceLimitSeconds`). Two seconds when absent. */
	silenceSeconds?: number;
}

/** A running take's timer: told of each confident reading, and stopped by hand when the take is. */
export interface ListeningTimer {
	hear(now: number, getReadings: () => PitchReading[]): void;
	stop(): void;
}

/**
 * Bound one Ear Training take from its first confident reading. A faint
 * lead-in can move the phrase timer once. The independent ceiling allows
 * at most one silence window of extra time, even if readings keep arriving
 * or the detector clock stalls.
 */
export function startListeningTimer(
	firstTime: number,
	allowedSeconds: number,
	finish: () => void,
	options: ListeningTimerOptions = {}
): ListeningTimer {
	const { listenFrom = 0, silenceSeconds = SILENCE_SECONDS } = options;
	const silenceMs = silenceSeconds * 1000;
	const allowedMs = allowedSeconds * 1000;
	let corrected = false;
	let stopped = false;
	const ceiling = setTimeout(expire, allowedMs + silenceMs);
	let phrase = setTimeout(expire, allowedMs);
	let silence = setTimeout(expire, silenceMs);

	/** Cancel all three timers on manual stop or expiry. */
	function stop(): void {
		stopped = true;
		clearTimeout(ceiling);
		clearTimeout(phrase);
		clearTimeout(silence);
	}

	/** The first timer to expire owns completion. */
	function expire(): void {
		if (stopped) return;
		stop();
		finish();
	}

	/** Refresh silence on each confident frame and allow one late entry. */
	function hear(now: number, getReadings: () => PitchReading[]): void {
		if (stopped) return;
		clearTimeout(silence);
		silence = setTimeout(expire, silenceMs);
		if (corrected) return;
		const deadline = listeningDeadline(getReadings(), allowedSeconds, listenFrom);
		if (deadline === null || deadline <= firstTime + allowedSeconds) return;
		corrected = true;
		clearTimeout(phrase);
		phrase = setTimeout(expire, Math.max(0, deadline - now) * 1000);
	}

	return { hear, stop };
}
