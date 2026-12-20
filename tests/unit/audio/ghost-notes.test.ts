import { describe, it, expect } from 'vitest';
import { findGhostNotes, segmentNotes } from '$lib/audio/note-segmenter';
import type { PitchReading } from '$lib/audio/pitch-frame';
import type { DetectedNote } from '$lib/types/audio';

/**
 * Ghost-note recovery: a softly ghosted note between two confident ones
 * leaves a HOLE in the accepted readings (McLeod clarity 0.54–0.76 on the
 * 2026-09-16 "sharp-9-flat-9-dom" take), but the detector's sub-threshold
 * "weak" frames inside that hole still hold its pitch.
 */

const HOP = 1 / 60;

/** Frequency of a fractional MIDI pitch. */
function hz(midiFloat: number): number {
	return 440 * Math.pow(2, (midiFloat - 69) / 12);
}

/** Confident readings of `midi` from `from` (inclusive) to `to` (exclusive). */
function held(midi: number, from: number, to: number, rms = 0.09): PitchReading[] {
	const out: PitchReading[] = [];
	for (let t = from; t < to - 1e-9; t += HOP) {
		out.push({
			midiFloat: midi,
			midi,
			cents: 0,
			clarity: 0.98,
			time: t,
			frequency: hz(midi),
			rms
		});
	}
	return out;
}

/** Sub-threshold frames, one per entry, starting at `from`, one hop apart. */
function weak(midiFloats: number[], from: number, rms = 0.03, clarity = 0.65): PitchReading[] {
	return midiFloats.map((m, i) => {
		const midi = Math.round(m);
		return {
			midiFloat: m,
			midi,
			cents: Math.round((m - midi) * 100),
			clarity,
			time: from + i * HOP,
			frequency: hz(m),
			rms,
			weak: true
		};
	});
}

