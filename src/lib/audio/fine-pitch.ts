/**
 * Notes shorter than the detector's window, read from the newest few
 * milliseconds of each frame.
 *
 * The pitch detector reads 4096 samples, 93 ms at 44.1 kHz, every 17 ms. A
 * note shorter than that window never fills a frame: each frame that holds
 * it also holds the notes either side, so its reading is a blend that slides
 * from one neighbour to the other and never stands still on the note. The
 * segmenter asks three frames in a row on one MIDI that stay put
 * (`holdsPitch`), and whether a 60–90 ms note gives it those depends on
 * where the frames happen to fall.
 *
 * The 2026-12-19 Wouldn't It Be Loverly take is the reference (lick practice,
 * tenor, concert Ab, 154 BPM): Eb4 · F4 · Eb4 as a triplet, then D4 · Eb4 ·
 * G4 · F4 · Eb4 · Db4 · C4. The F is about 65 ms long and the Db about 90 ms
 * and soft. The app saved 7 of 10 (0.667) with neither, and the same
 * recording replayed at 21 frame phases read the F at 7 and the Db at 17.
 * Through the F the frames read 64.2 · 64.6 · 64.8 · 64.6 and never 65.1,
 * its pitch; through the Db they slide 61.3 · 61.1 · 60.9 · 60.6.
 * (`findNeighbourDips`, added the same day for another take, finds the F at
 * every phase as a pitch the line leaves the Eb for and comes back from,
 * and names it from those blend frames: an E at 6 phases of 21.)
 *
 * So each frame also reads its newest FINE_WINDOW samples (23 ms) by
 * themselves, FINE_COUNT times a FINE_HOP apart (`measureFinePitch`, stored
 * on the reading as `finePitch`). Seven sub-windows reach back 67 ms, so two
 * frames in a row with no reading at all still leave no hole. Read that way
 * the F stands at 65.02–65.16 for 38–44 ms and the Db at 61.05–61.40 for
 * 35–56 ms, at every frame phase.
 *
 * `findBriefNotes` turns a stretch of that track that stands still into a
 * note where the frames found none. What it must not take for one, each
 * measured in the corpora (66 scored takes and the 14 recorder takes, five
 * frame phases each, 2026-12-19):
 *   - a ledge on the way up a slur. This take's Eb → F smear pauses near
 *     63.9 for 29–31 ms, 0.8 st over the Eb; Do Nothing Till You Hear From
 *     Me holds three more (0.78–0.94 st, 20–30 ms). A pitch a semitone from
 *     the note around it can be a bend, so a brief note is a whole tone or
 *     more away (BRIEF_MIN_STEP), and stands longer (BRIEF_MIN_SECONDS);
 *   - a chirp at a tongue. The 2026-11-15 Blue Note Step Up re-attacks its
 *     F with 26–35 ms at 67.45, 2.38 st over the F: no interval the horn
 *     has. A brief note is in tune with a note beside it (BRIEF_TUNING);
 *   - another octave or a third harmonic of a note beside it (an attack
 *     that cracks low, a lock on a partial): most of what the track holds
 *     off the detected notes;
 *   - the room after the horn has stopped, and a squeak across a register
 *     break (Blue Monk's Eb3 → B3 holds 33–47 ms near Ab3 at 0.41–0.43 of
 *     the Eb's level): a brief note is at least half as loud as the note
 *     that holds it (BRIEF_MIN_LEVEL).
 *
 * In the scored corpus, each take on its own path at five frame phases, the
 * rule adds notes to three takes, every one a note of the take's line: this
 * take's Db where the frames lose it (its F is found by `findNeighbourDips`
 * since the same day and named by `settleShortNotePitches` below; without
 * that rule it is this one's as well), the A3 of the 2026-05-07 Locrian
 * Descent at the one phase that lost it, and the C4 of the 2026-10-03
 * Honeysuckle Rose in concert G, a 70 ms note 30–40 cents sharp that no
 * frame read at any phase.
 *
 * A brief note is read in the register of the note that holds it
 * (`foldToward`): the fine track takes no part in the octave corrections the
 * frames get, and a soft note read on its second harmonic stood an octave
 * over the line (the recorder's Basis of Everything, a G#3 as a G#4; in the
 * archive below a Sharp 9 Flat 9 Dom take's Db4 as a Db3). The step from
 * the holder is measured after the fold. In the archive's scoring replays
 * that takes brief notes out of four takes: in three they were off the
 * line, and in one the line's C, a semitone from a holder the frames had
 * read an octave low, a hit lost at two phases of five.
 *
 * The recorder reads the brief notes and not the pitch rule
 * (`settleShortNotes: false` in `transcribeTakeWithKey`), by a survey of 348
 * other takes of its 14 licks at five frame phases (a private archive, not
 * in the repository, 2026-12-19). Brief notes: 7,612 corrections become
 * 7,569, 24 replays of 1,740 better and 4 worse by one each; the 14 baseline
 * takes' 77 become 70, the 12 at phase zero unchanged. With the pitch rule
 * as well: 7,588, and 19 replays worse. Its boundary pass weighs a note by
 * the frames on its pitch (`brief pitch excursion`, recorder-boundaries.ts)
 * and drops one renamed against them, the right renames included.
 */

