import { listeningDeadline } from './capture-window';
import type { PitchReading } from './pitch-frame';

const SILENCE_MS = 2000;

/**
 * Bound one Ear Training take from its first confident reading. A faint
 * lead-in can move the phrase timer once. The independent ceiling allows
 * at most one silence window of extra time, even if readings keep arriving
 * or the detector clock stalls. `listenFrom` is from when the page listened
 * for the entrance: readings before it (the call's own last note, when the
 * capture opened on it) take no part in moving the phrase timer.
 */
export function startListeningTimer(firstTime: number, allowedSeconds: number, finish: () => void, listenFrom: number = 0) {
	const allowedMs = allowedSeconds * 1000;
	let corrected = false;
	let stopped = false;
	const ceiling = setTimeout(expire, allowedMs + SILENCE_MS);
	let phrase = setTimeout(expire, allowedMs);
	let silence = setTimeout(expire, SILENCE_MS);

	/** Cancel all three timers on manual stop or expiry. */
	function stop() {
		stopped = true;
		clearTimeout(ceiling);
		clearTimeout(phrase);
		clearTimeout(silence);
	}

	/** The first timer to expire owns completion. */
	function expire() {
		if (stopped) return;
		stop();
		finish();
	}

	/** Refresh silence on each confident frame and allow one late entry. */
	function hear(now: number, getReadings: () => PitchReading[]) {
		if (stopped) return;
		clearTimeout(silence);
		silence = setTimeout(expire, SILENCE_MS);
		if (corrected) return;
		const deadline = listeningDeadline(getReadings(), allowedSeconds, listenFrom);
		if (deadline === null || deadline <= firstTime + allowedSeconds) return;
		corrected = true;
		clearTimeout(phrase);
		phrase = setTimeout(expire, Math.max(0, deadline - now) * 1000);
	}

	return { hear, stop };
}
