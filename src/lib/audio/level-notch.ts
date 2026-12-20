/**
 * Tongued repeats read from the samples (2026-12-16).
 *
 * Every re-articulation check in note-segmenter.ts reads the detector's
 * frames: a measure taken over one 93 ms window, a window every 17 ms. A
 * tongue lasts 20 to 100 ms, so whether a window happens to sit across it
 * decides the measure, and where the windows fall against the playing is
 * arbitrary. Swept over five frame phases, eight tongued repeats in the
 * corpus were found at some phases and missed at others, three of them at
 * two phases of five (pitch-replay-frame-phase.test.ts).
 *
 * This module has no frame grid in it. Inside a stretch of one pitch it
 * follows the level of the horn's band (250–5000 Hz, `bandRmsMin`'s band) in
 * 1.5 ms steps, each step the RMS over two whole cycles of the note, so the
 * waveform's own ripple is not in the curve. A NOTCH is a place where that
 * level sits under both its shoulders, the median level 30 to 100 ms before
 * and after. The tongue stops the reed for a moment and lets it go: the
 * level falls and comes back inside a tenth of a second. Breath and vibrato
 * move the level too, but over longer spans, so both shoulders move with it.
 *
 * A click cannot make a notch: it only adds energy, and almost none of a
 * cymbal's lies in this band. It can stand on top of one, which is the
 * common case, since the beat is where notes start.
 *
 * The frames still say WHERE to look and at what pitch: the scan runs over
 * stretches of confident readings on one pitch, and nothing within 100 ms of
 * a stretch's ends is judged, so a frame more or less at either end changes
 * nothing inside. Measured on both corpora at five frame phases, a notch's
 * depth moves by under 1 dB from phase to phase (0.1–0.3 dB for most: the
 * pitch the frames report, and so the two cycles measured, differs a little).
 *
 * Since 2026-12-18 the same scan also runs on the band above 1.5 kHz
 * (`findUpperNotches`): a tongue that rests on the reed without stopping the
 * note takes the high partials and leaves the level standing. Since
 * 2026-12-20 that scan also reports a shallower notch when the note comes
 * back louder: a ghosted note and its accented repeat, where the level
 * never comes down at all (REATTACK_*).
 *
 * Only paths that hold the samples have this evidence: `replaySamples`
 * computes it, so the ear-training rescore, the recorder and the diagnostics
 * replay do; lick practice and tune practice score the live frames and keep
 * the frame checks alone.
 */

/** Seconds between two points of the level curve, in samples at any rate. */
const STEP_SAMPLES = 64;
/** The shoulders: the median level from NEAR to FAR either side of a point. */
const SHOULDER_NEAR = 0.03;
const SHOULDER_FAR = 0.1;
/** A notch shallower than this is not reported. */
const REPORT_DB = 1.5;
/** How far either side of its lowest point a notch's transient is looked for. */
const TRANSIENT_REACH = 0.02;
/** A run of exact zeros this long is audio the stream lost, not a tongue. */
const LOST_AUDIO_SECONDS = 0.002;
/** Lag search either side of the period, as `measureShapeBreak` allows for a bend. */
const LAG_TOLERANCE = 0.04;

/** An upper-band notch shallower than this is not reported, unless the note comes back louder. */
const UPPER_REPORT_DB = 6;
/**
 * Ahead of a louder note an upper-band notch is reported from this depth,
 * when the horn band's level steps up this far across it (REATTACK_*).
 */
const REATTACK_REPORT_DB = 3;
const REATTACK_REPORT_STEP_DB = 3;
/**
 * The upper band's level is taken over the whole cycles nearest this long,
 * two at least: the band holds a note's high partials, whose sum beats
 * within a cycle, and over two cycles of a soprano's note (4 ms) the curve
 * still carries that.
 */
const UPPER_WINDOW_SECONDS = 0.006;

/** `bandRmsMin`'s band (pitch-frame.ts): under it the kick, over it the cymbals. */
const BAND_HP_HZ = 250;
const BAND_HP_STAGES = 2;
const BAND_LP_HZ = 5000;
const BAND_LP_STAGES = 4;
/** `upperRms`'s band (pitch-frame.ts): the partials a resting tongue takes first. */
const UPPER_HP_HZ = 1500;
const UPPER_HP_STAGES = 3;