import type { DetectedNote } from '$lib/types/audio';
import { median } from '$lib/util/median';
import type { PitchReading } from './pitch-frame';

/** Samples in one sub-window: 23 ms at 44.1 kHz. */
export const FINE_WINDOW = 1024;
/** Samples between two sub-windows of one frame. */
export const FINE_HOP = 320;
/**
 * Sub-windows read per frame, the newest ending where the frame's window
 * ends. Seven reach back 2944 samples, four frame hops, so the track has no
 * hole longer than FINE_MAX_STEP while at most two frames in a row carry no
 * reading (a live frame can also arrive a hop late).
 */
export const FINE_COUNT = 7;
/** The sub-windows are read at half the sample rate, each pair of samples averaged: a quarter of the work. */
const FINE_DECIMATE = 2;
/** How far from a confident frame's own pitch its sub-windows are searched, in semitones. */
const FINE_RANGE = 7;
/** The highest pitch searched when the frame is weak and its pick is not trusted. */
const FINE_MAX_FREQUENCY = 1200;
/** A lag's peak is taken when it reaches this share of the highest peak (McLeod's key maximum). */
const FINE_KEY_PEAK = 0.9;
/**
 * Least normalised-difference clarity for a sub-window's pitch to be kept.
 * The reference Db, soft and breathy, reads 0.80–0.93 through its body.
 */
const FINE_MIN_CLARITY = 0.7;

export interface FineMeasure {
	/** Fractional MIDI of each sub-window, oldest first; 0 where the pitch was not clear. */
	pitch: number[];
	/** RMS of each sub-window. */
	level: number[];
	/** Seconds between the centres of two sub-windows. */
	step: number;
}

/**
 * Read the pitch of FINE_COUNT sub-windows at the newest end of `buffer`
 * from the normalised square difference of each (McLeod's measure, computed
 * directly over the lags searched).
 *
 * With `frequency`, a confident frame's reported pitch, each sub-window is
 * searched FINE_RANGE semitones either side of it, which keeps the octave
 * the frame reported. With null, for a weak frame whose pick may be an
 * octave off, every lag up to half a sub-window is searched and the reader
 * of the track settles the octave (`fineSamples`).
 *
 * Null when the buffer is shorter than the sub-windows reach, or when the
 * frame's pitch is too low for the search to fit half a sub-window (under
 * about 130 Hz at 44.1 kHz): the lowest notes of a tenor have no fine track.
 */
