import { IN_TUNE_CENTS } from '$lib/scoring/tuning-summary';

const SHOW_CENTS = 10;
const SHOW_MS = 200;
const CLEAR_MS = 400;
const SMOOTHING_MS = 350;

type ResponseFrame = { time: number; cents: number } | null;

/**
 * Feed every response frame, including repeated pitches. A rest freezes both
 * the trailing average and the time qualifying a change. A new practice run
 * starts with a fresh filter. Only the display uses this reading.
 */
export function createLiveTuning(): (reading: ResponseFrame) => number | null {
	let lastMs: number | null = null;
	let average = 0;
	let weight = 0;
	let dwell = 0;
	let visible = false;

	return (reading: ResponseFrame): number | null => {
		// The detector clock (seconds) restarts for each take. Limit the weight
		// of the first frame after a stall, and never count a rest as a note.
		const now = reading ? reading.time * 1000 : null;
		const ms = now === null || lastMs === null ? 0 : Math.min(50, now - lastMs);
		lastMs = now;
		if (reading && ms > 0) {
			// Normalise the exponential average while it fills so neither
			// silence nor one noisy attack dominates the first few notes.
			const alpha = 1 - Math.exp(-ms / SMOOTHING_MS);
			weight += alpha * (1 - weight);
			average += alpha / weight * (reading.cents - average);

			// Compare the same whole cents as the faders, symmetrically.
			const distance = Math.round(Math.abs(average));
			const changing = visible ? distance <= IN_TUNE_CENTS : distance >= SHOW_CENTS;
			dwell = changing ? dwell + ms : 0;
			if (dwell >= (visible ? CLEAR_MS : SHOW_MS)) {
				visible = !visible;
				dwell = 0;
			}
		}
		return visible ? Math.sign(average) * Math.round(Math.abs(average)) : null;
	};
}