/** A stretch of one pitch to scan, on the samples' own clock. */
export interface PitchStretch {
	/** Seconds from sample zero to the centre of the stretch's first and last frames. */
	start: number;
	end: number;
	/** The pitch the stretch holds, in Hz. */
	frequency: number;
	/**
	 * Seconds earlier than `start` the stretch could have begun had the frames
	 * fallen otherwise: one frame hop (`replaySamples` sets it). The upper
	 * band's scan judges a tongue ahead of a louder note from that much sooner
	 * and lets a notch's width reach back that far. Absent, the scan is as it
	 * was before 2026-12-20.
	 */
	lead?: number;
}

/** A place where the horn-band level sits under both its shoulders. */
export interface LevelNotch {
	/**
	 * The middle of the notch: of the span the level spends more than half
	 * its depth down. (The lowest point itself wanders along a flat floor.)
	 * On the samples' clock from `findLevelNotches`.
	 */
	time: number;
	/** dB the level sits under the lower shoulder. */
	depth: number;
	/** Seconds the level spends more than half that depth down. */
	width: number;
	/** dB from the shoulder before to the shoulder after: under zero, the note is fading. */
	step: number;
	/** dB from the stretch's median level to the shoulder before: far under zero, a tail. */
	level: number;
	/** Cycle-to-cycle likeness of the band over the shoulder before (1 = a steady tone). */
	toneBefore: number;
	/** The same over the shoulder after. */
	toneAfter: number;
	/** Lowest cycle-to-cycle likeness of the FULL-band waveform within 20 ms of the notch. */
	transient: number;
	/** The full band's likeness over the shoulder before, the transient's baseline. */
	transientBase: number;
	/**
	 * Set on a notch of the upper band (`findUpperNotches`): `depth` and
	 * `width` are that band's. Every other measure is the horn band's at the
	 * same place, as on a level notch.
	 */
	upper?: true;
	/** On a notch of the upper band: dB from that band's shoulder before to its shoulder after. */
	upperStep?: number;
	/**
	 * Set on a notch of the upper band less than SHOULDER_FAR after its
	 * stretch's start, where the scan reaches only with `PitchStretch.lead`:
	 * at another frame phase the same notch lies past that line. Only a
	 * tongue ahead of a louder note is judged there (REATTACK_*).
	 */
	early?: true;
}

/** One 2-pole Butterworth section in place, as pitch-frame.ts's `biquadInPlace`. */
function biquad(buf: Float32Array, sampleRate: number, cutoffHz: number, kind: 'hp' | 'lp'): void {
	const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
	const cosW = Math.cos(w0);
	const alpha = Math.sin(w0) / Math.SQRT2;
	const a0 = 1 + alpha;
	const b0 = (kind === 'hp' ? (1 + cosW) / 2 : (1 - cosW) / 2) / a0;
	const b1 = (kind === 'hp' ? -(1 + cosW) : 1 - cosW) / a0;
	const a1 = (-2 * cosW) / a0;
	const a2 = (1 - alpha) / a0;
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	for (let i = 0; i < buf.length; i++) {
		const x = buf[i];
		const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = x;
		y2 = y1;
		y1 = y;
		buf[i] = y;
	}
}

/** The last recording filtered, so a scan stretch by stretch filters it once. */
let filtered: { samples: Float32Array; sampleRate: number; band: Float32Array } | null = null;

/** The 250–5000 Hz band of a whole recording, filtered from its first sample. */
function hornBand(samples: Float32Array, sampleRate: number): Float32Array {
	if (filtered && filtered.samples === samples && filtered.sampleRate === sampleRate &&
		filtered.band.length === samples.length) return filtered.band;
	const band = Float32Array.from(samples);
	for (let s = 0; s < BAND_HP_STAGES; s++) biquad(band, sampleRate, BAND_HP_HZ, 'hp');
	for (let s = 0; s < BAND_LP_STAGES; s++) biquad(band, sampleRate, BAND_LP_HZ, 'lp');
	filtered = { samples, sampleRate, band };
	return band;
}

/** The last recording's upper band, kept as `filtered` is. */
let filteredUpper: { samples: Float32Array; sampleRate: number; band: Float32Array } | null = null;

/** The 1500–5000 Hz band of a whole recording, filtered from its first sample. */
function upperBand(samples: Float32Array, sampleRate: number): Float32Array {
	if (filteredUpper && filteredUpper.samples === samples && filteredUpper.sampleRate === sampleRate &&
		filteredUpper.band.length === samples.length) return filteredUpper.band;
	const band = Float32Array.from(samples);
	for (let s = 0; s < UPPER_HP_STAGES; s++) biquad(band, sampleRate, UPPER_HP_HZ, 'hp');
	for (let s = 0; s < BAND_LP_STAGES; s++) biquad(band, sampleRate, BAND_LP_HZ, 'lp');
	filteredUpper = { samples, sampleRate, band };
	return band;
}