export function measureFinePitch(buffer: Float32Array, sampleRate: number, frequency: number | null): FineMeasure | null {
	const needed = FINE_WINDOW + (FINE_COUNT - 1) * FINE_HOP;
	if (buffer.length < needed) return null;
	const rate = sampleRate / FINE_DECIMATE;
	const size = FINE_WINDOW / FINE_DECIMATE;
	const hop = FINE_HOP / FINE_DECIMATE;
	let lo = Math.max(2, Math.floor(rate / FINE_MAX_FREQUENCY));
	let hi = size / 2;
	if (frequency !== null) {
		if (!(frequency > 0)) return null;
		const period = rate / frequency;
		lo = Math.max(2, Math.floor(period * Math.pow(2, -FINE_RANGE / 12)) - 1);
		hi = Math.ceil(period * Math.pow(2, FINE_RANGE / 12)) + 1;
		if (hi > size / 2) return null;
	}
	const total = needed / FINE_DECIMATE;
	const offset = buffer.length - needed;
	const x = new Float64Array(total);
	// Running sum of squares, so each lag's power is two differences.
	const squares = new Float64Array(total + 1);
	for (let i = 0; i < total; i++) {
		x[i] = 0.5 * (buffer[offset + 2 * i] + buffer[offset + 2 * i + 1]);
		squares[i + 1] = squares[i] + x[i] * x[i];
	}
	// The difference function of every sub-window at every lag. The sub-windows
	// overlap, so each lag's products are summed once along the whole stretch
	// and a sub-window's share is the difference of that running sum between
	// its first product and its last: under half the multiplications of
	// summing each sub-window apart.
	const lags = hi - lo + 1;
	const values = new Float64Array(FINE_COUNT * lags);
	const opened = new Float64Array(FINE_COUNT);
	for (let lag = lo; lag <= hi; lag++) {
		// Sub-window k sums the products from k * hop up to k * hop + n.
		const n = size - lag;
		let sum = 0;
		let i = 0;
		let opening = 0;
		let closing = 0;
		while (closing < FINE_COUNT) {
			const nextOpen = opening < FINE_COUNT ? opening * hop : Infinity;
			const nextClose = closing * hop + n;
			const mark = Math.min(nextOpen, nextClose);
			for (; i < mark; i++) sum += x[i] * x[i + lag];
			if (nextOpen <= nextClose) {
				opened[opening++] = sum;
				continue;
			}
			const start = closing * hop;
			const power = squares[start + n] - squares[start] + squares[start + size] - squares[start + lag];
			values[closing * lags + (lag - lo)] = power > 0 ? (2 * (sum - opened[closing])) / power : 0;
			closing++;
		}
	}
	const pitch: number[] = [];
	const level: number[] = [];
	for (let k = 0; k < FINE_COUNT; k++) {
		const start = k * hop;
		const at = k * lags;
		level.push(Math.sqrt((squares[start + size] - squares[start]) / size));
		/** Whether lag index `j` is a peak of this sub-window's difference function. */
		const peaks = (j: number) => values[at + j] >= values[at + j - 1] && values[at + j] > values[at + j + 1];
		let top = 0;
		for (let j = 1; j < lags - 1; j++) if (peaks(j) && values[at + j] > top) top = values[at + j];
		let picked = -1;
		for (let j = 1; j < lags - 1 && picked < 0; j++) {
			if (peaks(j) && values[at + j] >= FINE_KEY_PEAK * top) picked = j;
		}
		if (picked < 0) {
			pitch.push(0);
			continue;
		}
		// The peak between three lags, by the parabola through them.
		const y0 = values[at + picked - 1];
		const y1 = values[at + picked];
		const y2 = values[at + picked + 1];
		const curve = y0 - 2 * y1 + y2;
		const shift = curve === 0 ? 0 : (0.5 * (y0 - y2)) / curve;
		if (y1 - 0.25 * (y0 - y2) * shift < FINE_MIN_CLARITY) {
			pitch.push(0);
			continue;
		}
		pitch.push(69 + 12 * Math.log2(rate / (lo + picked + shift) / 440));
	}
	return { pitch, level, step: FINE_HOP / sampleRate };
}

/** One sub-window of the fine track. */
export interface FineSample {
	/**
	 * Its centre, on the readings' clock less whatever lies between a
	 * reading's `time` and the end of its window: every sample and every
	 * frame of one stream is displaced alike, and nothing here needs more.
	 */
	time: number;
	/** Fractional MIDI. */
	pitch: number;
	/** RMS of the sub-window. */
	level: number;
}

/** Seconds from the end of a frame's window back to the centre of its newest sub-window. */
function halfSubWindow(r: PitchReading): number {
	return ((r.fineStep ?? 0) * FINE_WINDOW) / FINE_HOP / 2;
}

/**
 * Every clear sub-window of every reading, in time order.
 *
 * A weak frame's sub-windows were searched over every lag and can sit an
 * octave from the line (the detector's own weak picks do: 49.3 under a Db
 * at 61.2 on the reference take). Each is moved by octaves to within half an
 * octave of the nearest confident frame's sub-window, as the ghost pass
 * folds weak frames toward the line's register.
 */
