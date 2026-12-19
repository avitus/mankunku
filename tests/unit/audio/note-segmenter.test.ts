import { describe, it, expect } from 'vitest';
import { findReArticulations, findSameMidiRuns, mergeWholeNoteOctaveUpLocks, samePitchStretches, segmentNotes } from '$lib/audio/note-segmenter';
import type { StretchNotch } from '$lib/audio/level-notch';
import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from '$lib/audio/pitch-frame';

function note(midi: number, onsetTime: number, duration: number): DetectedNote {
	return { midi, cents: 0, onsetTime, duration, clarity: 0.95 };
}

function reading(
	midi: number,
	time: number,
	opts: { octaveUp?: boolean; warmup?: boolean } = {}
): PitchReading {
	const r: PitchReading = { midiFloat: midi, midi, cents: 0, clarity: 0.95, time, frequency: 440, rms: 0.1 };
	if (opts.octaveUp) r.octaveUp = true;
	if (opts.warmup) r.warmup = true;
	return r;
}

/** N evenly-spaced readings inside [0,1). */
function frames(specs: Array<{ midi: number; octaveUp?: boolean; warmup?: boolean }>): PitchReading[] {
	return specs.map((s, i) => reading(s.midi, 0.1 + i * 0.05, s));
}

describe('segmentNotes: semitone-boundary flutter', () => {
	function contour(pitches: number[]): PitchReading[] {
		return pitches.flatMap((pitch, run) => Array.from({ length: 18 }, (_, i) => ({
			...reading(Math.round(pitch), run * 0.3 + i / 60),
			midiFloat: pitch,
			cents: Math.round((pitch - Math.round(pitch)) * 100),
			frequency: 440 * 2 ** ((pitch - 69) / 12)
		})));
	}
	const detect = (readings: PitchReading[], onsets: number[] = [0], worklet: number[] = [], articulation: number[] = []) =>
		segmentNotes(readings, onsets, readings[readings.length - 1].time + 1 / 60,
			undefined, undefined, undefined, worklet, [], articulation);

	it('keeps a held note whole across small rounding-boundary fluctuations', () => {
		const notes = detect(contour([70.48, 70.54, 70.47, 70.56, 70.55, 74]));
		expect(notes.map(n => n.midi)).toEqual([71, 74]);
		expect(notes[0].onsetTime).toBe(0);
		expect(notes[0].duration).toBeCloseTo(1.5);
		expect(notes[0].cents).toBe(-46);
	});

	it('preserves supplied onset boundaries when provenance is omitted', () => {
		const readings = contour([70.4, 70.6]);
		expect(segmentNotes(readings, [0, .3], .6).map(n => n.midi)).toEqual([70, 71]);
		expect(segmentNotes(readings, [0], .6)).toHaveLength(1);
	});

	it('does not round a mostly lower-side note up toward an expected pitch', () => {
		const notes = detect(contour([70.48, 70.54, 70.47, 70.46]));
		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(70);
		expect(notes[0].cents).toBeGreaterThanOrEqual(47);
		expect(notes[0].cents).toBeLessThanOrEqual(48);
	});

	it('uses the physical pitch when a warmup seed shifts midiFloat across a boundary', () => {
		const readings = contour([70.48, 70.54, 70.47, 70.56, 70.55]);
		for (const r of readings.slice(0, 18)) r.warmup = true;
		for (const r of readings.slice(13, 18)) {
			r.midiFloat = 69.50;
			r.cents = -50;
			r.frequency = 440 * 2 ** ((70.50 - 69) / 12);
		}
		const notes = detect(readings);
		expect(notes.map(n => n.midi)).toEqual([71]);
		expect(notes[0].onsetTime).toBe(0);
	});

	it('preserves real legato semitone steps without attacks', () => {
		expect(detect(contour([70, 71, 70, 71])).map(n => n.midi)).toEqual([70, 71, 70, 71]);
	});

	for (const source of ['worklet', 'articulation'] as const) {
		it(`preserves a repeat with a ${source} attack near the rounding boundary`, () => {
			const notes = detect(contour([70.48, 70.54]), [0, 0.3],
				source === 'worklet' ? [0, 0.3] : [], source === 'articulation' ? [0.3] : []);
			expect(notes.map(n => n.midi)).toEqual([70, 71]);
		});
	}

	it('preserves separate notes on either side of a silence gap', () => {
		const readings = contour([70.48, 70.54]).map(r => r.time >= 0.3 ? { ...r, time: r.time + 0.2 } : r);
		expect(detect(readings, [0, 0.5]).map(n => n.midi)).toEqual([70, 71]);
	});

	it('does not merge sustained movement away from the shared boundary', () => {
		expect(detect(contour([70.48, 70.8])).map(n => n.midi)).toEqual([70, 71]);
	});
});

/**
 * 2026-12-16 Honeysuckle Rose: a soft Db4 slurred from an Eb4 read 61.40–61.56
 * for its five frames, so by rounding it went 62 · 61 · 61 · 62 · 62 and no
 * MIDI held the three frames `splitByPitchChange` asks of a pitch change. The
 * Eb's segment kept the frames and the Db was never a note.
 */
describe('segmentNotes: a slurred note that sits on a rounding boundary', () => {
	/** One confident frame per pitch, sixty a second, from `start` seconds. */
	function line(pitches: number[], start = 0): PitchReading[] {
		return pitches.map((pitch, i) => ({
			...reading(Math.round(pitch), start + i / 60),
			midiFloat: pitch,
			cents: Math.round((pitch - Math.round(pitch)) * 100),
			frequency: 440 * 2 ** ((pitch - 69) / 12)
		}));
	}
	/** One worklet onset at the first note, as the take had, and no other attack. */
	const detect = (readings: PitchReading[]) =>
		segmentNotes(readings, [0], readings[readings.length - 1].time + 1 / 60,
			undefined, undefined, undefined, [0], [], []);
	const eb = Array.from({ length: 12 }, () => 62.9);
	const f = Array.from({ length: 8 }, () => 53.1);

	it('is a note of its own when its frames flicker between two MIDI numbers', () => {
		const flicker = [61.56, 61.44, 61.40, 61.55, 61.52];
		expect(flicker.map(Math.round)).toEqual([62, 61, 61, 62, 62]);
		const notes = detect(line([...eb, ...flicker, ...f]));
		expect(notes.map((n) => n.midi)).toEqual([63, 61, 53]);
		expect(notes[1].onsetTime).toBeCloseTo(12 / 60);
		expect(notes[1].duration).toBeCloseTo(5 / 60);
		// The measured pitch is kept: 52 cents over the Db, not snapped to it.
		expect(notes[1].cents).toBe(52);
	});

	it('takes the semitone on the far side of the note it left: the lower one from above, the upper one from below', () => {
		const flicker = [61.44, 61.56, 61.60, 61.45, 61.48];
		expect(detect(line([...eb, ...flicker, ...f])).map((n) => n.midi)).toEqual([63, 61, 53]);
		const c = Array.from({ length: 12 }, () => 60.1);
		expect(detect(line([...c, ...flicker, ...f])).map((n) => n.midi)).toEqual([60, 62, 53]);
	});

	it('leaves a held note that sags onto its own rounding boundary whole', () => {
		const sag = [62.55, 62.45, 62.52, 62.44, 62.56, 62.47];
		expect(sag.map(Math.round)).toEqual([63, 62, 63, 62, 63, 62]);
		expect(detect(line([...eb, ...sag])).map((n) => n.midi)).toEqual([63]);
	});

	it('leaves a held note that bends to a boundary and comes back whole', () => {
		// No attack, and the line returns to the note it left: a bend, where the
		// slurred Db went on to another note.
		const bend = [61.56, 61.44, 61.40, 61.55, 61.44, 61.52];
		expect(detect(line([...eb, ...bend, ...eb])).map((n) => n.midi)).toEqual([63]);
		// The frames on the way back up hold no pitch of their own.
		expect(detect(line([...eb, ...bend.slice(0, 5), 62.2, 62.7, ...eb])).map((n) => n.midi)).toEqual([63]);
		const c = Array.from({ length: 12 }, () => 60.1);
		expect(detect(line([...c, ...bend, ...c])).map((n) => n.midi)).toEqual([60]);
	});

	it('asks three frames of the run, as a pitch change on one MIDI does', () => {
		expect(detect(line([...eb, 61.56, 61.44, ...f])).map((n) => n.midi)).toEqual([63, 53]);
	});

	it('does not join frames that swing wider than the boundary band', () => {
		const wide = [61.8, 61.2, 61.75, 61.25];
		expect(wide.map(Math.round)).toEqual([62, 61, 62, 61]);
		expect(detect(line([...eb, ...wide, ...f])).map((n) => n.midi)).toEqual([63, 53]);
	});

	it('does not join frames across a hole in the readings', () => {
		const readings = [
			...line(eb),
			...line([61.56, 61.44], 12 / 60),
			...line([61.40, 61.55], 14 / 60 + 0.1),
			...line(f, 16 / 60 + 0.2)
		];
		expect(detect(readings).map((n) => n.midi)).not.toContain(61);
	});

	it('leaves the head of a longer run on one MIDI to the pitch-change rule', () => {
		// 2026-11-17 Third–Fifth Rise at another frame phase: the slur up to the D
		// read 73.42 · 73.60 · 73.64 and went on above the band. The D holds from
		// its second frame, and starts there.
		const bb = Array.from({ length: 12 }, () => 70.1);
		const notes = detect(line([...bb, 73.42, 73.6, 73.64, 73.7, 73.8, ...Array.from({ length: 8 }, () => 74)]));
		expect(notes.map((n) => n.midi)).toEqual([70, 74]);
		expect(notes[1].onsetTime).toBeCloseTo(13 / 60);
	});

	it('does not take an octave glitch of a note near its own boundary for a new note', () => {
		// 2026-10-06 Blue Monk (recorder corpus): a held C4 a quarter-tone sharp
		// read an octave low for five frames, 48.42–48.50.
		const c = Array.from({ length: 12 }, () => 60.45);
		const glitch = [48.5, 48.5, 48.49, 48.5, 48.42];
		expect(glitch.map(Math.round)).toEqual([49, 49, 48, 49, 48]);
		expect(detect(line([...c, ...glitch, ...c])).map((n) => n.midi)).toEqual([60]);
		// The same frames a twelfth up, where a third-harmonic lock would sit.
		const twelfth = glitch.map((p) => p + 12 + 19);
		expect(detect(line([...c, ...twelfth, ...c])).map((n) => n.midi)).toEqual([60]);
	});

	it('folds a harmonic lock that sits on a boundary: settling moves the MIDI number, not the evidence', () => {
		// The flag is read off the frame's spectrum at its measured frequency,
		// which settling keeps. Dropped from the frames that change MIDI, the vote
		// would lose them and the note would be saved an octave high.
		const locked = line([...eb, 61.56, 61.44, 61.40, 61.55, 61.52, ...f]).map((r, i) =>
			i >= eb.length && i < eb.length + 5 ? { ...r, octaveUp: true } : r);
		expect(detect(locked).map((n) => n.midi)).toEqual([63, 49, 53]);
	});

	it('settles a short run though three of its frames in a row round alike', () => {
		// 62 · 62 · 62 · 61 · 61, all within 0.15 st of the line. Until 2026-12-19
		// three in a row on one MIDI left the run to the pitch-change rule and
		// this read 63 · 62 · 53. Inside a run that never leaves the band the
		// three are rounding, not a pitch held.
		const notes = detect(line([...eb, 61.56, 61.55, 61.52, 61.44, 61.40, ...f]));
		expect(notes.map((n) => n.midi)).toEqual([63, 61, 53]);
	});

	/**
	 * 2026-12-19 Sharp 9 Flat 9 Dom, the C between a D and a B: about 120 ms,
	 * C + 38 cents in the samples, 60.39–60.58 on every frame at every frame
	 * phase. Saved as a C# (61 − 45 cents) from its fifth frame, its first four
	 * left in the D, and the take lost the C.
	 */
	describe('a short note on the line, three of its frames rounding alike', () => {
		const d = Array.from({ length: 12 }, () => 62.15);
		const b = Array.from({ length: 8 }, () => 59.1);

		it('is one note from its first frame on the line (the saved take: a C# from the fifth)', () => {
			const c = [60.92, 60.57, 60.48, 60.42, 60.51, 60.55, 60.58, 60.2];
			expect(c.map(Math.round)).toEqual([61, 61, 60, 60, 61, 61, 61, 60]);
			const notes = detect(line([...d, ...c, ...b]));
			expect(notes.map((n) => n.midi)).toEqual([62, 60, 59]);
			expect(notes[1].onsetTime).toBeCloseTo(13 / 60);
			// The measured pitch is kept: about half a semitone over the C.
			expect(notes[1].cents).toBeGreaterThanOrEqual(40);
		});

		it('is one note, not a C and then a C# (another frame phase of the same take)', () => {
			const c = [60.8, 60.49, 60.44, 60.41, 60.55, 60.56, 60.58, 59.91];
			expect(c.map(Math.round)).toEqual([61, 60, 60, 60, 61, 61, 61, 60]);
			expect(detect(line([...d, ...c, ...b])).map((n) => n.midi)).toEqual([62, 60, 59]);
		});

		it('takes the far side from below as well', () => {
			const a = Array.from({ length: 12 }, () => 57.1);
			const c = [60.42, 60.44, 60.45, 60.51, 60.44, 60.42];
			expect(c.map(Math.round)).toEqual([60, 60, 60, 61, 60, 60]);
			expect(detect(line([...a, ...c, ...f])).map((n) => n.midi)).toEqual([57, 61, 53]);
		});

		it('leaves a note that stays on the line 0.15 s or more to its frames\' vote', () => {
			// The far side is the answer while every frame still holds the note
			// before; a note that outlasts the window by this much does not.
			const a = Array.from({ length: 12 }, () => 57.1);
			const c = [60.42, 60.44, 60.45, 60.51, 60.44, 60.42, 60.45, 60.44, 60.43, 60.45, 60.44, 60.42];
			expect(detect(line([...a, ...c, ...f])).map((n) => n.midi)).toEqual([57, 60, 53]);
		});
	});
});