/** The middle value of `values[from, to)`, or NaN when the range is empty. */
function median(values: ArrayLike<number>, from: number, to: number): number {
	const slice = Array.prototype.slice.call(values, Math.max(0, from), to) as number[];
	if (slice.length === 0) return NaN;
	slice.sort((a, b) => a - b);
	return slice[slice.length >> 1];
}

/**
 * How alike the cycle before `centre` and the cycle after it are: the best
 * normalised correlation over lags within LAG_TOLERANCE of `period`, and of
 * twice the period, so a note the detector read an octave high still reads
 * as a tone.
 */
function cycleLikeness(x: Float32Array, centre: number, period: number): number {
	let best = -1;
	for (const multiple of [1, 2]) {
		const p = period * multiple;
		const lo = Math.max(2, Math.floor(p * (1 - LAG_TOLERANCE)));
		const hi = Math.ceil(p * (1 + LAG_TOLERANCE));
		for (let lag = lo; lag <= hi; lag++) {
			const from = centre - lag;
			if (from < 0 || centre + lag > x.length) continue;
			let ab = 0, aa = 0, bb = 0;
			for (let i = 0; i < lag; i++) {
				const a = x[from + i];
				const b = x[centre + i];
				ab += a * b;
				aa += a * a;
				bb += b * b;
			}
			if (aa <= 0 || bb <= 0) continue;
			const r = ab / Math.sqrt(aa * bb);
			if (r > best) best = r;
		}
	}
	return best;
}

/** Whether `samples[from..to)` holds a run of exact zeros at least `run` long. */
function hasZeroRun(samples: Float32Array, from: number, to: number, run: number): boolean {
	let length = 0;
	for (let i = Math.max(0, from); i < Math.min(samples.length, to); i++) {
		length = samples[i] === 0 ? length + 1 : 0;
		if (length >= run) return true;
	}
	return false;
}

/**
 * Every notch of at least REPORT_DB in the horn-band level inside each
 * stretch, with what the rule in `notchArticulations` needs to judge it.
 * Times are seconds from sample zero. Nothing within SHOULDER_FAR of a
 * stretch's ends is reported, and neither is a notch that holds lost audio.
 */
export function findLevelNotches(
	samples: Float32Array,
	sampleRate: number,
	stretches: PitchStretch[]
): LevelNotch[] {
	if (stretches.length === 0 || samples.length === 0) return [];
	const band = hornBand(samples, sampleRate);
	const dt = STEP_SAMPLES / sampleRate;
	const near = Math.round(SHOULDER_NEAR / dt);
	const far = Math.round(SHOULDER_FAR / dt);
	const reach = Math.round(TRANSIENT_REACH / dt);
	const notches: LevelNotch[] = [];

	for (const stretch of stretches) {
		if (!(stretch.frequency > 0)) continue;
		const period = sampleRate / stretch.frequency;
		const half = Math.round(period);
		const first = Math.max(2 * half, Math.round(stretch.start * sampleRate));
		const last = Math.min(samples.length - 2 * half - 1, Math.round(stretch.end * sampleRate));
		const n = Math.floor((last - first) / STEP_SAMPLES) + 1;
		if (n < 2 * far + 1) continue;

		// The level: RMS of the band over two whole cycles centred on each step.
		const energy = new Float64Array(last + half - (first - half) + 2);
		const origin = first - half;
		for (let i = 0; i + 1 < energy.length; i++) energy[i + 1] = energy[i] + band[origin + i] * band[origin + i];
		const level = new Float64Array(n);
		for (let k = 0; k < n; k++) {
			const c = first + k * STEP_SAMPLES - origin;
			level[k] = Math.sqrt((energy[c + half] - energy[c - half]) / (2 * half));
		}
		const overall = median(level, 0, n);

		// How far each step sits under the lower of its two shoulders.
		const under = new Float64Array(n);
		const before = new Float64Array(n);
		const after = new Float64Array(n);
		for (let k = far; k < n - far; k++) {
			before[k] = median(level, k - far, k - near + 1);
			after[k] = median(level, k + near, k + far + 1);
			under[k] = level[k] > 0 ? 20 * Math.log10(Math.min(before[k], after[k]) / level[k]) : 0;
		}

		for (let k = far; k < n - far; k++) {
			if (under[k] < REPORT_DB) continue;
			let deepest = true;
			for (let j = Math.max(far, k - near); j <= Math.min(n - far - 1, k + near); j++) {
				if (under[j] > under[k] || (under[j] === under[k] && j < k)) {
					deepest = false;
					break;
				}
			}
			if (!deepest) continue;
			let from = k;
			let to = k;
			while (from > far && under[from - 1] > under[k] / 2) from--;
			while (to < n - far - 1 && under[to + 1] > under[k] / 2) to++;
			const centre = first + ((from + to) / 2) * STEP_SAMPLES;
			if (hasZeroRun(samples, first + from * STEP_SAMPLES - half, first + to * STEP_SAMPLES + half,
				Math.round(LOST_AUDIO_SECONDS * sampleRate))) continue;

			/** Cycle likeness at every `stride`-th step from `a` to `b`. */
			const likeness = (x: Float32Array, a: number, b: number, stride: number): number[] => {
				const out: number[] = [];
				for (let j = a; j <= b; j += stride) out.push(cycleLikeness(x, first + j * STEP_SAMPLES, period));
				return out;
			};
			const toneBefore = likeness(band, k - far, k - near, 4);
			const toneAfter = likeness(band, k + near, k + far, 4);
			const fullBefore = likeness(samples, k - far, k - near, 4);
			const fullAt = likeness(samples, k - reach, k + reach, 1);
			notches.push({
				time: centre / sampleRate,
				depth: under[k],
				width: (to - from + 1) * dt,
				step: 20 * Math.log10(after[k] / before[k]),
				level: 20 * Math.log10(before[k] / overall),
				toneBefore: median(toneBefore, 0, toneBefore.length),
				toneAfter: median(toneAfter, 0, toneAfter.length),
				transient: Math.min(...fullAt),
				transientBase: median(fullBefore, 0, fullBefore.length)
			});
		}
	}
	return notches.sort((a, b) => a.time - b.time);
}