export function fineSamples(readings: PitchReading[]): FineSample[] {
	const out: (FineSample & { weak: boolean })[] = [];
	for (const r of readings) {
		if (!r.finePitch || !r.fineLevel || r.fineStep === undefined) continue;
		const count = r.finePitch.length;
		for (let i = 0; i < count; i++) {
			if (!(r.finePitch[i] > 0)) continue;
			out.push({
				time: r.time - halfSubWindow(r) - (count - 1 - i) * r.fineStep,
				pitch: r.finePitch[i],
				level: r.fineLevel[i] ?? 0,
				weak: r.weak === true
			});
		}
	}
	out.sort((a, b) => a.time - b.time);
	const sure = out.filter((s) => !s.weak);
	if (sure.length === 0) return out;
	let k = 0;
	for (const s of out) {
		if (!s.weak) continue;
		while (k + 1 < sure.length && Math.abs(sure[k + 1].time - s.time) <= Math.abs(sure[k].time - s.time)) k++;
		const reference = sure[k].pitch;
		while (s.pitch - reference > 6) s.pitch -= 12;
		while (reference - s.pitch > 6) s.pitch += 12;
	}
	return out;
}

/** A stretch of the fine track that stands still. */
export interface FinePlateau {
	/** Centres of its first and last sub-windows, on the fine samples' clock. */
	from: number;
	to: number;
	/** Median pitch. */
	pitch: number;
	/** Median sub-window RMS. */
	level: number;
}

/** The longest step between two sub-windows of one plateau: a hole in the track ends it. */
const FINE_MAX_STEP = 0.015;
/**
 * How far apart the pitches of one plateau may lie, in semitones. The
 * reference Db drifts 0.35 st down through its body; at 0.3 it measures
 * 30–38 ms across frame phases and at 0.4 35–56.
 */
const FINE_PLATEAU_SPAN = 0.4;

/**
 * The plateaus of a fine track, in time order: the longest stretch whose
 * pitches lie within FINE_PLATEAU_SPAN of each other with no step over
 * FINE_MAX_STEP, then the longest of what lies before it and after it, and
 * so on, as the ghost pass takes the plateaus of a hole. Only those lasting
 * `minSeconds` are kept, and a stretch too short is not searched further.
 */
export function findFinePlateaus(samples: FineSample[], minSeconds: number): FinePlateau[] {
	const found: FinePlateau[] = [];
	/** Collect the longest plateau of samples [from, to) and search both sides of it. */
	const search = (from: number, to: number): void => {
		if (to - from < 2 || samples[to - 1].time - samples[from].time < minSeconds) return;
		let bestStart = -1;
		let bestEnd = -1;
		for (let s = from; s < to; s++) {
			let low = samples[s].pitch;
			let high = low;
			let e = s + 1;
			let moved = false;
			while (e < to && samples[e].time - samples[e - 1].time <= FINE_MAX_STEP) {
				const nextLow = Math.min(low, samples[e].pitch);
				const nextHigh = Math.max(high, samples[e].pitch);
				if (nextHigh - nextLow > FINE_PLATEAU_SPAN) {
					moved = true;
					break;
				}
				low = nextLow;
				high = nextHigh;
				e++;
			}
			if (bestStart < 0 || samples[e - 1].time - samples[s].time > samples[bestEnd - 1].time - samples[bestStart].time) {
				bestStart = s;
				bestEnd = e;
			}
			// A stretch that ran to a hole or to the end, its pitch never leaving the
			// span: no later start inside it gets past that point, and each is shorter.
			// Without this a held note was searched again from every one of its samples.
			if (!moved) s = e - 1;
		}
		if (samples[bestEnd - 1].time - samples[bestStart].time < minSeconds) return;
		const run = samples.slice(bestStart, bestEnd);
		found.push({
			from: run[0].time,
			to: run[run.length - 1].time,
			pitch: median(run.map((s) => s.pitch)),
			level: median(run.map((s) => s.level))
		});
		search(from, bestStart);
		search(bestEnd, to);
	};
	search(0, samples.length);
	return found.sort((a, b) => a.from - b.from);
}