/**
 * Octave-off fragments at a note's attack, as the frame-phase sweep found
 * them (2026-12-16): each was handled at the phase the fixtures replay at and
 * slipped past a rule's edge at another.
 */
describe('segmentNotes: an octave-off fragment at a note\'s attack', () => {
	/** Frequency in hertz of a MIDI number. */
	const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
	/** Frames sixty a second from `start`: [reported MIDI, raw MIDI, warmup?]. */
	function frames(list: Array<[number, number, boolean?]>, start = 0): PitchReading[] {
		return list.map(([midi, raw, warmup], i) => ({
			...reading(midi, start + i / 60, { warmup }),
			frequency: hz(raw)
		}));
	}
	/** `n` frames reported and picked on one MIDI number. */
	const run = (midi: number, n: number): Array<[number, number]> => Array.from({ length: n }, () => [midi, midi]);

	it('folds a fragment two octaves under the note it starts (recorder corpus, Chromatic Below Chord Tones)', () => {
		// One frame of F#2 and the two the octave stabilizer holds after it,
		// ahead of an F#4: three frames, so a sub-segment of its own.
		const readings = frames([...run(61, 10), [42, 42], [42, 66], [42, 66], ...run(66, 12)]);
		const notes = segmentNotes(readings, [0], readings.length / 60, undefined, undefined, undefined, [0], [], []);
		expect(notes.map((n) => n.midi)).toEqual([61, 66]);
		// The note starts where its attack did.
		expect(notes[1].onsetTime).toBeCloseTo(10 / 60);
	});

	it('keeps a short note two octaves from its neighbour that its own frames read', () => {
		// Six frames, 0.1 s, all picked where they are reported: played, not a
		// mis-pick. Slurred up, with an attack at the leap, and slurred down.
		const up = frames([...run(48, 6), ...run(72, 18)]);
		expect(segmentNotes(up, [0], 24 / 60, undefined, undefined, undefined, [0], [], []).map((n) => n.midi)).toEqual([48, 72]);
		expect(segmentNotes(up, [0, 0.1], 24 / 60).map((n) => n.midi)).toEqual([48, 72]);
		const down = frames([...run(72, 18), ...run(48, 6)]);
		expect(segmentNotes(down, [0], 24 / 60, undefined, undefined, undefined, [0], [], []).map((n) => n.midi)).toEqual([72, 48]);
	});

	it('still keeps a note two octaves down that lasts', () => {
		const readings = frames([...run(61, 10), ...run(42, 12), ...run(66, 12)]);
		const notes = segmentNotes(readings, [0], readings.length / 60, undefined, undefined, undefined, [0], [], []);
		expect(notes.map((n) => n.midi)).toEqual([61, 42, 66]);
	});

	it('measures a fragment from its first frame, not from an onset placed ahead of it (2026-07-25 Root Frame)', () => {
		// A reading-derived onset sits 50 ms before the first frame after a
		// hole. Six frames of C3 (0.1 s) ahead of a C4 then span 0.15 s from the
		// onset, the durable-note line itself, and stood as a note.
		const readings = [
			...frames(run(58, 10)),
			...frames([...run(48, 4), [48, 60], [48, 60]], 0.30),
			...frames(run(60, 20), 0.40)
		];
		const notes = segmentNotes(readings, [0, 0.25, 0.40], 0.40 + 20 / 60);
		expect(0.40 - 0.25).toBeGreaterThanOrEqual(0.15);
		expect(notes.map((n) => n.midi)).toEqual([58, 60]);
	});

	it('keeps an octave-low note whose own frames last 0.15 s', () => {
		const readings = [
			...frames(run(58, 10)),
			...frames(run(48, 9), 0.25),
			...frames(run(60, 20), 0.40)
		];
		expect(segmentNotes(readings, [0, 0.25, 0.40], 0.40 + 20 / 60).map((n) => n.midi)).toEqual([58, 48, 60]);
	});

	it('does not fold the note a crack settles on into the crack (2026-10-10 Climb Through the Blue)', () => {
		// Five warmup frames an octave low, then five of the note: two the
		// stabilizer still reports low, three it reports. A tie in raw frames.
		// On 2026-12-16 the crack rule declined the tie and the note was kept
		// from folding into its own crack, so the two stood side by side; since
		// 2026-12-17 the crack rule reads the order and the crack folds into
		// the note.
		const readings = frames([
			...Array.from({ length: 5 }, (): [number, number, boolean] => [50, 50, true]),
			[50, 62], [50, 62], [62, 62], [62, 62], [62, 62]
		]);
		const notes = segmentNotes(readings, [0], 10 / 60, undefined, undefined, undefined, [0], [], []);
		expect(notes.map((n) => n.midi)).toEqual([62]);
		expect(notes[0].onsetTime).toBe(0);
	});

	it('still folds a short octave glitch into the confirmed note before it', () => {
		const readings = frames([...run(50, 12), ...run(62, 3)]);
		const notes = segmentNotes(readings, [0], 15 / 60, undefined, undefined, undefined, [0], [], []);
		expect(notes.map((n) => n.midi)).toEqual([50]);
	});
});

/**
 * A pitch passing through a semitone is not a pitch held there (2026-12-16).
 * A slur crosses the semitone between its two notes in about three frames,
 * and three frames on one MIDI was the whole test of a pitch change: at some
 * frame phases the crossing took three and stood as a 50 ms note, at others
 * two and did not. Thirteen such notes in both corpora at five phases, each
 * moving 0.57–0.93 st over its three frames; no note that lasts moves more
 * than 0.50 over its first three, and no short played note more than 0.26.
 */
describe('segmentNotes: a pitch passing through is not a pitch held', () => {
	/** One confident frame per pitch, sixty a second. */
	function line(pitches: number[]): PitchReading[] {
		return pitches.map((pitch, i) => ({
			...reading(Math.round(pitch), i / 60),
			midiFloat: pitch,
			cents: Math.round((pitch - Math.round(pitch)) * 100),
			frequency: 440 * 2 ** ((pitch - 69) / 12)
		}));
	}
	/** Segment the readings as one take with a single attack at zero. */
	const detect = (readings: PitchReading[]) =>
		segmentNotes(readings, [0], readings.length / 60, undefined, undefined, undefined, [0], [], []);
	/** `n` frames held on one pitch. */
	const hold = (pitch: number, n = 12) => Array.from({ length: n }, () => pitch);

	it('does not make a note of the semitone a slur crosses in three frames (2026-10-03 Honeysuckle Rose, G to F)', () => {
		const crossing = [66.41, 66.13, 65.73];
		expect(crossing.map(Math.round)).toEqual([66, 66, 66]);
		const notes = detect(line([...hold(67.1), ...crossing, 65.42, 65.08, ...hold(64.93)]));
		expect(notes.map((n) => n.midi)).toEqual([67, 65]);
	});

	it('reads the same slur alike when the crossing takes two frames', () => {
		const notes = detect(line([...hold(67.1), 66.3, 65.9, 65.45, 65.1, ...hold(64.93)]));
		expect(notes.map((n) => n.midi)).toEqual([67, 65]);
	});

	it('keeps a played note of three frames that stays where it is (recorder corpus, Basis of Everything)', () => {
		const notes = detect(line([...hold(53.1), 67.72, 67.98, 67.96, ...hold(60.2)]));
		expect(notes.map((n) => n.midi)).toEqual([53, 68, 60]);
	});

	it('starts a note that scoops in where its run started, once it settles', () => {
		const notes = detect(line([...hold(70.1), 72.6, 72.9, 73.1, ...hold(73.0)]));
		expect(notes.map((n) => n.midi)).toEqual([70, 73]);
		expect(notes[1].onsetTime).toBeCloseTo(12 / 60);
	});

	it('does not take a hole in a slur for a repeat when the old pitch does not come back (2026-08-13 Blue Note Roll-Off)', () => {
		// One window after the hole still reads the note being left, 62.98,
		// then the slur: 62.26 · 61.72. The reading-gap split saw the old pitch
		// on both sides of the hole and cut a three-frame piece that voted 62.
		const readings = [
			...line(hold(63.1, 10)),
			...line([62.98, 62.26, 61.72, ...hold(61.1, 10)]).map((r) => ({ ...r, time: r.time + 10 / 60 + 0.1 }))
		];
		const notes = segmentNotes(readings, [0], readings[readings.length - 1].time + 1 / 60, undefined, undefined, undefined, [0], [], []);
		expect(notes.map((n) => n.midi)).toEqual([63, 61]);
	});

	it('holds nothing through a fall of several semitones until the pitch stops', () => {
		const fall = [66.6, 66.2, 65.8, 65.4, 65.0, 64.6, 64.2, 63.8, 63.4];
		// The fall sits on 65 for three frames on its way down.
		expect(fall.map(Math.round).filter((m) => m === 65)).toHaveLength(3);
		const notes = detect(line([...hold(67.1), ...fall, ...hold(63.0)]));
		expect(notes.map((n) => n.midi)).toEqual([67, 63]);
	});
});

describe('findReArticulations: instrument-band evidence at a baseline onset', () => {
	const onset = 0.6;
	/** Energy evidence survives an octave glitch and the following warmup. */
	function bandStop(): PitchReading[] {
		return Array.from({ length: 60 }, (_, i) => {
			const time = i / 60;
			const inStop = time >= 0.48 && time < onset;
			return {
				...reading(inStop ? 48 : 60, time),
				frequency: inStop ? 130.81 : 261.63,
				warmup: time >= onset && time < 0.7,
				rmsMin: 0.095,
				bandRmsMin: inStop ? 0.03 : 0.09
			};
		});
	}

	it('corroborates a baseline boundary even when the click rule would suppress it', () => {
		expect(findReArticulations(bandStop(), [onset], [onset - 0.1])).toEqual([onset]);
	});

	it('does not create a boundary where there was no baseline onset', () => {
		expect(findReArticulations(bandStop(), [], [onset - 0.1])).toEqual([]);
	});

	it('rejects a click on a held note with no instrument-band stop', () => {
		const readings = bandStop().map((r) => ({ ...r, bandRmsMin: 0.09 }));
		expect(findReArticulations(readings, [onset], [onset - 0.1])).toEqual([]);
	});

	it('rejects a falling note whose band floor never recovers', () => {
		const readings = bandStop().map((r) => ({ ...r, bandRmsMin: r.time >= onset ? 0.04 : r.bandRmsMin }));
		expect(findReArticulations(readings, [onset])).toEqual([]);
	});

	it('does not borrow recovery from a different pitch class', () => {
		const readings = bandStop().map((r) => r.time >= onset ? { ...r, midi: 62, midiFloat: 62 } : r);
		expect(findReArticulations(readings, [onset])).toEqual([]);
	});

	it('requires band measurements throughout the evidence window', () => {
		const readings: PitchReading[] = bandStop();
		delete readings[30].bandRmsMin;
		expect(findReArticulations(readings, [onset])).toEqual([]);
	});
});

describe('mergeWholeNoteOctaveUpLocks', () => {
	it('drops a whole-note 2nd-harmonic lock an octave (majority of frames flagged)', () => {
		const notes = [note(64, 0, 1)]; // detected E4, actually a locked E3
		const readings = frames([
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true }
		]);
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(52);
	});

	it('does NOT drop a note an earlier pass already lowered, even if it still holds flagged higher-octave frames', () => {
		// The C1 regression: mergeOctaveBoundariesWithoutAttack merged an E4 lock
		// segment (5 frames, midi 64, flagged) with a true-fundamental E3 segment
		// (2 frames, midi 52) into ONE note voted E3 (52). The flagged E4 frames are
		// a 5/7 majority — without the r.midi === note.midi guard this note would be
		// dropped a SECOND octave to E2 (40).
		const notes = [note(52, 0, 1)];
		const readings = frames([
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 52 },
			{ midi: 52 }
		]);
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(52);
	});

	it('leaves a genuine note (no flagged frames) untouched', () => {
		const notes = [note(62, 0, 1)];
		const readings = frames([{ midi: 62 }, { midi: 62 }, { midi: 62 }, { midi: 62 }]);
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(62);
	});

	it('does not judge a note with fewer than the minimum confident frames', () => {
		const notes = [note(64, 0, 1)];
		const readings = frames([{ midi: 64, octaveUp: true }, { midi: 64, octaveUp: true }]);
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(64);
	});

	it('keeps a note whose flagged fraction is below the majority threshold', () => {
		const notes = [note(64, 0, 1)];
		const readings = frames([
			{ midi: 64, octaveUp: true },
			{ midi: 64, octaveUp: true },
			{ midi: 64 },
			{ midi: 64 },
			{ midi: 64 }
		]); // 2/5 = 0.4 < 0.6
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(64);
	});

	it('excludes warmup frames — flagged warmup readings do not drive a drop', () => {
		const notes = [note(64, 0, 1)];
		const readings = frames([
			{ midi: 64 },
			{ midi: 64 },
			{ midi: 64 },
			{ midi: 64, octaveUp: true, warmup: true },
			{ midi: 64, octaveUp: true, warmup: true },
			{ midi: 64, octaveUp: true, warmup: true }
		]); // 3 confident (unflagged) + 3 flagged-but-warmup → 0/3 flagged
		expect(mergeWholeNoteOctaveUpLocks(notes, readings)[0].midi).toBe(64);
	});
});