/**
 * Every notch of at least UPPER_REPORT_DB in the level of the UPPER band
 * (1500–5000 Hz) inside each stretch: the damped reed, read from the samples
 * (2026-12-18).
 *
 * A tongue that rests on the reed without stopping the note takes the high
 * partials first: the fundamental holds, the full level gives a decibel or
 * two, and the band above 1.5 kHz falls 10 dB and comes back inside a tenth
 * of a second. The frame check for that shape (the damped-reed tier in
 * note-segmenter.ts) reads the band through 93 ms windows, and a V that is
 * 40 ms wide is smeared to half its depth there: 2026-12-18 Step Up Blue's
 * second F reads 5.7 dB down in the frames and 11.4 dB here.
 *
 * The scan is `findLevelNotches`'s, on the other band: the same steps, the
 * same shoulders, nothing judged within SHOULDER_FAR of a stretch's ends,
 * lost audio skipped. `depth` and `width` are the upper band's; `step`,
 * `level`, the tone either side and the transient are the horn band's and
 * the full band's at the same place, so `isNotchInNote` asks of this notch
 * what it asks of a level notch. Each is marked `upper`.
 *
 * Since 2026-12-20 two things more, both for a tongue ahead of a louder note
 * (REATTACK_*). A notch from REATTACK_REPORT_DB is reported when the horn
 * band's level steps up REATTACK_REPORT_STEP_DB across it: a notch is
 * measured under the lower of its shoulders, and ahead of a louder note
 * that is the note before, which a tongue does not sit 6 dB under when the
 * note before is itself soft. And where a stretch carries a `lead`, such a
 * notch is judged from that much sooner than SHOULDER_FAR after the
 * stretch's start, marked `early`. A stretch starts at the centre of the
 * first frame that read its pitch, and that frame falls up to a hop earlier
 * or later with the frame phase, so a notch a tenth of a second into a note
 * lay inside the judged span at some phases and outside it at others; with
 * a hop of lead it is judged at all of them, and nothing is that is not
 * past the old line at some phase. Nothing else is reported in the lead,
 * and every notch past it is picked out as it was before a stretch carried
 * one.
 */