/**
 * How long the fine track must stand still for a brief note, first sub-window
 * centre to last. The sub-window is 23 ms, so this is a note of about 60 ms.
 * Across 15 frame phases the reference F measures 38–44 ms and the Db 35–56
 * (38–53 at the phases where the frames lose it); the A3 of Locrian Descent
 * 50 and the C4 of the 2026-10-03 Honeysuckle Rose 46–55. Under it: the
 * ledges of slurs (20–31 ms) and the tongue chirp of the 2026-11-15 Blue
 * Note Step Up (26–35 ms), which is one millisecond under the line.
 */
const BRIEF_MIN_SECONDS = 0.036;
/**
 * Least distance from the note that holds it, in semitones: a whole tone,
 * give or take intonation. A semitone away a short plateau can be a bend or
 * the ledge of a smear (0.75–1.02 st in both corpora, nine places); the
 * notes this rule recovers sit 1.66–3.22 st from their holders.
 */
const BRIEF_MIN_STEP = 1.5;
/**
 * Least distance from every detected note beside it, ignoring octaves: the
 * ghost pass's own line (GHOST_MIN_FLANK_DISTANCE). Closer, it is that note:
 * its octave at a cracked attack, or its own sagging end.
 */
const BRIEF_MIN_CLEARANCE = 0.75;
/** How near a third harmonic over a note beside it (a twelfth and two cents, in any octave) counts as that harmonic. */
const BRIEF_HARMONIC_TOLERANCE = 0.5;
/** How far a third harmonic sits over its fundamental. */
const THIRD_HARMONIC_SEMITONES = 12 * Math.log2(3);
/**
 * How far from a whole number of semitones its interval to a note beside it
 * may be. A fingered note is in tune with its neighbours; the reference F is
 * 0.08 st off the Eb's scale and the Db 0.00–0.20 off the Eb's or the C's,
 * the Locrian A3 0.08 off its G. The tongue chirp is 0.38 off, a ghosted C
 * of Sharp 9 Flat 9 Dom 0.40–0.44 (the ghost pass reads those).
 */
const BRIEF_TUNING = 0.2;
/**
 * Least level, as a share of the median level of the note that holds it.
 * The notes this rule recovers read 0.58–1.09; Blue Monk's register squeak
 * 0.41–0.43, the room after a release 0.00–0.09.
 */
const BRIEF_MIN_LEVEL = 0.5;
/** A detected note this near the plateau, in seconds, is beside it. */
const BRIEF_REACH = 0.1;
/**
 * Shortest piece of the holding note left standing after the brief note: an
 * analysis window. Shorter, its frames are the blend of the brief note and
 * what follows, not the holder come back, and the brief note runs to its end.
 */
const BRIEF_MIN_REMAINDER = 0.1;

/** A pitch moved by octaves to within a tritone of `reference`; a tritone away it stays. */
function foldToward(pitch: number, reference: number): number {
	let p = pitch;
	while (p - reference > 6) p -= 12;
	while (reference - p > 6) p += 12;
	return p;
}

/** A detected note's pitch as measured: its semitone and its cents. */
function measured(n: DetectedNote): number {
	return n.midi + n.cents / 100;
}

/** A plateau with the times a frame would have stamped its start and its end. */
interface StampedPlateau extends FinePlateau {
	onsetTime: number;
	endTime: number;
}

/**
 * The plateaus of a capture's fine track that last BRIEF_MIN_SECONDS, each
 * with its start and end on the notes' clock, and the frames they were
 * stamped by. Null when no reading carries a fine track.
 *
 * A pitch change is stamped at the first frame that shows the new pitch,
 * which is about the frame whose window is centred on the change. So an
 * instant of the fine track is stamped by the first frame, confident or
 * weak, whose window is centred at or after it; and a note sounds for half a
 * sub-window either side of the sub-window centres that read it alone.
 */
function stampedPlateaus(
	readings: PitchReading[],
	weakReadings: PitchReading[]
): { frames: { stamp: number; centre: number; clarity: number }[]; plateaus: StampedPlateau[] } | null {
	const all = [...readings, ...weakReadings].filter((r) => r.finePitch && r.fineStep !== undefined);
	if (all.length === 0) return null;
	const frames = all
		.map((r) => ({ stamp: r.time, centre: r.time - (r.analysisWindowSeconds ?? 4096 / 44100) / 2, clarity: r.clarity }))
		.sort((a, b) => a.centre - b.centre);
	/** The stamp of the first frame whose window is centred at or after an instant. */
	const stampAt = (time: number): number => (frames.find((f) => f.centre >= time) ?? frames[frames.length - 1]).stamp;
	const half = halfSubWindow(all[0]);
	const plateaus = findFinePlateaus(fineSamples(all), BRIEF_MIN_SECONDS).map((plateau) => {
		const onsetTime = stampAt(plateau.from - half);
		return { ...plateau, onsetTime, endTime: Math.max(stampAt(plateau.to + half), onsetTime) };
	});
	return { frames, plateaus };
}