/**
 * Waveform-shape ("reed reset") re-articulation tier — see the SHAPE_* block
 * comment in note-segmenter.ts. These pin the gates directly, so a future
 * change to a threshold fails here with a named reason rather than only as a
 * note-count diff in a WAV fixture.
 */
describe('findReArticulations: waveform-shape tier', () => {
	/** A steady same-MIDI run at 60 fps, optionally broken at one reading. */
	function shapeRun(opts: {
		breakIndex?: number;
		breakValue?: number;
		baseline?: number;
		rmsAfter?: number;
		frames?: number;
		/**
		 * Positive for replay's window-START anchor, negative for the live
		 * path's window-END anchor (offset − fftSize/sampleRate). Both are
		 * exercised: the gates must not depend on which one produced them.
		 */
		shapeBreakAt?: number;
	}): PitchReading[] {
		const baseline = opts.baseline ?? 0.99;
		const shapeBreakAt = opts.shapeBreakAt ?? 0.045;
		const frames = opts.frames ?? 45; // 0.75 s — comfortably past the settle gate
		const out: PitchReading[] = [];
		for (let i = 0; i < frames; i++) {
			const broken = i === opts.breakIndex;
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time: 0.1 + i * (1 / 60),
				frequency: 196,
				rms: opts.breakIndex != null && i > opts.breakIndex ? (opts.rmsAfter ?? 0.12) : 0.1,
				hfRms: 0.008,
				rmsMin: 0.095,
				shapeBreak: broken ? (opts.breakValue ?? 0.955) : baseline,
				shapeBreakAt
			});
		}
		return out;
	}

	it('splits a shallow break on a clean run — the legato-tongue signature', () => {
		const onsets = findReArticulations(shapeRun({ breakIndex: 30 }), []);
		expect(onsets).toHaveLength(1);
		// Anchored at the measured discontinuity, not the reading grid.
		expect(onsets[0]).toBeCloseTo(0.1 + 30 / 60 + 0.045, 3);
	});

	it('does NOT split a steady run', () => {
		expect(findReArticulations(shapeRun({}), [])).toEqual([]);
	});

	it('does NOT split a DEEP break — destroyed periodicity is impulsive contamination', () => {
		// The crux of the tier. A click/thump/handling noise adds an
		// uncorrelated signal and drives similarity toward zero; a legato
		// tongue only reshapes an oscillation that never stops. Blue Monk's
		// held E reads 0.33 here and must stay one note.
		expect(findReArticulations(shapeRun({ breakIndex: 30, breakValue: 0.33 }), [])).toEqual([]);
	});

	it('does NOT split when the run is too noisy for the measure to mean anything', () => {
		// A breathy tone's own similarity floor is lower than the effect being
		// measured (the sustained-C fixture sits at 0.81).
		expect(
			findReArticulations(shapeRun({ breakIndex: 30, baseline: 0.9, breakValue: 0.88 }), [])
		).toEqual([]);
	});

	it('does NOT split while the tone is still settling after the note attack', () => {
		// A breathy attack blooms for 100-200 ms and reads as a shape break.
		expect(findReArticulations(shapeRun({ breakIndex: 6 }), [])).toEqual([]);
	});

	it('does NOT split in the wake of an onset another tier already found', () => {
		const readings = shapeRun({ breakIndex: 30 });
		const breakTime = 0.1 + 30 / 60 + 0.045;
		expect(findReArticulations(readings, [breakTime - 0.1])).toEqual([]);
	});

	it('does NOT split when energy falls across the break — that is a release', () => {
		expect(
			findReArticulations(shapeRun({ breakIndex: 30, rmsAfter: 0.08 }), [])
		).toEqual([]);
	});

	it('does NOT split inside a scheduled metronome click window', () => {
		const readings = shapeRun({ breakIndex: 30 });
		const breakTime = 0.1 + 30 / 60 + 0.045;
		expect(findReArticulations(readings, [], [breakTime - 0.05])).toEqual([]);
	});

	it('ignores readings with no shapeBreak (pre-2026-07-30 diagnostic JSON)', () => {
		const readings = shapeRun({ breakIndex: 30 }).map(({ shapeBreak, shapeBreakAt, ...r }) => {
			void shapeBreak;
			void shapeBreakAt;
			return r as PitchReading;
		});
		expect(findReArticulations(readings, [])).toEqual([]);
	});
});

/**
 * The same tier under the LIVE path's window-END anchor, where `shapeBreakAt`
 * is negative so a break's time precedes the reading that reported it. The
 * run-exit gates must not quietly become inert there — the live score is
 * what gets persisted immediately, and it is the display fallback whenever
 * the authoritative rescore can't produce a score.
 */
describe('findReArticulations: waveform-shape tier under the live window-end anchor', () => {
	const LIVE_ANCHOR = 0.045 - 4096 / 44100; // ≈ −0.048 s

	function liveRun(opts: {
		breakIndex?: number;
		breakValue?: number;
		frames?: number;
	}): PitchReading[] {
		const frames = opts.frames ?? 45;
		const out: PitchReading[] = [];
		for (let i = 0; i < frames; i++) {
			const broken = i === opts.breakIndex;
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time: 0.1 + i * (1 / 60),
				frequency: 196,
				rms: opts.breakIndex != null && i > opts.breakIndex ? 0.12 : 0.1,
				hfRms: 0.008,
				rmsMin: 0.095,
				shapeBreak: broken ? (opts.breakValue ?? 0.955) : 0.99,
				shapeBreakAt: LIVE_ANCHOR
			});
		}
		return out;
	}

	it('still splits a shallow mid-run break', () => {
		const onsets = findReArticulations(liveRun({ breakIndex: 30 }), []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.1 + 30 / 60 + LIVE_ANCHOR, 3);
	});

	it('does NOT split at the run exit', () => {
		// Two independent gates cover this, which is why the tier survived the
		// anchor bug the run-exit filter used to carry: the trailing-frames
		// guard (now counted by reading INDEX, so it holds under either
		// anchor — a `breakTime <= lastReadingTime` test excluded nothing here,
		// since breakTime precedes its reading) AND the energy-sustain gate,
		// which finds no readings after the break and so measures no sustain.
		// The sustain gate is what actually rejects these two cases; the index
		// guard is the structural statement of the same requirement.
		expect(findReArticulations(liveRun({ breakIndex: 44 }), [])).toEqual([]);
		expect(findReArticulations(liveRun({ breakIndex: 43 }), [])).toEqual([]);
	});

	it('still rejects a deep break', () => {
		expect(findReArticulations(liveRun({ breakIndex: 30, breakValue: 0.33 }), [])).toEqual([]);
	});
});

describe('findReArticulations: stop-and-hold short-gap path', () => {
	/**
	 * A same-MIDI run at 60 fps with a 117 ms true-silence hole. The level
	 * after the hole and the instrument-band floor across it are the knobs;
	 * every other signal is held steady so no other tier can fire.
	 */
	function holeRun(opts: { bandAfter: number; rmsAfter: number; holdRms: number }): PitchReading[] {
		const out: PitchReading[] = [];
		const push = (time: number, rms: number, band: number) =>
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time,
				frequency: 196,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin: band,
				shapeBreak: 0.99,
				shapeBreakAt: 0.045
			});
		// 0.5 s of steady note, then the hole (7 frames skipped), then the rest.
		for (let i = 0; i < 30; i++) push(0.1 + i * (1 / 60), 0.1, 0.09);
		const resume = 0.1 + 37 * (1 / 60);
		for (let i = 0; i < 30; i++) {
			const t = resume + i * (1 / 60);
			const early = t - resume <= 0.1;
			push(t, early ? opts.rmsAfter : opts.holdRms, early ? opts.bandAfter : 0.09);
		}
		return out;
	}

	it('splits when the band floor collapses across the hole and the note then holds', () => {
		// 2026-09-09 blue-note-drop beat 3: band 0.65×, resumes at 0.81×, holds 0.84×.
		const readings = holeRun({ bandAfter: 0.058, rmsAfter: 0.081, holdRms: 0.084 });
		const onsets = findReArticulations(readings, [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.1 + 37 / 60 - 0.02, 3);
	});

	/** A tongue whose band floor falls before tracking disappears. */
	function entryStop(holdRms = 0.1): PitchReading[] {
		const readings = holeRun({ bandAfter: 0.045, rmsAfter: 0.09, holdRms });
		for (const r of readings.slice(27, 30)) r.bandRmsMin = 0.04;
		return readings;
	}

	it('keeps a repeat when the stop precedes the hole and the band is already recovering', () => {
		const onsets = findReArticulations(entryStop(), [0.1], [0.65]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.1 + 37 / 60 - 0.02, 3);
	});

	it('rejects a pre-hole stop if the note continues fading', () => {
		expect(findReArticulations(entryStop(0.04), [0.1], [0.65])).toEqual([]);
	});

	it('does not rescue a warmup-bridged gap with a pre-hole stop', () => {
		const readings = entryStop();
		readings.splice(30, 0, { ...readings[29], time: 0.65, warmup: true });
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});

	it('requires measured pre-hole band evidence', () => {
		const readings = entryStop();
		for (const r of readings.slice(19, 30)) delete r.bandRmsMin;
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});

	it('does not split a click-blanked sustain — the band floor barely moves', () => {
		// The 2026-08-01 down-to-the-third kick hole measures 0.83×; the corpus
		// impostor the STOP gate is cut against.
		const readings = holeRun({ bandAfter: 0.075, rmsAfter: 0.089, holdRms: 0.082 });
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});

	it('does not split a note decaying under a click — the level never holds', () => {
		const readings = holeRun({ bandAfter: 0.045, rmsAfter: 0.069, holdRms: 0.04 });
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});
});

/**
 * Bare-gap tier (≥ 150 ms hole) with a scheduled click INSIDE the hole — see
 * RE_ARTICULATION_GAP_CLICK_RISE. A click can mask tracking for a whole
 * analyser window but only ever ADDS energy, so when one lands in the hole the
 * sustain floor (0.85) can't separate a masked held note from a tongue stop;
 * the tier must demand the short-gap tier's genuine step-up (1.2) instead.
 * The 2026-08-10 pent run pins this end to end; these pin the rule itself.
 */
