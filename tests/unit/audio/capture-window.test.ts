import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	trimToPerformance,
	diagnosticsReplayFrame,
	durationThroughLastReading,
	LAST_READING_TAIL_SECONDS,
	rebaseToAnchor,
	dropSubFloorRuns,
	listeningDeadline,
	entranceListeningStart,
	ENTRANCE_AFTER_CALL_SECONDS,
	PERFORMANCE_PREROLL_SECONDS,
	PERFORMANCE_FLOOR_DB,
	READING_RUN_GAP_SECONDS,
	ANCHOR_EARLY_TOLERANCE_SECONDS
} from '$lib/audio/capture-window';
import { validateOnsets } from '$lib/audio/note-segmenter';
import type { PitchReading } from '$lib/audio/pitch-frame';
import type { StretchNotch } from '$lib/audio/level-notch';

function makeReading(midi: number, time: number, clarity = 0.95, rms = 0.1): PitchReading {
	return { midi, midiFloat: midi, cents: 0, clarity, time, frequency: 440, rms };
}

/** Readings every 1/60 s from `start` to `end`, all on one MIDI note. */
function run(midi: number, start: number, end: number, rms = 0.1): PitchReading[] {
	const out: PitchReading[] = [];
	for (let t = start; t < end; t += 1 / 60) out.push(makeReading(midi, t, 0.95, rms));
	return out;
}

/** A note at `peak` decaying geometrically to `floor` over [start, end). */
function decayingRun(midi: number, start: number, end: number, peak: number, floor: number): PitchReading[] {
	const out: PitchReading[] = [];
	const frames = Math.round((end - start) * 60);
	for (let i = 0; i < frames; i++) {
		const rms = peak * Math.pow(floor / peak, i / (frames - 1));
		out.push(makeReading(midi, start + i / 60, 0.95, rms));
	}
	return out;
}

/** The metronome's ringing tail: a confident, pure, −40 dB-ish trace. */
const RING_RMS = 0.0015;
/** A played note. */
const NOTE_RMS = 0.15;

describe('dropSubFloorRuns', () => {
	it('drops a confident run that never reaches performance level ahead of the note', () => {
		// A click's ringing tail reads as a confident pitch (clarity is
		// amplitude-invariant) at −40 dB, well under the −30 dB floor.
		const ring = run(61, 0.35, 0.67, RING_RMS);
		const note = run(60, 1.5, 2.5, NOTE_RMS);
		expect(dropSubFloorRuns([...ring, ...note])).toEqual(note);
	});

	it('drops a sub-floor run between two notes and after the last one', () => {
		const a = run(60, 0.3, 0.8, NOTE_RMS);
		const restRing = run(61, 1.0, 1.3, RING_RMS);
		const b = run(62, 1.6, 2.1, NOTE_RMS);
		const tailRing = run(61, 2.4, 2.7, RING_RMS);
		expect(dropSubFloorRuns([...a, ...restRing, ...b, ...tailRing])).toEqual([...a, ...b]);
	});

	it('keeps a note whole down to the bottom of its decay', () => {
		// The corpus tracks real decays to −46 dB; the segmenter's tiers were
		// tuned on those tails, so a run that reached performance level keeps
		// every reading, however quiet its end.
		const note = decayingRun(60, 0.5, 1.5, NOTE_RMS, 0.0005);
		expect(dropSubFloorRuns(note)).toBe(note);
	});

	it('does not split a decaying tail off at a short reading hole', () => {
		const loud = decayingRun(60, 0.5, 1.0, NOTE_RMS, 0.01);
		// Two frames of clarity dropout, then the tail continues under the floor.
		const holeEnd = loud[loud.length - 1].time + 3 / 60;
		const tail = run(60, holeEnd, holeEnd + 0.2, 0.002);
		expect(dropSubFloorRuns([...loud, ...tail])).toEqual([...loud, ...tail]);
	});

	it('splits at a hole longer than the run gap', () => {
		const loud = run(60, 0.5, 1.0, NOTE_RMS);
		const later = run(60, 1.0 + READING_RUN_GAP_SECONDS + 0.02, 1.4, 0.002);
		expect(dropSubFloorRuns([...loud, ...later])).toEqual(loud);
	});

	it('returns the same array when nothing is dropped', () => {
		const readings = [...run(60, 0.2, 0.7, NOTE_RMS), ...run(62, 1.0, 1.5, NOTE_RMS * 0.3)];
		expect(dropSubFloorRuns(readings)).toBe(readings);
	});

	it('keeps a soft note that is within the floor of the loudest', () => {
		// A ghost note 20 dB down is still the performance.
		const loud = run(60, 0.2, 0.7, NOTE_RMS);
		const ghost = run(62, 1.0, 1.3, NOTE_RMS * 0.1);
		expect(dropSubFloorRuns([...loud, ...ghost])).toEqual([...loud, ...ghost]);
	});

	it('keeps the loudest run of an all-quiet capture', () => {
		// Nothing was played: the floor is relative, so the loudest trace is
		// the performance by definition and the take scores as it did before.
		const ring = run(61, 0.35, 0.67, RING_RMS);
		expect(dropSubFloorRuns(ring)).toBe(ring);
	});

	it('passes an empty capture through', () => {
		const readings: PitchReading[] = [];
		expect(dropSubFloorRuns(readings)).toBe(readings);
	});

	it('sits between the deepest real decay tail and the loudest measured phantom', () => {
		// The 2026-09-03 tonic-turn take: click ring peaks at 0.0016 against a
		// 0.185 loudest reading (−41 dB); the corpus's softest real note peaks
		// ~15 dB under its take's loudest. −30 dB clears both by > 10 dB.
		expect(PERFORMANCE_FLOOR_DB).toBeLessThanOrEqual(-25);
		expect(PERFORMANCE_FLOOR_DB).toBeGreaterThanOrEqual(-36);
	});
});