/**
 * A note shorter than this, in seconds, is read from frames that mostly hold
 * its neighbours as well: about two analysis windows.
 */
const SHORT_NOTE_SECONDS = 0.2;
/** The share of the plateau that must lie inside the note for the plateau to be the note's. */
const SHORT_NOTE_PLATEAU_SHARE = 0.5;
/**
 * The share of the note the plateau must cover. A note shorter than the
 * window is detected longer than it sounds, its blend frames stretching it
 * by up to a window (the reference F, 65 ms, as a note of 130–150 ms), and
 * the plateau is stamped at its sounding length: 0.47–1.0 of the note in
 * the cases below.
 */
const SHORT_NOTE_SHARE = 0.4;
/**
 * How far from the note's own semitone the plateau must stand: clear of the
 * band either side of a rounding boundary (`BOUNDARY_RUN_TOLERANCE`, 0.15 st)
 * in which a frame's rounding is a coin toss. A plateau at 60.50 under a note
 * read as 61 says nothing the note's frames did not (the second C of the
 * 2026-12-19 Sharp 9 Flat 9 Dom, C + 50 cents in the samples).
 */
const SHORT_NOTE_MARGIN = 0.65;
/**
 * How far the plateau must stand from the pitch the note's own frames
 * measured. Under it the frames are no blend: they read what the plateau
 * reads, and a note that sits between two semitones is left to their vote.
 * 2026-12-19 archive survey, Fats Navarro - Wail: a low E played half a
 * semitone sharp, frames at 52.35–52.75 (named E, 44–48 cents sharp), the
 * plateau at 52.67, 0.19–0.23 away. Renamed F, a take saved 16 of 16 read 15
 * at two frame phases of five. The corrections that held in that survey
 * move a note 0.38 st or more.
 */
const SHORT_NOTE_MIN_CORRECTION = 0.3;
/** A note this close in time to the short note is beside it: an analysis window. */
const SHORT_NOTE_BESIDE = 0.1;

/**
 * Give a short note the pitch the fine track holds through it, where the
 * frames read it a semitone off.
 *
 * A note under SHORT_NOTE_SECONDS has few frames of its own, and most of
 * them are blends with the notes either side. Two ways that named the
 * reference take's notes a semitone off:
 *   - replayed as /diagnostics and the Ear Training rescore read a
 *     recording, the opening Eb (170 ms, 63.1 on the fine track all the way)
 *     is five warmup frames on Eb, which count a quarter each, and two
 *     frames of the glide into the F at 63.6 and 64.2, which round to E and
 *     outvote them: the take opened on an E4 at 7 of 21 frame phases;
 *   - the F is a pitch the line leaves the Eb for and comes straight back
 *     from, which `findNeighbourDips` reads as a ghost at the median of its
 *     blend frames: 64.5–64.7, an F, at 8 of 21 phases and 64.1–64.5, an E,
 *     at 6 (with attack onsets and without). On the fine track it stands at
 *     65.05.
 * So a ghost is settled like any other note: its frames are blends too.
 *
 * The plateau must be the note's own, by the frames' stamps:
 * SHORT_NOTE_PLATEAU_SHARE of it lies inside the note and it covers
 * SHORT_NOTE_SHARE of the note. It must stand SHORT_NOTE_MARGIN or more from
 * the note's semitone, clear of the rounding band, and the note's reading
 * must be a blend of it, under BRIEF_MIN_STEP away; another octave or a
 * harmonic is not this rule's. Only `midi` and `cents` move. In both corpora
 * at five frame phases, each take on its own path, the only notes that meet
 * these terms are the reference take's (2026-12-19).
 *
 * Two more terms since the same day's survey of 356 other lick-practice takes
 * (a private archive, not in the repository) at five frame phases, where the
 * rule as first written renamed notes in ten takes: in six to the line's
 * note, in two off it, in one on a sliver of a slur, and in one played a
 * semitone from its line throughout.
 *   - The plateau must tell something the note's frames did not:
 *     SHORT_NOTE_MIN_CORRECTION from the pitch they measured.
 *   - It must not give the note the pitch of a note beside it. A plateau on
 *     a neighbour's pitch is that neighbour, bending in or out, and the
 *     renamed note would be a repeat with no attack. Chromatic Below Chord
 *     Tones, C# · C · C#: the C read for 69 ms at 60.21, the bend down from
 *     the C# standing at 60.74; renamed C#, a take saved 13 of 13 read 12.
 * And since 2026-12-20 (review of PR #332) the same holds between two notes
 * that would both be settled: beside each other and given one pitch, they
 * would make that repeat between them, so neither is settled.
 * With the first two, on that archive the fine track as a whole credits 16,481 notes
 * of 18,285 where the frames alone credit 16,424: 52 replays of 1,780 gain a
 * hit and one loses one, in the take played a semitone from its line, where
 * the frames' reading had been paired with another note of the line.
 *
 * @returns `notes`, or a copy with the settled notes replaced
 */