describe('findReArticulations: bare-gap tier, a click inside the hole', () => {
	const PRE_FRAMES = 30;
	const HOLE_FRAMES = 10; // 11/60 s ≈ 183 ms — past the 150 ms bare-gap threshold
	const holeStart = 0.1 + (PRE_FRAMES - 1) / 60; // last reading before the hole
	const resume = 0.1 + (PRE_FRAMES + HOLE_FRAMES) / 60; // first reading after it

	/**
	 * A same-MIDI run at 60 fps. The level after the hole is the main knob;
	 * `entryBand` sets the instrument-band floor of the last three readings
	 * before the hole (default: flat with the rest of the note).
	 */
	function bareGapRun(rmsAfter: number, entryBand = 0.09): PitchReading[] {
		const out: PitchReading[] = [];
		/** One clean G3 reading at `time`; shape stays flat, so energy is the only evidence. */
		const push = (time: number, rms: number, bandRmsMin: number) =>
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time,
				frequency: 196,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin,
				shapeBreak: 0.99,
				shapeBreakAt: 0.045
			});
		for (let i = 0; i < PRE_FRAMES; i++) push(0.1 + i / 60, 0.1, i >= PRE_FRAMES - 3 ? entryBand : 0.09);
		for (let i = 0; i < 30; i++) push(resume + i / 60, rmsAfter, 0.09);
		return out;
	}

	it('splits a hole the note sustains its energy across when no click landed in it', () => {
		// 0.95× across the hole clears the 0.85 sustain floor — a tongue stop.
		const onsets = findReArticulations(bareGapRun(0.095), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('demands a genuine step-up when a scheduled click sits inside the hole', () => {
		// The same 0.95× is now a click-masked held note: no step-up, no split.
		const click = (holeStart + resume) / 2;
		expect(findReArticulations(bareGapRun(0.095), [0.1], [click])).toEqual([]);
	});

	it('still splits a real re-attack on the click — it steps up through the hole', () => {
		const click = (holeStart + resume) / 2;
		const onsets = findReArticulations(bareGapRun(0.13), [0.1], [click]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('counts a click just ahead of the hole as inside it — the last reading\'s window already held it', () => {
		// Readings are stamped at their window END, so a click one bleed-latency
		// floor (50 ms) before the last clean reading is what wiped the tracking.
		expect(findReArticulations(bareGapRun(0.095), [0.1], [holeStart - 0.04])).toEqual([]);
	});

	it('leaves the sustain floor in force for a click elsewhere in the take', () => {
		const onsets = findReArticulations(bareGapRun(0.095), [0.1], [holeStart - 0.3, resume + 0.3]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('splits a sustained hole under a click when the horn was already stopping on the way in', () => {
		// 2026-08-11 blue-note-climb: tongued ON the beat, 1.19× across the hole
		// (under the 1.2 step-up), but the band floor had fallen to 0.59× before
		// the click sounded. A click only adds energy; it cannot lower a floor.
		const click = (holeStart + resume) / 2;
		const onsets = findReArticulations(bareGapRun(0.095, 0.09 * 0.6), [0.1], [click]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('does not take a falling entry floor alone — the note must still sustain across the hole', () => {
		// 0.8× across: a note that stopped and did not come back.
		const click = (holeStart + resume) / 2;
		expect(findReArticulations(bareGapRun(0.08, 0.09 * 0.6), [0.1], [click])).toEqual([]);
	});

	it('does not read a shallow entry sag as a stop', () => {
		// 0.85× of the floor before it: within a held note's ripple.
		const click = (holeStart + resume) / 2;
		expect(findReArticulations(bareGapRun(0.095, 0.09 * 0.85), [0.1], [click])).toEqual([]);
	});
});

/**
 * Broken-entry path of the short-gap tier — see RE_ARTICULATION_BROKEN_ENTRY_SHAPE.
 * A tongue that damps the reed on the way INTO a true-silence hole leaves two
 * deep tracked frames (shapeBreak ≤ 0.25) before it while the energy holds
 * across; an impulse abrupt enough to blank tracking leaves at most one. The
 * 2026-08-18 crescendo take pins this end to end; these pin the gates.
 */
describe('findReArticulations: broken-entry short-gap path', () => {
	const resume = 0.1 + 37 / 60; // 7 frames skipped — a 117 ms hole

	/**
	 * A same-MIDI run at 60 fps with a 117 ms hole. `entry` is the shapeBreak
	 * of the last two frames before the hole; the level after it defaults to
	 * 1.1× — enough to defeat the step-up (1.2) and the bloom (no trough), so
	 * only the shape evidence can split it.
	 */
	function entryRun(entry: [number, number], rmsAfter = 0.11): PitchReading[] {
		const out: PitchReading[] = [];
		/** One G3 reading at `time` with the given level and `shapeBreak`; every other field is flat. */
		const push = (time: number, rms: number, shapeBreak: number) =>
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time,
				frequency: 196,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak,
				shapeBreakAt: 0.045
			});
		for (let i = 0; i < 30; i++) {
			const shape = i === 28 ? entry[0] : i === 29 ? entry[1] : 0.99;
			push(0.1 + i / 60, 0.1, shape);
		}
		for (let i = 0; i < 30; i++) push(resume + i / 60, rmsAfter, 0.99);
		return out;
	}

	it('splits when both tracked frames before the hole are collapsed and energy holds across', () => {
		// 2026-08-18 blues-curl-up: 0.06 / 0.17 on the way in, 1.12× across.
		const onsets = findReArticulations(entryRun([0.06, 0.17]), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('does not split on one deep frame — an impulse leaves at most one before it blanks tracking', () => {
		// down-to-the-third's kick: −0.18 preceded by 0.99.
		expect(findReArticulations(entryRun([0.99, 0.06]), [0.1])).toEqual([]);
	});

	it('does not split a partial decorrelation — a click on an intact tone sits above the ceiling', () => {
		// Every impulsive contaminant that leaves TWO tracked frames sits ≥ 0.33.
		expect(findReArticulations(entryRun([0.4, 0.4]), [0.1])).toEqual([]);
	});

	it('does not split when energy falls through the hole — a release that broke shape', () => {
		expect(findReArticulations(entryRun([0.06, 0.17], 0.08), [0.1])).toEqual([]);
	});

	/** Quiet partial reset with a modest band dip, too shallow for stop-and-hold. */
	function quietEntry(): PitchReading[] {
		const readings = entryRun([0.33, 0.65]);
		for (let i = 28; i < 33; i++) readings[i].bandRmsMin = 0.073;
		return readings;
	}

	it('keeps a quiet partial reed reset with a band dip and sustained energy', () => {
		expect(findReArticulations(quietEntry(), [0.1])).toEqual([resume - 0.02]);
	});

	it('rejects the same partial reset when a broadband click supplies the disturbance', () => {
		const readings = quietEntry();
		for (let i = 28; i < 33; i++) readings[i].hfRms = 0.03;
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});

	it('rejects a quiet partial reset on an already rough tone', () => {
		const readings = quietEntry();
		for (let i = 0; i < 28; i++) readings[i].shapeBreak = 0.9;
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});
});

/**
 * Feather-tongue rescue of the HF tier's click suppression — see
 * `feathersTongueShape`. Inside a click window the HF tier trusts the schedule
 * and drops the spike, unless the frames carry a tongue signature a click
 * cannot fake: here a multi-frame shape dip in the shallow 0.80–0.92 band on a
 * clean-baseline run, with energy sustained. The 2026-08-13 repeated-Eb pair
 * pins this end to end; these pin the rescue's gates.
 */
describe('findReArticulations: feather-tongue rescue inside a click window', () => {
	const SPIKE_FROM = 30;
	const SPIKE_TO = 33;
	const spikeStart = 0.1 + SPIKE_FROM / 60;
	const click = spikeStart - 0.05;

	/** A same-MIDI run at 60 fps with an hfRms spike over [SPIKE_FROM, SPIKE_TO). */
	function spikeRun(opts: {
		spanShape: number;
		spanFrames?: number;
		baseline?: number;
		rmsAfter?: number;
	}): PitchReading[] {
		const spanTo = SPIKE_FROM + (opts.spanFrames ?? SPIKE_TO - SPIKE_FROM);
		const out: PitchReading[] = [];
		for (let i = 0; i < 60; i++) {
			const inSpan = i >= SPIKE_FROM && i < spanTo;
			const rms = i >= spanTo ? (opts.rmsAfter ?? 0.1) : 0.1;
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time: 0.1 + i / 60,
				frequency: 196,
				rms,
				hfRms: inSpan ? 0.03 : 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak: inSpan ? opts.spanShape : (opts.baseline ?? 0.99),
				shapeBreakAt: 0.045
			});
		}
		return out;
	}

	it('rescues a shallow multi-frame shape dip on a clean run — the tongue that never stops the air', () => {
		const onsets = findReArticulations(spikeRun({ spanShape: 0.85 }), [0.1], [click]);
		expect(onsets).toHaveLength(1);
		// Anchored on the spike's peak frame, minus the attack latency.
		expect(onsets[0]).toBeCloseTo(spikeStart - 0.02, 3);
	});

	it('keeps the suppression when the shape dips deep — that is the click', () => {
		expect(findReArticulations(spikeRun({ spanShape: 0.7 }), [0.1], [click])).toEqual([]);
	});

	it('keeps the suppression for a single-frame dip', () => {
		expect(
			findReArticulations(spikeRun({ spanShape: 0.85, spanFrames: 1 }), [0.1], [click])
		).toEqual([]);
	});

	it('keeps the suppression on a noisy run — the shape measure is not trusted there', () => {
		expect(
			findReArticulations(spikeRun({ spanShape: 0.85, baseline: 0.95 }), [0.1], [click])
		).toEqual([]);
	});

	it('keeps the suppression when energy falls past the spike — a release, not a re-attack', () => {
		expect(
			findReArticulations(spikeRun({ spanShape: 0.85, rmsAfter: 0.082 }), [0.1], [click])
		).toEqual([]);
	});
});

/**
 * Slow-bloom path of the short-gap tier — see RE_ARTICULATION_GAP_BLOOM_*.
 * When the hole swallows a reed attack's whole transient, tracking resumes on
 * a note that is still climbing, so the 50 ms step-up test reads a dip; the
 * bloom path accepts the full V instead: resume under the old level, then
 * climb past it. The 2026-08-01 flat-five-chromatic-down take is its
 * reference, but the corpus now finds that note through other tiers too, so
 * nothing else fails if the path goes — these pin it and each of its gates.
 */
describe('findReArticulations: slow-bloom short-gap path', () => {
	const resume = 0.1 + 37 / 60; // 7 frames skipped — a 117 ms true-silence hole

	/**
	 * A same-MIDI run at 60 fps. After the hole the level ramps from `from` to
	 * `to` (× the 0.1 pre-hole level) over 10 frames (~170 ms), then holds.
	 * Band floor and shape stay flat, so stop-and-hold and broken-entry can't fire.
	 */
	function bloomRun(from: number, to: number): PitchReading[] {
		const out: PitchReading[] = [];
		/** One clean G3 reading at `time`; the bloom is drawn in `rms` alone. */
		const push = (time: number, rms: number) =>
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time,
				frequency: 196,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak: 0.99,
				shapeBreakAt: 0.045
			});
		for (let i = 0; i < 30; i++) push(0.1 + i / 60, 0.1);
		for (let i = 0; i < 30; i++) {
			const level = i >= 10 ? to : from + ((to - from) * i) / 10;
			push(resume + i / 60, 0.1 * level);
		}
		return out;
	}

	it('splits a re-attack that resumes under the old level and then climbs past it', () => {
		// flat-five-chromatic-down: resumes at 0.84×, peaks at 1.20× ~170 ms later.
		const onsets = findReArticulations(bloomRun(0.84, 1.2), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('does not split a crescendo through a dropout — a swell has no trough (TROUGH)', () => {
		expect(findReArticulations(bloomRun(1.0, 1.3), [0.1])).toEqual([]);
	});

	it('does not split a note tracked back on without an attack — no climb (RISE)', () => {
		// Clears the old level (1.11×) but rises only 1.23× from the trough.
		expect(findReArticulations(bloomRun(0.9, 1.11), [0.1])).toEqual([]);
	});

	it('does not split a note that only recovers to where it was (EXCEED)', () => {
		// Climbs 1.31× from the trough but tops out at 1.05× the old level.
		expect(findReArticulations(bloomRun(0.8, 1.05), [0.1])).toEqual([]);
	});
});

/**
 * The short-gap tier (75–150 ms) fires only on a TRUE detector silence. A
 * stabiliser reset mid-note keeps emitting WARMUP frames through the hole;
 * `findSameMidiRuns` skips them, so the stable run shows a phantom gap. The
 * C-D-C upper-neighbor fixture's final C rises ~1.27× across exactly such a
 * hole, and the two-deep-frame Blue Monk thump sits behind one — the silence
 * gate, not any ratio, is what rejects both.
 */
describe('findReArticulations: the short-gap tier demands a true detector silence', () => {
	const resume = 0.1 + 37 / 60; // 7 frames skipped — a 117 ms hole

	/**
	 * A same-MIDI run at 60 fps with a 117 ms hole that is either a true silence
	 * or bridged by WARMUP frames (a stabiliser reset). `entry` sets the shapeBreak
	 * of the two frames before the hole, `rmsAfter` the level after it.
	 */
	function holeRun(opts: { bridged: boolean; rmsAfter: number; entry?: [number, number] }): PitchReading[] {
		const out: PitchReading[] = [];
		/** One G3 reading at `time`; `warmup` flags it as a stabiliser warmup frame. */
		const push = (time: number, rms: number, shapeBreak: number, warmup = false) => {
			const r: PitchReading = {
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time,
				frequency: 196,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak,
				shapeBreakAt: 0.045
			};
			if (warmup) r.warmup = true;
			out.push(r);
		};
		for (let i = 0; i < 30; i++) {
			const shape = opts.entry && i === 28 ? opts.entry[0] : opts.entry && i === 29 ? opts.entry[1] : 0.99;
			push(0.1 + i / 60, 0.1, shape);
		}
		if (opts.bridged) for (let i = 30; i < 37; i++) push(0.1 + i / 60, 0.1, 0.99, true);
		for (let i = 0; i < 30; i++) push(resume + i / 60, opts.rmsAfter, 0.99);
		return out;
	}

	it('splits a 1.27× step-up across a true silence', () => {
		const onsets = findReArticulations(holeRun({ bridged: false, rmsAfter: 0.127 }), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume - 0.02, 3);
	});

	it('does not split the same step-up when warmup frames bridge the hole — a stabiliser reset', () => {
		expect(findReArticulations(holeRun({ bridged: true, rmsAfter: 0.127 }), [0.1])).toEqual([]);
	});

	it('does not take the broken-entry shape across a warmup-bridged hole', () => {
		const readings = holeRun({ bridged: true, rmsAfter: 0.11, entry: [0.06, 0.17] });
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});
});

/**
 * Envelope dip-recover tier — see ENV_DIP_RATIO. The window-level `rms` smooths
 * a 20–60 ms tongue stop away; the sub-window floor `rmsMin` keeps it. A bare
 * dip also matches a breath pulse on a held note (the 2026-07-23 Blue Monk
 * held E: a 42%/25 ms dip that must NOT split), so the tier fires only with a
 * corroborator — a tongue-noise burst or a reed-reset pitch wobble.
 */
describe('findReArticulations: envelope dip-recover tier', () => {
	const DIP = [30, 31];

	/**
	 * A held G3 at 60 fps for a second, with the sub-window floor `rmsMin` dipping
	 * on frames 30–31 while the window `rms` barely moves — corroborated by a
	 * tongue-noise `hfRms` burst, a fundamental wobble and/or a waveform-shape
	 * break (`dipShape` on the dip frames, `baseShape` everywhere else) only when
	 * asked. `rebloom` holds the five frames after the dip at 0.92 of the level
	 * before it, as a re-attack blooms back — past the envelope tier's recovery
	 * ratio, under the shape tier's energy-sustain gate, so the shape tier
	 * cannot claim the dip for itself.
	 */
	function dipRun(opts: {
		hfBurst?: boolean;
		wobble?: boolean;
		dipShape?: number;
		baseShape?: number;
		rebloom?: boolean;
	}): PitchReading[] {
		const out: PitchReading[] = [];
		for (let i = 0; i < 60; i++) {
			const inDip = DIP.includes(i);
			const blooming = opts.rebloom && i > DIP[DIP.length - 1] && i <= DIP[DIP.length - 1] + 5;
			const rms = inDip ? 0.085 : blooming ? 0.092 : 0.1;
			out.push({
				// 0.12 st — the 2026-07-25 blue-step-down tongue's fundamental wobble.
				midiFloat: inDip && opts.wobble ? 55.12 : 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time: 0.1 + i / 60,
				frequency: 196,
				rms,
				// 2.5× the run median: tongue noise, but under the HF tier's 3× trigger.
				hfRms: inDip && opts.hfBurst ? 0.02 : 0.008,
				rmsMin: inDip ? 0.058 : rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak: inDip && opts.dipShape != null ? opts.dipShape : (opts.baseShape ?? 0.99),
				shapeBreakAt: 0.045
			});
		}
		return out;
	}
	const recovery = 0.1 + 32 / 60;

	it('retains two separate tongue stops before the envelope regains its initial level', () => {
		// From 0.40 s to 0.58 s the tone only partially recovers between stops.
		const envelope = [0.04, 0.055, 0.08, 0.08, 0.08, 0.08, 0.08, 0.05, 0.055, 0.08];
		const readings: PitchReading[] = Array.from({ length: 50 }, (_, i) => {
			const stop = i === 20 || i === 27;
			const next = i === 21 || i === 28;
			const rms = envelope[i - 20] ?? 0.1;
			return { midi: 55, midiFloat: i === 20 ? 55.1 : 55, cents: 0, frequency: 196,
				time: i / 50, clarity: stop ? 0.8 : 0.99, rms, rmsMin: stop || next ? 0.02 : rms };
		});
		const onsets = findReArticulations(readings, [0]);
		expect(onsets).toHaveLength(2);
		expect(onsets[0]).toBeCloseTo(0.42, 3);
		expect(onsets[1]).toBeCloseTo(0.54, 3);
	});

	it('splits a floor dip that recovers when tongue noise corroborates it', () => {
		const onsets = findReArticulations(dipRun({ hfBurst: true }), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(recovery - 0.02, 3);
	});

	it('splits a floor dip that recovers when the fundamental wobbles — the near-silent tongue', () => {
		const onsets = findReArticulations(dipRun({ wobble: true }), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(recovery - 0.02, 3);
	});

	it('does not split the same dip with neither corroborator — a breath pulse on a held note', () => {
		expect(findReArticulations(dipRun({}), [0.1])).toEqual([]);
		expect(findReArticulations(dipRun({ rebloom: true }), [0.1])).toEqual([]);
	});

	it('splits a floor dip that recovers when the reed resets — a shallow shape break at the floor (2026-09-18 blues-curl-up)', () => {
		// 0.958 on a 0.99 baseline: the shape tier's legato-tongue depth.
		const onsets = findReArticulations(dipRun({ dipShape: 0.958, rebloom: true }), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(recovery - 0.02, 3);
	});

	it('does not credit a DEEP shape break — periodicity destroyed is contamination or an attack settling, not a reed reset', () => {
		// 2026-09-16 sharp-9-flat-9-dom: the D re-blooming after a ghost-note
		// hole reads 0.842 across the same kind of dip.
		expect(findReArticulations(dipRun({ dipShape: 0.842, rebloom: true }), [0.1])).toEqual([]);
	});

	it('credits a deep reset only with an independent instrument-band dip and recovery', () => {
		const readings = dipRun({ dipShape: 0.81, rebloom: true });
		for (const i of DIP) readings[i].bandRmsMin = 0.05;
		expect(findReArticulations(readings, [0.1])).toEqual([recovery - 0.02]);
	});
	it.each(['flat', 'fading', 'one-frame bounce'] as const)(
		'does not split a fading note when a click restores full-band energy but the instrument band is %s',
		(after) => {
			const readings = dipRun({ dipShape: 0.81, rebloom: true });
			for (const i of DIP) readings[i].bandRmsMin = 0.05;
			for (let i = 32; i < readings.length; i++) {
				readings[i].bandRmsMin =
					after === 'one-frame bounce' && i === 32
						? 0.09
						: after === 'fading'
							? 0.05 * Math.pow(0.98, i - 31)
							: 0.05;
			}
			expect(findReArticulations(readings, [0.1])).toEqual([]);
		}
	);

	it('does not credit a shape break on a breathy tone — the shape signal is noise under SHAPE_CLEAN_BASELINE', () => {
		expect(findReArticulations(dipRun({ baseShape: 0.96, dipShape: 0.93, rebloom: true }), [0.1])).toEqual([]);
	});

	/**
	 * `dipRun` with a 1.5–5 kHz level on every reading: −28 dB on the held
	 * tone, `down` dB under that from two frames before the level dip to its
	 * end (the tongue rests on the reed before it stops the air: the 2026-12-16
	 * Root Climb Bb darkened 6 dB before its level moved), and `back` dB above
	 * the trough from the recovery on.
	 */
	function dampedDipRun(down: number, back: number, opts: Parameters<typeof dipRun>[0] = { rebloom: true }): PitchReading[] {
		return dipRun(opts).map((r, i) => {
			const dark = i >= DIP[0] - 2 && i <= DIP[DIP.length - 1];
			const after = i > DIP[DIP.length - 1];
			return { ...r, upperRms: Math.pow(10, (-28 - (dark ? down : after ? down - back : 0)) / 20) };
		});
	}

	it('splits a floor dip that recovers when the reed was damped — the upper partials fall and come back (2026-12-16 root-climb)', () => {
		// 9.9 dB down and 11.5 back on the take; no tongue noise, no wobble,
		// no shape break.
		for (const opts of [{ rebloom: true }, {}]) {
			const onsets = findReArticulations(dampedDipRun(10, 10, opts), [0.1]);
			expect(onsets).toHaveLength(1);
			expect(onsets[0]).toBeCloseTo(recovery - 0.02, 3);
		}
	});

	it('does not credit a shallow V in the upper partials — a breath pulse darkens the tone with the level (Dexter Gordon\'s Bb3: 7.2 down, 7.1 back)', () => {
		expect(findReArticulations(dampedDipRun(7.2, 7.1), [0.1])).toEqual([]);
	});

	it('does not credit upper partials that fall and stay down, or that only rise', () => {
		// A tone that darkens and stays darker is a decay (2026-10-03
		// four-to-five's final A: 10.1 dB down, 1.7 back).
		expect(findReArticulations(dampedDipRun(10, 2), [0.1])).toEqual([]);
		// A tone that brightens after the dip without having darkened into it
		// is a swell.
		expect(findReArticulations(dampedDipRun(2, 10), [0.1])).toEqual([]);
	});

	it('does not take the upper partials from across a reading gap', () => {
		/** The run with a 120 ms hole before frame `at` and every frame `bright` says at the held tone's level. */
		const holed = (readings: PitchReading[], at: number, bright: (i: number) => boolean): PitchReading[] =>
			readings.map((r, i) => ({
				...r,
				time: r.time + (i >= at ? 0.12 : 0),
				upperRms: bright(i) ? Math.pow(10, -28 / 20) : r.upperRms
			}));
		/** Whether an onset sits where the envelope recovers, `shift` s later than in the whole run. */
		const atRecovery = (readings: PitchReading[], shift = 0) =>
			findReArticulations(readings, [0.1]).some((t) => Math.abs(t - (recovery + shift - 0.02)) < 0.03);
		const last = DIP[DIP.length - 1];
		// The tone stays dark after the dip and is bright again only past the hole.
		const after = last + 8;
		expect(atRecovery(holed(dampedDipRun(10, 2), after, (i) => i >= after))).toBe(false);
		// The tone was bright only before the hole, and dark from there to the dip.
		const before = DIP[0] - 8;
		const dark = dampedDipRun(10, 10).map((r, i) =>
			i >= before && i < DIP[0] ? { ...r, upperRms: Math.pow(10, -38 / 20) } : r
		);
		expect(atRecovery(holed(dark, before, () => false), 0.12)).toBe(false);
		// The same hole clear of the tongue's own frames hides nothing.
		expect(atRecovery(holed(dampedDipRun(10, 10), after, () => false))).toBe(true);
	});

	it('a damped reed needs the level dip: the same V on a level that holds is the damped-reed tier\'s, with its own depth', () => {
		// No floor dip, level steady: the envelope tier has no span to
		// corroborate, and 9.5 dB is under the damped-reed tier's 10.
		const held = dampedDipRun(9.5, 9.5).map((r) => ({ ...r, rms: 0.1, rmsMin: 0.095 }));
		expect(findReArticulations(held, [0.1])).toEqual([]);
	});

	/**
	 * A tongued repeat that lands SOFTER than the note before it (2026-10-03
	 * four-to-five: the second G came back at 0.897 of the first, a hair under
	 * the 0.9 recovery ratio). Frames 30–33 are the stop: the window RMS sinks
	 * to `trough` and the floor collapses, with tongue noise as corroborator.
	 * `after(k)` is the level k frames past the stop, as a share of the level
	 * before it.
	 */
	function softReattackRun(opts: {
		trough?: number;
		after: (k: number) => number;
		frames?: number;
		/** The sub-window floor in the stop and after it; default a deep notch that comes back with the level. */
		floor?: { stop: number; after: number };
	}): PitchReading[] {
		const out: PitchReading[] = [];
		const stop = [30, 31, 32, 33];
		for (let i = 0; i < (opts.frames ?? 70); i++) {
			const inStop = stop.includes(i);
			const rms = inStop ? (opts.trough ?? 0.065) : i > 33 ? 0.1 * opts.after(i - 34) : 0.1;
			out.push({
				midiFloat: 55,
				midi: 55,
				cents: 0,
				clarity: 0.98,
				time: 0.1 + i / 60,
				frequency: 196,
				rms,
				hfRms: inStop ? 0.02 : 0.008,
				rmsMin: inStop ? (opts.floor?.stop ?? 0.035) : i > 33 && opts.floor ? opts.floor.after : rms * 0.95,
				bandRmsMin: 0.09,
				shapeBreak: 0.99,
				shapeBreakAt: 0.045
			});
		}
		return out;
	}

	it('splits a stop whose re-attack lands softer than the note before it, when it re-blooms and holds', () => {
		// Back to 0.88 of the old level: under the 0.9 recovery ratio, but 1.35×
		// the trough and held.
		const onsets = findReArticulations(softReattackRun({ after: () => 0.88 }), [0.1]);
		expect(onsets).toHaveLength(1);
		// Anchored on the first qualifying re-bloom frame.
		expect(onsets[0]).toBeCloseTo(0.1 + 34 / 60 - 0.02, 3);
	});

	it('anchors a rising soft repeat at its first qualifying re-bloom, not its later peak', () => {
		// The threshold is 0.65 × 1.25 = 0.8125 of the old level. The
		// re-attack reaches it on frame 36 and keeps swelling through the window.
		const after = (k: number) => Math.min(0.80 + k * 0.007, 0.88);
		const onsets = findReArticulations(softReattackRun({ after }), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.1 + 36 / 60 - 0.02, 3);
	});

	it('does not split a note that bounces once and fades — it re-blooms but does not hold', () => {
		const fade = (k: number) => 0.88 * Math.pow(0.9, k);
		expect(findReArticulations(softReattackRun({ after: fade }), [0.1])).toEqual([]);
	});

	it('does not split a drop to a softer level with no re-bloom — the level never rises from the trough', () => {
		// Trough 0.08, then 0.088: holds, but only 1.1× the trough. The floor
		// drops with the level and stays there too, 0.095 → 0.06 → 0.074: 0.4 of
		// the way back, so `floorDipUndone` does not recover it either.
		const readings = softReattackRun({
			trough: 0.08,
			after: () => 0.088 / 0.1,
			floor: { stop: 0.06, after: 0.074 }
		});
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});

	/**
	 * A soft repeat with too little of the note after it to measure a hold: a
	 * swung eighth, repeated, then gone to the next pitch. Eleven frames follow
	 * the stop and only five fall inside the 100–400 ms hold window, so
	 * `reBloomsAndHolds` cannot vouch. Until 2026-11-15 that was the end of it,
	 * and three of that day's five takes merged a tongued pair this way.
	 * `floorDipUndone` asks the floor instead.
	 */
	describe('a soft repeat too short to hold (2026-11-15)', () => {
		it('splits when the floor climbs back most of the way it fell', () => {
			// Floor 0.095 → 0.035 → 0.084: 0.81 of the fall recovered.
			const onsets = findReArticulations(softReattackRun({ after: () => 0.88, frames: 45 }), [0.1]);
			expect(onsets).toHaveLength(1);
			// Anchored on the first frame whose floor is back over halfway.
			expect(onsets[0]).toBeCloseTo(0.1 + 34 / 60 - 0.02, 3);
		});

		it('does not split when the floor stays down — neither the hold nor the floor can vouch', () => {
			// The level is back at 0.88, but the floor only reaches 0.074 of a
			// fall from 0.095 to 0.06: 0.4 of the way.
			const readings = softReattackRun({ after: () => 0.88, frames: 45, floor: { stop: 0.06, after: 0.074 } });
			expect(findReArticulations(readings, [0.1])).toEqual([]);
		});

		it('does not split when the floor comes back for a frame and falls again', () => {
			const readings = softReattackRun({ after: () => 0.88, frames: 45 });
			// One frame at the old floor, then a floor still sinking: the median
			// over the recovery window is what counts.
			for (let i = 35; i < readings.length; i++) readings[i].rmsMin = 0.074 * Math.pow(0.9, i - 35);
			expect(findReArticulations(readings, [0.1])).toEqual([]);
		});

		it('does not split with fewer than three frames after the dip', () => {
			expect(findReArticulations(softReattackRun({ after: () => 0.88, frames: 36 }), [0.1])).toEqual([]);
		});

		it('still needs a corroborator — a floor that dips and returns on a held note is a breath pulse', () => {
			const readings = softReattackRun({ after: () => 0.88, frames: 45 });
			for (const r of readings) r.hfRms = 0.008;
			expect(findReArticulations(readings, [0.1])).toEqual([]);
		});
	});

	/**
	 * A reed reset on a note too short for its own shape median to mean
	 * anything (2026-11-15 through-the-blue-to-the-root: 28 frames, seven in
	 * the tongue, six under the beat-2 click, run median 0.883 on a 0.985
	 * tone). The deep path reads the tone BEFORE the dip.
	 */
	describe('a deep reed reset on a short note (2026-11-15)', () => {
		/** `dipRun` cut to a swung eighth pair, its attack and its tail noisy in shape. */
		function shortRun(opts: { before?: number; bandDip?: boolean; dipShape?: number }): PitchReading[] {
			const readings = dipRun({ dipShape: opts.dipShape ?? 0.84, rebloom: true }).slice(0, 48);
			for (let i = 0; i < 30; i++) readings[i].shapeBreak = i < 14 ? 0.9 : (opts.before ?? 0.985);
			for (let i = 34; i < 48; i++) readings[i].shapeBreak = 0.78;
			if (opts.bandDip !== false) for (const i of DIP) readings[i].bandRmsMin = 0.05;
			return readings;
		}

		it('is a noisy run by its own median', () => {
			const shapes = shortRun({}).map((r) => r.shapeBreak!).sort((a, b) => a - b);
			expect(shapes[shapes.length >> 1]).toBeLessThan(0.975);
		});

		it('splits when the tone before the dip was clean and the band stops and restarts', () => {
			const onsets = findReArticulations(shortRun({}), [0.1]);
			expect(onsets).toHaveLength(1);
			expect(onsets[0]).toBeCloseTo(recovery - 0.02, 3);
		});

		it('does not split when the tone before the dip was breathy too', () => {
			expect(findReArticulations(shortRun({ before: 0.96 }), [0.1])).toEqual([]);
		});

		it('does not split without the instrument-band stop', () => {
			expect(findReArticulations(shortRun({ bandDip: false }), [0.1])).toEqual([]);
		});

		it('does not lend the pre-dip baseline to a SHALLOW break — that path keeps the whole-run median', () => {
			expect(findReArticulations(shortRun({ dipShape: 0.958 }), [0.1])).toEqual([]);
		});
	});
});

/**
 * A re-attack that speaks for a frame or two on a stray pitch (2026-11-15
 * blue-note-step-up: an F4 pair whose repeat read G4 then E4, one frame each,
 * after two unconfident frames). The strays used to end the same-MIDI run at
 * the bottom of the tongue's dip, so no tier saw the dip recover.
 */
describe('findReArticulations: a stray-pitch excursion does not end the run', () => {
	/**
	 * F4 at 60 fps: 30 frames falling to a stop, two slots with no reading,
	 * `strays`, then 20 frames back at full level.
	 */
	function strayRun(strays: Array<{ midi: number; warmup?: boolean }>): PitchReading[] {
		const out: PitchReading[] = [];
		/** One frame at slot `i`. */
		const push = (i: number, midi: number, rms: number, warmup = false) => {
			const r: PitchReading = {
				midiFloat: midi,
				midi,
				cents: 0,
				clarity: 0.95,
				time: 0.1 + i / 60,
				frequency: 349,
				rms,
				hfRms: 0.008,
				rmsMin: rms * 0.9,
				bandRmsMin: rms * 0.8
			};
			if (warmup) r.warmup = true;
			out.push(r);
		};
		for (let i = 0; i < 30; i++) push(i, 65, i < 26 ? 0.12 : 0.12 - (i - 25) * 0.018);
		strays.forEach((s, k) => push(32 + k, s.midi, 0.07, s.warmup));
		for (let i = 0; i < 20; i++) push(32 + strays.length + i, 65, 0.115);
		return out;
	}
	/** Time of the first F4 frame after `strays` stray frames. */
	const resume = (strays: number) => 0.1 + (32 + strays) / 60;

	it('finds the tongue across a two-frame excursion', () => {
		const onsets = findReArticulations(strayRun([{ midi: 67 }, { midi: 64 }]), [0.1]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(resume(2) - 0.02, 3);
	});

	it('leaves a three-frame excursion as a pitch change, as the segmenter does', () => {
		expect(findReArticulations(strayRun([{ midi: 67 }, { midi: 67 }, { midi: 67 }]), [0.1])).toEqual([]);
	});

	it('counts warmup frames towards the excursion — a breathy note can be all warmup but one frame (2026-10-28 little-cry)', () => {
		// One confident frame and six warmup: a 167 ms hole, long enough for the
		// bare-gap tier, which would put an onset on the returning note if the
		// run were joined across the note in between.
		const strays = [{ midi: 67 }, ...Array.from({ length: 6 }, () => ({ midi: 67, warmup: true }))];
		expect(findReArticulations(strayRun(strays), [0.1])).toEqual([]);
		// The same hole with no note in it IS a re-attack: the join is what the
		// warmup count withholds, not the tier.
		const silent = strayRun(strays).filter((r) => r.midi === 65);
		expect(findReArticulations(silent, [0.1])).toHaveLength(1);
	});

	it('measures the excursion from its first frame when the warmup frames lead (CodeRabbit on #306)', () => {
		// Five warmup frames, then the note's one confident frame: six frames in
		// all. Judged from the fifth warmup frame, only two remained before the
		// F returned, and the run was joined across the note.
		const strays = [...Array.from({ length: 5 }, () => ({ midi: 67, warmup: true })), { midi: 67 }];
		const runs = findSameMidiRuns(strayRun(strays));
		expect(runs.map((run) => run.readings[0].midi)).toEqual([65, 65]);
		expect(runs[0].end).toBeLessThan(resume(6));
		// Two frames is still a stray, whichever comes first.
		expect(findSameMidiRuns(strayRun([{ midi: 67, warmup: true }, { midi: 67 }]))).toHaveLength(1);
	});

	it('still refuses a hole that warmup frames of the SAME note bridge — a stabiliser reset', () => {
		const readings = strayRun([{ midi: 65, warmup: true }, { midi: 65, warmup: true }]);
		// Fill the two empty slots with warmup frames too: no detector silence.
		for (const slot of [30, 31]) {
			readings.push({ ...readings[0], time: 0.1 + slot / 60, rms: 0.07, rmsMin: 0.06, warmup: true });
		}
		readings.sort((a, b) => a.time - b.time);
		expect(findReArticulations(readings, [0.1])).toEqual([]);
	});
});

/**
 * The timbre-switch tier: a tongue that leaves only a NEW, brighter tone
 * behind a small level notch (2026-10-17 Blue Note Step-Up). Each reading
 * carries the window's `brightness` and, on the frames whose window holds the
 * switch, a `brightnessLift` pointing at it.
 */
describe('findReArticulations: timbre-switch tier', () => {
	/**
	 * A clean D3 run at 60 fps; at `switchAt` (seconds) the tone turns
	 * `persist` dB brighter and `sustain`× as loud. `anchor` 'end' stamps each
	 * window by its end, as the live detector does.
	 */
	function timbreRun(opts: {
		switchAt?: number;
		lift?: number;
		persist?: number;
		sustain?: number;
		shape?: number;
		frames?: number;
		anchor?: 'start' | 'end';
		sampleRate?: number;
		strip?: boolean;
	} = {}): PitchReading[] {
		const switchAt = opts.switchAt ?? 0.65;
		const frames = opts.frames ?? 45;
		const windowSeconds = 4096 / (opts.sampleRate ?? 44100);
		const anchorShift = opts.anchor === 'end' ? windowSeconds : 0;
		const out: PitchReading[] = [];
		for (let i = 0; i < frames; i++) {
			const start = 0.1 + i / 60; // window start in audio time
			const end = start + windowSeconds;
			// Share of the window after the switch: 0 before it, 1 once past it.
			const after = Math.min(1, Math.max(0, (end - switchAt) / windowSeconds));
			const r: PitchReading = {
				midiFloat: 50,
				midi: 50,
				cents: 0,
				clarity: 0.99,
				time: start + anchorShift,
				frequency: 146.83,
				rms: 0.18 * (1 + after * ((opts.sustain ?? 1.11) - 1)),
				hfRms: 0.013,
				rmsMin: 0.16,
				shapeBreak: opts.shape ?? 0.991
			};
			// Omit the duration by default to retain legacy-export coverage.
			if (opts.sampleRate != null) r.analysisWindowSeconds = windowSeconds;
			if (!opts.strip) {
				r.brightness = -16 + after * (opts.persist ?? 4.7);
				if (switchAt > start && switchAt < end) {
					r.brightnessLift = opts.lift ?? 5.4;
					r.brightnessLiftAt = switchAt - start - anchorShift;
				}
			}
			out.push(r);
		}
		return out;
	}

	it('splits where the tone switches to a brighter one across the notch', () => {
		const onsets = findReArticulations(timbreRun(), []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.65, 3);
	});

	it('splits the same switch under the live window-end anchor', () => {
		const onsets = findReArticulations(timbreRun({ anchor: 'end' }), []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.65, 3);
	});

	it('keeps both pre-switch windows at 48 kHz when replay has only two brightness readings before the switch', () => {
		const readings = timbreRun({ sampleRate: 48000 });
		// The windows starting at 0.5333 and 0.55 end before the 0.64 guard.
		// Assuming 44.1 kHz wrongly excludes the latter.
		for (const r of readings) if (r.time < 0.53) delete r.brightness;
		const onsets = findReArticulations(readings, []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.65, 3);
	});

	it('keeps both post-switch windows at 48 kHz when a live run ends just after the switch', () => {
		// Only the last two windows start after the 0.66 guard; subtracting a
		// 44.1 kHz duration from their end stamps wrongly excludes the first.
		const onsets = findReArticulations(timbreRun({ sampleRate: 48000, anchor: 'end', frames: 36 }), []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.65, 3);
	});

	it('does NOT split a lift under the floor — a held tone wanders that much', () => {
		expect(findReArticulations(timbreRun({ lift: 3.1 }), [])).toEqual([]);
	});

	it('does NOT split when the brighter tone does not last', () => {
		expect(findReArticulations(timbreRun({ persist: 2.4 }), [])).toEqual([]);
	});

	it('does NOT split a swell — the tone brightened because it got louder', () => {
		expect(findReArticulations(timbreRun({ sustain: 1.5 }), [])).toEqual([]);
	});

	it('does NOT split a release — a re-attack holds its energy', () => {
		expect(findReArticulations(timbreRun({ sustain: 0.7 }), [])).toEqual([]);
	});

	it('does NOT split a breathy run, whose timbre measures noise', () => {
		expect(findReArticulations(timbreRun({ shape: 0.9 }), [])).toEqual([]);
	});

	it('does NOT split while the note is still blooming after its attack', () => {
		expect(findReArticulations(timbreRun({ switchAt: 0.25 }), [])).toEqual([]);
	});

	it('defers to an onset the baseline already put there — one articulation, one onset', () => {
		// A baseline onset is returned only as band-stop corroboration, so a
		// deferring tier leaves the result empty either side of the switch.
		expect(findReArticulations(timbreRun(), [0.55])).toEqual([]);
		expect(findReArticulations(timbreRun(), [0.75])).toEqual([]);
	});

	it('does NOT split at the run exit, where no tone after the switch can be measured', () => {
		expect(findReArticulations(timbreRun({ switchAt: 0.1 + 44 / 60 + 0.02 }), [])).toEqual([]);
	});

	it('ignores readings with no brightness (pre-2026-10-17 diagnostic JSON)', () => {
		expect(findReArticulations(timbreRun({ strip: true }), [])).toEqual([]);
	});
});

describe('findReArticulations: a third-harmonic lock does not hide the tongue inside it', () => {
	// 2026-10-24 Up to the Seventh: a tenor D3 played twice, with its 3rd
	// harmonic (A4) taking the pick for most of both notes. The tiers scan
	// contiguous same-MIDI runs, so the locked frames chopped the D into
	// fragments and the tongue's dip fell between runs. The locked frames
	// here are only flagged, never moved: the fold must happen at the scan.
	const FRAME = 1 / 60;
	const HOLE = 0.2;
	function lockedPair(opts: { flagged: boolean }): PitchReading[] {
		const d = (time: number): PitchReading => ({ ...reading(50, time), frequency: 146.83, rms: 0.2 });
		const a = (time: number): PitchReading => ({
			...reading(69, time),
			frequency: 440,
			rms: 0.2,
			...(opts.flagged ? { twelfthUp: true } : {})
		});
		const before = Array.from({ length: 10 }, (_, i) => d(i * FRAME));
		const lock = Array.from({ length: 12 }, (_, i) => a((10 + i) * FRAME));
		const resume = lock[lock.length - 1].time + HOLE;
		const after = Array.from({ length: 20 }, (_, i) => d(resume + i * FRAME));
		return [...before, ...lock, ...after];
	}

	it('finds the reading-gap tongue when the frames before the hole are a flagged lock', () => {
		const readings = lockedPair({ flagged: true });
		const onsets = findReArticulations(readings, [0]);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeGreaterThan(readings[21].time);
		expect(onsets[0]).toBeLessThanOrEqual(readings[22].time);
	});

	it('an unflagged leap to A4 is three notes, and the hole after it is no tongue', () => {
		expect(findReArticulations(lockedPair({ flagged: false }), [0])).toEqual([]);
	});
});

/**
 * The damped-reed tier: a tongue that touches the reed without stopping the
 * note (2026-12-12 Up to the Seventh). The fundamental holds, so no energy
 * measure moves; the band above 1.5 kHz (`upperRms`) falls for the length of
 * the touch and comes back when the tongue leaves.
 */
describe('findReArticulations: damped-reed tier', () => {
	/**
	 * A clean D4 run at 60 fps from 0.1 s. The upper band sits at -22 dB, falls
	 * `depth` dB from `darkAt` and returns to `rebound` dB above the trough at
	 * `backAt`; each change is smeared over one analysis window, as a window
	 * level is. `troughRms` and `backRms` scale the full-band level through the
	 * dark stretch and after it.
	 */
	function dampedRun(opts: {
		darkAt?: number;
		backAt?: number;
		depth?: number;
		rebound?: number;
		troughRms?: number;
		backRms?: number;
		frames?: number;
		anchor?: 'start' | 'end';
		strip?: boolean;
	} = {}): PitchReading[] {
		const darkAt = opts.darkAt ?? 0.55;
		const backAt = opts.backAt ?? 0.8;
		const depth = opts.depth ?? 13.5;
		const rebound = opts.rebound ?? 11.5;
		const windowSeconds = 4096 / 44100;
		const anchorShift = opts.anchor === 'end' ? windowSeconds : 0;
		const out: PitchReading[] = [];
		for (let i = 0; i < (opts.frames ?? 70); i++) {
			const start = 0.1 + i / 60; // window start in audio time
			const end = start + windowSeconds;
			/** Share of the window past `t`. */
			const past = (t: number) => Math.min(1, Math.max(0, (end - t) / windowSeconds));
			const dark = past(darkAt);
			const back = past(backAt);
			const r: PitchReading = {
				midiFloat: 62,
				midi: 62,
				cents: 0,
				clarity: 0.99,
				time: start + anchorShift,
				frequency: 296.2,
				rms: 0.5 * (1 + dark * ((opts.troughRms ?? 1.1) - 1)) * (1 + back * ((opts.backRms ?? 0.95) - 1)),
				hfRms: 0.04,
				rmsMin: 0.45,
				shapeBreak: 0.988,
				analysisWindowSeconds: windowSeconds
			};
			if (!opts.strip) r.upperRms = Math.pow(10, (-22 - dark * depth + back * rebound) / 20);
			out.push(r);
		}
		return out;
	}

	it('splits where the upper partials come back', () => {
		const onsets = findReArticulations(dampedRun(), []);
		expect(onsets).toHaveLength(1);
		// Stamped like a pitch change: the reading whose window is half new tone.
		expect(onsets[0]).toBeGreaterThan(0.8 - 4096 / 44100);
		expect(onsets[0]).toBeLessThan(0.8);
	});

	it('splits the same touch under the live window-end anchor, one window later', () => {
		const start = findReArticulations(dampedRun(), []);
		const end = findReArticulations(dampedRun({ anchor: 'end' }), []);
		expect(end).toHaveLength(1);
		expect(end[0]).toBeCloseTo(start[0] + 4096 / 44100, 6);
	});

	it('does NOT split a shallower dip — a held tone wanders that much', () => {
		// 9.5 dB back clears the rebound gate, so the dip gate alone refuses.
		expect(findReArticulations(dampedRun({ depth: 9.5, rebound: 9.5 }), [])).toEqual([]);
	});

	it('does NOT split a tone that darkens and stays darker', () => {
		expect(findReArticulations(dampedRun({ rebound: 6 }), [])).toEqual([]);
	});

	it('does NOT split a hairpin — the whole note got quieter, then louder', () => {
		expect(findReArticulations(dampedRun({ troughRms: 0.7, backRms: 1 / 0.7 }), [])).toEqual([]);
	});

	it('does NOT split when the tone comes back louder than it was — a swell', () => {
		expect(findReArticulations(dampedRun({ backRms: 1.5 }), [])).toEqual([]);
	});

	it('does NOT split when the tone comes back quieter — a release', () => {
		expect(findReArticulations(dampedRun({ backRms: 0.7 }), [])).toEqual([]);
	});

	it('does NOT split while the note is still blooming after its attack', () => {
		expect(findReArticulations(dampedRun({ darkAt: 0.12, backAt: 0.24 }), [])).toEqual([]);
	});

	it('defers to an onset the baseline already put there — one articulation, one onset', () => {
		expect(findReArticulations(dampedRun(), [0.7])).toEqual([]);
		expect(findReArticulations(dampedRun(), [0.85])).toEqual([]);
	});

	it('does NOT split at the run exit, where the tone that came back cannot be measured', () => {
		expect(findReArticulations(dampedRun({ frames: 42 }), [])).toEqual([]);
	});

	it('ignores readings with no band level (pre-2026-12-12 diagnostic JSON)', () => {
		expect(findReArticulations(dampedRun({ strip: true }), [])).toEqual([]);
	});

	it('does NOT split when the level sags between the trough and the return', () => {
		// CodeRabbit on PR #325: the level was read for three readings either
		// side of the trough and again where the tone came back, so a sag
		// between the two passed both. A note whose level falls while it is
		// dark did not hold its level: that is the envelope tier's evidence.
		/** Upper-band level in dB of reading `i`: dark from 27, part-way back at 37, back at 41. */
		const upper = (i: number) => (i <= 26 ? -22 : i <= 36 ? -35.5 : i <= 40 ? -27 : -22);
		/** Full-band level of reading `i`, halved through the second half of the dark stretch. */
		const sagging = (i: number) => (i >= 31 && i <= 40 ? 0.5 : 1);
		/** Seventy 60 fps readings of a clean D4 from 0.1 s with these band and full levels. */
		const run = (level: (i: number) => number): PitchReading[] =>
			Array.from({ length: 70 }, (_, i) => ({
				midiFloat: 62,
				midi: 62,
				cents: 0,
				clarity: 0.99,
				time: 0.1 + i / 60,
				frequency: 296.2,
				rms: 0.5 * level(i),
				hfRms: 0.04,
				rmsMin: 0.45,
				shapeBreak: 0.988,
				upperRms: Math.pow(10, upper(i) / 20),
				analysisWindowSeconds: 4096 / 44100
			}));
		// The same touch on a level that holds is one articulation.
		expect(findReArticulations(run(() => 1), [])).toHaveLength(1);
		expect(findReArticulations(run(sagging), [])).toEqual([]);
	});

	it('keeps the first of two touches when only the second one\'s level dips', () => {
		// CodeRabbit on PR #325: the brightest level after the first trough sits
		// past the second touch, so reading the level all the way to it charged
		// the first touch with the second one's dip. The level is read to where
		// THIS touch's tone came back. The second touch, whose level fell, is
		// the envelope tier's and gets no onset here.
		/** Upper-band level in dB of reading `i`: two dark stretches, a partial return between them. */
		const upper = (i: number) => (i <= 26 ? -22 : i <= 29 ? -35.5 : i <= 36 ? -24 : i <= 42 ? -35.5 : -22);
		const readings: PitchReading[] = Array.from({ length: 70 }, (_, i) => ({
			midiFloat: 62,
			midi: 62,
			cents: 0,
			clarity: 0.99,
			time: 0.1 + i / 60,
			frequency: 296.2,
			rms: i >= 37 && i <= 40 ? 0.25 : 0.5,
			hfRms: 0.04,
			rmsMin: 0.45,
			shapeBreak: 0.988,
			upperRms: Math.pow(10, upper(i) / 20),
			analysisWindowSeconds: 4096 / 44100
		}));
		const onsets = findReArticulations(readings, []);
		expect(onsets).toHaveLength(1);
		expect(onsets[0]).toBeCloseTo(0.1 + 30 / 60, 6);
	});

	describe('a first touch is judged at its own return, whatever a later touch does (CodeRabbit on PR #325)', () => {
		/**
		 * Seventy 60 fps readings of a clean D4 from 0.1 s. `upper` is the
		 * band level in dB by reading, `rms` the full-band level, and readings
		 * from `lateFrom` on arrive `lateBy` seconds late (a reading gap).
		 */
		function touches(opts: {
			upper: (i: number) => number;
			rms?: (i: number) => number;
			lateFrom?: number;
			lateBy?: number;
		}): PitchReading[] {
			return Array.from({ length: 70 }, (_, i) => ({
				midiFloat: 62,
				midi: 62,
				cents: 0,
				clarity: 0.99,
				time: 0.1 + i / 60 + (opts.lateFrom !== undefined && i >= opts.lateFrom ? (opts.lateBy ?? 0) : 0),
				frequency: 296.2,
				rms: opts.rms ? opts.rms(i) : 0.5,
				hfRms: 0.04,
				rmsMin: 0.45,
				shapeBreak: 0.988,
				upperRms: Math.pow(10, opts.upper(i) / 20),
				analysisWindowSeconds: 4096 / 44100
			}));
		}
		/** Two dark stretches (27–29, 37–42) with a partial return to `between` dB and a final level of `after` dB. */
		const twoTouches = (between: number, after: number) => (i: number) =>
			i <= 26 ? -22 : i <= 29 ? -35.5 : i <= 36 ? between : i <= 42 ? -35.5 : after;
		const first = 0.1 + 30 / 60;

		it('keeps its onset when the level stays down after the second touch', () => {
			// The return level was read at the brightest point in the window,
			// index 43, where the note had dropped to half.
			const onsets = findReArticulations(
				touches({ upper: twoTouches(-24, -22), rms: (i) => (i >= 37 ? 0.25 : 0.5) }),
				[]
			);
			expect(onsets).toHaveLength(1);
			expect(onsets[0]).toBeCloseTo(first, 6);
		});

		it('keeps its onset when readings stop for a moment after it came back', () => {
			// The continuity check ran on to the later bright point and found
			// the 83 ms hole between readings 37 and 38.
			/** Upper-band level in dB of reading `i`: dark at 27–29 and again at 36–38. */
			const upper = (i: number) => (i <= 26 ? -22 : i <= 29 ? -35.5 : i <= 35 ? -24 : i <= 38 ? -35.5 : -22);
			const onsets = findReArticulations(touches({ upper, lateFrom: 38, lateBy: 4 / 60 }), []);
			expect(onsets.some((o) => Math.abs(o - first) < 1e-6)).toBe(true);
		});

		it('is placed half-way up its own return, not half-way up a later, brighter one', () => {
			// A 9.5 dB return, then a second touch that comes back 23.5 dB.
			// Half of 23.5 put the first onset at the SECOND return and the
			// scan then stepped past the second trough: one onset for two.
			const onsets = findReArticulations(touches({ upper: twoTouches(-26, -12) }), []);
			expect(onsets).toHaveLength(2);
			expect(onsets[0]).toBeCloseTo(first, 6);
			expect(onsets[1]).toBeCloseTo(0.1 + 43 / 60, 6);
		});
	});

	it('splits at each of two touches when the second falls inside the first one\'s return window', () => {
		// CodeRabbit on PR #325: the brightest level after the first trough can
		// belong to the return from a LATER touch. Resuming the scan there
		// stepped over the second trough, so two tongues 0.22 s apart saved as
		// one. Upper-band level by reading, the full-band level constant.
		/** Upper-band level in dB of reading `i`: two dark stretches, a partial return between them. */
		const levels = (i: number) => (i <= 26 ? -22 : i <= 29 ? -35.5 : i <= 36 ? -24 : i <= 42 ? -35.5 : -22);
		const readings: PitchReading[] = Array.from({ length: 70 }, (_, i) => ({
			midiFloat: 62,
			midi: 62,
			cents: 0,
			clarity: 0.99,
			time: 0.1 + i / 60,
			frequency: 296.2,
			rms: 0.5,
			hfRms: 0.04,
			rmsMin: 0.45,
			shapeBreak: 0.988,
			upperRms: Math.pow(10, levels(i) / 20),
			analysisWindowSeconds: 4096 / 44100
		}));
		const onsets = findReArticulations(readings, []);
		expect(onsets).toHaveLength(2);
		expect(onsets[0]).toBeCloseTo(0.1 + 30 / 60, 6);
		expect(onsets[1]).toBeCloseTo(0.1 + 43 / 60, 6);
	});
});

describe('findReArticulations: a tongue read from the samples', () => {
	/** One held note, 1.2 s of steady frames: no frame tier has anything to find. */
	const held = (): PitchReading[] => Array.from({ length: 72 }, (_, i) => ({
		...reading(60, 0.1 + i / 60),
		frequency: 261.6, rmsMin: 0.09, bandRmsMin: 0.08, hfRms: 0.01, shapeBreak: 0.99, shapeBreakAt: 0.05
	}));
	/** A clear tongued notch in the held note, with the given measures changed. */
	const notch = (over: Partial<StretchNotch> = {}): StretchNotch => ({
		time: 0.7, depth: 8, width: 0.04, step: 0, level: 0, toneBefore: 0.99, toneAfter: 0.99,
		transient: 0.98, transientBase: 0.99, stretchEnd: 1.28, ...over
	});

	it('finds nothing in the frames of the held note', () => {
		expect(findReArticulations(held(), [0.1])).toEqual([]);
	});

	it('makes a tongued notch a boundary, at the middle of the notch', () => {
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch()])).toEqual([0.7]);
	});

	it('makes a tongued notch of the upper band a boundary too', () => {
		const upper = notch({ upper: true, depth: 11, width: 0.04 });
		expect(findReArticulations(held(), [0.1], undefined, undefined, [upper])).toEqual([0.7]);
		// Not deep enough for that band, though a level notch this deep is a tongue.
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch({ upper: true, depth: 7 })])).toEqual([]);
	});

	it('takes the two bands\' notches on one tongue for one boundary, the level\'s', () => {
		const upper = notch({ upper: true, depth: 11, time: 0.76 });
		expect(findReArticulations(held(), [0.1], undefined, undefined, [upper, notch()])).toEqual([0.7]);
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch(), upper])).toEqual([0.7]);
	});

	it('takes the upper band\'s ripple after a tongue for that tongue, and a later notch for another', () => {
		/** Place an 11 dB dip in the upper band at the given time. */
		const upper = (time: number) => notch({ upper: true, depth: 11, time });
		expect(findReArticulations(held(), [0.1], undefined, undefined, [upper(0.6), upper(0.74)])).toEqual([0.6]);
		expect(findReArticulations(held(), [0.1], undefined, undefined, [upper(0.6), upper(0.8)])).toEqual([0.6, 0.8]);
	});

	it('leaves a notch that is no tongue alone', () => {
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch({ depth: 3 })])).toEqual([]);
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch({ toneBefore: 0.5 })])).toEqual([]);
	});

	it('vouches for a baseline onset on the same tongue and adds no boundary of its own', () => {
		// The frames report a tongue where the tone comes back: up to 0.2 s after the notch.
		expect(findReArticulations(held(), [0.1, 0.85], undefined, undefined, [notch()])).toEqual([0.85]);
		expect(findReArticulations(held(), [0.1, 0.62], undefined, undefined, [notch()])).toEqual([0.62]);
	});

	it('does not take an onset further off for the same tongue', () => {
		expect(findReArticulations(held(), [0.1, 0.95], undefined, undefined, [notch()])).toEqual([0.7]);
		expect(findReArticulations(held(), [0.1, 0.55], undefined, undefined, [notch()])).toEqual([0.7]);
	});

	it('does not take the next note\'s onset, past the end of the stretch, for the same tongue', () => {
		expect(findReArticulations(held(), [0.1, 0.85], undefined, undefined, [notch({ stretchEnd: 0.8 })])).toEqual([0.7]);
	});

	it('gives each of two close tongues a boundary of its own', () => {
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch({ time: 0.6 }), notch({ time: 0.68 })]))
			.toEqual([0.6, 0.68]);
	});

	it('reads two dips closer than any two tongues as one', () => {
		expect(findReArticulations(held(), [0.1], undefined, undefined, [notch({ time: 0.6 }), notch({ time: 0.64 })]))
			.toEqual([0.6]);
		// Nor does the second dip take the onset the tongue already has.
		expect(findReArticulations(held(), [0.1, 0.65], undefined, undefined, [notch({ time: 0.6 }), notch({ time: 0.64 })]))
			.toEqual([0.65]);
	});

	it('gives a baseline onset to the nearer of two tongues, and to one only', () => {
		expect(findReArticulations(held(), [0.1, 0.78], undefined, undefined, [notch({ time: 0.6 }), notch({ time: 0.75 })]))
			.toEqual([0.6, 0.78]);
	});

	describe('where the band floor already vouches for a baseline onset', () => {
		/**
		 * The held note with the instrument band stopped for the three frames before 0.64 s.
		 * The level never moves, so no frame tier fires and only `hasBandStopAtOnset` can.
		 */
		const stopped = (): PitchReading[] =>
			held().map((r) => (r.time > 0.585 && r.time < 0.64 ? { ...r, bandRmsMin: 0.02 } : r));

		it('returns that onset and nothing else without a notch', () => {
			expect(findReArticulations(stopped(), [0.1])).toEqual([]);
			expect(findReArticulations(stopped(), [0.1, 0.64])).toEqual([0.64]);
		});

		it('takes one notch on the same tongue for that onset, once', () => {
			expect(findReArticulations(stopped(), [0.1, 0.64], undefined, undefined, [notch({ time: 0.6 })])).toEqual([0.64]);
		});

		it('gives the second of two tongues a boundary of its own', () => {
			expect(findReArticulations(stopped(), [0.1, 0.64], undefined, undefined, [notch({ time: 0.6 }), notch({ time: 0.69 })]))
				.toEqual([0.64, 0.69]);
		});

		it('serves that onset before one nothing vouches for', () => {
			// 0.58 alone would take the notch, and 0.64 would then stand beside it as a second boundary.
			expect(findReArticulations(stopped(), [0.1, 0.58, 0.64], undefined, undefined, [notch({ time: 0.6 })])).toEqual([0.64]);
		});
	});

	it('splits the note there: two notes where the frames alone gave one', () => {
		const readings = held();
		/** The notes the segmenter makes of the held note with these notches, as MIDI numbers. */
		const segment = (notches?: StretchNotch[]) => {
			const articulations = findReArticulations(readings, [0.1], undefined, undefined, notches);
			return segmentNotes(readings, [0.1, ...articulations], 1.3, undefined, undefined, undefined, [0.1], undefined, articulations)
				.map((n) => n.midi);
		};
		expect(segment()).toEqual([60]);
		expect(segment([notch()])).toEqual([60, 60]);
	});
});