describe('trimToPerformance', () => {
	it('anchors Fifth–Octave Resolve on the tenor in the actual live readings', () => {
		const take = JSON.parse(readFileSync(
			'tests/fixtures/recordings/2026-12-30-fifth-octave-resolve.json', 'utf8'
		));
		// These timestamps and levels came from the microphone during the take.
		// Listening began on a faint trace at 1.62 s, before the tenor.
		const readings = take.captureTiming.liveReadings.map(([time, pitch, rms]: number[]) =>
			makeReading(Math.round(pitch), time, 0.95, rms)
		);
		const frame = trimToPerformance(readings, take.captureTiming.liveOnsets, take.audio.duration);
		expect(frame.readings[0].midi).toBe(58);
		expect(frame.offset + frame.readings[0].time).toBeCloseTo(2.7573, 4);
	});

	it('drops an isolated call tail and a faint trace six frames before the answer on every phase', () => {
		const tail = run(63, 0, 0.24, 0.011);
		const trace = [makeReading(50, 154 / 60, 0.9, 0.004)];
		const answer = run(58, 160 / 60, 4, 0.2);
		const readings = [...tail, ...trace, ...answer];
		const other = readings.map(r => ({ ...r, time: r.time + 0.003 }));
		const result = trimToPerformance(readings, [0.1, 2.62], 5, undefined, [], undefined, [
			{ readings: other, weakReadings: [] }
		]);
		expect(result.offset).toBeCloseTo(160 / 60 - PERFORMANCE_PREROLL_SECONDS);
		expect(result.readings.map(r => r.midi)).toEqual(answer.map(r => r.midi));
		expect(result.alternates?.[0].readings[0].time).toBeCloseTo(PERFORMANCE_PREROLL_SECONDS + 0.003, 6);
		expect(result.workletOnsets).toEqual([2.62 - result.offset]);
	});

	it('preserves a soft first note unless it is already sounding at arm, short, faint and isolated', () => {
		const answer = run(58, 1.5, 2.5, 0.2);
		for (const first of [
			run(63, 0.4, 0.6, 0.011), // later entrance
			run(63, 0, 0.6, 0.011), // sustained
			run(63, 0, 0.24, 0.02), // 20 dB down
			run(63, 0, 0.24, 0.011).concat(run(65, 0.4, 0.7, 0.15)) // quick answer
		]) {
			expect(trimToPerformance([...first, ...answer], [], 3).readings[0].midi).toBe(63);
		}
	});

	it('discards alternate frames before the primary trim and keeps the boundary itself', () => {
		const readings = run(60, 2, 3);
		const offset = 2 - PERFORMANCE_PREROLL_SECONDS;
		const frames = [makeReading(61, 0.5), makeReading(62, offset), makeReading(63, 2)];
		const result = trimToPerformance(readings, [], 3.1, undefined, [], undefined,
			[{ readings: frames, weakReadings: frames }]);
		const expected = [{ ...frames[1], time: 0 }, { ...frames[2], time: 2 - offset }];
		expect(result.alternates).toEqual([{ readings: expected, weakReadings: expected }]);
	});

	it('leaves a capture that already starts at the performance untouched', () => {
		const readings = run(60, 0, 0.5);
		const result = trimToPerformance(readings, [0.02], 0.6);

		expect(result.offset).toBe(0);
		expect(result.readings).toBe(readings);
		expect(result.workletOnsets).toEqual([0.02]);
		expect(result.duration).toBe(0.6);
	});

	it('keeps exactly the pre-roll ahead of the first reading', () => {
		// User came in 2 s after the window was armed.
		const readings = run(60, 2.0, 3.0);
		const result = trimToPerformance(readings, [1.99], 3.1);

		expect(result.offset).toBeCloseTo(2.0 - PERFORMANCE_PREROLL_SECONDS, 10);
		expect(result.readings[0].time).toBeCloseTo(PERFORMANCE_PREROLL_SECONDS, 10);
		expect(result.duration).toBeCloseTo(3.1 - result.offset, 10);
	});

	it('keeps the attack onset that sits inside the pre-roll', () => {
		// The worklet fires on the attack ~90 ms before pitch turns confident —
		// the exact evidence the old trigger-armed capture threw away.
		const readings = run(60, 2.0, 3.0);
		const result = trimToPerformance(readings, [1.91], 3.1);

		expect(result.workletOnsets).toHaveLength(1);
		expect(result.workletOnsets[0]).toBeCloseTo(1.91 - result.offset, 10);
		// Still ahead of the first confident reading, as it was in the capture.
		expect(result.workletOnsets[0]).toBeLessThan(result.readings[0].time);
	});

	it('drops onsets that fall in the discarded lead-in', () => {
		const readings = run(60, 2.0, 3.0);
		// A stray click 1.5 s before the user came in — outside the pre-roll.
		const result = trimToPerformance(readings, [0.5, 1.95], 3.1);

		expect(result.workletOnsets).toHaveLength(1);
		expect(result.workletOnsets[0]).toBeCloseTo(1.95 - result.offset, 10);
	});

	it('never rebases a reading to a negative time', () => {
		const readings = run(60, 2.0, 3.0);
		const result = trimToPerformance(readings, [], 3.1);

		for (const r of result.readings) expect(r.time).toBeGreaterThanOrEqual(0);
	});

	it('preserves reading spacing and every non-time field', () => {
		const readings = run(60, 2.0, 2.2);
		const result = trimToPerformance(readings, [], 2.3);

		for (let i = 0; i < readings.length; i++) {
			expect(result.readings[i].time).toBeCloseTo(readings[i].time - result.offset, 10);
			expect(result.readings[i].midi).toBe(readings[i].midi);
			expect(result.readings[i].clarity).toBe(readings[i].clarity);
			expect(result.readings[i].rms).toBe(readings[i].rms);
		}
	});

	it('leaves a silent capture alone so its bleed window still covers the take', () => {
		const result = trimToPerformance([], [0.4, 0.9], 4.0);

		expect(result.offset).toBe(0);
		expect(result.readings).toEqual([]);
		expect(result.workletOnsets).toEqual([0.4, 0.9]);
		expect(result.duration).toBe(4.0);
	});

	it('does not trim when the lead-in is shorter than the pre-roll', () => {
		const readings = run(60, 0.2, 1.0);
		const result = trimToPerformance(readings, [], 1.1);

		expect(result.offset).toBe(0);
		expect(result.readings[0].time).toBeCloseTo(0.2, 10);
	});

	it('is idempotent — trimming an already-trimmed capture is a no-op', () => {
		const once = trimToPerformance(run(60, 2.0, 3.0), [1.95], 3.1);
		const twice = trimToPerformance(once.readings, once.workletOnsets, once.duration);

		expect(twice.offset).toBe(0);
		expect(twice.readings).toBe(once.readings);
		expect(twice.duration).toBe(once.duration);
	});

	it('rebases the weak readings with the confident ones and drops those in the lead-in', () => {
		const readings = run(60, 2.0, 3.0);
		const weak: PitchReading[] = [
			{ ...makeReading(61, 0.8, 0.6), weak: true },
			{ ...makeReading(61, 2.5, 0.6), weak: true }
		];
		const result = trimToPerformance(readings, [], 3.1, undefined, weak);

		expect(result.weakReadings).toHaveLength(1);
		expect(result.weakReadings[0].time).toBeCloseTo(2.5 - result.offset, 10);
		expect(result.weakReadings[0].clarity).toBe(0.6);
	});

	it('hands the weak readings back untouched when nothing is trimmed', () => {
		const weak: PitchReading[] = [{ ...makeReading(61, 0.25, 0.6), weak: true }];
		expect(trimToPerformance(run(60, 0, 0.5), [], 0.6, undefined, weak).weakReadings).toBe(weak);
		expect(trimToPerformance([], [], 0.6, undefined, weak).weakReadings).toBe(weak);
	});

	it('defaults the weak readings to none', () => {
		expect(trimToPerformance(run(60, 2.0, 3.0), [], 3.1).weakReadings).toEqual([]);
	});

	it('rebases the sample notches with the onsets and drops those in the lead-in', () => {
		/** A clear tongued notch at `time`. */
		const notch = (time: number): StretchNotch => ({
			time, depth: 7, width: 0.04, step: 0, level: 0, toneBefore: 0.99, toneAfter: 0.99,
			transient: 0.98, transientBase: 0.99, stretchEnd: time + 0.4
		});
		const result = trimToPerformance(run(60, 2.0, 3.0), [], 3.1, undefined, [], [notch(0.8), notch(2.5)]);

		expect(result.notches).toHaveLength(1);
		expect(result.notches![0].time).toBeCloseTo(2.5 - result.offset, 10);
		expect(result.notches![0].stretchEnd).toBeCloseTo(2.9 - result.offset, 10);
		expect(result.notches![0].depth).toBe(7);
	});

	it('hands the sample notches back untouched when nothing is trimmed, and none when none came', () => {
		const notches: StretchNotch[] = [];
		expect(trimToPerformance(run(60, 0, 0.5), [], 0.6, undefined, [], notches).notches).toBe(notches);
		expect(trimToPerformance(run(60, 2.0, 3.0), [], 3.1).notches).toBeUndefined();
	});

	it('anchors the pre-roll on the first performance-level reading, not a click ring', () => {
		// The 2026-09-03 tonic-turn shape: the metronome's ringing tail reads
		// as a confident pitch 1.2 s before the user comes in. Anchoring on it
		// put the real first note at 1.6 s and DTW matched three phantom
		// notes against the expected line.
		const ring = run(61, 0.35, 0.67, RING_RMS);
		const note = run(60, 2.0, 3.0, NOTE_RMS);
		const result = trimToPerformance([...ring, ...note], [0.25, 1.91], 3.1);

		expect(result.offset).toBeCloseTo(2.0 - PERFORMANCE_PREROLL_SECONDS, 10);
		expect(result.readings).toHaveLength(note.length);
		expect(result.readings[0].midi).toBe(60);
		expect(result.readings[0].time).toBeCloseTo(PERFORMANCE_PREROLL_SECONDS, 10);
		// The click's onset sat in the discarded lead-in; the attack survives.
		expect(result.workletOnsets).toEqual([expect.closeTo(1.91 - result.offset, 10)]);
	});

	it('drops a sub-floor run after the performance without moving the origin', () => {
		const note = run(60, 0.2, 1.0, NOTE_RMS);
		const ring = run(61, 1.4, 1.7, RING_RMS);
		const result = trimToPerformance([...note, ...ring], [0.19], 2.0);

		expect(result.offset).toBe(0);
		expect(result.readings).toEqual(note);
		expect(result.duration).toBe(2.0);
	});

	it('leaves a dropped ring\'s click onset with nothing to validate it — the run gap and the detector lag together exceed the validation window', () => {
		// The nearest a following note can sit to a click whose ring was
		// dropped: the ring's first confident reading arrives one analyser
		// window (~0.1 s) after the click, the run is a single frame, and the
		// note's first reading lands just past the run gap. The click onset
		// itself survives the trim (it is not in the lead-in), but no kept
		// reading falls inside `validateOnsets`' 0.15 s window after it, so the
		// segmenter never adopts the click time as the note's start — dropping
		// the ring's readings cannot hand its onset to the next note. A note
		// any closer shares the ring's run, which then peaks at the note's
		// level and is kept whole. Pins the arithmetic: raise
		// READING_RUN_GAP_SECONDS or the validation window and this trips.
		const detectorLag = 0.1;
		const click = 5.0;
		const ringStart = click + detectorLag;
		const ring = run(60, ringStart, ringStart + 1 / 60, RING_RMS);
		const noteStart = ringStart + 1 / 60 + READING_RUN_GAP_SECONDS + 0.001;
		const note = run(67, noteStart, noteStart + 0.5, NOTE_RMS);
		const first = run(64, 0.5, 1.0, NOTE_RMS);
		const readings = [...first, ...ring, ...note];

		const trimmed = trimToPerformance(readings, [0.4, click, noteStart - 0.02], noteStart + 1);

		expect(trimmed.readings.some((r) => r.rms === RING_RMS)).toBe(false);
		const clickRebased = click - trimmed.offset;
		expect(trimmed.workletOnsets.some((t) => Math.abs(t - clickRebased) < 1e-9)).toBe(true);
		const validated = validateOnsets(trimmed.workletOnsets, trimmed.readings);
		expect(validated.some((t) => Math.abs(t - clickRebased) < 1e-9)).toBe(false);
		expect(validated.some((t) => Math.abs(t - (noteStart - 0.02 - trimmed.offset)) < 1e-9)).toBe(true);
	});

	it('holds the pre-roll clear of the detection lag it exists to undo', () => {
		// One analyser window (4096/44100 ≈ 93 ms) plus a rAF tick, and clear of
		// the ~250 ms where DTW alignment starts flipping. See capture-window.ts.
		expect(PERFORMANCE_PREROLL_SECONDS).toBeGreaterThan(4096 / 44100 + 1 / 60);
		expect(PERFORMANCE_PREROLL_SECONDS).toBeLessThan(0.5);
	});
});

