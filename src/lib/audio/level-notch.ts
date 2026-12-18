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
 * note takes the high partials and leaves the level standing.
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

/** An upper-band notch shallower than this is not reported. */
const UPPER_REPORT_DB = 6;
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
		const first = Math.max(2 * half, Math.round(stretch.start * sampleRate));
		const last = Math.min(samples.length - 2 * half - 1, Math.round(stretch.end * sampleRate));
		const n = Math.floor((last - first) / STEP_SAMPLES) + 1;
		if (n < 2 * far + 1) continue;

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
		const overall = median(whole, 0, n);

		const under = new Float64Array(n);
		for (let k = far; k < n - far; k++) {
			const shoulder = Math.min(median(level, k - far, k - near + 1), median(level, k + near, k + far + 1));
			under[k] = level[k] > 0 ? 20 * Math.log10(shoulder / level[k]) : 0;
		}

		for (let k = far; k < n - far; k++) {
			if (under[k] < UPPER_REPORT_DB) continue;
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
			const before = median(whole, k - far, k - near + 1);
			const after = median(whole, k + near, k + far + 1);
			notches.push({
				time: (first + ((from + to) / 2) * STEP_SAMPLES) / sampleRate,
				depth: under[k],
				width: (to - from + 1) * dt,
				step: 20 * Math.log10(after / before),
				level: 20 * Math.log10(before / overall),
				toneBefore: median(toneBefore, 0, toneBefore.length),
				toneAfter: median(toneAfter, 0, toneAfter.length),
				transient: Math.min(...fullAt),
				transientBase: median(fullBefore, 0, fullBefore.length),
				upper: true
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
	if (notch.upper) return notch.depth >= UPPER_NOTCH_DB && notch.width >= UPPER_NOTCH_MIN_WIDTH;
	if (notch.depth >= NOTCH_CLEAR_DB) return true;
	return (
		notch.depth >= NOTCH_SLIGHT_DB &&
		notch.width >= NOTCH_SLIGHT_MIN_WIDTH &&
		notch.width <= NOTCH_SLIGHT_MAX_WIDTH &&
		notch.transient <= NOTCH_TRANSIENT &&
		notch.transientBase >= NOTCH_SLIGHT_CLEAN
	);
}