export function findUpperNotches(
	samples: Float32Array,
	sampleRate: number,
	stretches: PitchStretch[]
): LevelNotch[] {
	if (stretches.length === 0 || samples.length === 0) return [];
	const horn = hornBand(samples, sampleRate);
	const upper = upperBand(samples, sampleRate);
	const dt = STEP_SAMPLES / sampleRate;
	const near = Math.round(SHOULDER_NEAR / dt);
	const far = Math.round(SHOULDER_FAR / dt);
	const reach = Math.round(TRANSIENT_REACH / dt);
	const notches: LevelNotch[] = [];

	for (const stretch of stretches) {
		if (!(stretch.frequency > 0)) continue;
		const period = sampleRate / stretch.frequency;
		const cycles = Math.max(2, Math.round((UPPER_WINDOW_SECONDS * sampleRate) / period));
		const half = Math.round((cycles * period) / 2);
		const start = Math.round(stretch.start * sampleRate);
		// Whole steps of lead, so every point of the scan from `start` on stays
		// on the samples it was on before a stretch carried a lead.
		const lead = start >= 2 * half
			? Math.max(0, Math.min(far, Math.round((stretch.lead ?? 0) / dt), Math.floor((start - 2 * half) / STEP_SAMPLES)))
			: 0;
		const first = Math.max(2 * half, start) - lead * STEP_SAMPLES;
		const last = Math.min(samples.length - 2 * half - 1, Math.round(stretch.end * sampleRate));
		const n = Math.floor((last - first) / STEP_SAMPLES) + 1;
		if (n - lead < 2 * far + 1) continue;

		const origin = first - half;
		/** RMS of `band` over the window centred on each step. */
		const levelOf = (band: Float32Array): Float64Array => {
			const energy = new Float64Array(last + half - origin + 2);
			for (let i = 0; i + 1 < energy.length; i++) energy[i + 1] = energy[i] + band[origin + i] * band[origin + i];
			const level = new Float64Array(n);
			for (let k = 0; k < n; k++) {
				const c = first + k * STEP_SAMPLES - origin;
				level[k] = Math.sqrt((energy[c + half] - energy[c - half]) / (2 * half));
			}
			return level;
		};
		const level = levelOf(upper);
		const whole = levelOf(horn);
		// The stretch's own level: from its first frame's centre on.
		const overall = median(whole, lead, n);

		const under = new Float64Array(n);
		for (let k = far; k < n - far; k++) {
			const shoulder = Math.min(median(level, k - far, k - near + 1), median(level, k + near, k + far + 1));
			under[k] = level[k] > 0 ? 20 * Math.log10(shoulder / level[k]) : 0;
		}

		for (let k = far; k < n - far; k++) {
			if (under[k] < REATTACK_REPORT_DB) continue;
			// Less than SHOULDER_FAR past the stretch's start: reached only with a lead.
			const early = k < far + lead;
			// A notch the scan reported before a stretch carried a lead is picked
			// out inside the region it had then, so the same notches are found
			// there. One reported only ahead of a louder note is picked out of
			// the lead as well.
			const floor = !early && under[k] >= UPPER_REPORT_DB ? far + lead : far;
			let deepest = true;
			for (let j = Math.max(floor, k - near); j <= Math.min(n - far - 1, k + near); j++) {
				if (under[j] > under[k] || (under[j] === under[k] && j < k)) {
					deepest = false;
					break;
				}
			}
			if (!deepest) continue;
			const before = median(whole, k - far, k - near + 1);
			const after = median(whole, k + near, k + far + 1);
			const step = 20 * Math.log10(after / before);
			// Under UPPER_REPORT_DB, or in the lead, only a notch ahead of a louder note.
			if ((early || under[k] < UPPER_REPORT_DB) && !(step >= REATTACK_REPORT_STEP_DB)) continue;
			let from = k;
			let to = k;
			// Its width reaches into the lead whichever region it is in: cut off at
			// SHOULDER_FAR, a notch on that line read a third as long at one frame
			// phase as at the next (2026-12-20 Blues Walk Down, 6 ms against 16).
			while (from > far && under[from - 1] > under[k] / 2) from--;
			while (to < n - far - 1 && under[to + 1] > under[k] / 2) to++;
			if (hasZeroRun(samples, first + from * STEP_SAMPLES - half, first + to * STEP_SAMPLES + half,
				Math.round(LOST_AUDIO_SECONDS * sampleRate))) continue;

			/** Cycle likeness at every `stride`-th step from `a` to `b`. */
			const likeness = (x: Float32Array, a: number, b: number, stride: number): number[] => {
				const out: number[] = [];
				for (let j = a; j <= b; j += stride) out.push(cycleLikeness(x, first + j * STEP_SAMPLES, period));
				return out;
			};
			const toneBefore = likeness(horn, k - far, k - near, 4);
			const toneAfter = likeness(horn, k + near, k + far, 4);
			const fullBefore = likeness(samples, k - far, k - near, 4);
			const fullAt = likeness(samples, k - reach, k + reach, 1);
			notches.push({
				time: (first + ((from + to) / 2) * STEP_SAMPLES) / sampleRate,
				depth: under[k],
				width: (to - from + 1) * dt,
				step,
				level: 20 * Math.log10(before / overall),
				toneBefore: median(toneBefore, 0, toneBefore.length),
				toneAfter: median(toneAfter, 0, toneAfter.length),
				transient: Math.min(...fullAt),
				transientBase: median(fullBefore, 0, fullBefore.length),
				upper: true,
				upperStep: 20 * Math.log10(median(level, k + near, k + far + 1) / median(level, k - far, k - near + 1)),
				...(early ? { early: true as const } : {})
			});
		}
	}
	return notches.sort((a, b) => a.time - b.time);
}