describe('diagnosticsReplayFrame', () => {
	/**
	 * A replayed window whose first note starts well past the pre-roll, with a
	 * click ring ahead of it — the shape `trimToPerformance` both gates and
	 * trims. A lick-practice window opens on a bar line and the player may
	 * enter late (a pickup rest, a slow entry), so this is an ordinary take.
	 */
	function lateEntryReplay() {
		const ring = run(61, 0.2, 0.5, RING_RMS);
		const note = run(60, 1.5, 2.5, NOTE_RMS);
		return {
			readings: [...ring, ...note],
			weakReadings: [{ ...makeReading(59, 0.9, 0.6), weak: true }] as PitchReading[],
			onsets: [0.15, 1.42],
			duration: 2.8
		};
	}

	it('trims an ear-training take exactly as its scoring path does', () => {
		const raw = lateEntryReplay();
		const frame = diagnosticsReplayFrame('ear-training', raw);

		expect(frame).toEqual(
			trimToPerformance(raw.readings, raw.onsets, raw.duration, undefined, raw.weakReadings)
		);
		expect(frame.offset).toBeCloseTo(1.5 - PERFORMANCE_PREROLL_SECONDS, 10);
	});

	it('carries a replay\'s sample notches into the frame, trimmed with an ear-training take, and gives lick practice none', () => {
		const notch: StretchNotch = {
			time: 2.0, depth: 7, width: 0.04, step: 0, level: 0, toneBefore: 0.99, toneAfter: 0.99,
			transient: 0.98, transientBase: 0.99, stretchEnd: 2.4
		};
		const raw = { ...lateEntryReplay(), notches: [notch] };
		const trimmed = diagnosticsReplayFrame('ear-training', raw);
		expect(trimmed.notches![0].time).toBeCloseTo(2.0 - trimmed.offset, 10);
		expect(diagnosticsReplayFrame(undefined, raw).notches).toEqual([notch]);
		// Lick practice scores its live frames and never held the samples.
		expect(diagnosticsReplayFrame('lick-practice', raw).notches).toBeUndefined();
	});

	it('replays a lick-practice take untrimmed and ungated — its close path segments the raw window', () => {
		const raw = lateEntryReplay();
		// The trim would have moved this take: the test is meaningless otherwise.
		expect(trimToPerformance(raw.readings, raw.onsets, raw.duration).offset).toBeGreaterThan(0);

		const frame = diagnosticsReplayFrame('lick-practice', raw);

		expect(frame.offset).toBe(0);
		expect(frame.readings).toBe(raw.readings);
		expect(frame.weakReadings).toBe(raw.weakReadings);
		expect(frame.workletOnsets).toBe(raw.onsets);
	});

	it('segments a lick-practice take over its close path\'s duration, not the blob\'s', () => {
		// The close path ends the window a tail past the last reading; the
		// blob runs on to wherever the recorder stopped, and the last note's
		// segment ends at whichever the segmenter is handed.
		const raw = lateEntryReplay();
		const last = raw.readings[raw.readings.length - 1];
		expect(raw.duration).toBeGreaterThan(last.time + LAST_READING_TAIL_SECONDS);

		const frame = diagnosticsReplayFrame('lick-practice', raw);

		expect(frame.duration).toBe(last.time + LAST_READING_TAIL_SECONDS);
		expect(frame.duration).toBe(durationThroughLastReading(raw.readings));
	});

	it('gives a lick-practice take with no readings no duration, as its close path does', () => {
		const frame = diagnosticsReplayFrame('lick-practice', { ...lateEntryReplay(), readings: [] });
		expect(frame.duration).toBe(0);
	});

	it('leaves a recording with no stated source untrimmed, over the blob\'s duration', () => {
		const raw = lateEntryReplay();
		for (const source of [null, undefined]) {
			const frame = diagnosticsReplayFrame(source, raw);
			expect(frame.offset).toBe(0);
			expect(frame.readings).toBe(raw.readings);
			expect(frame.duration).toBe(raw.duration);
		}
	});
});

