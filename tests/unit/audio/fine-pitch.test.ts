import { describe, it, expect } from 'vitest';
import {
	FINE_COUNT,
	FINE_HOP,
	FINE_WINDOW,
	findBriefNotes,
	findFinePlateaus,
	fineSamples,
	measureFinePitch,
	settleShortNotePitches,
	type FineSample
} from '$lib/audio/fine-pitch';
import type { PitchReading } from '$lib/audio/pitch-frame';
import { segmentPerformance } from '$lib/audio/segment-performance';
import type { DetectedNote } from '$lib/types/audio';

const RATE = 44100;
/** Seconds in the detector's analysis window. */
const WINDOW = 4096 / RATE;
/** Seconds between two sub-windows. */
const STEP = FINE_HOP / RATE;
/** Seconds from the end of a window to the centre of its newest sub-window. */
const HALF = FINE_WINDOW / 2 / RATE;

/** Hz of a fractional MIDI number. */
const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

/**
 * A reed-like tone that plays `notes` one after another with no break in its
 * phase: five harmonics falling off, as a line slurred on a horn.
 */
function synth(notes: { midi: number; seconds: number; level?: number }[]): Float32Array {
	const total = Math.round(notes.reduce((sum, n) => sum + n.seconds, 0) * RATE);
	const out = new Float32Array(total);
	let phase = 0;
	let i = 0;
	for (const note of notes) {
		const end = Math.min(total, i + Math.round(note.seconds * RATE));
		const advance = (2 * Math.PI * hz(note.midi)) / RATE;
		for (; i < end; i++) {
			phase += advance;
			let s = 0;
			for (let k = 1; k <= 5; k++) s += Math.sin(k * phase) / k;
			out[i] = 0.2 * (note.level ?? 1) * s;
		}
	}
	return out;
}

/** The analysis window ending `seconds` into `audio`. */
function windowEndingAt(audio: Float32Array, seconds: number): Float32Array {
	const end = Math.round(seconds * RATE);
	return audio.subarray(end - 4096, end);
}

describe('measureFinePitch', () => {
	it('reads a steady tone on every sub-window, with its level', () => {
		const audio = synth([{ midi: 63, seconds: 0.5 }]);
		const fine = measureFinePitch(windowEndingAt(audio, 0.4), RATE, hz(63))!;
		expect(fine.pitch).toHaveLength(FINE_COUNT);
		for (const pitch of fine.pitch) expect(pitch).toBeCloseTo(63, 1);
		expect(fine.step).toBeCloseTo(STEP, 9);
		// Five harmonics at 1/k of 0.2: RMS 0.2 × sqrt((1 + 1/4 + 1/9 + 1/16 + 1/25) / 2).
		for (const level of fine.level) expect(level).toBeGreaterThan(0.15);
	});

	it('reads a 65 ms note that the window around it blends with its neighbours', () => {
		// Eb, an F for 65 ms, Eb again: the reference take's opening triplet.
		const audio = synth([{ midi: 63, seconds: 0.3 }, { midi: 65, seconds: 0.065 }, { midi: 63, seconds: 0.3 }]);
		// A window ending 25 ms after the F: 3 ms of Eb, the F, 25 ms of Eb. Two
		// thirds of it is the F and its own pitch reads between the two.
		const fine = measureFinePitch(windowEndingAt(audio, 0.39), RATE, hz(64.4))!;
		// Sub-window i ends (6 − i) steps before the window does. Those ending
		// 25 ms or more back and starting inside the F hold the F alone.
		const inside = fine.pitch.filter((_, i) => {
			const back = (FINE_COUNT - 1 - i) * STEP;
			return back >= 0.025 && back + 2 * HALF <= 0.09;
		});
		expect(inside).toHaveLength(3);
		for (const pitch of inside) expect(pitch).toBeCloseTo(65, 1);
		// And the newest is the Eb come back.
		expect(fine.pitch[FINE_COUNT - 1]).toBeCloseTo(63, 1);
	});

	it('keeps the octave of the pitch it is searched around', () => {
		const audio = synth([{ midi: 63, seconds: 0.5 }]);
		// Searched around the octave above, seven semitones either side: 63 is out of reach.
		const fine = measureFinePitch(windowEndingAt(audio, 0.4), RATE, hz(75))!;
		for (const pitch of fine.pitch) expect(pitch === 0 || Math.abs(pitch - 75) < 1).toBe(true);
	});

	it('searches every lag for a frame with no pitch to search around', () => {
		const audio = synth([{ midi: 63, seconds: 0.5 }]);
		const fine = measureFinePitch(windowEndingAt(audio, 0.4), RATE, null)!;
		for (const pitch of fine.pitch) expect(pitch).toBeCloseTo(63, 1);
	});

	it('reads no pitch where there is none', () => {
		// A fixed pseudo-random sequence: noise with no period.
		let seed = 12345;
		const noise = new Float32Array(4096).map(() => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 1073741824 - 1;
		});
		const fine = measureFinePitch(noise, RATE, null)!;
		expect(fine.pitch.every((pitch) => pitch === 0)).toBe(true);
	});

	it('has nothing to say under about 130 Hz, or of a buffer shorter than its reach', () => {
		const low = synth([{ midi: 45, seconds: 0.5 }]);
		expect(measureFinePitch(windowEndingAt(low, 0.4), RATE, hz(45))).toBeNull();
		expect(measureFinePitch(windowEndingAt(low, 0.4), RATE, 0)).toBeNull();
		const audio = synth([{ midi: 63, seconds: 0.5 }]);
		expect(measureFinePitch(audio.subarray(0, FINE_WINDOW + (FINE_COUNT - 1) * FINE_HOP - 1), RATE, hz(63))).toBeNull();
		// A tenor's low C at 131 Hz is the first note that fits.
		expect(measureFinePitch(windowEndingAt(synth([{ midi: 48, seconds: 0.5 }]), 0.4), RATE, hz(48))).not.toBeNull();
	});
});

