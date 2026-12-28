import type { TuningSample } from '$lib/scoring/tuning';

/**
 * Per-note tuning for one ear-training run, shown when the player pauses.
 *
 * Every note keeps its octave: on a horn the low D and the octave-key D are
 * different fingerings with different habits, and pooling them by pitch
 * class can turn two clusters into one median that describes neither. Only
 * notes actually played appear. Nothing here is persisted or scored.
 */

/** A note needs this many clean takes before its reading is a tendency. */
export const STEADY_TAKES = 3;
/** Within this many cents a note is in tune. */
export const IN_TUNE_CENTS = 5;
/** Upper edge of the silver fader band, in whole cents. */
export const SLIGHTLY_OFF_CENTS = 10;

export interface NoteTuning {
	/** Concert MIDI the note was played at. */
	midi: number;
	count: number;
	median: number;
	/** The middle half of the takes; null until the note is steady. */
	q1: number | null;
	q3: number | null;
	steady: boolean;
}

export interface TuningSummary {
	/** Notes played, low to high. */
	notes: NoteTuning[];
	/**
	 * Where the player's tuning sits as a whole: the median of the steady
	 * notes' medians, one vote per note so a much-played note can't drag it.
	 * Null until STEADY_TAKES notes are steady.
	 */
	centre: number | null;
}

/** Linear-interpolated quantile of an ascending list. */
function quantile(sorted: number[], q: number): number {
	const pos = (sorted.length - 1) * q;
	const lo = Math.floor(pos);
	const hi = Math.ceil(pos);
	return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Group a run's clean notes by the exact note played (concert MIDI, so each
 * octave stands alone), low to high, and read each one's median and middle
 * half, plus the player's centre once enough notes are steady.
 */
export function summarizeTuning(samples: readonly TuningSample[]): TuningSummary {
	const byMidi = new Map<number, number[]>();
	for (const { midi, cents } of samples) {
		const list = byMidi.get(midi) ?? [];
		list.push(cents);
		byMidi.set(midi, list);
	}
	const notes = [...byMidi.entries()]
		.sort(([a], [b]) => a - b)
		.map(([midi, cents]): NoteTuning => {
			const sorted = [...cents].sort((a, b) => a - b);
			const steady = sorted.length >= STEADY_TAKES;
			return {
				midi,
				count: sorted.length,
				median: quantile(sorted, 0.5),
				q1: steady ? quantile(sorted, 0.25) : null,
				q3: steady ? quantile(sorted, 0.75) : null,
				steady
			};
		});
	const steadyMedians = notes.filter(n => n.steady).map(n => n.median).sort((a, b) => a - b);
	const centre = steadyMedians.length >= STEADY_TAKES ? quantile(steadyMedians, 0.5) : null;
	return { notes, centre };
}

/** Describe only the measured centre. The faders already show each note's offset. */
export function tuningSummaryMessage(centre: number | null): string {
	if (centre === null) {
		return 'Your tuning centre needs three different notes with at least three clean readings each.';
	}
	const distance = Math.round(Math.abs(centre));
	if (distance <= IN_TUNE_CENTS) return 'Your centre is in tune.';
	const direction = centre > 0 ? 'sharp' : 'flat';
	return distance <= SLIGHTLY_OFF_CENTS ? `You are slightly ${direction}.` : `You are ${direction}.`;
}