describe('durationThroughLastReading', () => {
	it('ends a live capture one tail past its last reading', () => {
		const readings = [makeReading(60, 0.2), makeReading(62, 0.73)];
		expect(durationThroughLastReading(readings)).toBe(0.73 + LAST_READING_TAIL_SECONDS);
	});

	it('is zero for a capture with no readings', () => {
		expect(durationThroughLastReading([])).toBe(0);
	});

	it('keeps the tail at the 0.1 s the scored flows were tuned with', () => {
		expect(LAST_READING_TAIL_SECONDS).toBe(0.1);
	});
});

describe('rebaseToAnchor', () => {
	it('discards the count-in and re-origins the take on the anchor', () => {
		// Detector running from the top of a 2-bar count-in; entrance at 4.8 s.
		const readings = [...run(64, 1.0, 1.5), ...run(60, 5.0, 6.0)];
		const result = rebaseToAnchor(readings, [1.02, 5.01], 4.8);

		expect(result.readings[0].midi).toBe(60);
		expect(result.readings[0].time).toBeCloseTo(5.0 - 4.8, 10);
		expect(result.workletOnsets).toEqual([expect.closeTo(0.21, 10)]);
	});

	it('keeps an attack just ahead of the anchor at a negative time', () => {
		// An on-the-downbeat entrance: the worklet fires on the transient a
		// hair before the scheduled beat. Kept, not clipped — the quantizer
		// clamps it to beat 0.
		const readings = run(60, 4.78, 5.5);
		const result = rebaseToAnchor(readings, [4.75], 4.8);

		expect(result.workletOnsets).toEqual([expect.closeTo(-0.05, 10)]);
		expect(result.readings[0].time).toBeCloseTo(-0.02, 10);
	});

	it('drops events beyond the early tolerance', () => {
		const readings = run(60, 5.0, 5.5);
		const early = 4.8 - ANCHOR_EARLY_TOLERANCE_SECONDS - 0.01;
		const result = rebaseToAnchor(readings, [early, 5.02], 4.8);

		expect(result.workletOnsets).toHaveLength(1);
		expect(result.workletOnsets[0]).toBeCloseTo(0.22, 10);
	});

	it('lands an event exactly on the anchor at time zero', () => {
		const result = rebaseToAnchor([makeReading(60, 4.8)], [4.8], 4.8);

		expect(result.readings[0].time).toBe(0);
		expect(result.workletOnsets).toEqual([0]);
	});

	it('passes empty captures through', () => {
		expect(rebaseToAnchor([], [], 4.8)).toEqual({ readings: [], workletOnsets: [] });
	});

	it('keeps the tolerance above attack scale and under a beat at 240 BPM', () => {
		expect(ANCHOR_EARLY_TOLERANCE_SECONDS).toBeGreaterThan(0.08);
		expect(ANCHOR_EARLY_TOLERANCE_SECONDS).toBeLessThan(60 / 240);
	});

	it('honors an explicit tolerance argument', () => {
		// The same event survives a wide tolerance and is dropped by a tight
		// one — pins that the parameter actually reaches the cutoff.
		const readings = run(60, 4.7, 5.0);
		const wide = rebaseToAnchor(readings, [4.7], 4.8, 0.2);
		const tight = rebaseToAnchor(readings, [4.7], 4.8, 0.05);

		expect(wide.workletOnsets).toEqual([expect.closeTo(-0.1, 10)]);
		expect(tight.workletOnsets).toHaveLength(0);
		expect(tight.readings.length).toBeGreaterThan(0);
		expect(tight.readings.length).toBeLessThan(wide.readings.length);
		expect(Math.min(...tight.readings.map((r) => r.time))).toBeGreaterThanOrEqual(-0.05 - 1e-9);
	});
});

