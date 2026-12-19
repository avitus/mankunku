/**
 * Pure per-frame pitch detection.
 *
 * Extracted from pitch-detector.ts so both the live rAF path
 * and the offline replay path (replay.ts) run the exact same
 * math. No side effects, no timing assumptions, no DOM/WebAudio.
 */

import type { PitchDetector as PitchyDetector } from 'pitchy';
import { frequencyToMidi, quantizePitch } from '$lib/music/intervals';
import { measureFinePitch } from './fine-pitch';

export interface PitchReading {
	/** Fractional MIDI note number */
	midiFloat: number;
	/** Nearest integer MIDI note */
	midi: number;
	/** Cents deviation from nearest note (-50 to +50) */
	cents: number;
	/** Detection clarity (0-1). Higher = more confident. */
	clarity: number;
	/** Timestamp relative to recording start (seconds) */
	time: number;
	/**
	 * Duration of this frame's analysis window, from buffer length / sample
	 * rate. Optional for saved readings that predate this field; their timbre
	 * persistence check retains the legacy 4096 / 44100 second fallback.
	 */
	analysisWindowSeconds?: number;
	/** Raw frequency in Hz */
	frequency: number;
	/**
	 * RMS amplitude of the analysis window. Used by the segmenter's
	 * re-articulation detector to find dip-and-recovery patterns inside
	 * sustained same-MIDI runs — soft tongue articulations on a sustained
	 * note don't trip the worklet's HFC threshold but they do produce a
	 * clear envelope dip that this signal exposes.
	 */
	rms: number;
	/**
	 * RMS of the first-difference (a +6 dB/octave high-pass) of the analysis
	 * window — a cheap high-frequency-energy proxy. A tongue re-attack injects
	 * a burst of broadband/high-frequency noise that spikes this measure even
	 * when the overall envelope (rms) barely moves and no reading gap forms.
	 * The segmenter's re-articulation detector uses a localized spike above the
	 * same-MIDI run's baseline to recover the softest legato-tongue re-attacks —
	 * the ones that produce neither an envelope dip nor a worklet onset (whose
	 * HFC is amplitude-weighted and so misses a high-noise / low-amplitude
	 * transient). Optional so readings restored from pre-2026-06-25 diagnostic
	 * JSON (which lack it) simply skip the high-frequency pass.
	 */
	hfRms?: number;
	/**
	 * Minimum short-window RMS (sliding ~11.6 ms sub-windows, see
	 * RMS_MIN_SPAN_BLOCKS) within the analysis window. The window-level
	 * `rms` averages over ~93 ms, which smooths a 20–30 ms tongue-stop dip
	 * completely out of view — the 2026-07-25 "blue-step-down" tongue dips
	 * the raw envelope 33% for ~20 ms while the window RMS barely moves.
	 * This field preserves the true dip floor so the segmenter's envelope
	 * re-articulation pass can see it. Optional so readings restored from
	 * pre-2026-07-25 diagnostic JSON (which lack it) simply skip that pass.
	 */
	rmsMin?: number;
	/**
	 * `rmsMin` computed on a 250–5000 Hz band-passed copy of the window — the
	 * INSTRUMENT band. Everything the metronome contributes lives outside it:
	 * the ride is high-passed at 8 kHz, the hi-hat at 6 kHz, and the downbeat
	 * kick's MembraneSynth body sits under 250 Hz. A bare ride measures ~0.004
	 * here against a horn at ~0.13 — 25 dB down.
	 *
	 * That matters because a click can only ever ADD energy, so it cannot
	 * create an envelope dip — but in the full band it can FILL one in, hiding
	 * a genuine tongue stop that happens to land on the beat. Since the beat is
	 * exactly where notes start, that is the common case, not the corner case.
	 * Measured on the 2026-08-01 "down-to-the-third" second Eb (tongued right
	 * on a ride click): the band floor dips to 0.82 of its trailing median
	 * while the full-band floor only reaches 0.98.
	 *
	 * Optional so readings restored from pre-2026-08-01 diagnostic JSON (which
	 * lack it) simply fall back to the full-band evidence.
	 */
	bandRmsMin?: number;
	/**
	 * RMS of the window's UPPER_BAND_HP_HZ–5000 Hz band: the level of the
	 * upper partials, read from the band with no reference to the pitch pick
	 * (see `measureUpperBandRms`). A tongue that touches the reed without
	 * stopping the note damps exactly these and leaves the fundamental alone,
	 * so `rms`, `rmsMin` and `bandRmsMin` — all carried by the low partials —
	 * never move: the 2026-12-12 Up to the Seventh D4 fell 13 dB here for a
	 * quarter of a second while its full-band level rose. Optional so readings
	 * restored from pre-2026-12-12 diagnostic JSON (which lack it) simply skip
	 * the segmenter's damped-reed pass.
	 */
	upperRms?: number;
	/**
	 * Lowest short-time period-to-period waveform similarity inside the
	 * analysis window (0–1; ~0.99 on a steady reed tone). See
	 * `measureShapeBreak`. This is the only reading-level signal that sees a
	 * LEGATO ("doodle") tongue: the airflow never stops, so `rms`/`rmsMin`
	 * hold or rise and `hfRms` never spikes, but the reed RESETS — the
	 * cycle-to-cycle waveform shape breaks for a few milliseconds. Optional
	 * so readings restored from pre-2026-07-30 diagnostic JSON (which lack
	 * it) simply skip the pass that uses it.
	 */
	shapeBreak?: number;
	/**
	 * Offset from this reading's `time` to the centre of the `shapeBreak`
	 * minimum, so the discontinuity sits at `time + shapeBreakAt` — precise to
	 * ~3 ms, far finer than the 16.7 ms reading hop. Negative under the live
	 * path's window-end anchor (see `FrameOptions.windowAnchor`). Omitted
	 * whenever `shapeBreak` is.
	 */
	shapeBreakAt?: number;
	/**
	 * The window's BRIGHTNESS in dB: the share of the harmonic energy under
	 * TIMBRE_BAND_TOP that the partials from TIMBRE_UPPER_FROM up carry. See
	 * `measureTimbre`. Omitted where the band holds no partial on one side of
	 * the split (notes from ~600 Hz up), and on readings restored from
	 * pre-2026-10-17 diagnostic JSON.
	 */
	brightness?: number;
	/**
	 * The largest rise in brightness (dB) across TIMBRE_LIFT_SPAN inside the
	 * window, over the spans whose harmonic level dips below where it began —
	 * a reed damped by the tongue and restarting brighter. See `measureTimbre`.
	 * Omitted when no span of the window dips.
	 */
	brightnessLift?: number;
	/**
	 * Offset from this reading's `time` to the midpoint of the
	 * `brightnessLift` span, in the caller's time base like `shapeBreakAt`
	 * (negative under the live path's window-end anchor). Omitted with
	 * `brightnessLift`.
	 */
	brightnessLiftAt?: number;
	/**
	 * True when this reading was captured during the octave-stabilizer
	 * warmup window (first few frames after a reset). Aggregation should
	 * down-weight these because the raw MIDI passes through unstabilized
	 * and often reflects attack-transient partials. Omitted for
	 * steady-state readings.
	 */
	warmup?: boolean;
	/**
	 * True when the frame's spectrum looks like a 2nd-harmonic (octave-up)
	 * lock — the reported pitch carries the full odd-harmonic signature of a
	 * real fundamental an octave below (see `isOctaveUpLock`). Recorded per
	 * frame but acted on only at the note level: the segmenter drops a note an
	 * octave when a strong majority of its frames are flagged
	 * (`mergeWholeNoteOctaveUpLocks`), so a stray attack-transient frame on a
	 * genuine mid-register note is harmless. Omitted when not flagged.
	 */
	octaveUp?: boolean;
	/** Odd/even harmonic magnitude ratio when the picked fundamental is masked
	 * but its odd partials are strong enough to retain the lower octave. */
	maskedOddRank?: number;
	/**
	 * True when the frame's spectrum looks like a 3rd-harmonic (twelfth-up)
	 * lock — under the reported pitch sits the harmonic series of a real
	 * fundamental a twelfth below, with the bins between its partials empty
	 * (see `isTwelfthUpLock`). Recorded per frame, acted on per sub-segment:
	 * the segmenter folds one a twelfth down when a strong majority of its
	 * frames are flagged (`foldTwelfthUpLocks`), so a stray attack frame on a
	 * genuine note is harmless. Omitted when not flagged.
	 */
	twelfthUp?: boolean;
	/**
	 * True on a SUB-threshold frame (clarity in [WEAK_CLARITY_FLOOR,
	 * threshold)). These never enter the confident reading stream: detectors
	 * return them as `FrameResult.weakReading` and collect them on a side
	 * channel whose only consumer is the segmenter's ghost-note pass
	 * (`findGhostNotes`). A weak frame bypasses the octave stabilizer, so
	 * `midi`/`midiFloat` are the raw pick after subharmonic correction, and it
	 * carries only the window-level fields (`rms`, `hfRms`, `rmsMin`).
	 * Omitted on confident readings.
	 */
	weak?: true;
	/**
	 * The pitch of the newest part of the window read by itself, as fractional
	 * MIDI: FINE_COUNT sub-windows of FINE_WINDOW samples, oldest first, the
	 * last ending where the window ends; 0 where a sub-window's pitch was not
	 * clear. See fine-pitch.ts. The window is 93 ms and a note shorter than
	 * that never fills it, so `midiFloat` blends such a note with its
	 * neighbours; these read 23 ms at a time. On a confident reading they
	 * were searched around the pitch it reports; on a weak one over every
	 * lag, and may sit an octave off. Omitted under about 130 Hz, and on
	 * readings restored from pre-2026-12-19 diagnostic JSON, which simply
	 * yield no brief notes (`findBriefNotes`).
	 */
	finePitch?: number[];
	/** RMS of each sub-window of `finePitch`. Omitted with it. */
	fineLevel?: number[];
	/**
	 * Seconds between the centres of two sub-windows of `finePitch`. Their
	 * place in time needs no anchor: the newest is centred half a sub-window
	 * before the end of this reading's window. Omitted with `finePitch`.
	 */
	fineStep?: number;
}