/**
 * Frames as the live detector files them: one every sixtieth of a second,
 * stamped at the end of its window, each carrying the fine track `pitchAt`
 * describes. A sub-window that straddles a change reads between the two
 * pitches, in proportion, as a 23 ms window does.
 */
function frames(
	from: number,
	to: number,
	pitchAt: (time: number) => number,
	opts: { levelAt?: (time: number) => number; weak?: (time: number) => boolean; rms?: number; frameAt?: (time: number) => number } = {}
): { readings: PitchReading[]; weak: PitchReading[] } {
	const readings: PitchReading[] = [];
	const weak: PitchReading[] = [];
	/** The mean of `pitchAt` over the sub-window centred at `centre`. */
	const blended = (centre: number): number => {
		let sum = 0;
		for (let k = 0; k < 8; k++) sum += pitchAt(centre - HALF + ((k + 0.5) * 2 * HALF) / 8);
		return sum / 8;
	};
	for (let time = from; time <= to + 1e-9; time += 1 / 60) {
		const centres = Array.from({ length: FINE_COUNT }, (_, i) => time - HALF - (FINE_COUNT - 1 - i) * STEP);
		// What the whole window reads: `frameAt`, or the pitch at its centre.
		const midiFloat = (opts.frameAt ?? pitchAt)(time - WINDOW / 2);
		const reading: PitchReading = {
			midiFloat,
			midi: Math.round(midiFloat),
			cents: Math.round((midiFloat - Math.round(midiFloat)) * 100),
			clarity: 0.95,
			time,
			analysisWindowSeconds: WINDOW,
			frequency: hz(midiFloat),
			rms: opts.rms ?? 0.1,
			finePitch: centres.map(blended),
			fineLevel: centres.map((centre) => opts.levelAt?.(centre) ?? 0.1),
			fineStep: STEP
		};
		if (opts.weak?.(time)) weak.push({ ...reading, clarity: 0.7, weak: true });
		else readings.push(reading);
	}
	return { readings, weak };
}

/** A detected note. */
const note = (midi: number, cents: number, onsetTime: number, duration: number): DetectedNote => ({
	midi, cents, onsetTime, duration, clarity: 0.95
});

/** An Eb held from 0 to 0.6 s with `inner` sounding from 0.3 s for `seconds`. */
const withInner = (inner: number, seconds: number): ((time: number) => number) => (time: number): number =>
	time >= 0.3 && time < 0.3 + seconds ? inner : 63.1;