describe('listeningDeadline', () => {
	it('times the take from the first note at performance level, not from a faint trace before it', () => {
		const ring = run(46, 0.37, 0.48, 0.002);
		const note = run(72, 1.95, 2.3, 0.2);
		expect(listeningDeadline([...ring, ...note], 3.6)).toBeCloseTo(1.95 + 3.6, 6);
	});

	it('times the take from its first reading while nothing louder has been heard', () => {
		const ring = run(46, 0.37, 0.48, 0.002);
		expect(listeningDeadline(ring, 3.6)).toBeCloseTo(0.37 + 3.6, 6);
	});

	it('does not move when a later note is louder than a played first note', () => {
		const soft = run(72, 0.5, 0.9, 0.05);
		const loud = run(75, 1.2, 1.6, 0.3);
		expect(listeningDeadline([...soft, ...loud], 3.6)).toBeCloseTo(0.5 + 3.6, 6);
	});

	it('is null with no readings', () => {
		expect(listeningDeadline([], 3.6)).toBeNull();
	});

	// Since 2026-12-19 the capture can open on the call's own last note. Through
	// speakers it reads 26 to 31 dB under the player, inside the 30 dB floor on
	// a quieter take, so it is kept, and it is the capture's first reading.
	it('counts from the player and not from the call\'s tail, given when the entrance was listened for', () => {
		const tail = run(65, 0, 0.3, 0.008);
		const trace = run(46, 0.95, 1.05, 0.002);
		const player = run(58, 2.62, 3.4, 0.16);
		const readings = [...tail, ...trace, ...player];
		// Unaware of the entrance, the count starts at the arm instant: a take
		// that a trace began at 0.95 s would end at 4.55 s, inside the line of a
		// player who came in at 2.62 s and plays to 5.0 s.
		expect(listeningDeadline(readings, 3.6)).toBeCloseTo(0 + 3.6, 6);
		expect(listeningDeadline(readings, 3.6, 0.8925)).toBeCloseTo(2.62 + 3.6, 6);
		// With nothing heard since, there is nothing to count from.
		expect(listeningDeadline(tail, 3.6, 0.8925)).toBeNull();
	});

	// 2026-12-18 Root Climb (soprano, 100 BPM, one bar): the band's decay read as
	// a confident pitch 0.09 s after the window opened, at 1% of the level of the
	// notes. The take's 3.6 s were counted from there, the player came in at
	// 1.95 s, and the recording stopped at 3.69 s inside the fourth note of five.
	it('2026-12-18 Root Climb: the window outlasts a line entered 1.9 s after a faint trace', () => {
		const take = JSON.parse(
			readFileSync('tests/fixtures/capture-windows/2026-12-18-root-climb.json', 'utf8')
		) as { tempo: number; phraseBars: number; recordedSeconds: number; liveReadings: number[][] };
		const beat = 60 / take.tempo;
		const allowed = take.phraseBars * 4 * beat + 2 * beat;
		const readings = take.liveReadings.map(([time, midiFloat, rms]) =>
			makeReading(Math.round(midiFloat), time, 0.95, rms)
		);
		const entry = readings.find((r) => r.rms > 0.05)!.time;
		// The trace alone starts the count, as it did that day.
		const trace = readings.filter((r) => r.time < 1);
		expect(listeningDeadline(trace, allowed)!).toBeLessThan(take.recordedSeconds + 0.01);
		// Once the horn is heard, the count is from the horn.
		expect(listeningDeadline(readings, allowed)).toBeCloseTo(entry + allowed, 6);
		expect(listeningDeadline(readings, allowed)!).toBeGreaterThan(take.recordedSeconds + 1.5);
	});
});