describe('findGhostNotes', () => {
	it('recovers a ghosted C between two Ds from the weak frames in the hole', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		const ghosts = findGhostNotes(readings, weak([60.3, 60.35, 60.25, 60.3], 0.33));
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi).toBe(60);
		expect(ghosts[0].cents).toBe(30);
		expect(ghosts[0].ghost).toBe(true);
		expect(ghosts[0].onsetTime).toBeCloseTo(0.33, 5);
		// The ghost lasts until the note after it is heard again.
		expect(ghosts[0].onsetTime + ghosts[0].duration).toBeCloseTo(readings[18].time, 5);
	});

	it('keeps an ambiguous ghost pitch as measured (half a semitone sharp)', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		const [ghost] = findGhostNotes(readings, weak([60.6, 60.62, 60.65, 60.68], 0.33));
		expect(ghost.midi + ghost.cents / 100).toBeCloseTo(60.63, 1);
	});

	it('finds nothing without weak frames', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		expect(findGhostNotes(readings, [])).toEqual([]);
	});

	it('ignores a decay glide that stays within three quarters of a semitone of the note', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([61.5, 61.45, 61.4, 61.4], 0.33))).toEqual([]);
	});

	it('ignores the next note heard early: a plateau on the pitch that follows the hole', () => {
		const readings = [...held(62, 0, 0.3), ...held(59, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([59.2, 59.1, 59.15, 59.1], 0.33))).toEqual([]);
	});

	it('needs three plateau frames', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([60.3, 60.3], 0.35))).toEqual([]);
	});

	it('needs the plateau frames to be consecutive, not scattered through the hole', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.5, 0.8)];
		const scattered = [
			...weak([60.3], 0.32),
			...weak([60.3], 0.38),
			...weak([60.3], 0.44)
		];
		expect(findGhostNotes(readings, scattered)).toEqual([]);
	});

	it('does not let a stray early frame lead the plateau across a gap (onset is where the run starts)', () => {
		// One weak frame at 0.31 s, then a 70 ms gap, then three consecutive
		// frames from 0.38 s. The first window's leading gap was never checked
		// (only the newest gap was), so the plateau began at 0.31 s and the ghost
		// carved 70 ms it never sounded out of the D before it.
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		const stray = [...weak([60.3], 0.31), ...weak([60.3, 60.35, 60.25], 0.38)];
		const ghosts = findGhostNotes(readings, stray);
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].onsetTime).toBeCloseTo(0.38, 6);
	});

	it('needs the plateau frames to agree on a pitch', () => {
		// Between two different notes: frames that jump about are the way from
		// one to the other. (Between two stretches of ONE note they are a
		// neighbour tone; see the block at the end.)
		const readings = [...held(62, 0, 0.3), ...held(57, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([60.0, 60.9, 59.9, 60.8], 0.33))).toEqual([]);
	});

	it('ignores a hole too long to be a ghosted note (a rest)', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.9, 1.2)];
		expect(findGhostNotes(readings, weak([60.3, 60.3, 60.3, 60.3], 0.4))).toEqual([]);
	});

	it('ignores a hole too short to hold a note', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.35, 0.8)];
		expect(findGhostNotes(readings, weak([60.3, 60.3, 60.3], 0.3))).toEqual([]);
	});

	it('ignores a plateau 20 dB or more under the notes around it (a click ring, not a note)', () => {
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([60.3, 60.3, 60.3, 60.3], 0.33, 0.008))).toEqual([]);
	});

	it('folds a subharmonic pick into the register of the line', () => {
		// 133 Hz is the doubled period of a 266 Hz ghost.
		const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
		const [ghost] = findGhostNotes(readings, weak([48.3, 60.3, 60.25, 48.35], 0.33));
		expect(ghost.midi).toBe(60);
	});

	it('absorbs a confident frame of its own pitch after the hole and ends at the next note', () => {
		// 2026-09-16 third ghost: one of its frames cleared the threshold, so the
		// first reading after the hole was the ghost itself, not the B after it.
		const readings = [
			...held(62, 0, 0.3),
			...held(60, 0.45, 0.46),
			...held(59, 0.45 + HOP, 0.8)
		];
		const [ghost] = findGhostNotes(readings, weak([60.4, 60.45, 60.35], 0.33));
		expect(ghost).toBeDefined();
		expect(ghost.midi).toBe(60);
		expect(ghost.onsetTime + ghost.duration).toBeCloseTo(0.45 + HOP, 5);
	});

	it('does not absorb a run of confident frames — that is the next note itself', () => {
		const readings = [...held(62, 0, 0.3), ...held(60, 0.45, 0.8)];
		expect(findGhostNotes(readings, weak([60.4, 60.45, 60.35], 0.33))).toEqual([]);
	});
});

/** One confident reading at a measured pitch. */
function confident(midiFloat: number, time: number, rms = 0.09, extra: Partial<PitchReading> = {}): PitchReading {
	const midi = Math.round(midiFloat);
	return { midiFloat, midi, cents: Math.round((midiFloat - midi) * 100), clarity: 0.9, time, frequency: hz(midiFloat), rms, ...extra };
}

/**
 * 2026-12-17, from the frame-phase sweep: three ways the pass gave another
 * answer when the detector's frames fell a few milliseconds over.
 */