describe('samePitchStretches', () => {
	/** `count` frames of one MIDI number from `from` seconds. */
	const run = (midi: number, from: number, count: number): PitchReading[] =>
		Array.from({ length: count }, (_, i) => ({ ...reading(midi, from + i / 60), midiFloat: midi + 0.1 }));

	it('joins runs of one pitch across a hole and stops at another pitch', () => {
		const stretches = samePitchStretches([...run(60, 0, 20), ...run(60, 0.5, 20), ...run(62, 1, 20)], 0.046);
		expect(stretches).toHaveLength(2);
		expect(stretches[0].start).toBeCloseTo(0.046);
		expect(stretches[0].end).toBeCloseTo(0.5 + 19 / 60 + 0.046);
		expect(stretches[0].frequency).toBeCloseTo(440 * 2 ** ((60.1 - 69) / 12), 3);
		expect(stretches[1].start).toBeCloseTo(1.046);
	});

	it('does not join across more than half a second', () => {
		expect(samePitchStretches([...run(60, 0, 20), ...run(60, 1, 20)], 0)).toHaveLength(2);
	});

	it('joins a run an octave away, at the lower pitch', () => {
		const stretches = samePitchStretches([...run(60, 0, 20), ...run(48, 0.4, 6), ...run(60, 0.5, 20)], 0);
		expect(stretches).toHaveLength(1);
		expect(stretches[0].frequency).toBeCloseTo(440 * 2 ** ((48.1 - 69) / 12), 3);
	});
});