/**
 * A notch on the detector's clock, as `replaySamples` hands it on: `time`
 * moved onto the readings' clock, and the latest time on that clock at which
 * an onset can still belong to the stretch the notch sits in.
 */
export interface StretchNotch extends LevelNotch {
	stretchEnd: number;
}

/**
 * Which notches are a tongue.
 *
 * Both rules ask first that the notch sits IN A NOTE (`isNotchInNote`): a
 * steady tone before it (NOTCH_TONE_BEFORE in the band, NOTCH_CLEAN_BEFORE in
 * the full band), a tone after it, a note that goes on (the shoulder after
 * no more than NOTCH_MAX_FADE under the one before) and is not already dying
 * away (the shoulder before within NOTCH_MAX_TAIL of the stretch's level).
 *
 * Measured on both corpora (64 scored takes, 14 recorder takes) at five
 * frame phases, 2026-12-16; pitch-replay-frame-phase.test.ts holds the list
 * and the gaps.
 *
 *   1. A clear notch: NOTCH_CLEAR_DB or more. Every such notch in a note is
 *      a repeat the line asks for or the player plainly made (the third F
 *      of 2026-05-07 Locrian Descent, which no frame check found). The rule
 *      is needed from 6.4 dB up (2026-11-25 Climb to Five; Locrian Descent
 *      6.5). The deepest notch on a note held through is 4.1 dB (2026-09-18
 *      Blues Curl Up's Bb, 3.8–4.1 across the phases, ahead of a 9 dB
 *      swell), then 3.8 (the first note of Fats Navarro - Wail). Tongued
 *      repeats of 4.6 to 5.4 dB exist as well, in four takes; the frame
 *      checks find every one at all five phases, so the line stands 1.4 dB
 *      clear of the held notes and not among those tongues.
 *   2. A slight notch under a transient: NOTCH_SLIGHT_DB or more, between
 *      NOTCH_SLIGHT_MIN_WIDTH and NOTCH_SLIGHT_MAX_WIDTH long, where the
 *      full-band waveform breaks (cycle likeness NOTCH_TRANSIENT or less)
 *      out of a clean tone (NOTCH_SLIGHT_CLEAN). This is the tongue ON the
 *      beat: the level gives 2 dB for 30–40 ms under the click the player
 *      is tonguing with. 2026-08-01 Down to the Third (2.3 dB, 38 ms,
 *      likeness 0.68), 2026-08-18 Blues Curl Up (2.1, 32, 0.44) and
 *      2026-10-10 Flat Five Chromatic Down (2.3, 32, 0.33) were each found
 *      by the frame checks at two phases of five. Every other notch of
 *      1.5 dB or more fails one of the three by a margin: a kick on a held
 *      note makes a notch as deep (2.1) and as broken (under 0.3) that
 *      lasts 6–12 ms; a wobble as deep and as long has nothing on it (0.81
 *      and up: Apple Jump 0.81 at 1.6 dB, Chromatic Below Chord Tones 0.87
 *      at 2.4). A held note that happens to give 2 dB for 30 ms exactly
 *      under a click would pass; none of the 78 recordings holds one.
 *
 * A new take that lands between these figures is evidence about that notch,
 * not a reason to move a line.
 */