describe('fineSamples', () => {
	it('places each sub-window before the end of its frame, the newest half a sub-window back', () => {
		const { readings } = frames(0.5, 0.5, () => 63.1);
		const samples = fineSamples(readings);
		expect(samples).toHaveLength(FINE_COUNT);
		expect(samples[FINE_COUNT - 1].time).toBeCloseTo(0.5 - HALF, 9);
		expect(samples[0].time).toBeCloseTo(0.5 - HALF - (FINE_COUNT - 1) * STEP, 9);
	});

	it('leaves out the sub-windows with no clear pitch', () => {
		const { readings } = frames(0.5, 0.5, () => 63.1);
		readings[0].finePitch![2] = 0;
		expect(fineSamples(readings)).toHaveLength(FINE_COUNT - 1);
	});

	it('moves a weak frame\'s sub-windows by octaves to the register of the confident ones beside it', () => {
		// The reference take: a weak frame picked 49.3 under a Db at 61.2.
		const { readings } = frames(0.5, 0.55, () => 61.2);
		const { readings: low } = frames(0.5 + 1 / 120, 0.5 + 1 / 120, () => 49.2);
		const samples = fineSamples([...readings, { ...low[0], weak: true }]);
		for (const sample of samples) expect(sample.pitch).toBeCloseTo(61.2, 5);
	});

	it('leaves a weak frame where it is when no confident frame carries a fine track', () => {
		const { readings } = frames(0.5, 0.5, () => 49.2);
		const samples = fineSamples([{ ...readings[0], weak: true }]);
		for (const sample of samples) expect(sample.pitch).toBeCloseTo(49.2, 5);
	});
});

describe('findFinePlateaus', () => {
	/** Samples 5 ms apart from `start`, one per pitch. */
	const samples = (pitches: number[], start: number = 0): FineSample[] =>
		pitches.map((pitch, i) => ({ time: start + i * 0.005, pitch, level: 0.1 }));

	it('finds a stretch that stands still, and the stretches either side of it', () => {
		const track = samples([
			...Array(12).fill(63.1), 63.6, 64.4,
			...Array(10).fill(65.05), 64.3, 63.5,
			...Array(12).fill(63.12)
		]);
		const found = findFinePlateaus(track, 0.036);
		expect(found.map((p) => Math.round(p.pitch))).toEqual([63, 65, 63]);
		expect(found[1].pitch).toBeCloseTo(65.05, 5);
		expect(found[1].to - found[1].from).toBeCloseTo(0.045, 5);
	});

	it('takes a pitch that drifts 0.35 st for one plateau and one that moves 0.5 for none', () => {
		// The reference Db: 61.40 down to 61.05 through its body.
		const drifting = samples(Array.from({ length: 12 }, (_, i) => 61.4 - (0.35 * i) / 11));
		expect(findFinePlateaus(drifting, 0.036)).toHaveLength(1);
		const gliding = samples(Array.from({ length: 12 }, (_, i) => 61.4 - (0.9 * i) / 11));
		expect(findFinePlateaus(gliding, 0.036)).toHaveLength(0);
	});

	it('ends a plateau at a hole in the track', () => {
		const track = [...samples(Array(6).fill(65)), ...samples(Array(6).fill(65), 0.05)];
		// Two stretches of 25 ms, 25 ms apart: neither is 36 ms long.
		expect(findFinePlateaus(track, 0.036)).toHaveLength(0);
		expect(findFinePlateaus(track, 0.02)).toHaveLength(2);
	});
});