describe('findGhostNotes: the same ghost wherever the frames fall', () => {
	/**
	 * 2026-09-16 Sharp 9 Flat 9 Dom, second ghost. At two frame phases of
	 * five one of the C's own frames cleared the clarity line (60.50 at 0.82).
	 * It then stood as the note BEFORE a shorter hole, the plateau behind it
	 * was "too near the note before", and the C was lost.
	 */
	it('counts a lone confident frame inside the hole as one of the ghost\'s frames', () => {
		/** The take's frames around the hole, with `after` as the note that follows it. */
		const around = (after: number): PitchReading[] => [
			...held(62, 0, 0.3),
			confident(60.5, 0.35),
			...held(after, 0.5, 0.8)
		];
		// The take's own frames: one dropped after the first, and the last
		// already on its way up to the D. Without the confident frame no three
		// of them in a row agree (0.39 st apart against 0.35).
		const frames = [
			...weak([61.3], 0.35 - HOP),
			...weak([60.27], 0.35 + HOP),
			...weak([60.66, 60.68, 61.07], 0.35 + 3 * HOP)
		];
		// An E after the hole keeps this on the plateau rule. The take's hole
		// lies between two Ds, and there the dip itself is read (below).
		const readings = around(64);
		expect(findGhostNotes(readings.filter((r) => r.time !== 0.35), frames)).toEqual([]);
		const ghosts = findGhostNotes(readings, frames);
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi + ghosts[0].cents / 100).toBeCloseTo(60.58, 2);
		// From its own first frame, the confident one.
		expect(ghosts[0].onsetTime).toBeCloseTo(0.35, 5);
		expect(ghosts[0].onsetTime + ghosts[0].duration).toBeCloseTo(0.5, 5);
		// Between two Ds, as on the take, the plateau rule gives the same ghost
		// with the frame; without it the frames are a dip from the D and back
		// (`findNeighbourDips`, 2026-12-19), a ghost from the first of them.
		expect(findGhostNotes(around(62), frames)).toEqual(ghosts);
		const dip = findGhostNotes(around(62).filter((r) => r.time !== 0.35), frames);
		expect(dip).toHaveLength(1);
		expect(dip[0].midi).toBe(61);
		expect(dip[0].onsetTime).toBeCloseTo(0.35 - HOP, 5);
	});

	/**
	 * 2026-12-18 Honeysuckle Rose (lick practice, 165 BPM): Bb3 · D3 · F3, the
	 * D a soft eighth of about 0.1 s with two confident frames and two weak
	 * ones. The Bb dies away through six weak frames first, a longer plateau
	 * than the D's, and too near the Bb to be a ghost. Only that plateau was
	 * judged, and the D behind it was never looked at.
	 */
	it('looks past the dying tail of the note before for a plateau behind it', () => {
		const readings = [
			...held(58, 0, 0.3),
			confident(50.11, 0.42, 0.04),
			confident(50.27, 0.42 + HOP, 0.04),
			...held(53, 0.52, 0.8)
		];
		const tail = weak([57.75, 57.64, 57.4, 57.29, 57.28, 57.32], 0.3);
		const d = [...weak([49.96], 0.42 - HOP), ...weak([50.56], 0.42 + 2 * HOP)];
		// The tail alone is no ghost: it is the Bb.
		expect(findGhostNotes(readings.filter((r) => r.midi !== 50), tail)).toEqual([]);
		const ghosts = findGhostNotes(readings, [...tail, ...d]);
		expect(ghosts).toHaveLength(1);
		// A D, in the line's register (the fold toward the note before).
		expect(ghosts[0].midi).toBe(62);
		expect(ghosts[0].onsetTime).toBeCloseTo(0.42 - HOP, 5);
		expect(ghosts[0].onsetTime + ghosts[0].duration).toBeCloseTo(0.52, 2);
	});

	it('does not take a piece of a plateau it has refused', () => {
		// One glide down from the Bb, eight weak frames, each 0.1 st under the
		// last. Its longest plateau is too near the Bb; the frames left over at
		// its low end are fewer than three, so there is nothing else to judge,
		// and no three-frame piece of the refused plateau is tried in its place.
		const readings = [...held(58, 0, 0.3), ...held(53, 0.52, 0.8)];
		const glide = weak([57.9, 57.8, 57.7, 57.6, 57.5, 57.4, 57.3, 57.2, 57.1], 0.3);
		expect(findGhostNotes(readings, glide)).toEqual([]);
	});

	it('keeps the line\'s register over that frame\'s octave', () => {
		// The recorder's Basis of Everything: an Ab3 after an F3 whose frames
		// read Ab4, a second-harmonic lock, two of them at full clarity. A note
		// that short gets no octave vote, and the register is the better guide.
		const readings = [
			...held(53, 0, 0.3),
			confident(68.1, 0.35),
			...held(60, 0.5, 0.8)
		];
		const ghosts = findGhostNotes(readings, weak([68.0, 56.05, 68.05], 0.35 + HOP));
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi).toBe(56);
	});

	it('judges two weak frames together with two isolated confident frames', () => {
		const readings = [
			...held(62, 0, 0.3),
			confident(60.3, 0.35), confident(60.3, 0.35 + HOP),
			...held(62, 0.5, 0.8)
		];
		expect(findGhostNotes(readings, weak([60.3, 60.3], 0.35 + 2 * HOP)))
			.toMatchObject([{ midi: 60, onsetTime: 0.35, ghost: true }]);
	});

	it('counts a pair of them, and no more: three confident frames in a row are a note', () => {
		/** Place a burst of confident frames between two sustained notes. */
		const around = (count: number): PitchReading[] => [
			...held(62, 0, 0.3),
			...Array.from({ length: count }, (_, k) => confident(60.5, 0.35 + k * HOP)),
			...held(62, 0.55, 0.8)
		];
		/** Start the weak plateau immediately after the confident burst. */
		const after = (count: number) => weak([60.55, 60.6, 60.5], 0.35 + count * HOP);
		expect(findGhostNotes(around(2), after(2))).toHaveLength(1);
		// Three are a note the detector heard; the frames after it are its tail.
		expect(findGhostNotes(around(3), after(3))).toEqual([]);
	});

	it('does not make a ghost of a note\'s own scattered confident frames', () => {
		// A held note that drops out and returns a frame or two at a time.
		const readings = [
			...held(62, 0, 0.3),
			confident(62.05, 0.35),
			confident(61.95, 0.35 + HOP),
			...held(62, 0.5, 0.8)
		];
		expect(findGhostNotes(readings, weak([62.1, 61.9, 62.0], 0.4))).toEqual([]);
	});

	/**
	 * Same ghost, same two phases: the first confident frame after the hole
	 * was the D's attack on its way up (61.38, which rounds to C#), and the
	 * plateau was measured against that one frame.
	 */
	it('measures the note after the hole where it settles, not on its first gliding frame', () => {
		const readings = [
			...held(62, 0, 0.3),
			confident(61.38, 0.45),
			confident(61.85, 0.45 + HOP),
			...held(62, 0.45 + 2 * HOP, 0.8)
		];
		const ghosts = findGhostNotes(readings, weak([60.66, 60.68, 60.62, 60.7], 0.33));
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi).toBe(61);
		// And a plateau that IS on the settled note is still that note heard early.
		expect(findGhostNotes(readings, weak([61.7, 61.75, 61.8, 61.72], 0.33))).toEqual([]);
	});

	it('measures the note before the hole where it had settled, not on its last sagging frame', () => {
		const readings = [
			...held(62, 0, 0.3 - 2 * HOP),
			confident(61.8, 0.3 - 2 * HOP),
			confident(61.4, 0.3 - HOP),
			...held(64, 0.45, 0.8)
		];
		expect(findGhostNotes(readings, weak([60.66, 60.68, 60.62, 60.7], 0.33))).toHaveLength(1);
	});

	/**
	 * 2026-10-17 Third Walks Back to Root. In the hole between its D3 and
	 * F#3 the weak frames read the D3's third harmonic (441 Hz, 69.17 against
	 * a D3 at 50.11) for two frames or three. Folded by octaves that is an A,
	 * a fourth under the D, and at one frame phase of five it stood as a 67 ms
	 * ghost. The lock test cannot flag those frames: the F#3 coming in fills
	 * the bins it reads as empty.
	 */
	it('does not take the note before, read on its third harmonic, for a ghost', () => {
		const readings = [
			...Array.from({ length: 18 }, (_, k) => confident(50.11, k * HOP)),
			...held(54, 0.4, 0.8)
		];
		expect(findGhostNotes(readings, weak([69.17, 69.17, 68.9], 0.32))).toEqual([]);
		// The pitch as picked is what is read: an A a fourth UNDER the D is no
		// harmonic of it and is a ghost, though it folds to the same pitch class.
		const below = findGhostNotes(readings, weak([45.17, 45.17, 44.9], 0.32));
		expect(below).toHaveLength(1);
		expect(below[0].midi).toBe(45);
	});

	it('nor the note after', () => {
		const readings = [
			...held(57, 0, 0.3),
			...Array.from({ length: 18 }, (_, k) => confident(50.11, 0.4 + k * HOP))
		];
		expect(findGhostNotes(readings, weak([69.1, 69.17, 69.2], 0.32))).toEqual([]);
	});

	/**
	 * 2026-10-30 Pent Turn / Syncopated, the opening C. Its startup burst is
	 * four warmup frames at four frame phases (C3 C3 C3 C4, or C3 C3 C4 C4) and
	 * five at the fifth (C3 C3 C3 C4 C3). Five was "a complete warmup, the
	 * ordinary path's", but that path keeps a warmup window only when all of it
	 * reads one MIDI, so the C belonged to neither rule.
	 */
	describe('at the opening', () => {
		/** Follow the opening warmup frames with a steady note. */
		const opening = (burst: number[]): PitchReading[] => [
			...burst.map((midi, k) => confident(midi, 4 * HOP + k * HOP, 0.06, { warmup: true })),
			...held(58, 0.3, 0.6, 0.08)
		];
		const plateau = weak([47.67, 47.7, 47.72, 47.73], 0, 0.06);

		it('recovers the note from a four-frame burst', () => {
			const ghosts = findGhostNotes(opening([48, 48, 48, 60]), plateau);
			expect(ghosts).toHaveLength(1);
			expect(ghosts[0].midi).toBe(60);
			expect(ghosts[0].onsetTime).toBeCloseTo(0, 5);
		});

		it('and from five frames that are not one MIDI, which no other rule keeps', () => {
			const ghosts = findGhostNotes(opening([48, 48, 48, 60, 48]), plateau);
			expect(ghosts).toHaveLength(1);
			expect(ghosts[0].midi).toBe(60);
		});

		it('leaves a warmup window completed on one MIDI to the ordinary path', () => {
			expect(findGhostNotes(opening([48, 48, 48, 48, 48]), plateau)).toEqual([]);
		});

		it('and a burst longer than a warmup window', () => {
			expect(findGhostNotes(opening([48, 48, 48, 60, 48, 60]), plateau)).toEqual([]);
		});
	});
});