export const NOTCH_CLEAR_DB = 5.5;
export const NOTCH_SLIGHT_DB = 1.8;
export const NOTCH_SLIGHT_MIN_WIDTH = 0.02;
export const NOTCH_SLIGHT_MAX_WIDTH = 0.06;
export const NOTCH_TRANSIENT = 0.75;
export const NOTCH_SLIGHT_CLEAN = 0.95;
export const NOTCH_TONE_BEFORE = 0.92;
export const NOTCH_TONE_AFTER = 0.8;
export const NOTCH_CLEAN_BEFORE = 0.85;
export const NOTCH_MAX_FADE = -6;
export const NOTCH_MAX_TAIL = -10;
/**
 * A notch of the upper band is a tongue from UPPER_NOTCH_DB down, when it
 * lasts UPPER_NOTCH_MIN_WIDTH and sits in a note. Measured on both corpora
 * at five frame phases, 2026-12-18 (pitch-replay-frame-phase.test.ts holds
 * the list and the gap). The two repeats the rule is for, which no other
 * check finds at any phase: 2026-12-18 Step Up Blue's second F (11.4 dB,
 * 41 ms, the full level 1.6 dB down) and the second C of the 2026-12-14
 * Blue Note Step-Up (9.8 dB, 22 ms), filed until now as too faint to
 * measure. Every other notch this deep in a note is on a repeat the other
 * checks find. What must stay refused: the ripple 0.14 s after Step Up
 * Blue's tongue (7.1 dB), a held E3 of the 2026-10-24 Slow Climb to the
 * Third (6.1), and a 4 ms blip (6.5 dB, 2026-09-18 Blues Curl Up). A note
 * that is ending drops this band further than any tongue (12 to 15 dB);
 * `isNotchInNote` refuses those by the full level, which does not come back.
 *
 * The recorder does not use this rule (`transcribeTake` drops `upper`
 * notches). On a private archive of 277 other practice takes, replayed
 * through the recorder, it added a note at 11 places in 8 takes and cost 22
 * corrections, on takes that had scored 98–99%. Those notches are 8.5 to
 * 12 dB deep, 21 to 43 ms long and alone on a tone steady to 2 dB: nothing
 * measured here tells them from the two tongues. A player touches the reed
 * like this inside a note the line holds as one, and a transcription should
 * not write that touch down. Scoring can afford it: a split of a held note
 * is not charged, and a repeat the line asks for is credited.
 */
export const UPPER_NOTCH_DB = 8.5;
export const UPPER_NOTCH_MIN_WIDTH = 0.02;
/**
 * A tongue ahead of a louder note (2026-12-20).
 *
 * A player ghosts a note and tongues its repeat with an accent. Nothing
 * comes down: the level only rises across the tongue, so its curve holds no
 * notch and no frame check sees a dip, and the upper band's notch sits under
 * the ghosted note alone, by less than UPPER_NOTCH_DB. 2026-12-20 Blues Walk
 * Down's second C, read at 14 frame phases: the band above 1.5 kHz
 * 5.6–6.1 dB under the first C for 16–17 ms, then the horn band 6.0–6.1 dB
 * up and the upper band 6.0–6.1 dB up inside 50 ms, 0.17 s after the first C
 * began and 0.100–0.114 s after the first frame that read it, which at one
 * phase is exactly SHOULDER_FAR (hence `PitchStretch.lead`).
 *
 * An upper notch in a note is that tongue when it is REATTACK_NOTCH_DB deep
 * for REATTACK_MIN_WIDTH, the note comes back REATTACK_STEP_DB up in the
 * horn band (`step`) and REATTACK_UPPER_STEP_DB up in its own (`upperStep`),
 * and the shoulder before stands within REATTACK_MIN_LEVEL_DB of the level
 * of the whole stretch (`level`). Each line refuses one thing that is no
 * tongue:
 *   - depth: a note that swells holds no dip under the level it swells from;
 *   - step: a dip the note comes back from as it was is a held note's
 *     ripple, which UPPER_NOTCH_DB judges;
 *   - upperStep: a level that rises in the low partials alone is a
 *     crescendo on the fundamental, or a bass note under the horn;
 *   - level: a note that starts soft and grows into itself has the same dip
 *     and the same step. What it does not have is a note before the dip: its
 *     soft start lies far under the level the stretch goes on at, where a
 *     ghosted note and its accent, a swung pair, stand about the stretch's
 *     level between them (−0.9 to −1.2 dB here).
 *
 * Measured 2026-12-20 on both corpora at five frame phases, on the private
 * archive's 350 microphone-only Ear Training takes at three, and on its 658
 * microphone-only Lick Practice takes at two. (Lick Practice has no notches;
 * those takes are here as held and tongued notes in longer lines.) One other
 * place passes, a repeat its line asks for that the other checks find at
 * every phase, so no boundary is added there: 2026-11-22 Blue Note Drop
 * (11.1–11.5 dB deep, 16–17 ms, step 6.3, upper step 11.0, level −1.8). No
 * other take reads another note. What is refused, nearest first, each
 * passing the lines not named:
 *   - level: −7.8 and −8.9, two tongued repeats ahead of a long louder note
 *     (2026-12-14 Blue Note Climb and Blue Note Drop), which read like a
 *     soft start on this measure and which the other checks find; −8.5, a
 *     D4 growing out of its own soft start in a Lick Practice take (6.8 dB
 *     deep, step 7.8, upper step 7.9, so only the level refuses it); then
 *     −10 and under.
 *   - depth: 4.0–4.2 (an E4 in a Lick Practice take), then 3.7 and 3.5.
 *   - upperStep: 4.2 (a held Eb3 swelling in a Lick Practice take, also
 *     4.6–4.7 dB deep), then 1.6.
 *   - step: 4.1. A tongued repeat reads 4.5–4.6 (2026-11-23 Pickup from the
 *     Low Sixth), under the line; the frame checks find it.
 *   - width: nothing under 16 ms passes the rest.
 * So the tongue stands 0.7 to 1.0 dB over the depth, step and upperStep
 * lines and 2.8 dB inside the level line; what those three refuse comes
 * within 0.7 to 0.9 dB of them, in Lick Practice takes, and what the level
 * line refuses starts 3.8 dB the other side. Each line is near the middle of
 * its gap, and the fit is to one tongue. A take that lands between is
 * evidence about that notch, not a reason to move a line.
 *
 * Two earlier forms of this rule were wrong, and the tests keep why. With a
 * lead of half a detector window and NOTCH_MAX_TAIL as the only level line,
 * the whole suite passed and the sweep found a second "tongue" at four
 * phases of five: a soft low F#3 swelling as it starts (the recorder
 * corpus's Chromatic Below Chord Tones at 1.83 s, level −7.0). With the
 * level line added, another take of that lick in the archive still gave
 * one, 60 ms into an F3 (level −3.5): a tongued note's own attack, a burst,
 * a sag and a bloom. Both lie 60–70 ms after the stretch's start. A hop of
 * lead reaches neither, and no measure tried tells an attack that shape
 * from a ghosted note that short (how fast the level returns: 5.2–5.5 dB at
 * 20–50 ms on the tongue, 4.2 on the F#3, −0.7 to 3.8 on two tongued
 * repeats; how much of the tone the upper band holds: the same on a tongue
 * and on a bloom).
 *
 * What it does not find, stated: a ghosted note ahead of a LONG louder note
 * of the same pitch (the stretch goes on at the louder level, so the ghost
 * reads as its soft start), and a ghosted note under about a tenth of a
 * second long, counted from the first frame that reads it.
 *
 * The recorder does not use this rule: these are `upper` notches, and
 * `transcribeTake` drops them. It has not been measured there.
 */