export function settleShortNotePitches(
	readings: PitchReading[],
	weakReadings: PitchReading[],
	notes: DetectedNote[]
): DetectedNote[] {
	const track = stampedPlateaus(readings, weakReadings);
	if (!track) return notes;
	/** The pitch each note would be given, by its index; none for a note left as it is. */
	const settled = new Map<number, number>();
	notes.forEach((note, i) => {
		if (note.duration >= SHORT_NOTE_SECONDS) return;
		const noteEnd = note.onsetTime + note.duration;
		let own: StampedPlateau | null = null;
		let shared = 0;
		for (const plateau of track.plateaus) {
			const overlap = Math.min(plateau.endTime, noteEnd) - Math.max(plateau.onsetTime, note.onsetTime);
			if (overlap > shared) {
				shared = overlap;
				own = plateau;
			}
		}
		if (!own) return;
		const length = own.endTime - own.onsetTime;
		if (shared < SHORT_NOTE_SHARE * note.duration || shared < SHORT_NOTE_PLATEAU_SHARE * length) return;
		if (Math.abs(own.pitch - note.midi) < SHORT_NOTE_MARGIN) return;
		const correction = Math.abs(own.pitch - measured(note));
		if (correction >= BRIEF_MIN_STEP || correction < SHORT_NOTE_MIN_CORRECTION) return;
		const midi = Math.round(own.pitch);
		const before = notes[i - 1];
		const after = notes[i + 1];
		if (before && before.midi === midi && note.onsetTime - (before.onsetTime + before.duration) < SHORT_NOTE_BESIDE) return;
		if (after && after.midi === midi && after.onsetTime - noteEnd < SHORT_NOTE_BESIDE) return;
		settled.set(i, own.pitch);
	});
	// Two notes beside each other that would both be given one pitch: that is
	// the repeat with no attack again, made of two corrections where the test
	// above looks for one. Neither is settled.
	/** Whether notes `i` and `i + 1` are beside each other and would be settled on one MIDI number. */
	const collide = (i: number): boolean => {
		const [a, b] = [settled.get(i), settled.get(i + 1)];
		if (a === undefined || b === undefined || Math.round(a) !== Math.round(b)) return false;
		return notes[i + 1].onsetTime - (notes[i].onsetTime + notes[i].duration) < SHORT_NOTE_BESIDE;
	};
	const refused = new Set<number>();
	for (let i = 0; i + 1 < notes.length; i++) if (collide(i)) refused.add(i).add(i + 1);
	let out = notes;
	for (const [i, pitch] of settled) {
		if (refused.has(i)) continue;
		if (out === notes) out = notes.slice();
		const midi = Math.round(pitch);
		out[i] = { ...notes[i], midi, cents: Math.round((pitch - midi) * 100) };
	}
	return out;
}