describe('findFinePlateaus: the search skips starts that cannot win', () => {
	/** The search as first written: every start extended as far as it goes. */
	function reference(samples: FineSample[], minSeconds: number): { from: number; to: number }[] {
		const found: { from: number; to: number }[] = [];
		/** Collect the longest plateau of samples [from, to) and search both sides of it. */
		const search = (from: number, to: number): void => {
			if (to - from < 2 || samples[to - 1].time - samples[from].time < minSeconds) return;
			let bestStart = -1;
			let bestEnd = -1;
			for (let s = from; s < to; s++) {
				let low = samples[s].pitch;
				let high = low;
				let e = s + 1;
				while (e < to && samples[e].time - samples[e - 1].time <= 0.015) {
					low = Math.min(low, samples[e].pitch);
					high = Math.max(high, samples[e].pitch);
					if (high - low > 0.4) break;
					e++;
				}
				if (bestStart < 0 || samples[e - 1].time - samples[s].time > samples[bestEnd - 1].time - samples[bestStart].time) {
					bestStart = s;
					bestEnd = e;
				}
			}
			if (samples[bestEnd - 1].time - samples[bestStart].time < minSeconds) return;
			found.push({ from: samples[bestStart].time, to: samples[bestEnd - 1].time });
			search(from, bestStart);
			search(bestEnd, to);
		};
		search(0, samples.length);
		return found.sort((a, b) => a.from - b.from);
	}

	it('finds the plateaus the full search finds, on tracks of held notes, glides, steps and holes', () => {
		let seed = 20261220;
		/** A repeatable pseudo-random number in [0, 1). */
		const random = (): number => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x80000000;
		};
		for (let trial = 0; trial < 200; trial++) {
			const track: FineSample[] = [];
			let time = 0;
			let pitch = 60;
			const length = 20 + Math.floor(random() * 120);
			for (let k = 0; k < length; k++) {
				const kind = random();
				// Mostly a held pitch that wanders a little; now and then a step, a glide or a hole.
				if (kind < 0.08) pitch += (random() - 0.5) * 6;
				else if (kind < 0.3) pitch += (random() - 0.5) * 0.5;
				else pitch += (random() - 0.5) * 0.06;
				time += kind > 0.96 ? 0.03 + random() * 0.05 : STEP;
				track.push({ time, pitch, level: 0.1 });
			}
			const got = findFinePlateaus(track, 0.02).map(({ from, to }) => ({ from, to }));
			expect(got, `trial ${trial}`).toEqual(reference(track, 0.02));
		}
	});

	it('reads a minute of one held pitch at once', () => {
		// 25,200 samples: searched from every start this was 317 million steps.
		const track: FineSample[] = Array.from({ length: 25200 }, (_, k) => ({ time: k * STEP, pitch: 60.1 + 0.05 * Math.sin(k / 40), level: 0.1 }));
		const started = performance.now();
		const found = findFinePlateaus(track, 0.036);
		expect(found).toHaveLength(1);
		expect(found[0].to - found[0].from).toBeCloseTo(25199 * STEP, 6);
		// Generous: the old search took seconds here, this one a few milliseconds.
		expect(performance.now() - started).toBeLessThan(500);
	});
});