export const REATTACK_NOTCH_DB = 4.9;
export const REATTACK_STEP_DB = 5;
export const REATTACK_UPPER_STEP_DB = 5;
export const REATTACK_MIN_WIDTH = 0.012;
export const REATTACK_MIN_LEVEL_DB = -4;

/** Whether a notch sits in a note that was sounding before it and goes on after. */
export function isNotchInNote(notch: LevelNotch): boolean {
	return (
		notch.toneBefore >= NOTCH_TONE_BEFORE &&
		notch.toneAfter >= NOTCH_TONE_AFTER &&
		notch.transientBase >= NOTCH_CLEAN_BEFORE &&
		notch.step >= NOTCH_MAX_FADE &&
		notch.level >= NOTCH_MAX_TAIL
	);
}

/** Whether a notch is a tongue: see the constants above. */
export function isTonguedNotch(notch: LevelNotch): boolean {
	if (!isNotchInNote(notch)) return false;
	if (notch.upper) {
		if (!notch.early && notch.depth >= UPPER_NOTCH_DB && notch.width >= UPPER_NOTCH_MIN_WIDTH) return true;
		return (
			notch.depth >= REATTACK_NOTCH_DB &&
			notch.width >= REATTACK_MIN_WIDTH &&
			notch.step >= REATTACK_STEP_DB &&
			(notch.upperStep ?? -Infinity) >= REATTACK_UPPER_STEP_DB &&
			notch.level >= REATTACK_MIN_LEVEL_DB
		);
	}
	if (notch.depth >= NOTCH_CLEAR_DB) return true;
	return (
		notch.depth >= NOTCH_SLIGHT_DB &&
		notch.width >= NOTCH_SLIGHT_MIN_WIDTH &&
		notch.width <= NOTCH_SLIGHT_MAX_WIDTH &&
		notch.transient <= NOTCH_TRANSIENT &&
		notch.transientBase >= NOTCH_SLIGHT_CLEAN
	);
}