/**
 * Notes the fine track holds that `notes` do not: see the file comment.
 *
 * A plateau of BRIEF_MIN_SECONDS becomes a note when it lies inside the
 * line, BRIEF_MIN_STEP from the note that holds it, clear of every note
 * beside it in any octave and of their third harmonics, in tune with one of
 * them and at BRIEF_MIN_LEVEL of the holder. Its pitch is the plateau's
 * median, as measured. It starts and ends where a frame would have stamped
 * a pitch change there: at the first frame whose window is centred on the
 * instant, which is how the notes around it were timed. It ends with the
 * note that holds it where less than BRIEF_MIN_REMAINDER of that note would
 * be left, and never later than the next note begins.
 *
 * @param readings - Confident readings (sorted by time)
 * @param weakReadings - Sub-threshold frames of the same capture, same clock
 * @param notes - The notes already segmented from them, in time order
 * @returns Brief notes (`brief: true`) in time order, for `insertGhostNotes`
 */
export function findBriefNotes(
	readings: PitchReading[],
	weakReadings: PitchReading[],
	notes: DetectedNote[]
): DetectedNote[] {
	if (notes.length === 0) return [];
	const track = stampedPlateaus(readings, weakReadings);
	if (!track) return [];
	const { frames, plateaus } = track;
	const lineStart = notes[0].onsetTime;
	const lineEnd = notes[notes.length - 1].onsetTime + notes[notes.length - 1].duration;

	const brief: DetectedNote[] = [];
	for (const plateau of plateaus) {
		const { onsetTime, endTime } = plateau;
		if (onsetTime < lineStart || onsetTime >= lineEnd) continue;
		let inside = 0;
		for (let i = 0; i < notes.length; i++) if (notes[i].onsetTime <= onsetTime) inside = i;
		const holder = notes[inside];
		// In the holder's register. The fine track takes no part in the octave
		// corrections the frames get, and a soft note read on its second
		// harmonic stood an octave over the line.
		const pitch = foldToward(plateau.pitch, measured(holder));
		if (Math.abs(pitch - measured(holder)) < BRIEF_MIN_STEP) continue;

		const beside = notes.filter(
			(n, i) =>
				Math.abs(i - inside) <= 1 ||
				(n.onsetTime + n.duration >= onsetTime - BRIEF_REACH && n.onsetTime <= endTime + BRIEF_REACH)
		);
		let clear = true;
		let tuned = false;
		for (const n of beside) {
			const interval = plateau.pitch - measured(n);
			const octaves = Math.abs(interval) % 12;
			if (Math.min(octaves, 12 - octaves) < BRIEF_MIN_CLEARANCE) clear = false;
			const overThird = (((interval - THIRD_HARMONIC_SEMITONES) % 12) + 12) % 12;
			if (interval > 6 && Math.min(overThird, 12 - overThird) < BRIEF_HARMONIC_TOLERANCE) clear = false;
			if (Math.abs(interval - Math.round(interval)) <= BRIEF_TUNING) tuned = true;
		}
		if (!clear || !tuned) continue;

		const holderLevels = readings
			.filter((r) => r.time >= holder.onsetTime && r.time < holder.onsetTime + holder.duration)
			.map((r) => r.rms);
		if (holderLevels.length === 0 || plateau.level < BRIEF_MIN_LEVEL * median(holderLevels)) continue;

		// Where it ends: with the holder when less than a window of the holder
		// would be left after it, and never past the start of the next note.
		const holderEnd = holder.onsetTime + holder.duration;
		let end = endTime;
		if (onsetTime < holderEnd && holderEnd - endTime < BRIEF_MIN_REMAINDER) end = holderEnd;
		const next = notes[inside + 1];
		if (next && next.onsetTime > onsetTime) end = Math.min(end, next.onsetTime);
		if (end <= onsetTime) continue;
		const within = frames.filter((f) => f.stamp >= onsetTime && f.stamp <= endTime);
		const midi = Math.round(pitch);
		brief.push({
			midi,
			cents: Math.round((pitch - midi) * 100),
			onsetTime,
			duration: end - onsetTime,
			clarity: within.length > 0 ? within.reduce((sum, f) => sum + f.clarity, 0) / within.length : 0,
			brief: true
		});
	}
	// One brief note ends where the next begins. Two near the end of the note
	// that holds them both ran to that end, and only the first could be inserted.
	for (let i = 0; i + 1 < brief.length; i++) {
		const next = brief[i + 1].onsetTime;
		if (brief[i].onsetTime + brief[i].duration > next) brief[i].duration = next - brief[i].onsetTime;
	}
	return brief;
}