describe('findBriefNotes', () => {
	const eb = [note(63, 10, 0.1, 0.5)];

	it('finds a 65 ms note a whole tone over the note that holds it', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const brief = findBriefNotes(readings, weak, eb);
		expect(brief).toHaveLength(1);
		expect(brief[0]).toMatchObject({ midi: 65, cents: 5, brief: true });
		// Stamped where a frame would stamp a pitch change: half a window after the note begins.
		expect(brief[0].onsetTime).toBeGreaterThan(0.3 + WINDOW / 2 - 0.02);
		expect(brief[0].onsetTime).toBeLessThan(0.3 + WINDOW / 2 + 0.02);
		expect(brief[0].duration).toBeGreaterThan(0.045);
		expect(brief[0].duration).toBeLessThan(0.085);
	});

	it('finds it through weak frames', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065), { weak: (time) => time > 0.36 && time < 0.43 });
		expect(weak.length).toBeGreaterThan(2);
		expect(findBriefNotes(readings, weak, eb).map((n) => n.midi)).toEqual([65]);
	});

	it('takes no note for a pitch that stands under 36 ms', () => {
		// A 50 ms note leaves 27 ms of sub-windows that hold it alone.
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.05));
		expect(findBriefNotes(readings, weak, eb)).toEqual([]);
	});

	it('takes no note for a ledge a semitone from the note that holds it', () => {
		// The reference take's Eb → F smear pauses 0.8 st over the Eb.
		const { readings, weak } = frames(0.1, 0.6, withInner(63.9, 0.09));
		expect(findBriefNotes(readings, weak, eb)).toEqual([]);
		// A full semitone, in tune, is still under the whole tone the rule asks.
		const semitone = frames(0.1, 0.6, withInner(64.1, 0.09));
		expect(findBriefNotes(semitone.readings, semitone.weak, eb)).toEqual([]);
	});

	it('takes no note for a pitch out of tune with every note beside it', () => {
		// The 2026-11-15 Blue Note Step Up chirp: 2.38 st over its F.
		const { readings, weak } = frames(0.1, 0.6, withInner(63.1 + 2.38, 0.09));
		expect(findBriefNotes(readings, weak, eb)).toEqual([]);
	});

	it('takes no note for another octave of a note beside it, or its third harmonic', () => {
		for (const inner of [63.1 + 12, 63.1 - 12, 63.1 + 19.02]) {
			const { readings, weak } = frames(0.1, 0.6, withInner(inner, 0.09));
			expect(findBriefNotes(readings, weak, eb), `${inner}`).toEqual([]);
		}
		// A fifth over the octave below the next note is that note's third harmonic too.
		const { readings, weak } = frames(0.1, 0.6, withInner(60.1 + 7.02, 0.09));
		expect(findBriefNotes(readings, weak, [note(63, 10, 0.1, 0.4), note(60, 10, 0.5, 0.2)])).toEqual([]);
	});

	it('reads the note in the register of the note that holds it', () => {
		// The fine track takes no part in the octave corrections the frames get: a soft
		// note read on its second harmonic stood an octave over the line (the recorder's
		// Basis of Everything, a G#3 after an F3 read as a G#4, 2026-12-19 archive survey).
		for (const octave of [12, -12]) {
			const { readings, weak } = frames(0.1, 0.6, withInner(65.05 + octave, 0.065));
			const brief = findBriefNotes(readings, weak, eb);
			expect(brief, `${octave}`).toHaveLength(1);
			expect(brief[0], `${octave}`).toMatchObject({ midi: 65, cents: 5, brief: true });
		}
	});

	it('takes no note for a ledge a semitone from the holder in another octave', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(64.1 + 12, 0.065));
		expect(findBriefNotes(readings, weak, eb)).toEqual([]);
	});

	it('takes no note under half the level of the note that holds it', () => {
		const quiet = frames(0.1, 0.6, withInner(65.05, 0.065), { levelAt: (time) => (time >= 0.3 && time < 0.365 ? 0.045 : 0.1) });
		expect(findBriefNotes(quiet.readings, quiet.weak, eb)).toEqual([]);
		const soft = frames(0.1, 0.6, withInner(65.05, 0.065), { levelAt: (time) => (time >= 0.3 && time < 0.365 ? 0.055 : 0.1) });
		expect(findBriefNotes(soft.readings, soft.weak, eb)).toHaveLength(1);
	});

	it('takes no note outside the line', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		// The Eb is detected only from 0.45 s on: the F sounds before any note.
		expect(findBriefNotes(readings, weak, [note(63, 10, 0.45, 0.15)])).toEqual([]);
		// And only up to 0.3 s: the F sounds after the last note has ended.
		expect(findBriefNotes(readings, weak, [note(63, 10, 0.1, 0.2)])).toEqual([]);
	});

	it('takes no note where a detected note already reads the pitch', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const found = [note(63, 10, 0.1, 0.25), note(65, 5, 0.35, 0.07), note(63, 10, 0.42, 0.18)];
		expect(findBriefNotes(readings, weak, found)).toEqual([]);
	});

	it('finds a note in tune with the note after it, and runs it to the end of the note that holds it', () => {
		/** The reference take's Db: Eb, then 90 ms a whole tone under it and a semitone over the C that follows. */
		const line = (time: number): number => (time < 0.3 ? 63.17 : time < 0.39 ? 61.2 : 60.27);
		const { readings, weak } = frames(0.1, 0.7, line);
		// The frames kept the Eb until the C: the C is stamped half a window after it begins.
		const notes = [note(63, 17, 0.1, 0.39 + WINDOW / 2 - 0.1), note(60, 27, 0.39 + WINDOW / 2, 0.25)];
		const brief = findBriefNotes(readings, weak, notes);
		expect(brief).toHaveLength(1);
		expect(brief[0]).toMatchObject({ midi: 61, cents: 20 });
		expect(brief[0].onsetTime + brief[0].duration).toBeCloseTo(0.39 + WINDOW / 2, 5);
		// With the C stamped a frame early the Db stops where the C begins.
		const early = [notes[0], note(60, 27, notes[1].onsetTime - 0.03, 0.28)];
		const cut = findBriefNotes(readings, weak, early);
		expect(cut[0].onsetTime + cut[0].duration).toBeLessThanOrEqual(early[1].onsetTime + 1e-9);
	});

	it('ends one brief note where the next begins, so two near the holder\'s end both stand', () => {
		/** An Eb with an F and then a G inside it, 65 ms each, the Eb back for 20 ms of its stamped length. */
		const line = (time: number): number => (time < 0.3 ? 63.1 : time < 0.365 ? 65.05 : time < 0.43 ? 67.1 : 63.1);
		const { readings, weak } = frames(0.1, 0.6, line);
		// The holder ends under a window after either note, so each would run to its end.
		const holder = [note(63, 10, 0.1, 0.35)];
		const brief = findBriefNotes(readings, weak, holder);
		expect(brief.map((n) => n.midi)).toEqual([65, 67]);
		expect(brief[0].onsetTime + brief[0].duration).toBeCloseTo(brief[1].onsetTime, 9);
		expect(brief[1].onsetTime + brief[1].duration).toBeCloseTo(0.45, 9);
	});

	it('leaves a piece of the holder standing after it when a window or more of it is left', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const [f] = findBriefNotes(readings, weak, eb);
		expect(eb[0].onsetTime + eb[0].duration - (f.onsetTime + f.duration)).toBeGreaterThan(0.1);
	});

	it('reads nothing from frames that carry no fine track', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const bare = readings.map(({ finePitch: _p, fineLevel: _l, fineStep: _s, ...rest }) => rest);
		expect(findBriefNotes(bare, [], eb)).toEqual([]);
		expect(findBriefNotes(readings, weak, [])).toEqual([]);
	});
});