/**
 * 2026-12-19 Sharp 9 Flat 9 Dom (lick practice, tenor, 148 BPM): D C D C D C
 * B A G# with the off-beat Cs ghosted. The first two Cs are about 100 ms from
 * leaving the D to being back on it, as long as the analyser window, so every
 * frame of them also holds a D. They read as a V: a few weak frames going
 * down, two to four frames at 60.7–61.4, the climb back. A V has no plateau
 * and holds no pitch for three frames, so neither the ghost pass nor the
 * pitch-change rule took it, the Ds joined across it, and the take saved 5
 * of 9 (2 of 9 at another frame phase).
 *
 * A plateau is what tells a ghost from the glide between two notes. Between
 * two stretches of ONE note there is no glide to mistake it for.
 */
describe('findGhostNotes: a neighbour tone between two stretches of one note', () => {
	/** Frame `k` of the stream, a sixtieth of a second each. */
	const at = (k: number): number => k * HOP;
	/** A D from frame `from` to frame `to` (exclusive), as loud as the take's. */
	const d = (from: number, to: number): PitchReading[] => Array.from({ length: to - from }, (_, k) => confident(62.1, at(from + k), 0.17));
	/** The D coming back: its first frames still on the way up, on its own MIDI. */
	const dReturning = (from: number): PitchReading[] => [
		confident(61.56, at(from), 0.08), confident(61.86, at(from + 1), 0.08), confident(61.95, at(from + 2), 0.1),
		...d(from + 3, from + 20)
	];
	/** Segment the confident readings as one take from one attack onset, with `frames` as its weak readings. */
	const segment = (readings: PitchReading[], frames: PitchReading[]): DetectedNote[] =>
		segmentNotes(readings, [0], at(46), undefined, undefined, undefined, [0], undefined, undefined, frames);

	// The first C at frame phase zero: one weak frame on the doubled period,
	// then two confident ones, with a frame dropped either side of the weak one.
	const phaseZero = {
		readings: [...d(0, 18), confident(60.97, at(23), 0.067), confident(61.21, at(24), 0.067), ...dReturning(25)],
		frames: [...weak([61.98, 61.81], at(18), 0.12), ...weak([48.45], at(21), 0.084, 0.73)]
	};

	it('is a note from three frames in a row off the note on one side, though no two of them agree', () => {
		const ghosts = findGhostNotes(phaseZero.readings, phaseZero.frames);
		expect(ghosts).toHaveLength(1);
		// 60.45 (the weak frame, folded into the register) · 60.97 · 61.21.
		expect(ghosts[0].midi).toBe(61);
		expect(ghosts[0].cents).toBe(-3);
		expect(ghosts[0].ghost).toBe(true);
		// From its first frame to the D's first frame back.
		expect(ghosts[0].onsetTime).toBeCloseTo(at(21), 5);
		expect(ghosts[0].onsetTime + ghosts[0].duration).toBeCloseTo(at(25), 5);
	});

	it('splits the D around it', () => {
		const notes = segment(phaseZero.readings, phaseZero.frames);
		expect(notes.map((n) => n.midi)).toEqual([62, 61, 62]);
		expect(notes[1].ghost).toBe(true);
	});

	it('is nothing when the frames sit on the third harmonic of the note as it was played, sharp or flat', () => {
		// A D held 40 cents sharp, and three weak frames a twelfth over it: 62.4 + 19.02.
		/** The sharp D from frame `from` to frame `to` (exclusive). */
		const sharp = (from: number, to: number): PitchReading[] =>
			Array.from({ length: to - from }, (_, k) => confident(62.4, at(from + k), 0.17));
		const readings = [...sharp(0, 18), ...sharp(24, 44)];
		const harmonic = weak([81.42, 81.41, 81.43], at(19), 0.12);
		expect(findGhostNotes(readings, harmonic)).toEqual([]);
		expect(segment(readings, harmonic).map((n) => n.midi)).toEqual([62]);
		// The same frames a fourth under the D by octave folding, not on its harmonic, are a note.
		const fourth = weak([57.4, 57.42, 57.38], at(19), 0.12);
		expect(findGhostNotes(readings, fourth).map((n) => n.midi)).toEqual([57]);
	});

	it('is nothing from two frames: every other such place in the corpus is two', () => {
		expect(findGhostNotes(phaseZero.readings, phaseZero.frames.slice(0, 2))).toEqual([]);
		expect(segment(phaseZero.readings, phaseZero.frames.slice(0, 2)).map((n) => n.midi)).toEqual([62]);
	});

	it('reads three confident frames that slide too far to be a pitch held', () => {
		// The second C at phase 147: 60.82 · 60.92 · 61.28, 0.46 st in three
		// frames, "a pitch passing through" to the pitch-change rule.
		const readings = [
			...d(0, 18),
			confident(60.82, at(22), 0.08), confident(60.92, at(23), 0.08), confident(61.28, at(24), 0.08),
			...dReturning(25)
		];
		const frames = [...weak([61.97, 61.71], at(18), 0.12), ...weak([48.49, 60.87], at(20), 0.09)];
		expect(segment(readings, []).map((n) => n.midi)).toEqual([62]);
		const ghosts = findGhostNotes(readings, frames);
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi).toBe(61);
		expect(ghosts[0].onsetTime).toBeCloseTo(at(20), 5);
		expect(segment(readings, frames).map((n) => n.midi)).toEqual([62, 61, 62]);
	});

	it('leaves three confident frames that hold a pitch to the pitch-change rule', () => {
		// The first C at phase 294: 60.98 · 61.05 · 61.34. A note already.
		const readings = [
			...d(0, 18),
			confident(60.98, at(22), 0.07), confident(61.05, at(23), 0.07), confident(61.34, at(24), 0.07),
			...dReturning(25)
		];
		const frames = weak([61.93, 61.45, 61.0], at(19), 0.1);
		expect(findGhostNotes(readings, frames)).toEqual([]);
		const notes = segment(readings, frames);
		expect(notes.map((n) => n.midi)).toEqual([62, 61, 62]);
		expect(notes[1].ghost).toBeUndefined();
	});

	it('asks the frames to stay off the note: one that rounds to it ends the run', () => {
		const frames = [...weak([60.9], at(19), 0.09), ...weak([61.7], at(20), 0.09), ...weak([60.9, 61.0], at(21), 0.09)];
		expect(findGhostNotes([...d(0, 18), ...d(25, 45)], frames)).toEqual([]);
	});

	it('asks them to be on one side of it', () => {
		const frames = weak([60.9, 63.2, 60.9, 63.1], at(19), 0.09);
		expect(findGhostNotes([...d(0, 18), ...d(25, 45)], frames)).toEqual([]);
	});

	it('asks them to be three quarters of a semitone off it by their median: a sag and back is the note', () => {
		const frames = weak([61.45, 61.4, 61.4, 61.45], at(19), 0.09);
		expect(findGhostNotes([...d(0, 18), ...d(25, 45)], frames)).toEqual([]);
	});

	it('asks the same note either side: between two notes the frames are the way from one to the other', () => {
		const b = Array.from({ length: 20 }, (_, k) => confident(59.1, at(25 + k), 0.1));
		expect(findGhostNotes([...d(0, 18), ...b], phaseZero.frames.concat(weak([60.97, 61.21], at(22), 0.07)))).toEqual([]);
	});

	it('is not the note read on its third harmonic', () => {
		// 62.1 + 19.02: folded by octaves it is a fifth over the D.
		expect(findGhostNotes([...d(0, 18), ...d(25, 45)], weak([81.1, 81.12, 81.15], at(20), 0.09))).toEqual([]);
	});

	it('is not a ring 20 dB under the notes', () => {
		expect(findGhostNotes([...d(0, 18), ...d(25, 45)], weak([60.9, 61.0, 61.1], at(20), 0.01))).toEqual([]);
	});

	it('steps aside where the plateau rule already found the ghost', () => {
		// A plateau inside a longer dip: one ghost, the plateau's.
		const frames = weak([61.3, 60.3, 60.35, 60.25, 61.2], at(19), 0.09);
		const ghosts = findGhostNotes([...d(0, 18), ...d(25, 45)], frames);
		expect(ghosts).toHaveLength(1);
		expect(ghosts[0].midi).toBe(60);
		expect(ghosts[0].onsetTime).toBeCloseTo(at(20), 5);
	});
});