/**
 * 2026-12-14 Cry on the Blue, from the frame-phase sweep (2026-12-17). A
 * tongued repeat of a C5 was marked twice at three frame phases of five: by
 * the attack detector on the re-attack (1.278 s), and 80 ms before it by the
 * clarity check, whose "recovery" was that same re-attack seen early. A
 * frame stamped at its window's start holds the 93 ms after its stamp, so the
 * frames just ahead of an attack already rise with it. The 78 ms between the
 * two onsets stood as a third C at one phase and was dropped as an octave
 * fragment at two. Either mark may be the true start (in the 2026-09-09
 * Climb to Five it is the frames' and the attack detector is 78 ms late), so
 * neither is dropped: the piece between them joins the note after it.
 */
describe('segmentNotes: one note marked twice is one note', () => {
	const HOP = 1 / 60;
	/** Hold a constant pitch for the requested number of frames at 60 Hz. */
	const held = (midi: number, count: number): PitchReading[] =>
		Array.from({ length: count }, (_, i) => ({
			midiFloat: midi,
			midi,
			cents: 0,
			clarity: 0.98,
			time: i * HOP,
			frequency: 440 * Math.pow(2, (midi - 69) / 12),
			rms: 0.3
		}));
	/** A held C5 with a frame check's onset at `check` and attack onsets at 0 and each of `attacks`. */
	function notes(check: number[], attacks: number[]): DetectedNote[] {
		const readings = held(72, 90);
		const onsets = [0, ...check, ...attacks].sort((a, b) => a - b);
		return segmentNotes(readings, onsets, 1.5, undefined, undefined, undefined, [0, ...attacks], [], check);
	}

	it('joins the piece between a frame check\'s onset and an attack 80 ms after it to the note that follows', () => {
		const out = notes([0.5], [0.58]);
		expect(out.map((n) => n.midi)).toEqual([72, 72]);
		// From the earlier mark.
		expect(out[1].onsetTime).toBeCloseTo(0.5, 5);
		expect(out[1].onsetTime + out[1].duration).toBeCloseTo(1.5, 5);
	});

	it('and the same with the attack first and the frame check after it', () => {
		const out = notes([0.58], [0.5]);
		expect(out.map((n) => n.midi)).toEqual([72, 72]);
		expect(out[1].onsetTime).toBeCloseTo(0.5, 5);
	});

	it('keeps two marks further apart than one analyser window: two tongues', () => {
		expect(notes([0.5], [0.62]).map((n) => n.midi)).toEqual([72, 72, 72]);
	});

	it('keeps two attack onsets as close as that: nothing was read from frames', () => {
		expect(notes([], [0.5, 0.58]).map((n) => n.midi)).toEqual([72, 72, 72]);
	});

	it('joins a note read early by its frames to the attack that follows within a window', () => {
		// 2026-09-03 Tonic Turn with Leading Tone: frames stamped at their
		// window's start read the C4 from 85 ms before the attack detector's
		// onset for it, and the change of pitch made a boundary there.
		const readings = [
			...held(61, 30),
			...held(60, 60).map((r) => ({ ...r, time: r.time + 0.5 }))
		];
		const out = segmentNotes(readings, [0, 0.58], 1.5, undefined, undefined, undefined, [0, 0.58], [], []);
		expect(out.map((n) => n.midi)).toEqual([61, 60]);
		expect(out[1].onsetTime).toBeCloseTo(0.5, 2);
	});

	it('but not to an attack further off: a slurred note and then a tongued one', () => {
		const readings = [
			...held(61, 30),
			...held(60, 60).map((r) => ({ ...r, time: r.time + 0.5 }))
		];
		const out = segmentNotes(readings, [0, 0.62], 1.5, undefined, undefined, undefined, [0, 0.62], [], []);
		expect(out.map((n) => n.midi)).toEqual([61, 60, 60]);
	});
});