describe('settleShortNotePitches', () => {
	it('gives a short note the pitch the fine track holds through it', () => {
		// The F read from its blend frames as an E, 40 cents sharp.
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const notes = [note(63, 10, 0.1, 0.24), note(64, 40, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		const settled = settleShortNotePitches(readings, weak, notes);
		expect(settled.map((n) => n.midi)).toEqual([63, 65, 63]);
		expect(settled[1]).toMatchObject({ cents: 5, onsetTime: 0.34, duration: 0.08 });
		// The notes it did not touch are the same objects, and the input is not changed.
		expect(settled[0]).toBe(notes[0]);
		expect(notes[1].midi).toBe(64);
	});

	it('returns the same list when nothing is settled', () => {
		const { readings, weak } = frames(0.1, 0.6, () => 63.1);
		const notes = [note(63, 10, 0.1, 0.5)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
	});

	it('leaves a note of 0.2 s or more to its frames', () => {
		const { readings, weak } = frames(0.1, 0.9, withInner(65.05, 0.3));
		const notes = [note(63, 10, 0.1, 0.24), note(64, 40, 0.34, 0.3), note(63, 10, 0.64, 0.26)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
	});

	it('leaves a note alone when the plateau across it is mostly its neighbour\'s', () => {
		// A sliver stamped inside the long Eb before it: the Eb's plateau covers it, and is five times its length.
		const { readings, weak } = frames(0.1, 0.9, () => 63.1);
		const notes = [note(63, 10, 0.1, 0.3), note(64, -40, 0.4, 0.08), note(63, 10, 0.48, 0.42)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
	});

	it('leaves a note a whole tone or more from the plateau', () => {
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		const far = [note(63, 10, 0.1, 0.24), note(67, 0, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		expect(settleShortNotePitches(readings, weak, far)).toBe(far);
	});

	it('settles a ghost too: a dip read from its blend frames as the semitone below', () => {
		// The reference F as `findNeighbourDips` reads it at 6 of 21 phases: an E, 21–46 cents sharp, 130–150 ms long.
		const { readings, weak } = frames(0.1, 0.6, withInner(65.05, 0.065));
		for (const [cents, duration] of [[21, 0.13], [46, 0.15]]) {
			const ghost = [note(63, 10, 0.1, 0.23), { ...note(64, cents, 0.33, duration), ghost: true as const }, note(63, 10, 0.33 + duration, 0.1)];
			const settled = settleShortNotePitches(readings, weak, ghost);
			expect(settled[1], `${cents}`).toMatchObject({ midi: 65, cents: 5, ghost: true });
		}
	});

	it('leaves a note whose plateau stands in its own rounding band', () => {
		// The second C of the 2026-12-19 Sharp 9 Flat 9 Dom: read as a C#, 12 cents flat; the fine track holds 60.50.
		const { readings, weak } = frames(0.1, 0.6, (time) => (time >= 0.3 && time < 0.365 ? 60.5 : 62.13));
		const notes = [note(62, 13, 0.1, 0.24), note(61, -12, 0.34, 0.08), note(62, 13, 0.42, 0.18)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
		// At 60.3 the plateau is clear of the band, and the note is a C.
		const clear = frames(0.1, 0.6, (time) => (time >= 0.3 && time < 0.365 ? 60.3 : 62.13));
		expect(settleShortNotePitches(clear.readings, clear.weak, notes)[1]).toMatchObject({ midi: 60, cents: 30 });
	});

	it('settles neither of two notes beside each other that would both be given one pitch', () => {
		/** An Eb with an F in it twice, 90 ms each, a 20 ms chirp between them breaking the fine track. */
		const line = (time: number): number => (time < 0.3 ? 63.1 : time < 0.39 ? 65.05 : time < 0.41 ? 68 : time < 0.5 ? 65.05 : 63.1);
		const { readings, weak } = frames(0.1, 0.7, line);
		const before = note(63, 10, 0.1, 0.24);
		const after = note(63, 10, 0.54, 0.16);
		// The first F read from its blend frames as an E, the second as an F#.
		const first = note(64, 40, 0.34, 0.09);
		const second = note(66, -40, 0.45, 0.09);
		// Alone, each is settled on the F.
		expect(settleShortNotePitches(readings, weak, [before, first, after]).map((n) => n.midi)).toEqual([63, 65, 63]);
		expect(settleShortNotePitches(readings, weak, [before, second, after]).map((n) => n.midi)).toEqual([63, 65, 63]);
		// Together they would be two Fs with no attack between them: both stay as read.
		const notes = [before, first, second, after];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
	});

	it('leaves a note the plateau would give the pitch of the note beside it', () => {
		// 2026-12-19 archive survey, Chromatic Below Chord Tones: C# · C · C#, the C
		// 69 ms long and read 60.21, the bend down from the C# standing at 60.74 on the
		// fine track. Renamed, the take lost the C (13 of 13 saved, 12 at one phase).
		const { readings, weak } = frames(0.1, 0.6, (time) => (time >= 0.3 && time < 0.365 ? 60.74 : 61.25));
		const notes = [note(61, 25, 0.1, 0.24), note(60, 21, 0.34, 0.08), note(61, 25, 0.42, 0.18)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
		// The same plateau between two notes of another pitch is the note's own.
		const between = [note(63, 10, 0.1, 0.24), note(60, 21, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		const apart = frames(0.1, 0.6, (time) => (time >= 0.3 && time < 0.365 ? 60.74 : 63.1));
		expect(settleShortNotePitches(apart.readings, apart.weak, between)[1]).toMatchObject({ midi: 61, cents: -26 });
		// A note beside it that ended well before is not beside it.
		const after = [note(61, 10, 0, 0.1), note(60, 21, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		expect(settleShortNotePitches(apart.readings, apart.weak, after)[1]).toMatchObject({ midi: 61 });
	});

	it('leaves a note whose own frames read what the plateau reads', () => {
		// Same survey, Fats Navarro - Wail: a low E played half a semitone sharp, its
		// frames at 52.35-52.75 (named E, 48 cents sharp) and the fine track at 52.67.
		// The plateau is clear of the rounding band and tells nothing new: renamed F,
		// a take saved 16 of 16 read 15 at two phases of five.
		const { readings, weak } = frames(0.1, 0.6, withInner(64.67, 0.065));
		const sharp = [note(63, 10, 0.1, 0.24), note(64, 48, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		expect(settleShortNotePitches(readings, weak, sharp)).toBe(sharp);
		// Read 30 cents sharp by its frames, the same plateau corrects it by 0.37 st.
		const blend = [note(63, 10, 0.1, 0.24), note(64, 30, 0.34, 0.08), note(63, 10, 0.42, 0.18)];
		expect(settleShortNotePitches(readings, weak, blend)[1]).toMatchObject({ midi: 65, cents: -33 });
	});

	it('leaves a note the plateau covers less than two fifths of', () => {
		// A 65 ms plateau inside a note of 190 ms: the note is more than that plateau.
		const { readings, weak } = frames(0.1, 0.9, withInner(65.05, 0.065));
		const notes = [note(63, 10, 0.1, 0.2), note(64, 40, 0.3, 0.19), note(63, 10, 0.49, 0.4)];
		expect(settleShortNotePitches(readings, weak, notes)).toBe(notes);
	});
});

describe('segmentPerformance reads the fine track', () => {
	/**
	 * Frames that read the Eb throughout, as a window too long for the F does,
	 * over a fine track that holds the F for 65 ms.
	 */
	const capture = (): ReturnType<typeof frames> => frames(0.1, 0.6, withInner(65.05, 0.065), { frameAt: () => 63.1 });

	it('carves the brief note into the note that held it', () => {
		const { readings, weak } = capture();
		const { detected } = segmentPerformance({ readings, weakReadings: weak, workletOnsets: [0.1], duration: 0.62 });
		expect(detected.map((n) => n.midi)).toEqual([63, 65, 63]);
		expect(detected.map((n) => n.brief === true)).toEqual([false, true, false]);
		// The Eb's head ends where the F begins, and its tail starts where the F ends.
		expect(detected[0].onsetTime + detected[0].duration).toBeCloseTo(detected[1].onsetTime, 9);
		expect(detected[2].onsetTime).toBeCloseTo(detected[1].onsetTime + detected[1].duration, 9);
	});

	it('leaves the track unread for a caller that asks', () => {
		const { readings, weak } = capture();
		const { detected } = segmentPerformance({ readings, weakReadings: weak, workletOnsets: [0.1], duration: 0.62, briefNotes: false, settleShortNotes: false });
		expect(detected.map((n) => n.midi)).toEqual([63]);
	});

	it('adds brief notes and leaves pitches alone for a caller that asks, as the recorder does', () => {
		// Frames that read the F as an E for 80 ms, as its blend frames do, with an onset at its start.
		const blended = frames(0.1, 0.6, withInner(65.05, 0.065), { frameAt: (time) => (time >= 0.3 && time < 0.38 ? 64.4 : 63.1) });
		const window = { readings: blended.readings, weakReadings: blended.weak, workletOnsets: [0.1], duration: 0.62 };
		expect(segmentPerformance(window).detected.map((n) => n.midi)).toContain(65);
		const unsettled = segmentPerformance({ ...window, settleShortNotes: false }).detected;
		expect(unsettled.map((n) => n.midi)).toContain(64);
		expect(unsettled.map((n) => n.midi)).not.toContain(65);
		// The brief note of the capture above is still found.
		const { readings, weak } = capture();
		const found = segmentPerformance({ readings, weakReadings: weak, workletOnsets: [0.1], duration: 0.62, settleShortNotes: false }).detected;
		expect(found.map((n) => n.brief === true)).toEqual([false, true, false]);
	});

	it('the recorder asks for brief notes without the pitch rule', async () => {
		const { readFileSync } = await import('node:fs');
		const source = readFileSync(new URL('../../../src/lib/audio/record-transcription.ts', import.meta.url), 'utf8');
		expect(source).toMatch(/segmentPerformance\(\{[^}]*settleShortNotes: false/s);
		expect(source).not.toMatch(/briefNotes: false/);
	});
});