describe('segmentNotes with weak readings', () => {
	const readings = [...held(62, 0, 0.3), ...held(62, 0.45, 0.8)];
	const ghostFrames = weak([60.3, 60.35, 60.25, 60.3], 0.33);

	it('splits the D around the ghosted C', () => {
		const notes = segmentNotes(readings, [0], 0.8, undefined, undefined, undefined, [0], undefined, undefined, ghostFrames);
		expect(notes.map((n) => n.midi)).toEqual([62, 60, 62]);
		expect(notes[1].ghost).toBe(true);
		expect(notes[0].ghost).toBeUndefined();
		expect(notes[0].onsetTime + notes[0].duration).toBeCloseTo(notes[1].onsetTime, 5);
		expect(notes[1].onsetTime + notes[1].duration).toBeCloseTo(notes[2].onsetTime, 5);
		expect(notes[2].onsetTime + notes[2].duration).toBeCloseTo(0.8, 5);
	});

	it('is unchanged when the caller passes no weak readings', () => {
		const notes = segmentNotes(readings, [0], 0.8, undefined, undefined, undefined, [0]);
		expect(notes.map((n) => n.midi)).toEqual([62]);
	});

	it('carves the ghost out of the notes on both sides of a boundary inside the hole', () => {
		// An articulation onset inside the hole already split the D: the ghost
		// takes the end of the first D and the start of the second.
		const notes = segmentNotes(readings, [0, 0.4], 0.8, undefined, undefined, undefined, [0], undefined, [0.4], ghostFrames);
		expect(notes.map((n) => n.midi)).toEqual([62, 60, 62]);
		expect(notes[1].onsetTime).toBeCloseTo(0.33, 5);
		expect(notes[2].onsetTime).toBeCloseTo(0.45, 2);
	});
});