/**
 * Sub-window sizing for the `rmsMin` envelope scan: sliding windows of
 * RMS_MIN_SPAN_BLOCKS × RMS_MIN_BLOCK_SIZE samples (512 ≈ 11.6 ms at
 * 44.1 kHz), hopping one block at a time. The sliding window must span at
 * least one full period of the lowest supported pitch — a bare 128-sample
 * block covers under half a cycle of a low tenor note (~175 Hz), so its
 * RMS measures intra-cycle phase, not envelope: a steady F3 reads a
 * phantom ~0.55× "dip" on every frame while a real 20 ms tongue dip
 * drowns in the same noise. At 512 samples the steady-state floor sits at
 * ~0.9× window RMS and articulation dips read true (measured on the
 * 2026-07-25 fixtures).
 */
const RMS_MIN_BLOCK_SIZE = 128;
const RMS_MIN_SPAN_BLOCKS = 4;

/**
 * Instrument-band corners for `bandRmsMin` (see the field doc). 250 Hz clears
 * the kick's body while sitting under every pitch the app supports; 5 kHz
 * keeps the horn's brightness — which is what a light tongue actually
 * changes — while landing a full octave below the hi-hat's 6 kHz corner.
 *
 * The low-pass is cascaded four times (~-33 dB at 8 kHz) because a single
 * 2-pole section leaves too much ride through to trust a dip. The high-pass
 * is cascaded twice; the kick needs less rejection because its energy is
 * concentrated well below the corner. Settling: the first block of each
 * window is discarded, which is ~2.9 ms against a ~3 ms high-pass time
 * constant, so the filter state's cold start cannot masquerade as a dip.
 */
const BAND_RMS_HP_HZ = 250;
const BAND_RMS_LP_HZ = 5000;
const BAND_RMS_HP_STAGES = 2;
const BAND_RMS_LP_STAGES = 4;

/** Scratch buffers for the band-passed copy and its block energies. */
let bandScratch = new Float32Array(0);
let bandBlockScratch = new Float64Array(0);

/**
 * One 2-pole Butterworth section applied in place over `buf[0..len)`.
 * Q is fixed at 1/√2; cascading sections steepens the skirt without needing
 * per-stage coefficients, which is all this measurement requires.
 */
function biquadInPlace(
	buf: Float32Array,
	len: number,
	sampleRate: number,
	cutoffHz: number,
	kind: 'hp' | 'lp'
): void {
	const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
	const cosW = Math.cos(w0);
	const alpha = Math.sin(w0) / Math.SQRT2;
	const a0 = 1 + alpha;
	const b0 = (kind === 'hp' ? (1 + cosW) / 2 : (1 - cosW) / 2) / a0;
	const b1 = (kind === 'hp' ? -(1 + cosW) : 1 - cosW) / a0;
	const b2 = b0;
	const a1 = (-2 * cosW) / a0;
	const a2 = (1 - alpha) / a0;

	let x1 = 0,
		x2 = 0,
		y1 = 0,
		y2 = 0;
	for (let i = 0; i < len; i++) {
		const x = buf[i];
		const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1;
		x1 = x;
		y2 = y1;
		y1 = y;
		buf[i] = y;
	}
}

/**
 * Minimum sliding sub-window RMS of the 250–5000 Hz band of `buffer`, using
 * the same block geometry as `rmsMin` so the two are directly comparable.
 * Returns null when the window is too short to hold a span after dropping
 * the settling block.
 */
function measureBandRmsMin(buffer: Float32Array, sampleRate: number): number | null {
	const len = buffer.length;
	if (bandScratch.length < len) bandScratch = new Float32Array(len);
	const work = bandScratch;
	work.set(buffer.subarray(0, len));

	for (let s = 0; s < BAND_RMS_HP_STAGES; s++) {
		biquadInPlace(work, len, sampleRate, BAND_RMS_HP_HZ, 'hp');
	}
	for (let s = 0; s < BAND_RMS_LP_STAGES; s++) {
		biquadInPlace(work, len, sampleRate, BAND_RMS_LP_HZ, 'lp');
	}

	// Skip the first block: the filters start from zero state on every window.
	const totalBlocks = Math.floor(len / RMS_MIN_BLOCK_SIZE);
	const usableBlocks = totalBlocks - 1;
	if (usableBlocks < RMS_MIN_SPAN_BLOCKS) return null;

	// Rolling span sum over per-block energies — each sample is squared once.
	if (bandBlockScratch.length < usableBlocks) {
		bandBlockScratch = new Float64Array(usableBlocks);
	}
	const blocks = bandBlockScratch;
	for (let b = 0; b < usableBlocks; b++) {
		const start = (b + 1) * RMS_MIN_BLOCK_SIZE;
		let blockEnergy = 0;
		for (let i = start; i < start + RMS_MIN_BLOCK_SIZE; i++) {
			blockEnergy += work[i] * work[i];
		}
		blocks[b] = blockEnergy;
	}

	let spanEnergy = 0;
	let minSpanEnergy = Infinity;
	for (let b = 0; b < usableBlocks; b++) {
		spanEnergy += blocks[b];
		if (b >= RMS_MIN_SPAN_BLOCKS) spanEnergy -= blocks[b - RMS_MIN_SPAN_BLOCKS];
		if (b >= RMS_MIN_SPAN_BLOCKS - 1 && spanEnergy < minSpanEnergy) {
			minSpanEnergy = spanEnergy;
		}
	}
	if (minSpanEnergy === Infinity) return null;
	return Math.sqrt(minSpanEnergy / (RMS_MIN_SPAN_BLOCKS * RMS_MIN_BLOCK_SIZE));
}

/**
 * `upperRms` band (see the field doc and `measureUpperBandRms`).
 *
 * The high-pass sits above the low partials that carry a reed note's level
 * and cascades three times, so a fundamental two octaves under it is 80 dB
 * down and cannot hold the band up while the partials above are damped. On
 * the 2026-12-12 D4 (296 Hz) the 3rd partial ROSE 3 dB through the touch;
 * at 888 Hz it reads 28 dB down here. The measured dip is the same with the
 * corner at 1.5 kHz or 2 kHz (13.4 dB) and shallower at 1 kHz (10.1 dB,
 * the 3rd partial leaking in). The top is `bandRmsMin`'s low-pass, an
 * octave under the hi-hat's corner, for the same reason: a click can add
 * nothing here.
 */
const UPPER_BAND_HP_HZ = 1500;
const UPPER_BAND_HP_STAGES = 3;

/** Scratch for the band-passed copy `measureUpperBandRms` filters in place. */
let upperScratch = new Float32Array(0);

/**
 * RMS of the UPPER_BAND_HP_HZ–BAND_RMS_LP_HZ band of `buffer`: the level of
 * the upper partials over the whole window. The first block is dropped while
 * the filters settle from zero state, as in `measureBandRmsMin`. The two
 * cascades' skirts meet mid-band, so a partial there reads about 3 dB under
 * its own RMS; the segmenter only ever compares the level with itself.
 * Returns null when nothing is left after the settling block.
 */
export function measureUpperBandRms(buffer: Float32Array, sampleRate: number): number | null {
	const len = buffer.length;
	if (len <= RMS_MIN_BLOCK_SIZE) return null;
	if (upperScratch.length < len) upperScratch = new Float32Array(len);
	const work = upperScratch;
	work.set(buffer.subarray(0, len));

	for (let s = 0; s < UPPER_BAND_HP_STAGES; s++) {
		biquadInPlace(work, len, sampleRate, UPPER_BAND_HP_HZ, 'hp');
	}
	for (let s = 0; s < BAND_RMS_LP_STAGES; s++) {
		biquadInPlace(work, len, sampleRate, BAND_RMS_LP_HZ, 'lp');
	}

	let energy = 0;
	for (let i = RMS_MIN_BLOCK_SIZE; i < len; i++) energy += work[i] * work[i];
	return Math.sqrt(energy / (len - RMS_MIN_BLOCK_SIZE));
}

/**
 * `shapeBreak` scan geometry (see `measureShapeBreak`).
 *
 * SHAPE_HOP matches the worklet's render quantum (128 samples ≈ 2.9 ms), so a
 * tongue is localized an order of magnitude finer than the 16.7 ms reading hop.
 * SHAPE_LAG_TOLERANCE widens the lag search around the frame's detected period:
 * the reported frequency is the McLeod average over the whole ~93 ms window, so
 * on a bend or vibrato the LOCAL period drifts from it by up to ~3%. Without
 * the search that drift alone would decorrelate the upper harmonics (the 8th
 * partial turns 3% into 86° of phase error) and fake a break on every expressive
 * note. SHAPE_MIN_POSITIONS keeps the minimum meaningful — with too few scan
 * positions it degenerates into a single noisy sample.
 */
const SHAPE_HOP = 128;
const SHAPE_LAG_TOLERANCE = 0.03;
const SHAPE_MIN_POSITIONS = 6;

/**
 * Scratch buffers for `measureShapeBreak`'s prefix-sum tables and per-position
 * running best, reused across frames so the 60 fps live path allocates nothing.
 * Deterministic: each is fully rewritten on every call before it is read.
 */
let shapeEnergyScratch = new Float64Array(0);
let shapeCrossScratch = new Float64Array(0);
let shapeBestScratch = new Float64Array(0);

/**
 * `measureTimbre` geometry and band (see that function).
 *
 * The band is the harmonic series up to TIMBRE_BAND_TOP, split at
 * TIMBRE_UPPER_FROM. 2 kHz stays two octaves under the metronome's ride and
 * hi-hat corners (8 and 6 kHz), so a click cannot brighten the tone; 600 Hz
 * puts a low tenor note's 5th partial and up on the bright side, which is
 * where the 2026-10-17 Blue Note Step-Up tongue moved (h5–h9 +6 to +10 dB).
 *
 * Sub-windows of TIMBRE_SUB_WINDOW samples (~23 ms, three periods of the
 * 80 Hz floor) hop by TIMBRE_SUB_HOP (~5.8 ms); a lift is measured across
 * TIMBRE_LIFT_SPAN hops (~41 ms, the length of that tongue's switch), and a
 * span counts only when its level falls TIMBRE_LIFT_DIP_DB below where it
 * began — the notch of a reed the tongue damped. That tongue's notch is
 * 0.85 dB; a held tone's harmonic level wanders well under it between
 * neighbouring sub-windows.
 */