describe('entranceListeningStart', () => {
	it('is the capture\'s first instant when the call was over before the window opened', () => {
		// A call that leaves a beat and a half or more of its bar: the window
		// opens a beat after its last note, as it did before 2026-12-19.
		expect(entranceListeningStart(-0.07)).toBe(0);
		expect(entranceListeningStart(-1.2)).toBe(0);
	});

	it('is the capture\'s first instant with no call to wait out', () => {
		expect(entranceListeningStart(null)).toBe(0);
	});

	it('waits until the call is over, and as long again as the window used to take to open', () => {
		expect(entranceListeningStart(0.9)).toBeCloseTo(0.9 + ENTRANCE_AFTER_CALL_SECONDS, 9);
		// The 651 Ear Training takes saved before 2026-12-19 opened 0.051–0.127 s
		// after the call was over (median 0.068 s).
		expect(ENTRANCE_AFTER_CALL_SECONDS).toBeGreaterThanOrEqual(0.05);
		expect(ENTRANCE_AFTER_CALL_SECONDS).toBeLessThanOrEqual(0.13);
	});

	// 2026-12-22 UTC Pent 1-3-5 Up / Half Then Quarters (tenor, 100 BPM, one bar:
	// half, quarter, quarter, the last note held to the bar line). Since
	// 2026-12-19 the window opens half a beat before the answer's downbeat, so
	// here it opened 0.22 s before the bar line with the call's F4 still coming
	// out of the speakers. The detector read that F4 at once (rms 0.008, 30 dB
	// under the horn), which began the take. The tail faded at 0.30 s, the 2 s
	// silence limit ended the take at 2.30 s, and the player, who answers a bar
	// later about half the time, came in at about 2.6 s. Saved: 1 of 3, the one
	// note "hit" being the app's own.
	describe('2026-12-22 Pent 1-3-5 Up: the call\'s last note through the speakers', () => {
		const take = JSON.parse(
			readFileSync('tests/fixtures/capture-windows/2026-12-22-pent-1-3-5-up.json', 'utf8')
		) as { tempo: number; recordedSeconds: number; armTransportSeconds: number; liveReadings: number[][] };
		const beat = 60 / take.tempo;
		const bar = 4 * beat;
		const readings = take.liveReadings.map(([time, midiFloat, rms]) =>
			makeReading(Math.round(midiFloat), time, 0.9, rms)
		);
		// The call fills its bar, so it is over a beat after the bar line the
		// window opened ahead of.
		const barLine = Math.ceil(take.armTransportSeconds / bar) * bar - take.armTransportSeconds;
		const listenFrom = entranceListeningStart(barLine + beat);

		it('the window opened before the bar line, with the call still sounding', () => {
			expect(barLine).toBeCloseTo(0.2225, 3);
			expect(readings[0].time).toBe(0);
			expect(Math.max(...readings.map((r) => r.rms))).toBeLessThan(0.01);
		});

		it('what happened: the silence limit ended the take two seconds after the tail, before the next downbeat', () => {
			const lastTail = readings.at(-1)!.time;
			expect(lastTail).toBeCloseTo(0.296, 3);
			expect(take.recordedSeconds).toBeGreaterThan(lastTail + 2 - 0.01);
			expect(take.recordedSeconds).toBeLessThan(lastTail + 2 + 0.02);
			expect(take.recordedSeconds).toBeLessThan(barLine + bar);
		});

		it('no reading of the tail can begin a take', () => {
			expect(listenFrom).toBeCloseTo(barLine + beat + ENTRANCE_AFTER_CALL_SECONDS, 9);
			expect(readings).toHaveLength(19);
			expect(readings.filter((r) => r.time >= listenFrom)).toEqual([]);
		});

		it('a player who comes in a bar later is still awaited, and one on the downbeat is heard within a beat', () => {
			// Nothing in the capture began a take, so there is no silence count to
			// run out before the downbeat after next.
			expect(listenFrom).toBeLessThan(barLine + bar);
			// On the downbeat: the take begins at the first reading once the call
			// is over. The capture has run since the window opened, so the attack
			// is in the recording either way.
			expect(listenFrom - barLine).toBeLessThanOrEqual(beat + 0.13);
		});
	});

	// The limit of a rule that goes by time: an answer given up inside the beat
	// after a call held to its bar line is over before the entrance is listened
	// for, so it begins no take and the page goes on waiting, as it did before
	// 2026-12-19 (the window opened a beat after the bar line then). It stays in
	// the capture, and in the take that begins when the player plays again. An
	// answer played in time ends late in its bar, as its call did.
	it('an answer that starts and stops inside the beat after the call begins no take, and one played in time does', () => {
		const beat = 0.6;
		const listenFrom = entranceListeningStart(0.2225 + beat);
		const givenUp = run(58, 0.35, 0.2225 + 0.5, 0.3);
		expect(givenUp.length).toBeGreaterThan(10);
		expect(givenUp.filter((r) => r.time >= listenFrom)).toEqual([]);
		// Half, quarter, quarter from the downbeat: the last note sounds to the
		// end of the bar.
		const inTime = run(58, 0.35, 0.2225 + 4 * beat, 0.3);
		const first = inTime.find((r) => r.time >= listenFrom)!;
		expect(first.time - listenFrom).toBeLessThan(1 / 60 + 1e-9);
	});

	it('2026-12-18 Root Climb: a window that opened after the call was over listens from its first instant', () => {
		// Opened 0.07 s after the call was over, as every window did then.
		expect(entranceListeningStart(-0.07)).toBe(0);
	});
});