const TIMBRE_BAND_TOP = 2000;
const TIMBRE_UPPER_FROM = 600;
const TIMBRE_SUB_WINDOW = 1024;
const TIMBRE_SUB_HOP = 256;
const TIMBRE_LIFT_SPAN = 7;
const TIMBRE_LIFT_DIP_DB = 0.5;

/** Hann tables by length, shared by every `measureTimbre` call (two lengths in practice). */
const timbreHann = new Map<number, Float64Array>();
/**
 * Scratch reused across frames like the shape scratch, so the 60 fps live
 * path allocates nothing: the windowed samples of the span being measured,
 * each sub-window's brightness and level, and `harmonicSplit`'s result
 * ([upper, total]). Fully rewritten before read.
 */
let timbreWindowedScratch = new Float64Array(0);
let timbreBrightScratch = new Float64Array(0);
let timbreLevelScratch = new Float64Array(0);
const timbreSplit = new Float64Array(2);

/** Reuse the Hann weights for a window length across detector frames. */
function hannTable(n: number): Float64Array {
	let table = timbreHann.get(n);
	if (!table) {
		table = new Float64Array(n);
		for (let i = 0; i < n; i++) table[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
		timbreHann.set(n, table);
	}
	return table;
}

/** Goertzel power from the recurrence's last two states and its coefficient. */
function goertzelPower(s1: number, s2: number, coeff: number): number {
	return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
}

/**
 * Harmonic energy of buffer[start, start + length) split at
 * TIMBRE_UPPER_FROM: Hann-windowed Goertzel power at each of the first
 * `count` partials of `frequency`, written to `timbreSplit` as
 * [upper, total].
 *
 * The span is windowed once into scratch and the Goertzel recurrences run four
 * partials per pass over it — at the 80 Hz floor that is 25 partials over 13
 * overlapping sub-windows per frame, and re-windowing per partial, one partial
 * per pass, cost three times the shape scan. A slot past `count` runs with a
 * zero coefficient and is not counted.
 */
function harmonicSplit(
	buffer: Float32Array,
	start: number,
	length: number,
	frequency: number,
	count: number,
	sampleRate: number
): void {
	const hann = hannTable(length);
	if (timbreWindowedScratch.length < length) timbreWindowedScratch = new Float64Array(length);
	const x = timbreWindowedScratch;
	for (let i = 0; i < length; i++) x[i] = buffer[start + i] * hann[i];
	const omega = (2 * Math.PI * frequency) / sampleRate;
	let upper = 0;
	let total = 0;
	for (let k = 1; k <= count; k += 4) {
		const ca = 2 * Math.cos(omega * k);
		const cb = k + 1 <= count ? 2 * Math.cos(omega * (k + 1)) : 0;
		const cc = k + 2 <= count ? 2 * Math.cos(omega * (k + 2)) : 0;
		const cd = k + 3 <= count ? 2 * Math.cos(omega * (k + 3)) : 0;
		let a1 = 0, a2 = 0, b1 = 0, b2 = 0, c1 = 0, c2 = 0, d1 = 0, d2 = 0;
		for (let i = 0; i < length; i++) {
			const v = x[i];
			const a = v + ca * a1 - a2;
			a2 = a1;
			a1 = a;
			const b = v + cb * b1 - b2;
			b2 = b1;
			b1 = b;
			const c = v + cc * c1 - c2;
			c2 = c1;
			c1 = c;
			const d = v + cd * d1 - d2;
			d2 = d1;
			d1 = d;
		}
		for (let j = 0; j < 4 && k + j <= count; j++) {
			const p =
				j === 0 ? goertzelPower(a1, a2, ca)
				: j === 1 ? goertzelPower(b1, b2, cb)
				: j === 2 ? goertzelPower(c1, c2, cc)
				: goertzelPower(d1, d2, cd);
			total += p;
			if (frequency * (k + j) >= TIMBRE_UPPER_FROM) upper += p;
		}
	}
	timbreSplit[0] = upper;
	timbreSplit[1] = total;
}

/** One `measureTimbre` result: see the PitchReading fields it fills. */
export interface TimbreMeasure {
	/** Window brightness in dB (≤ 0). */
	brightness: number;
	/** Largest brightness rise across a dipping span, dB; null when no span dips. */
	lift: number | null;
	/** Seconds from the window start to that span's midpoint; null with `lift`. */
	liftOffsetSeconds: number | null;
}

/**
 * Brightness of the window and the sharpest brightening inside it that rides
 * a level notch — "did the reed restart brighter?" measured in the spectrum.
 *
 * The 2026-10-17 Blue Note Step-Up take is the reason: a D3 tongued twice
 * with no gap, no tongue noise, a 6-cent pitch sag and a 15% / 20 ms notch —
 * under every energy tier — and a reset spread over three cycles, so
 * cycle-to-cycle similarity (`shapeBreak`) never moved off 0.99. What did move
 * is the timbre: the 5th–9th partials came back 6–10 dB stronger and stayed,
 * a new, brighter tone that set in across the notch within ~40 ms. Brightness
 * alone does not tell that from a held note: a swell brightens as it gets
 * louder, and a breathy tone's brightness wanders by several dB. The notch
 * does — a swell's level rises through its brightening, and a wandering
 * tone's does not dip with it.
 *
 * So the window is cut into TIMBRE_SUB_WINDOW sub-windows; each gets a level
 * (the harmonic energy, dB) and a brightness (the upper share, dB). `lift` is
 * the largest brightness rise across TIMBRE_LIFT_SPAN sub-windows among the
 * spans whose level falls at least TIMBRE_LIFT_DIP_DB below its starting
 * level somewhere inside. Whether the new timbre persists, and whether the
 * note held its energy, are the segmenter's to judge across readings
 * (`findReArticulations`, the timbre-switch tier).
 *
 * Returns null without a fundamental, on silence, or when the band has no
 * partial on one side of the split (from ~600 Hz up).
 */
export function measureTimbre(
	buffer: Float32Array,
	frequency: number,
	sampleRate: number
): TimbreMeasure | null {
	if (!(frequency > 0)) return null;
	const count = Math.floor(Math.min(TIMBRE_BAND_TOP, sampleRate / 2 - 1) / frequency);
	if (count < 2 || frequency >= TIMBRE_UPPER_FROM || frequency * count < TIMBRE_UPPER_FROM) return null;

	harmonicSplit(buffer, 0, buffer.length, frequency, count, sampleRate);
	const windowUpper = timbreSplit[0];
	const windowTotal = timbreSplit[1];
	if (!(windowTotal > 0) || !(windowUpper > 0)) return null;
	const brightness = 10 * Math.log10(windowUpper / windowTotal);

	const positions =
		buffer.length >= TIMBRE_SUB_WINDOW ? Math.floor((buffer.length - TIMBRE_SUB_WINDOW) / TIMBRE_SUB_HOP) + 1 : 0;
	if (positions <= TIMBRE_LIFT_SPAN) return { brightness, lift: null, liftOffsetSeconds: null };
	if (timbreBrightScratch.length < positions) {
		timbreBrightScratch = new Float64Array(positions);
		timbreLevelScratch = new Float64Array(positions);
	}
	const bright = timbreBrightScratch;
	const level = timbreLevelScratch;
	for (let p = 0; p < positions; p++) {
		harmonicSplit(buffer, p * TIMBRE_SUB_HOP, TIMBRE_SUB_WINDOW, frequency, count, sampleRate);
		const upper = timbreSplit[0];
		const total = timbreSplit[1];
		// A silent sub-window has no timbre; it can neither start nor end a lift.
		if (!(total > 0) || !(upper > 0)) {
			bright[p] = NaN;
			level[p] = -Infinity;
			continue;
		}
		bright[p] = 10 * Math.log10(upper / total);
		level[p] = 10 * Math.log10(total);
	}

	let lift: number | null = null;
	let liftStart = 0;
	for (let a = 0; a + TIMBRE_LIFT_SPAN < positions; a++) {
		const b = a + TIMBRE_LIFT_SPAN;
		const rise = bright[b] - bright[a];
		if (!Number.isFinite(rise)) continue;
		let lowest = Infinity;
		for (let p = a; p <= b; p++) if (level[p] < lowest) lowest = level[p];
		if (lowest > level[a] - TIMBRE_LIFT_DIP_DB) continue;
		if (lift === null || rise > lift) {
			lift = rise;
			liftStart = a;
		}
	}
	if (lift === null) return { brightness, lift: null, liftOffsetSeconds: null };
	const midpoint = (liftStart + TIMBRE_LIFT_SPAN / 2) * TIMBRE_SUB_HOP + TIMBRE_SUB_WINDOW / 2;
	return { brightness, lift, liftOffsetSeconds: midpoint / sampleRate };
}

/** Default clarity floor for accepting a reading */
export const DEFAULT_CLARITY_THRESHOLD = 0.80;

/**
 * Lowest clarity a frame may have and still be kept as a WEAK reading (see
 * `PitchReading.weak`). A ghosted note is breathy and half-fingered, and the
 * 93 ms window that measures it also holds the louder notes around it: the
 * 2026-09-16 "sharp-9-flat-9-dom" ghosted Cs read clarity 0.54–0.76 across
 * their plateaus, so a confident-only stream held nothing but a hole where
 * each one was. Below 0.5 the pick stops being a pitch at all — the same
 * take's click bursts and breath noise read 0.35–0.49.
 */
export const WEAK_CLARITY_FLOOR = 0.5;

/** Default min frequency (below tenor sax range) */
export const DEFAULT_MIN_FREQUENCY = 80;

/** Default max frequency (above tenor sax range) */
export const DEFAULT_MAX_FREQUENCY = 1200;

/**
 * Subharmonic (octave-down) correction.
 *
 * McLeod / autocorrelation pitch detection can lock onto the DOUBLED period of
 * a sustained tone, reporting a frequency exactly an octave too LOW (a
 * "subharmonic") — often with HIGHER clarity than the true fundamental, because
 * a signal periodic at lag P is even more self-similar at 2P. The post-detection
 * MIDI stream then can't tell a real low note from this artifact: at the
 * autocorrelation level they are identical (see the bc-010 vs bc-016 fixtures).
 *
 * The SPECTRUM tells them apart — but one bin is not enough. A subharmonic is
 * purely a period-doubling artifact, so there is essentially no spectral energy
 * at the reported frequency `f` — yet a genuinely low tenor-sax note can mask
 * its own fundamental just as completely (the 2026-07-14 Third–Fifth Rise
 * regression: a real E3 measured mag(f)/mag(2f) ≈ 0.02–0.06, indistinguishable
 * from the artifact cluster on that ratio alone). The test therefore runs in
 * two stages, each a single-bin Goertzel (no full FFT):
 *
 *   1. mag(f) vs mag(2f) — when `f` carries real energy relative to `2f`
 *      (≥ SUBHARMONIC_FUNDAMENTAL_RATIO), it is a genuine fundamental: keep it.
 *      Subharmonic frames sit at ≈ 0.02–0.04 here (window leakage only).
 *   2. Odd-harmonic rank: (mag(3f) + mag(5f)) / (mag(2f) + mag(4f)). For a
 *      genuine low note 3f and 5f are full-rank harmonics — measured ≥ 0.26.
 *      For a period-doubling artifact they are at most weak half-harmonic
 *      sidebands of the true note an octave up (1.5F and 2.5F), and 4f is that
 *      note's dominant 2nd harmonic — measured ≤ 0.05. Only when the odd bins
 *      are empty too is the pick a subharmonic, and the true fundamental `2f`.
 *
 * Octave-UP errors (2nd-harmonic locks) are unaffected — there `f` carries
 * plenty of energy and stage 1 keeps it — and stay handled by the segmenter's
 * downstream octave-boundary merge.
 *
 * Only applied at/below `SUBHARMONIC_MAX_FREQUENCY`: subharmonic locks happen on
 * low, sustained tones, and the bound covers the subharmonic of the entire
 * tenor/alto concert range while keeping the extra autocorrelation off the
 * common mid/high register.
 */
const SUBHARMONIC_MAX_FREQUENCY = 350;
/**
 * Stage 1: declare the fundamental real when its energy is at least this
 * fraction of the energy an octave up. 0.10 sits ~2.3× above the subharmonic
 * cluster (~0.04); genuine low notes usually sit ≥ 0.20 but can fall well
 * below this bound (masked fundamentals) — which is what stage 2 is for.
 */
const SUBHARMONIC_FUNDAMENTAL_RATIO = 0.1;
/**
 * Stage 2: keep the reported frequency when the odd-to-even harmonic ratio
 * (mag(3f)+mag(5f))/(mag(2f)+mag(4f)) reaches this bound. Measured clusters on
 * the fixture corpus: period-doubling artifacts ≤ 0.050 (2026-06-30
 * Fifth–Sixth Step, including its half-harmonic-sideband frames); genuine
 * masked-fundamental low notes ≥ 0.264 (2026-07-14 Third–Fifth Rise,
 * 2026-07-08 Four-to-Five). 0.12 sits ≥ 2.2× from both clusters.
 */
const SUBHARMONIC_ODD_HARMONIC_RATIO = 0.12;

/**
 * Octave-up (2nd-harmonic) correction — the mirror of the subharmonic case.
 *
 * McLeod / autocorrelation pitch detection can also lock onto the HALVED period
 * of a low sustained tone, reporting a frequency exactly an octave too HIGH,
 * when the true fundamental radiates far less energy than its 2nd harmonic. This
 * is the common failure mode on low tenor-sax notes: the 2026-07-29 Sixth–Octave
 * Lift fixture is a concert E3 whose 165 Hz fundamental sat at ~4% of its 330 Hz
 * 2nd harmonic, so every frame of the note was reported as E4 (MIDI 64) and
 * scored a total miss.
 *
 * Unlike a subharmonic — whose reported bin is spectrally empty — a 2nd-harmonic
 * lock reports a bin that carries real energy (it IS a harmonic), so mag(f) alone
 * cannot tell it from a genuine note at f. The ODD harmonics can: for a genuine
 * note at `f` the bins at 1.5f and 2.5f are non-harmonic and empty, while when
 * the true fundamental is `g = f/2` those bins are its full-rank 3rd and 5th
 * harmonics (3g, 5g). A single-bin Goertzel odd-harmonic rank,
 *
 *     (mag(1.5f) + mag(2.5f)) / (mag(f) + mag(2f)) ≥ OCTAVE_UP_ODD_HARMONIC_RATIO,
 *
 * fires only when a real fundamental lives an octave down. Measured per-frame on
 * the fixture corpus, bucketed by the reported MIDI: genuine sustained notes at
 * `f` top out at ~0.11; every 2nd-harmonic-lock frame sits ≥ 0.127; and a
 * CORRECTLY-detected low E3 (reported at its own 165 Hz fundamental) reads
 * ~0.01–0.03, because the odd bins of E2 are empty — so a real low note is never
 * dragged down an octave.
 *
 * Bounded to a reported-frequency window. The floor holds the corrected
 * `g = f/2` at or above the supported minimum pitch. From 2026-11-02 to
 * 2026-12-16 the odd-partial test ran up to 500 Hz, the 2nd harmonic of the
 * tenor's lower-register top (concert B3, 247 Hz → 494 Hz); it now runs to
 * OCTAVE_UP_ODD_MAX_FREQUENCY, the soprano's (see "Above 500 Hz" below).
 * Until 2026-11-02 both tests stopped at 370 Hz on the belief that notes from G3 up detect their own strong
 * fundamental and never mislock; the Root–Flat Third Ab3 (207.6 Hz) locked
 * onto its 416 Hz partial for its first 0.2 s and its whole decay — 36 of 72
 * frames, the fundamental at clarity 1.00 between — and was saved as Ab4.
 * Above 370 Hz the odd test flags 29 of that take's 34 lock frames
 * (0.070–0.227) and, across the corpus's 405 genuine frames reported in
 * 370–587 Hz, passes no uncorrected frame of a note beyond one in three (a
 * 3-frame F#4 at 372–379 Hz); the G4s, A4s and C5s read ≤ 0.09.
 *
 * The SERIES test keeps the 370 Hz ceiling (OCTAVE_UP_SERIES_MAX_FREQUENCY).
 * An upper-register (octave-key) note leaks its fingering's first mode an
 * octave down with no odd partials of its own: the 2026-05-19 Octave–Flat-Seven
 * Drop's genuine C5 at 526 Hz carries 0.13–0.16 of its partials at 263 Hz,
 * ranked 4.5–8.5 over the bins between, with the odd bins at 0.02 — the series
 * test would have flagged 28 of its 34 frames and voted a correct note down to
 * C4. The odd test refuses that C5 too, at 0.01–0.04 against the 0.08 it asks
 * above 500 Hz. Below 370 Hz the corpus margins quoted above stand.
 *
 * A lock can also leave the 3rd and 5th partials too weak for that rank: the
 * 2026-10-24 Slow Climb to the Third E3 carried them strongly for a stretch
 * mid-note and barely at all elsewhere, so 10 of its 63 frames reached 0.12
 * and the whole-note vote never formed. Its fundamental held throughout, at
 * 0.034–0.088 of the 330 Hz partial. The second test reads the lower note's
 * whole odd series, fundamental included, in the twelfth-up lock's two-ratio
 * form (with g = f/2):
 *   1. (mag(g) + mag(3g) + mag(5g)) / (mag(2g) + mag(4g))
 *      ≥ OCTAVE_UP_SERIES_RATIO. Lock frames: 0.056–0.25.
 *   2. The mean of those three bins is ≥ OCTAVE_UP_SERIES_RANK × the mean of
 *      the half-series bins between them, 1.5g, 2.5g, 3.5g, 4.5g, which no
 *      partial of either note reaches — a series, not room rumble or an
 *      attack's broadband energy. Lock frames: 3.9–20.
 * It passes 51 of the take's 52 lock frames and all 84 of the Sixth–Octave
 * Lift's. On the rest of the corpus it passes 31 of 4498 in-band frames of
 * genuine notes (noise-floor and attack frames) and never more than 26% of
 * one note's — under the 60% vote; the two locks reach 81% and 87%.
 *
 * Above 500 Hz (2026-12-16, Reach for the High Cry on soprano). The 500 Hz
 * ceiling was the tenor's. A soprano's lower register runs to concert B4
 * (494 Hz), so its locks report up to 988 Hz, and every note from its low D
 * (262 Hz → 523 Hz) up was outside the rule: an Ab4 (419 Hz, written Bb4)
 * that reached the microphone with its 2nd harmonic 20 dB over its
 * fundamental was reported at 838 Hz on every frame of two takes and saved
 * as Ab5. The odd test now runs to OCTAVE_UP_ODD_MAX_FREQUENCY, that B4's
 * 2nd harmonic played half a semitone sharp, and above
 * OCTAVE_UP_HIGH_BAND_FREQUENCY it asks OCTAVE_UP_HIGH_BAND_RATIO. Measured
 * on every confident frame reported above 500 Hz:
 *   - the two Ab4s, 66 frames: 0.047, 0.053, 0.058, then 0.087–0.246;
 *   - the corpus's genuine notes (the Octave–Flat-Seven Drop's tenor C5 and
 *     seven soprano C5s and D5s, 372 frames): one attack frame at 0.068,
 *     every other under 0.04;
 *   - the soprano demo samples, another horn in a studio (MTG Solo Sax,
 *     `static/samples/soprano-sax`): the 34 genuine notes from 500 to
 *     1340 Hz read 0.059 at most over about 7000 frames, and each of the 24
 *     lower-register notes read at twice its pitch reaches 0.08 on 96–100%
 *     of its frames.
 * 0.08 sits in the gap between 0.068 and 0.087. The 0.12 asked below 500 Hz
 * would flag 52% of the second take's frames, under the 60% vote; 0.08 flags
 * 97% and 94%. Below 500 Hz the ratio stays 0.12: genuine frames there reach
 * 0.11. The series test keeps its 370 Hz ceiling.
 *
 * A fundamental under the lock (2026-12-16, Honeysuckle Rose on tenor). Both
 * tests read bins a note an octave down would fill, and neither asked for
 * that note's own fundamental. A soft Db4 (284 Hz) played over the band
 * carried 0.13–0.16 of its two partials in the 426 Hz bin, 1.5 times its
 * pitch, with 0.004–0.011 of them at 142 Hz and next to nothing at 710 Hz:
 * another sound in the room, read as a third partial. Three of the note's
 * four or five frames were flagged and it was folded to Db3. Both tests now
 * ask mag(g) ≥ OCTAVE_UP_FUNDAMENTAL_FLOOR × (mag(2g) + mag(4g)) first.
 * Measured on every flagged frame of a run the 60% vote folds, both corpora
 * (78 recordings) at five frame phases: the three runs with nothing under
 * them read 0.0017–0.0110 on all 15 frames (this Db, a C4 of the 2026-11-25
 * Climb to Five, a Db4 of the recorder corpus's Chromatic Below Chord
 * Tones); every other run, 1480 frames, reads 0.0169 and up, the
 * Sixth–Octave Lift E3 the faintest. 0.0135 is the middle of that gap. The
 * floor also returns an A3 the 2026-10-03 Honeysuckle Rose replay read as
 * A2, and keeps Climb to Five's two C4s from folding to one C3 at three of
 * the five phases. No frame of a real lock is lost.
 *
 * The series test across a saxophone's band (2026-12-19). The 370 Hz series
 * ceiling was set by a palm-key C5 at 526 Hz, which since 2026-12-16 lies
 * over the tenor's band anyway, and it left the top of that band, 370 to
 * 508 Hz, to the odd test alone. One note lives there and fails it: concert
 * Ab3 (207.6 Hz, the tenor's written Bb4) reads at 415 Hz with its odd pair
 * at a median 0.106 of the even one, under the 0.12 line on most frames,
 * while its fundamental holds (0.019–0.184) and the bins between the
 * partials stay empty (series over half-series: 31 at the median).
 *
 * Measured on a private archive of 1,778 takes with their written lines
 * (1,293 tenor, 485 soprano; never in the repository): every confident
 * frame reported in 370–520 Hz with the written pitch of its note, and each
 * take placed by where all its notes sit, since 104 were played an octave
 * over the line and 52 an octave under. Of 435 tenor stretches of three
 * frames or more read an octave over the played note, 383 are that Ab3 (36
 * a G3, 11 an A3). The odd test's vote folded 173.
 *
 * An octave band may name how far up the series test reads
 * (`LockBand.seriesMaxFrequency`); `harmonicLockBandsFor` names the band's
 * own ceiling for an instrument with a lower register, never over
 * OCTAVE_UP_SERIES_MEASURED_MAX. With no name the 370 Hz ceiling stands.
 *
 * Above 370 Hz the test asks more than it does below. Its first form here
 * (the 0.05 ratio, rank 4, and the odd pair at 0.03) folded 411 of the 435
 * and two genuine notes with them: the opening G4 of two takes of
 * 2026-12-17 and 12-19 (written A5, the tenor's first note on the neck
 * vent). Its attack carries the lower octave for up to 0.4 s: 196 Hz at
 * 0.035–0.10 of the even pair and 980 Hz at 0.02–0.06, with 588 Hz at 0.013
 * or under, the series 4–12 times over the bins between. A real low note's
 * 3rd partial is its strongest odd one (0.068 at the median on the Ab3).
 * So above 370 Hz:
 *   - the 3rd partial alone must reach OCTAVE_UP_SERIES_THIRD_FLOOR (0.02)
 *     of the even pair, which also refuses the leak that set the old
 *     ceiling, a fundamental with nothing over it;
 *   - the series must stand OCTAVE_UP_SERIES_HIGH_RANK (6) times over the
 *     half-series bins, where OCTAVE_UP_SERIES_RANK (4) is asked below.
 * That folds 378 of the 435. Of 972 genuine stretches in the written octave
 * and 510 from takes played an octave UP, none folds that the odd test did
 * not fold already (one three-frame piece). The nearest are four frames of
 * seven on an F#4 reached by an octave leap, whose first windows still hold
 * the F#3, and four of eight on an opening G4: one frame short each. The
 * demo samples of the three saxophones, another horn in a studio, were read
 * under the first form: 8 frames flagged of 22 502 genuine ones where 7
 * were.
 *
 * These numbers are the WIDEST band (`DEFAULT_HARMONIC_LOCK_BANDS`). The band
 * a frame is tested in comes from the instrument (`harmonicLockBandsFor`,
 * 2026-12-16): on a saxophone, twice its lower register, written Bb3 to C#5,
 * so 202–508 Hz on tenor, 269–679 Hz on alto and 403–1017 Hz on soprano. The
 * fixed band was a history of tenor takes, 54 of the corpus's 61 recordings,
 * and every number above that names a register names the tenor's.
 */
const OCTAVE_UP_MIN_FREQUENCY = 160;
const OCTAVE_UP_ODD_MAX_FREQUENCY = 1020;
const OCTAVE_UP_HIGH_BAND_FREQUENCY = 500;
const OCTAVE_UP_SERIES_MAX_FREQUENCY = 370;
const OCTAVE_UP_ODD_HARMONIC_RATIO = 0.12;
const OCTAVE_UP_HIGH_BAND_RATIO = 0.08;
const OCTAVE_UP_SERIES_RATIO = 0.05;
const OCTAVE_UP_SERIES_RANK = 4;
const OCTAVE_UP_FUNDAMENTAL_FLOOR = 0.0135;
/**
 * The highest reported frequency the series test has been measured at: the
 * ceiling of the tenor's band (508 Hz). A band that names a series ceiling
 * (`LockBand.seriesMaxFrequency`) never names one above this.
 */
export const OCTAVE_UP_SERIES_MEASURED_MAX = 510;
/** Above 370 Hz the series must show in the 3rd partial: 3g / (2g + 4g). */
const OCTAVE_UP_SERIES_THIRD_FLOOR = 0.02;
/** Above 370 Hz the series must stand this far over the bins between its partials. */
const OCTAVE_UP_SERIES_HIGH_RANK = 6;

/**
 * Twelfth-up (3rd-harmonic) lock — the next partial up from the octave case.
 *
 * On a low tenor note the 3rd harmonic can outweigh the fundamental AND the
 * 2nd harmonic. The 2026-10-17 Third Walks Back to Root fixture's final D3
 * blooms with its 440 Hz partial at ~10× the 147 Hz fundamental and ~8× the
 * 293 Hz 2nd harmonic, and McLeod reports A4 for 19 frames at clarity 0.9.
 * The octave stabilizer only questions ±12/±24 jumps, so a 19-semitone one
 * passes straight through, and the held D came out as D3 · A4 · D3 — two
 * charged extras, 0.657 "fair".
 *
 * Two Goertzel ratios tell the lock from a real note at the reported `f`,
 * with g = f/3 the fundamental it would be a lock OF:
 *   1. The harmonic series of g is present under f —
 *        (mag(g) + mag(2g) + mag(4g) + mag(5g)) / (mag(3g) + mag(6g))
 *      ≥ TWELFTH_UP_SERIES_RATIO. For a genuine note at f those four bins
 *      are non-harmonic and empty. The fixture's lock frames measure
 *      0.35–0.47.
 *   2. It is a SERIES, not broadband energy — the same sum against the
 *      half-series bins between those partials, 1.5g, 2.5g, 3.5g, 4.5g,
 *      which no harmonic of g reaches:
 *        series / halfSeries ≥ TWELFTH_UP_SERIES_RANK.
 *      An attack transient or a slur glide lifts every bin alike. Measured
 *      over every in-band frame of the corpus that reaches ratio 1 (0.2 and
 *      up, 21 frames: attacks, cracks, glides), ratio 1 runs to 0.84 but
 *      ratio 2 stays at or under 3.2; the lock frames sit at 11–37.
 *
 * Like `isOctaveUpLock` this is a predicate, not a correction: the segmenter
 * folds a sub-segment a twelfth down only when a strong majority of its
 * frames carry the flag (`foldTwelfthUpLocks` in note-segmenter.ts).
 * Bounded to reported frequencies whose third is a supported pitch (3 × the
 * 80 Hz minimum) up to G3's 3rd harmonic (~590 Hz) — the fundamental-weak
 * low register where a partial can win the pick.
 */
const TWELFTH_UP_MIN_FREQUENCY = 240;
const TWELFTH_UP_MAX_FREQUENCY = 600;

/** The reported frequencies, in Hz, a harmonic-lock test reads. */
export interface LockBand {
	minFrequency: number;
	maxFrequency: number;
	/**
	 * Octave band only: the highest reported frequency at which the series
	 * test reads (see `isOctaveUpLock`). Absent, the measured ceiling stands
	 * (OCTAVE_UP_SERIES_MAX_FREQUENCY, 370 Hz).
	 */
	seriesMaxFrequency?: number;
}

/**
 * Where each harmonic-lock test may flag a frame. A lock reports a multiple
 * of the played note, so the band follows the notes the instrument has:
 * `harmonicLockBandsFor` (harmonic-lock-bands.ts) derives it from the
 * selected instrument and the callers hand it to `detectFrame`. A band whose
 * floor is over its ceiling is empty, and its test never fires.
 */
export interface HarmonicLockBands {
	octaveUp: LockBand;
	twelfthUp: LockBand;
}

/**
 * The widest bands any measurement supports, used when the caller names no
 * instrument and for an instrument whose range is not a mechanical limit.
 * They are the union of what the tenor and soprano takes showed, so on their
 * own they let a correction propose a note the horn in hand cannot play: a
 * soprano's frame at 330 Hz folded to E3, a fourth under its lowest note.
 */
export const DEFAULT_HARMONIC_LOCK_BANDS: HarmonicLockBands = {
	octaveUp: { minFrequency: OCTAVE_UP_MIN_FREQUENCY, maxFrequency: OCTAVE_UP_ODD_MAX_FREQUENCY },
	twelfthUp: { minFrequency: TWELFTH_UP_MIN_FREQUENCY, maxFrequency: TWELFTH_UP_MAX_FREQUENCY }
};
const TWELFTH_UP_SERIES_RATIO = 0.2;
const TWELFTH_UP_SERIES_RANK = 5;

/**
 * Number of consecutive frames an octave-only jump (±12 or ±24 semitones)
 * must persist before it is accepted. At ~60fps this is ~50 ms — long enough
 * to filter subharmonic glitches, short enough for genuine octave changes.
 */
export const OCTAVE_CONFIRM_FRAMES = 3;

/**
 * How many confident frames to observe before committing to an initial
 * stable MIDI. Replaces the old first-frame lock, which latched onto
 * inharmonic partials at the start of a reed attack and produced
 * non-deterministic detection. At ~60fps this is ~80 ms.
 */
export const WARMUP_FRAMES = 5;

export interface FrameOptions {
	sampleRate: number;
	clarityThreshold?: number;
	minFrequency?: number;
	maxFrequency?: number;
	/**
	 * Which end of the analysis window `time` refers to. Replay hands in the
	 * window's START (it steps a cursor through the buffer); the live rAF path
	 * hands in `context.currentTime`, by which point the AnalyserNode holds the
	 * PRECEDING fftSize samples — so its window ENDS at `time`. Only
	 * `shapeBreakAt` depends on this, because it is the one field that points
	 * at a specific instant INSIDE the window; it is emitted so that
	 * `time + shapeBreakAt` is the discontinuity in the caller's own time base
	 * either way (negative under the 'end' anchor). Defaults to 'start'.
	 */
	windowAnchor?: 'start' | 'end';
	/**
	 * Where the harmonic-lock tests may flag a frame, from the instrument being
	 * played (`harmonicLockBandsFor`). Omitted: `DEFAULT_HARMONIC_LOCK_BANDS`.
	 */
	lockBands?: HarmonicLockBands;
}

export interface StabilizerResult {
	/** Stabilized MIDI note */
	midi: number;
	/** True if this call was within the warmup window */
	warmup: boolean;
}

export interface OctaveStabilizer {
	/**
	 * Process a raw MIDI note (with its clarity) and return the stabilized
	 * note. The stabilizer uses a short warmup window before committing to
	 * an initial octave — see `createOctaveStabilizer`.
	 */
	process(rawMidi: number, clarity: number): StabilizerResult;
	/** Reset internal state (e.g. on note onset or recording start) */
	reset(): void;
}

/**
 * Pick the key whose summed weight is highest. Ties are broken by the
 * most recently-seen entry so that a sustained pitch that stabilizes
 * late still wins against an equally-weighted attack transient.
 */
function weightedMode(
	samples: ReadonlyArray<{ key: number; weight: number }>
): number {
	const totals = new Map<number, number>();
	const lastIndex = new Map<number, number>();
	for (let i = 0; i < samples.length; i++) {
		const s = samples[i];
		totals.set(s.key, (totals.get(s.key) ?? 0) + s.weight);
		lastIndex.set(s.key, i);
	}
	let bestKey = samples[0].key;
	let bestWeight = -Infinity;
	let bestIndex = -1;
	for (const [key, weight] of totals) {
		const idx = lastIndex.get(key)!;
		if (weight > bestWeight || (weight === bestWeight && idx > bestIndex)) {
			bestKey = key;
			bestWeight = weight;
			bestIndex = idx;
		}
	}
	return bestKey;
}

/**
 * Create an octave stabilizer that suppresses subharmonic glitches
 * from the McLeod Pitch Method.
 *
 * Behavior:
 *   1. Warmup — observe the first `warmupFrames` confident readings and
 *      pass them through raw. At the end of warmup, pick the clarity-
 *      weighted mode (ties → most recent) as the initial stable MIDI.
 *      This replaces the old first-frame lock which latched onto the
 *      bad partials that reed attacks produce.
 *   2. Steady state — an octave-only jump (±12/±24) must persist for
 *      `confirmFrames` frames before it is accepted; any other pitch
 *      change is accepted immediately.
 */
export function createOctaveStabilizer(
	confirmFrames: number = OCTAVE_CONFIRM_FRAMES,
	warmupFrames: number = WARMUP_FRAMES
): OctaveStabilizer {
	let stableMidi: number | null = null;
	let confirmMidi: number | null = null;
	let confirmCount = 0;
	const warmup: { key: number; weight: number }[] = [];

	function finishWarmup(): number {
		const seed = weightedMode(warmup);
		stableMidi = seed;
		warmup.length = 0;
		return seed;
	}

	return {
		process(rawMidi: number, clarity: number): StabilizerResult {
			if (stableMidi === null) {
				warmup.push({ key: rawMidi, weight: clarity * clarity });
				if (warmup.length < warmupFrames) {
					return { midi: rawMidi, warmup: true };
				}
				return { midi: finishWarmup(), warmup: true };
			}

			if (rawMidi === stableMidi) {
				confirmMidi = null;
				confirmCount = 0;
				return { midi: rawMidi, warmup: false };
			}

			const diff = Math.abs(rawMidi - stableMidi);
			if (diff === 12 || diff === 24) {
				if (confirmMidi === rawMidi) {
					confirmCount++;
				} else {
					confirmMidi = rawMidi;
					confirmCount = 1;
				}

				if (confirmCount >= confirmFrames) {
					stableMidi = rawMidi;
					confirmMidi = null;
					confirmCount = 0;
					return { midi: rawMidi, warmup: false };
				}

				return { midi: stableMidi, warmup: false };
			}

			stableMidi = rawMidi;
			confirmMidi = null;
			confirmCount = 0;
			return { midi: rawMidi, warmup: false };
		},

		reset(): void {
			stableMidi = null;
			confirmMidi = null;
			confirmCount = 0;
			warmup.length = 0;
		}
	};
}

export interface FrameResult {
	/** Pitch reading, or null if below clarity / out of range */
	reading: PitchReading | null;
	/** Raw clarity from the detector (always provided, for UI meters) */
	rawClarity: number;
	/**
	 * The frame as a weak reading when it is in range but its clarity sits in
	 * [WEAK_CLARITY_FLOOR, threshold) — never set alongside `reading`.
	 */
	weakReading?: PitchReading;
}

/**
 * Goertzel magnitude at a single target frequency over a Hann-windowed buffer.
 * O(n) and allocation-free — far cheaper than a full FFT when only a couple of
 * bins are needed. The Hann window suppresses spectral leakage from the (often
 * much stronger) neighbouring octave into the bin being measured.
 */
export function goertzelMagnitude(buffer: Float32Array, frequency: number, sampleRate: number): number {
	const n = buffer.length;
	if (n < 2 || frequency <= 0 || frequency >= sampleRate / 2) return 0;
	const w = (2 * Math.PI * frequency) / sampleRate;
	const coeff = 2 * Math.cos(w);
	const hannScale = (2 * Math.PI) / (n - 1);
	let s1 = 0;
	let s2 = 0;
	for (let i = 0; i < n; i++) {
		const hann = 0.5 - 0.5 * Math.cos(hannScale * i);
		const x = buffer[i] * hann + coeff * s1 - s2;
		s2 = s1;
		s1 = x;
	}
	const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
	return Math.sqrt(Math.max(0, power));
}

/**
 * If the detected frequency is an octave-down subharmonic of the true
 * fundamental, return the corrected (doubled) frequency; otherwise return it
 * unchanged. See the `SUBHARMONIC_*` constants for the rationale.
 */
export function correctSubharmonic(buffer: Float32Array, frequency: number, sampleRate: number): number {
	return analyzeSubharmonic(buffer, frequency, sampleRate).frequency;
}

/** A present fundamental rules out period doubling regardless of the upper partials. */
function analyzeSubharmonic(
	buffer: Float32Array, frequency: number, sampleRate: number
): { frequency: number; maskedOddRank?: number } {
	if (frequency <= 0 || frequency > SUBHARMONIC_MAX_FREQUENCY) return { frequency };
	const fundamental = goertzelMagnitude(buffer, frequency, sampleRate);
	const octaveUp = goertzelMagnitude(buffer, frequency * 2, sampleRate);
	if (!(octaveUp > 0 && fundamental < octaveUp * SUBHARMONIC_FUNDAMENTAL_RATIO)) {
		return { frequency };
	}
	// The fundamental bin is empty — but a genuine low note can mask its own
	// fundamental too. Stage 2: a real note at `f` still has full-rank odd
	// harmonics at 3f/5f, while a period-doubling artifact only shows weak
	// half-harmonic sidebands there (and the true note's dominant 2nd harmonic
	// at 4f). Only an empty odd side confirms the subharmonic.
	const third = goertzelMagnitude(buffer, frequency * 3, sampleRate);
	const fourth = goertzelMagnitude(buffer, frequency * 4, sampleRate);
	const fifth = goertzelMagnitude(buffer, frequency * 5, sampleRate);
	const oddRank = (third + fifth) / (octaveUp + fourth);
	return oddRank < SUBHARMONIC_ODD_HARMONIC_RATIO
		? { frequency: frequency * 2 }
		: { frequency, maskedOddRank: oddRank };
}

/**
 * Whether the detected frequency looks like a 2nd-harmonic (octave-up) lock of a
 * true fundamental an octave below. See the `OCTAVE_UP_*` constants for the
 * odd-harmonic discriminator.
 *
 * This is a PREDICATE, not a correction: unlike `correctSubharmonic`, which
 * rewrites the frequency in place, the octave-up decision is deferred to the
 * segmenter. The reason is attack transients — the broadband energy at a note's
 * onset transiently lifts the 1.5f / 2.5f bins, so an isolated attack frame of a
 * GENUINE mid-register note can look like a lock for a frame or two. A true lock,
 * by contrast, holds across the whole note. Rewriting per-frame would let those
 * brief attack blips seed the octave stabilizer an octave low and manufacture
 * phantom segments (the 2026-05-07 Locrian Descent regression). So each frame
 * only records the evidence; the segmenter drops a note an octave only when a
 * strong majority of its frames carry it (`mergeWholeNoteOctaveUpLocks`).
 */
export function isOctaveUpLock(
	buffer: Float32Array,
	frequency: number,
	sampleRate: number,
	band: LockBand = DEFAULT_HARMONIC_LOCK_BANDS.octaveUp
): boolean {
	if (frequency < band.minFrequency || frequency > band.maxFrequency) {
		return false;
	}
	// A genuine note at `f` has no energy at the odd half-multiples 1.5f / 2.5f;
	// when the true fundamental is g = f/2 those bins are its 3rd / 5th harmonics.
	const second = goertzelMagnitude(buffer, frequency, sampleRate); // 2g
	const fourth = goertzelMagnitude(buffer, frequency * 2, sampleRate); // 4g
	const third = goertzelMagnitude(buffer, frequency * 1.5, sampleRate); // 3g
	const fifth = goertzelMagnitude(buffer, frequency * 2.5, sampleRate); // 5g
	const even = second + fourth;
	if (even <= 0) return false;
	// A lock is a note an octave down, and that note has a fundamental, however
	// weak. Odd-bin energy over an empty f/2 is another sound in the room.
	const first = goertzelMagnitude(buffer, frequency / 2, sampleRate); // g
	if (first / even < OCTAVE_UP_FUNDAMENTAL_FLOOR) return false;
	// Above the tenor's lower register a genuine note leaves those bins emptier
	// still, and a soprano's lock fills them less: a lower bar there.
	const oddRatio = frequency > OCTAVE_UP_HIGH_BAND_FREQUENCY
		? OCTAVE_UP_HIGH_BAND_RATIO
		: OCTAVE_UP_ODD_HARMONIC_RATIO;
	if ((third + fifth) / even >= oddRatio) return true;
	// The odd partials can fade while the fundamental holds: read g's whole odd
	// series, and only as a series — the bins between its partials stay empty.
	// Not above the series ceiling: there an octave-key note's leaked first
	// mode is a fundamental with no series of its own, and passes this test.
	const seriesCeiling = band.seriesMaxFrequency ?? OCTAVE_UP_SERIES_MAX_FREQUENCY;
	if (frequency > seriesCeiling) return false;
	// Where a band reads on past the measured ceiling, that leak is refused by
	// its shape: a lower note's 3rd partial is its strongest odd one, and a
	// leaked first mode has next to none. The series has to stand clearer of
	// the bins between as well, since an attack fills them.
	const high = frequency > OCTAVE_UP_SERIES_MAX_FREQUENCY;
	if (high && third / even < OCTAVE_UP_SERIES_THIRD_FLOOR) return false;
	const series = first + third + fifth;
	if (series / even < OCTAVE_UP_SERIES_RATIO) return false;
	let halfSeries = 0;
	for (const k of [0.75, 1.25, 1.75, 2.25]) halfSeries += goertzelMagnitude(buffer, frequency * k, sampleRate);
	return series / 3 >= (halfSeries / 4) * (high ? OCTAVE_UP_SERIES_HIGH_RANK : OCTAVE_UP_SERIES_RANK);
}

/**
 * Whether the detected frequency looks like a 3rd-harmonic (twelfth-up) lock
 * of a true fundamental a twelfth below. See the `TWELFTH_UP_*` constants for
 * the two-ratio discriminator; like `isOctaveUpLock` this is a predicate the
 * segmenter acts on only over a majority of a sub-segment's frames.
 */
export function isTwelfthUpLock(
	buffer: Float32Array,
	frequency: number,
	sampleRate: number,
	band: LockBand = DEFAULT_HARMONIC_LOCK_BANDS.twelfthUp
): boolean {
	if (frequency < band.minFrequency || frequency > band.maxFrequency) {
		return false;
	}
	const g = frequency / 3;
/** Goertzel magnitude of the k-th harmonic of the candidate fundamental. */
	const mag = (k: number) => goertzelMagnitude(buffer, g * k, sampleRate);
	// The reported pitch and its own 2nd harmonic: 3g and 6g.
	const reported = mag(3) + mag(6);
	if (reported <= 0) return false;
	// The fundamental's other partials — empty for a genuine note at 3g.
	const series = mag(1) + mag(2) + mag(4) + mag(5);
	if (series / reported < TWELFTH_UP_SERIES_RATIO) return false;
	// The bins between them, which no harmonic of g reaches: broadband energy
	// lifts these as much as the series, a real fundamental leaves them empty.
	const halfSeries = mag(1.5) + mag(2.5) + mag(3.5) + mag(4.5);
	return series >= halfSeries * TWELFTH_UP_SERIES_RANK;
}

/**
 * Lowest short-time waveform self-similarity inside the analysis window —
 * "did the reed restart?" measured in the time domain.
 *
 * Every other reading-level signal is an ENERGY measure averaged over the full
 * ~93 ms window: `rms` (window mean), `rmsMin` (min ~11.6 ms sub-window),
 * `hfRms` (window high-passed mean), `clarity` (McLeod over the whole window).
 * A legato "doodle" tongue moves none of them. The player never interrupts the
 * airflow, so the envelope holds or keeps rising and the brightness lift is
 * spread over 100 ms+ rather than spiking; the tracker never even drops a
 * frame. What the ear hears — and what the samples show — is the reed being
 * damped and re-starting: for a few milliseconds consecutive cycles stop
 * looking like each other, then a NEW steady shape (brighter, deeper troughs)
 * takes over. That discontinuity is invisible to any amount of averaged energy
 * and obvious in cycle-to-cycle correlation.
 *
 * The scan slides a two-period window in SHAPE_HOP steps and correlates it
 * against the same window one period later, taking the best lag within
 * SHAPE_LAG_TOLERANCE of the frame's detected period (see the constant — the
 * search is what keeps bends and vibrato from faking a break). A steady tone
 * scores ~0.99 everywhere; the minimum over the whole window is returned along
 * with the offset (seconds from the window start) where it occurred, so the
 * segmenter can place an onset far more precisely than the reading hop allows.
 *
 * Returns null when the pitch is too low (or the buffer too short) for the scan
 * to have SHAPE_MIN_POSITIONS positions, so callers simply omit the field.
 */
export function measureShapeBreak(
	buffer: Float32Array,
	frequency: number,
	sampleRate: number
): { value: number; offsetSeconds: number } | null {
	if (!(frequency > 0)) return null;
	const period = Math.round(sampleRate / frequency);
	if (period < 8) return null;

	const span = 2 * period;
	const minLag = Math.max(1, Math.round(period * (1 - SHAPE_LAG_TOLERANCE)));
	const maxLag = Math.round(period * (1 + SHAPE_LAG_TOLERANCE));
	const lastStart = buffer.length - span - maxLag;
	if (lastStart < SHAPE_HOP * (SHAPE_MIN_POSITIONS - 1)) return null;

	const positions = Math.floor(lastStart / SHAPE_HOP) + 1;
	const crossEnd = lastStart + span;

	// Both correlation terms reduce to prefix-sum lookups, which is what keeps
	// this affordable in the LOW register — where period, lag range and span all
	// grow together and the cost peaks. Energy is trivially cumulative. The cross
	// term looks quadratic — every position against every lag over `span` samples
	// — but with the LAG held fixed it is a sliding sum of the same product
	// series x[n]·x[n+lag], so one prefix sum per lag makes every position O(1),
	// turning positions×lags×span into lags×length.
	//
	// Measured at 4096 samples / 44.1 kHz: 0.79 → 0.44 ms per frame at the 80 Hz
	// minimum-pitch floor (4.8% → 2.6% of a 60 fps frame), 0.30 ms at low-B♭
	// tenor, ~0.2 ms mid-register. It costs ~0.04 ms above ~400 Hz, where the
	// per-lag prefix write outweighs a span that has become short — irrelevant
	// next to the low-end saving. The arithmetic is identical either way (no
	// coarse-to-fine approximation), so the segmenter's SHAPE_* thresholds keep
	// exactly the meaning they were measured against.
	if (shapeEnergyScratch.length < buffer.length + 1) {
		shapeEnergyScratch = new Float64Array(buffer.length + 1);
		shapeCrossScratch = new Float64Array(buffer.length + 1);
	}
	if (shapeBestScratch.length < positions) shapeBestScratch = new Float64Array(positions);
	const cumulative = shapeEnergyScratch;
	const crossCumulative = shapeCrossScratch;
	const bestPerPosition = shapeBestScratch;

	cumulative[0] = 0;
	for (let i = 0; i < buffer.length; i++) {
		cumulative[i + 1] = cumulative[i] + buffer[i] * buffer[i];
	}
	// -Infinity marks "never measured" — distinct from a genuine negative
	// similarity, and from the all-silent-lag case that must not be reported.
	for (let p = 0; p < positions; p++) bestPerPosition[p] = -Infinity;

	for (let lag = minLag; lag <= maxLag; lag++) {
		crossCumulative[0] = 0;
		for (let i = 0; i < crossEnd; i++) {
			crossCumulative[i + 1] = crossCumulative[i] + buffer[i] * buffer[i + lag];
		}
		for (let p = 0; p < positions; p++) {
			const start = p * SHAPE_HOP;
			const selfEnergy = cumulative[start + span] - cumulative[start];
			const laggedEnergy = cumulative[start + lag + span] - cumulative[start + lag];
			if (selfEnergy <= 0 || laggedEnergy <= 0) continue;
			const cross = crossCumulative[start + span] - crossCumulative[start];
			const similarity = cross / Math.sqrt(selfEnergy * laggedEnergy);
			if (similarity > bestPerPosition[p]) bestPerPosition[p] = similarity;
		}
	}

	let worst = Infinity;
	let worstStart = 0;
	for (let p = 0; p < positions; p++) {
		if (bestPerPosition[p] === -Infinity) continue; // no lag carried energy
		if (bestPerPosition[p] < worst) {
			worst = bestPerPosition[p];
			worstStart = p * SHAPE_HOP;
		}
	}
	if (worst === Infinity) return null;

	return { value: worst, offsetSeconds: (worstStart + span / 2) / sampleRate };
}

/** Thousandths of a semitone and hundred-thousandths of full scale: what an export need keep of a sub-window. */
const FINE_PITCH_DIGITS = 1000;
const FINE_LEVEL_DIGITS = 100000;

/**
 * Read the newest sub-windows of `buffer` (fine-pitch.ts) onto `reading`,
 * searched around `frequency` or, with null, over every lag. Leaves the
 * reading as it is where no sub-window can be read.
 */
function attachFinePitch(reading: PitchReading, buffer: Float32Array, sampleRate: number, frequency: number | null): void {
	const fine = measureFinePitch(buffer, sampleRate, frequency);
	if (!fine) return;
	reading.finePitch = fine.pitch.map((p) => Math.round(p * FINE_PITCH_DIGITS) / FINE_PITCH_DIGITS);
	reading.fineLevel = fine.level.map((l) => Math.round(l * FINE_LEVEL_DIGITS) / FINE_LEVEL_DIGITS);
	reading.fineStep = fine.step;
}

/**
 * Run pitch detection on a single buffer and apply octave stabilization.
 *
 * @param buffer Time-domain samples (length must match detector's input size)
 * @param time Timestamp for the resulting reading (seconds, relative to start)
 * @param detector Pitchy PitchDetector instance
 * @param stabilizer Octave stabilizer, or null to skip stabilization
 * @param opts Frame options (sampleRate required; thresholds optional)
 */
export function detectFrame(
	buffer: Float32Array,
	time: number,
	detector: PitchyDetector<Float32Array>,
	stabilizer: OctaveStabilizer | null,
	opts: FrameOptions
): FrameResult {
	const clarityThreshold = opts.clarityThreshold ?? DEFAULT_CLARITY_THRESHOLD;
	const minFrequency = opts.minFrequency ?? DEFAULT_MIN_FREQUENCY;
	const maxFrequency = opts.maxFrequency ?? DEFAULT_MAX_FREQUENCY;
	const lockBands = opts.lockBands ?? DEFAULT_HARMONIC_LOCK_BANDS;

	const [rawFrequency, clarity] = detector.findPitch(buffer, opts.sampleRate);
	// Lift an octave-down subharmonic pick back to the true fundamental before
	// it ever enters the MIDI stream (see SUBHARMONIC_* above).
	const { frequency, maskedOddRank } = analyzeSubharmonic(buffer, rawFrequency, opts.sampleRate);

	let energy = 0;
	let hfEnergy = 0;
	let blockEnergy = 0;
	const blockEnergies: number[] = [];
	for (let i = 0; i < buffer.length; i++) {
		const s = buffer[i];
		energy += s * s;
		blockEnergy += s * s;
		if ((i + 1) % RMS_MIN_BLOCK_SIZE === 0) {
			blockEnergies.push(blockEnergy);
			blockEnergy = 0;
		}
		if (i > 0) {
			const d = s - buffer[i - 1];
			hfEnergy += d * d;
		}
	}
	const rms = Math.sqrt(energy / buffer.length);
	const hfRms = Math.sqrt(hfEnergy / buffer.length);

	// Min RMS over sliding spans of RMS_MIN_SPAN_BLOCKS consecutive blocks.
	let minSpanEnergy = Infinity;
	if (blockEnergies.length >= RMS_MIN_SPAN_BLOCKS) {
		let spanEnergy = 0;
		for (let b = 0; b < blockEnergies.length; b++) {
			spanEnergy += blockEnergies[b];
			if (b >= RMS_MIN_SPAN_BLOCKS) spanEnergy -= blockEnergies[b - RMS_MIN_SPAN_BLOCKS];
			if (b >= RMS_MIN_SPAN_BLOCKS - 1 && spanEnergy < minSpanEnergy) {
				minSpanEnergy = spanEnergy;
			}
		}
	}
	const rmsMin =
		minSpanEnergy === Infinity
			? rms
			: Math.sqrt(minSpanEnergy / (RMS_MIN_SPAN_BLOCKS * RMS_MIN_BLOCK_SIZE));

	if (frequency < minFrequency || frequency > maxFrequency) {
		return { reading: null, rawClarity: clarity };
	}
	if (clarity < clarityThreshold) {
		if (clarity < WEAK_CLARITY_FLOOR) return { reading: null, rawClarity: clarity };
		// Raw pick, no stabilizer: a sub-threshold frame must not move the
		// octave state the confident stream relies on.
		const weakMidiFloat = frequencyToMidi(frequency);
		const { midi: weakMidi, cents: weakCents } = quantizePitch(weakMidiFloat);
		const weakReading: PitchReading = {
			midiFloat: weakMidiFloat,
			midi: weakMidi,
			cents: weakCents,
			clarity,
			time,
			analysisWindowSeconds: buffer.length / opts.sampleRate,
			frequency,
			rms,
			hfRms,
			rmsMin,
			weak: true
		};
		// Over every lag: a weak pick is not a pitch to search around.
		attachFinePitch(weakReading, buffer, opts.sampleRate, null);
		return { reading: null, rawClarity: clarity, weakReading };
	}

	const rawMidiFloat = frequencyToMidi(frequency);
	const { midi: rawMidi, cents } = quantizePitch(rawMidiFloat);
	const stab = stabilizer
		? stabilizer.process(rawMidi, clarity)
		: { midi: rawMidi, warmup: false };
	const midi = stab.midi;
	const octaveCorrection = midi - rawMidi;
	const midiFloat = rawMidiFloat + octaveCorrection;

	// Octave-UP (2nd-harmonic) locks are only FLAGGED here, not rewritten — the
	// segmenter drops the note an octave when a majority of its frames carry the
	// flag (see `isOctaveUpLock`). `octaveCorrection === 0` keeps the flag from
	// stacking a second octave correction on top of the stabilizer's: a lock
	// frame it has already pulled to the true fundamental (midi = rawMidi − 12)
	// would still be flagged off its raw E4 spectrum, and the note-level drop
	// would take it a SECOND octave down (E3 → E2).
	//
	// A pick the subharmonic pass DOUBLED may carry the flag. That pass doubles
	// when the 3rd and 5th partials of the low pick are weak — the very bins the
	// first octave-up test reads at the doubled frequency, so that test cannot
	// fire here. The series test can, and when it does the doubling was wrong:
	// the 2026-10-24 Slow Climb to the Third E3 was picked at 164.5 Hz on 12 of
	// its frames and doubled to E4 on every one.
	const octaveUp =
		octaveCorrection === 0 && isOctaveUpLock(buffer, frequency, opts.sampleRate, lockBands.octaveUp);
	// The 3rd-harmonic flag keeps both guards: it means "fold a twelfth down
	// from the pitch this frame REPORTS", so a frame the subharmonic pass or the
	// stabilizer has already moved must not carry it.
	const twelfthUp =
		frequency === rawFrequency &&
		octaveCorrection === 0 &&
		isTwelfthUpLock(buffer, frequency, opts.sampleRate, lockBands.twelfthUp);

	const reading: PitchReading = { midiFloat, midi, cents, clarity, time, frequency, rms, hfRms, rmsMin };
	reading.analysisWindowSeconds = buffer.length / opts.sampleRate;
	const bandRmsMin = measureBandRmsMin(buffer, opts.sampleRate);
	if (bandRmsMin !== null) reading.bandRmsMin = bandRmsMin;
	const upperRms = measureUpperBandRms(buffer, opts.sampleRate);
	if (upperRms !== null) reading.upperRms = upperRms;
	const shape = measureShapeBreak(buffer, frequency, opts.sampleRate);
	if (shape) {
		reading.shapeBreak = shape.value;
		reading.shapeBreakAt =
			opts.windowAnchor === 'end'
				? shape.offsetSeconds - buffer.length / opts.sampleRate
				: shape.offsetSeconds;
	}
	// Measured on the partials of the pitch this frame REPORTS, after the
	// stabilizer: a frame it holds an octave away would otherwise read the
	// wrong series.
	const timbre = measureTimbre(buffer, frequency * Math.pow(2, octaveCorrection / 12), opts.sampleRate);
	if (timbre) {
		reading.brightness = timbre.brightness;
		if (timbre.lift !== null && timbre.liftOffsetSeconds !== null) {
			reading.brightnessLift = timbre.lift;
			reading.brightnessLiftAt =
				opts.windowAnchor === 'end'
					? timbre.liftOffsetSeconds - buffer.length / opts.sampleRate
					: timbre.liftOffsetSeconds;
		}
	}
	// Around the pitch this frame REPORTS, so the sub-windows keep its octave.
	attachFinePitch(reading, buffer, opts.sampleRate, frequency * Math.pow(2, octaveCorrection / 12));
	if (maskedOddRank !== undefined) reading.maskedOddRank = maskedOddRank;
	if (stab.warmup) reading.warmup = true;
	if (octaveUp) reading.octaveUp = true;
	if (twelfthUp) reading.twelfthUp = true;

	return { reading, rawClarity: clarity };
}

/**
 * One reading of a take: the detector's confident frames and its weak ones,
 * at one frame phase. A replay asked for several phases
 * (`ReplayOptions.votePhases`) returns the others as these, on the first
 * stream's clock (phase-vote.ts).
 */
export interface ReadingStream {
	readings: PitchReading[];
	weakReadings: PitchReading[];
}
