import { describe, it, expect } from 'vitest';
import {
	segmentNotes,
	resolveOnsets,
	mergeSamePitchWithoutAttack,
	mergeOctaveBoundariesWithoutAttack,
	getMetronomeBleedOnsets,
	validateOnsets,
	foldTwelfthUpLockRuns, foldOctaveUpLockRuns
} from '$lib/audio/note-segmenter';
import type { PitchReading } from '$lib/audio/pitch-detector';
import type { DetectedNote } from '$lib/types/audio';

function makeReading(midi: number, time: number, cents = 0, clarity = 0.95): PitchReading {
	return { midi, midiFloat: midi + cents / 100, cents, clarity, time, frequency: 440, rms: 0.1 };
}

describe('segmentNotes', () => {
	/** A short D whose raw fundamental settles before its octave stabilizer. */
	function shortD(confirmedLower = false): PitchReading[] {
		return Array.from({ length: 8 }, (_, i) => ({
			...makeReading(i < 6 ? 50 : 62, i / 60),
			warmup: i < 3 && !confirmedLower,
			frequency: i < 3 ? 146.83 : 293.66
		}));
	}

	it('uses the settled raw octave when warmup and inertia outvote a short note', () => {
		expect(segmentNotes(shortD(), [0], 0.2).map((n) => n.midi)).toEqual([62]);
	});

	it('retains a confirmed lower octave even when a brief upper tail has more raw frames', () => {
		expect(segmentNotes(shortD(true), [0], 0.2).map((n) => n.midi)).toEqual([50]);
	});

	it('segments readings at onset boundaries', () => {
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(64, 0.5),
			makeReading(64, 0.6),
			makeReading(64, 0.7),
			makeReading(64, 0.8)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0);

		expect(notes).toHaveLength(2);
		expect(notes[0].midi).toBe(60);
		expect(notes[0].onsetTime).toBe(0.0);
		expect(notes[0].duration).toBeCloseTo(0.5);
		expect(notes[1].midi).toBe(64);
		expect(notes[1].onsetTime).toBe(0.5);
		expect(notes[1].duration).toBeCloseTo(0.5);
	});

	it('uses clarity-weighted pitch-class vote for outlier robustness', () => {
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(72, 0.15), // outlier: different pitch class (C5 vs C4)
			makeReading(60, 0.2),
			makeReading(60, 0.3)
		];
		const notes = segmentNotes(readings, [0.0], 0.5);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(60); // C4 wins pitch-class vote
	});

	it('picks the octave with most weight among matching pitch classes', () => {
		// All same pitch class (C), mixed octaves. The sustained octave
		// should win over a subharmonic glitch.
		const readings: PitchReading[] = [
			makeReading(48, 0.0, 0, 0.85), // C3 subharmonic — lower clarity
			makeReading(60, 0.1), // C4 — high clarity
			makeReading(60, 0.2),
			makeReading(60, 0.3),
			makeReading(60, 0.4)
		];
		const notes = segmentNotes(readings, [0.0], 0.5);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(60);
	});

	it('down-weights warmup-flagged readings', () => {
		// A steady C4 with a single high-clarity C5 marked as warmup. Warmup
		// weight (0.25x) should prevent it from dominating the short stable
		// section.
		const readings: PitchReading[] = [
			{ ...makeReading(72, 0.0), warmup: true },
			{ ...makeReading(72, 0.02), warmup: true },
			makeReading(60, 0.1),
			makeReading(60, 0.15),
			makeReading(60, 0.2),
			makeReading(60, 0.25)
		];
		const notes = segmentNotes(readings, [0.0], 0.4);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(60);
	});

	it('treats all readings as one note when no onsets', () => {
		const readings: PitchReading[] = [
			makeReading(67, 0.1),
			makeReading(67, 0.2),
			makeReading(67, 0.3)
		];
		const notes = segmentNotes(readings, [], 0.5);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(67);
	});

	it('filters notes shorter than minNoteDuration', () => {
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.03),
			makeReading(60, 0.05),
			makeReading(64, 0.11), // short segment
			makeReading(67, 0.25),
			makeReading(67, 0.30),
			makeReading(67, 0.35)
		];
		const onsets = [0.0, 0.1, 0.15];
		const notes = segmentNotes(readings, onsets, 0.4, 0.08);

		// First: 0.0 to 0.1 = 0.10s (kept), Second: 0.1 to 0.15 = 0.05s (filtered), Third: 0.15 to 0.4 = 0.25s (kept)
		expect(notes).toHaveLength(2);
		expect(notes[0].midi).toBe(60);
		expect(notes[1].midi).toBe(67);
	});

	it('returns empty for no readings', () => {
		expect(segmentNotes([], [0.0, 0.5], 1.0)).toEqual([]);
	});

	it('skips stale readings after onset (FFT lag)', () => {
		// Simulates D→F transition: onset fires at 0.5s but the FFT buffer
		// still contains D audio, so readings at 0.50–0.57 report D (midi 62).
		// The guard window (80ms) should skip those stale readings.
		const readings: PitchReading[] = [
			// First note: D
			makeReading(62, 0.0),
			makeReading(62, 0.1),
			makeReading(62, 0.2),
			makeReading(62, 0.3),
			// Second note onset at 0.5 — stale D readings from FFT lag
			makeReading(62, 0.50),
			makeReading(62, 0.53),
			makeReading(62, 0.57),
			// Clean F readings after FFT buffer fills
			makeReading(65, 0.59),
			makeReading(65, 0.65),
			makeReading(65, 0.70),
			makeReading(65, 0.80),
			makeReading(65, 0.90)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0);

		expect(notes).toHaveLength(2);
		expect(notes[0].midi).toBe(62); // D
		expect(notes[1].midi).toBe(65); // F, not D
	});

	it('falls back to unguarded for very short segments', () => {
		// A very short note where all readings fall within the 80ms guard window.
		// The fallback should use them rather than dropping the segment.
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(65, 0.50),
			makeReading(65, 0.53),
			makeReading(65, 0.56)
		];
		const onsets = [0.0, 0.5];
		// Second segment: 0.5–0.6, all readings at 0.50–0.56 are within
		// the 80ms guard, but fallback preserves them.
		const notes = segmentNotes(readings, onsets, 0.6);

		expect(notes).toHaveLength(2);
		expect(notes[1].midi).toBe(65);
	});

	it('drops segments with a single stray reading (no fallback from 1 frame)', () => {
		// First segment: 4 readings (kept via full vote).
		// Second segment: 1 post-guard reading — the short-note fallback
		// requires at least 2 to avoid inventing phantom notes.
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(60, 0.3),
			makeReading(64, 0.65)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(60);
	});

	it('rescues short notes via the highest-clarity fallback (4d)', () => {
		// Second segment has 2 readings — below default minReadings=3 but
		// above the fallback's minimum. Fallback picks the highest-clarity
		// reading and flags lower confidence via halved clarity.
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(60, 0.3),
			makeReading(64, 0.60, 0, 0.90),
			makeReading(64, 0.65, 0, 0.95)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0);

		expect(notes).toHaveLength(2);
		expect(notes[1].midi).toBe(64);
		// Fallback halves reported clarity as an uncertainty flag.
		expect(notes[1].clarity).toBeCloseTo(0.95 * 0.5, 5);
	});

	it('keeps segments with few readings when minReadings is lowered', () => {
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(64, 0.60),
			makeReading(64, 0.65)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0, 0.05, 0.08, 1);

		expect(notes).toHaveLength(2);
		expect(notes[1].midi).toBe(64);
	});

	it('includes cents deviation from median matching readings', () => {
		const readings: PitchReading[] = [
			makeReading(60, 0.0, 10),
			makeReading(60, 0.1, 15),
			makeReading(60, 0.2, 20)
		];
		const notes = segmentNotes(readings, [0.0], 0.5);

		expect(notes[0].cents).toBe(15); // median of [10, 15, 20]
	});

	it('collapses short octave-artifact sub-segments at legato transitions', () => {
		// Reproduces the A3→C3→C4 failure: one onset (legato transition),
		// A3 sustained, a brief C3 subharmonic glitch, then C4. The C3 run
		// is exactly 12 semitones below C4 and ~0.12 s long — it should be
		// absorbed into the C4 sub-segment, not emitted as its own note.
		const readings: PitchReading[] = [];
		// A3 sustained from 1.25 to 3.08 at ~60fps (16ms steps)
		for (let t = 1.25; t < 3.08; t += 0.016) readings.push(makeReading(57, t));
		// C3 glitch for ~0.12 s (3 frames — exactly PITCH_CHANGE_MIN_HOLD)
		readings.push(makeReading(48, 3.08, 0, 0.93));
		readings.push(makeReading(48, 3.12, 0, 0.93));
		readings.push(makeReading(48, 3.16, 0, 0.93));
		// C4 sustained from 3.20 to 3.65 at ~60fps (16ms steps)
		for (let t = 3.20; t < 3.65; t += 0.016) readings.push(makeReading(60, t));

		const notes = segmentNotes(readings, [1.25], 3.65);

		expect(notes).toHaveLength(2);
		expect(notes[0].midi).toBe(57); // A3
		expect(notes[1].midi).toBe(60); // C4, not C3
		// C4 note absorbs the glitch frames and starts at the transition.
		expect(notes[1].onsetTime).toBeCloseTo(3.08, 2);
	});

	it('preserves short non-octave sub-segments (not octave artifact)', () => {
		// Same structure as the octave-artifact case but the middle run is
		// 7 semitones away (not an octave), so it must NOT be collapsed —
		// a genuine short grace note shouldn't disappear.
		const readings: PitchReading[] = [];
		for (let t = 0; t < 1.0; t += 0.016) readings.push(makeReading(60, t));
		readings.push(makeReading(67, 1.0));
		readings.push(makeReading(67, 1.05));
		readings.push(makeReading(67, 1.10));
		for (let t = 1.2; t < 1.6; t += 0.016) readings.push(makeReading(72, t));

		const notes = segmentNotes(readings, [0], 1.6);

		expect(notes.map((n) => n.midi)).toEqual([60, 67, 72]);
	});

	it('splits same-MIDI re-articulations on internal reading gaps', () => {
		// F3 sustained but with two clarity-dropout gaps simulating soft re-tonguing.
		// Three articulations → three notes, even though pitch never changes.
		const readings: PitchReading[] = [
			// First F3 (90ms)
			makeReading(53, 1.50),
			makeReading(53, 1.5167),
			makeReading(53, 1.5333),
			makeReading(53, 1.55),
			makeReading(53, 1.5833),
			// Gap (84ms) — re-tongue
			makeReading(53, 1.6667),
			makeReading(53, 1.6833),
			makeReading(53, 1.70),
			makeReading(53, 1.85),
			makeReading(53, 2.00),
			makeReading(53, 2.1667),
			// Gap (100ms) — re-tongue
			makeReading(53, 2.2667),
			makeReading(53, 2.30),
			makeReading(53, 2.50),
			makeReading(53, 2.70)
		];
		// Single onset at the start; no other onsets — re-articulations are
		// entirely gap-driven, simulating the worklet missing soft tongues.
		const onsets = [1.50];
		const notes = segmentNotes(readings, onsets, 2.8);

		expect(notes).toHaveLength(3);
		expect(notes.map((n) => n.midi)).toEqual([53, 53, 53]);
		expect(notes[0].onsetTime).toBeCloseTo(1.50, 2);
		expect(notes[1].onsetTime).toBeCloseTo(1.6667, 2);
		expect(notes[2].onsetTime).toBeCloseTo(2.2667, 2);
	});

	it('does NOT split same-MIDI run on small clarity blips (< gap threshold)', () => {
		// Single F3 sustain with a 33ms blip (typical sustain noise) — should NOT split.
		const readings: PitchReading[] = [
			makeReading(53, 1.50),
			makeReading(53, 1.5167),
			makeReading(53, 1.5333),
			makeReading(53, 1.55),
			// 33ms blip — too short to count as articulation
			makeReading(53, 1.5833),
			makeReading(53, 1.60),
			makeReading(53, 1.65),
			makeReading(53, 1.70)
		];
		const notes = segmentNotes(readings, [1.50], 1.8);

		expect(notes).toHaveLength(1);
		expect(notes[0].midi).toBe(53);
	});

	it('drops a cross-segment ±12 last-sub when next segment is the +12 partner', () => {
		// F4 onset → 14 frames F4 → 4 frames D3 (octave glitch at the D4
		// attack, sitting before the worklet onset boundary) → onset at 0.45
		// → 8 frames D4. The D3 sub of segment 1 must be spliced out
		// post-emit because it's the half-frequency of the next note.
		const readings: PitchReading[] = [];
		for (let i = 0; i < 14; i++) readings.push(makeReading(65, 0.083 + i * 0.017));
		for (let i = 0; i < 4; i++) readings.push(makeReading(50, 0.383 + i * 0.017));
		for (let i = 0; i < 8; i++) readings.push(makeReading(62, 0.45 + i * 0.017));
		const notes = segmentNotes(readings, [0.083, 0.45], 0.6);
		expect(notes.map((n) => n.midi)).toEqual([65, 62]);
		expect(notes[0].onsetTime).toBeCloseTo(0.083, 3);
		expect(notes[1].onsetTime).toBeCloseTo(0.45, 3);
	});

	it('keeps a cross-segment ±12 last-sub when it is long (real grace note)', () => {
		// Same shape but the leading sub of segment 1 is 200ms — above
		// MIN_DURABLE_SUB_DURATION. Must NOT be collapsed: a real D3 grace
		// note before D4 should survive.
		const readings: PitchReading[] = [];
		for (let i = 0; i < 5; i++) readings.push(makeReading(65, 0.0 + i * 0.017));
		for (let i = 0; i < 12; i++) readings.push(makeReading(50, 0.10 + i * 0.017));
		for (let i = 0; i < 8; i++) readings.push(makeReading(62, 0.35 + i * 0.017));
		const notes = segmentNotes(readings, [0.0, 0.35], 0.5);
		expect(notes.map((n) => n.midi)).toEqual([65, 50, 62]);
	});

	it('collapses a stuck-octave artifact sandwiched between same-pitch neighbors', () => {
		// Reproduces the "Fourth–Fifth Push" failure: the user holds a sustained
		// low C, but pitchy locks onto the 2nd harmonic (C5) for ~600ms in the
		// middle. The segmenter sees three notes — C4, C5, C4 — across separate
		// onsets, and DTW then matches the LAST C onset to the expected long-C,
		// blowing up the rhythm score. With the sandwich rule, the C5 should
		// merge into a single continuous C4 note spanning all three segments.
		const readings: PitchReading[] = [];
		// Bb4 quarter note from 0.0 to 0.48
		for (let t = 0.0; t < 0.48; t += 0.017) readings.push(makeReading(58, t));
		// C5 segment 1 (true fundamental, 0.50–1.00)
		for (let t = 0.50; t < 1.00; t += 0.017) readings.push(makeReading(60, t));
		// "C6" segment (octave artifact — pitch detector locked on 2nd harmonic, 1.05–1.65)
		for (let t = 1.05; t < 1.65; t += 0.017) readings.push(makeReading(72, t));
		// C5 segment 2 (back to true fundamental, 1.75–2.40)
		for (let t = 1.75; t < 2.40; t += 0.017) readings.push(makeReading(60, t));
		const onsets = [0.0, 0.5, 1.05, 1.75];
		const notes = segmentNotes(readings, onsets, 2.4);

		// Expect 2 notes: the Bb and one continuous C — NOT 4
		expect(notes.map((n) => n.midi)).toEqual([58, 60]);
		expect(notes[1].onsetTime).toBeCloseTo(0.5, 2);
		// Sustained C duration spans from its first onset to the end of the last C segment
		expect(notes[1].duration).toBeGreaterThan(1.8);
	});

	it('preserves a real ±12 sub between DIFFERENT-pitch neighbors (not a sandwich)', () => {
		// The middle note is ±12 from the LEFT neighbor but the right neighbor
		// is a different pitch — not a sandwich. The middle note must survive
		// (a real octave-displacement figure like C4 → C5 → G5 in fast lines).
		const readings: PitchReading[] = [];
		for (let t = 0.0; t < 0.40; t += 0.017) readings.push(makeReading(60, t));
		for (let t = 0.50; t < 0.90; t += 0.017) readings.push(makeReading(72, t));
		for (let t = 1.00; t < 1.40; t += 0.017) readings.push(makeReading(67, t));
		const notes = segmentNotes(readings, [0.0, 0.5, 1.0], 1.4);

		expect(notes.map((n) => n.midi)).toEqual([60, 72, 67]);
	});

	it('drops sub-segments where every reading is warmup', () => {
		// F3 sustain, then a 3-frame all-warmup C7 burst at the trailing edge
		// (mimics the locrian-descent C7 phantom: a stabilizer reset on a
		// late false-positive worklet onset puts the post-reset frames in
		// warmup, and they don't represent a real note).
		const readings: PitchReading[] = [
			makeReading(53, 1.0),
			makeReading(53, 1.017),
			makeReading(53, 1.033),
			makeReading(53, 1.05),
			makeReading(53, 1.067),
			{ ...makeReading(81, 1.5), warmup: true },
			{ ...makeReading(81, 1.517), warmup: true },
			{ ...makeReading(81, 1.533), warmup: true }
		];
		const notes = segmentNotes(readings, [1.0], 1.6);
		expect(notes.map((n) => n.midi)).toEqual([53]);
	});

	it('tie-breaks octave by proximity to previous note', () => {
		// First note pins context at C4 (60). Second segment has an equal
		// clarity-weighted vote for C4 and C5 — proximity to C4 should win.
		const readings: PitchReading[] = [
			makeReading(60, 0.0),
			makeReading(60, 0.1),
			makeReading(60, 0.2),
			makeReading(60, 0.3),
			makeReading(72, 0.60), // C5
			makeReading(72, 0.65),
			makeReading(60, 0.70), // C4
			makeReading(60, 0.75)
		];
		const onsets = [0.0, 0.5];
		const notes = segmentNotes(readings, onsets, 1.0);

		expect(notes).toHaveLength(2);
		expect(notes[1].midi).toBe(60);
	});
});

describe('resolveOnsets — octave-artifact collapse for pre-onset stable runs', () => {
	it('drops a brief ±12 stable run preceding a longer one (D4 attack glitch)', () => {
		// Mimics the Locrian-Descent fixture: F4 sustained, then 4 frames of
		// D3 (Pitchy octave-half glitch at D4 attack) followed by sustained D4.
		// The D3 portion has only 4 frames (~67ms) — shorter than D4 — and
		// is exactly 12 semitones below D4. Should collapse, not produce
		// a phantom onset.
		const readings: PitchReading[] = [
			// F4 sustained (10 frames)
			makeReading(65, 0.083), makeReading(65, 0.10), makeReading(65, 0.117),
			makeReading(65, 0.133), makeReading(65, 0.15), makeReading(65, 0.167),
			makeReading(65, 0.20), makeReading(65, 0.25), makeReading(65, 0.28), makeReading(65, 0.30),
			// D3 octave-glitch (4 frames, 67ms)
			makeReading(50, 0.383), makeReading(50, 0.40), makeReading(50, 0.417), makeReading(50, 0.433),
			// D4 sustained (8 frames)
			makeReading(62, 0.45), makeReading(62, 0.467), makeReading(62, 0.483),
			makeReading(62, 0.50), makeReading(62, 0.517), makeReading(62, 0.533),
			makeReading(62, 0.55), makeReading(62, 0.567),
			// New note at the worklet onset (validates the 1.0 onset survives validateOnsets)
			makeReading(69, 1.0), makeReading(69, 1.017), makeReading(69, 1.033)
		];
		// Worklet found nothing in the pre-onset region, then a real onset later.
		const workletOnsets = [1.0];
		const resolved = resolveOnsets(workletOnsets, readings);

		// Expect: F4 stable start, D4 stable start, and the worklet onset.
		// The D3 phantom must NOT appear.
		const preOnsetStarts = resolved.filter((t) => t < 1.0);
		expect(preOnsetStarts).toHaveLength(2);
		expect(preOnsetStarts[0]).toBeCloseTo(0.083, 2); // F4
		expect(preOnsetStarts[1]).toBeCloseTo(0.45, 2);  // D4 (NOT 0.383)
	});

	it('keeps a ±12 stable run when it is the longer one (genuine octave change)', () => {
		// Inverse case: a SHORT F4 attack glitch followed by a LONG F3 sustain.
		// We do NOT want to collapse because the longer run IS the real note,
		// and dropping the shorter one is correct behavior (already handled).
		// This is a sanity-check that the rule is "drop the shorter of the
		// ±12 pair", not "drop the second one".
		const readings: PitchReading[] = [
			// Brief F4 (3 frames, 33ms) — attack-transient glitch
			makeReading(65, 0.0), makeReading(65, 0.0167), makeReading(65, 0.0333),
			// Long F3 sustain (12 frames)
			makeReading(53, 0.05), makeReading(53, 0.067), makeReading(53, 0.083),
			makeReading(53, 0.10), makeReading(53, 0.117), makeReading(53, 0.133),
			makeReading(53, 0.15), makeReading(53, 0.167), makeReading(53, 0.183),
			makeReading(53, 0.20), makeReading(53, 0.217), makeReading(53, 0.233),
			// New note at the worklet onset (validates the 1.0 onset survives validateOnsets)
			makeReading(69, 1.0), makeReading(69, 1.017), makeReading(69, 1.033)
		];
		const resolved = resolveOnsets([1.0], readings);
		const preOnsetStarts = resolved.filter((t) => t < 1.0);

		// Only F3 should remain — the brief F4 collapses into it.
		expect(preOnsetStarts).toHaveLength(1);
		expect(preOnsetStarts[0]).toBeCloseTo(0.05, 2);
	});
});

describe('resolveOnsets — gap-flanked brief stable runs', () => {
	it('accepts a 2-frame stable run flanked by clarity gaps as a real note', () => {
		// Mimics the Locrian-Descent A3: C4 sustained, gap (~67ms), 2 frames
		// of A3, gap (~183ms), G3 sustained. The A3 is real but Pitchy
		// dropped most of its frames below clarity threshold.
		const readings: PitchReading[] = [
			// C4 sustained (8 frames)
			makeReading(60, 0.617), makeReading(60, 0.633), makeReading(60, 0.65),
			makeReading(60, 0.667), makeReading(60, 0.70), makeReading(60, 0.75),
			makeReading(60, 0.80), makeReading(60, 0.883),
			// Gap of 67ms (clarity dropout) — then 2 frames of A3
			makeReading(57, 0.95), makeReading(57, 0.967),
			// Gap of 183ms — then G3 sustained
			makeReading(55, 1.15), makeReading(55, 1.167), makeReading(55, 1.183),
			makeReading(55, 1.20), makeReading(55, 1.25), makeReading(55, 1.30),
			// New note at the worklet onset (validates the 2.0 onset survives validateOnsets)
			makeReading(62, 2.0), makeReading(62, 2.017), makeReading(62, 2.033)
		];
		const resolved = resolveOnsets([2.0], readings); // worklet onset way later

		const preOnsetStarts = resolved.filter((t) => t < 2.0);
		// Expect 3 stable starts: C4, A3, G3 — the A3 must appear.
		expect(preOnsetStarts).toHaveLength(3);
		expect(preOnsetStarts[0]).toBeCloseTo(0.617, 2);
		expect(preOnsetStarts[1]).toBeCloseTo(0.95, 2);
		expect(preOnsetStarts[2]).toBeCloseTo(1.15, 2);
	});

	it('accepts the LAST gap-flanked stable run when worklet onset provides flanking gap', () => {
		// Locrian-descent shape: C4 sustain → 67ms gap → 2 frames A3 → 89ms
		// gap to worklet onset → G3 sustained after the onset. With
		// nextEventTime threading, A3's gapAfter against the worklet onset is
		// 0.089 ≥ 0.05, so A3 promotes. Distinct MIDI from the post-onset
		// G3, so the MIDI-aware dedup keeps both onsets.
		const readings: PitchReading[] = [
			// C4 sustained
			makeReading(60, 0.617), makeReading(60, 0.633), makeReading(60, 0.65),
			makeReading(60, 0.667), makeReading(60, 0.70), makeReading(60, 0.75),
			makeReading(60, 0.80), makeReading(60, 0.883),
			// A3 (last in pre-onset)
			makeReading(57, 0.95), makeReading(57, 0.967),
			// Post-worklet G3 (different MIDI — must NOT be deduped against A3)
			makeReading(55, 1.20), makeReading(55, 1.217), makeReading(55, 1.233)
		];
		const result = resolveOnsets([1.056], readings);
		expect(result).toContain(0.95);
		expect(result).toContain(1.056);
	});

	it('rejects a 2-frame run NOT flanked by gaps (suppresses sustain glitches)', () => {
		// Mimics a fast vibrato or detector wobble: F4 sustained with a brief
		// 2-frame F#4 in the middle, no surrounding gaps. Must NOT promote.
		const readings: PitchReading[] = [
			// F4 sustained
			makeReading(65, 0.0), makeReading(65, 0.0167), makeReading(65, 0.0333),
			makeReading(65, 0.05), makeReading(65, 0.067),
			// 2 frames of F#4 — wobble, no gaps
			makeReading(66, 0.083), makeReading(66, 0.10),
			// Back to F4
			makeReading(65, 0.117), makeReading(65, 0.133), makeReading(65, 0.15),
			makeReading(65, 0.167), makeReading(65, 0.183), makeReading(65, 0.20),
			// New note at the worklet onset (validates the 1.0 onset survives validateOnsets)
			makeReading(62, 1.0), makeReading(62, 1.017), makeReading(62, 1.033)
		];
		const resolved = resolveOnsets([1.0], readings);
		const preOnsetStarts = resolved.filter((t) => t < 1.0);

		// Only F4 should be a stable start — the F#4 wobble does NOT promote.
		expect(preOnsetStarts).toHaveLength(1);
		expect(preOnsetStarts[0]).toBeCloseTo(0.0, 2);
	});
});

describe('mergeSamePitchWithoutAttack', () => {
	function makeNote(midi: number, onsetTime: number, duration: number, cents = 0, clarity = 0.95): DetectedNote {
		return { midi, cents, onsetTime, duration, clarity };
	}

	it('merges consecutive same-MIDI notes when no worklet onset is near the boundary', () => {
		// Held D split by a pitch-detector glitch — the pitch tracker briefly
		// dropped clarity, segmenter emitted two D segments, but no audio
		// attack happened at the split.
		const notes: DetectedNote[] = [
			makeNote(62, 0.0, 1.05),
			makeNote(62, 1.05, 0.12)
		];
		// Worklet onsets are unrelated to the spurious boundary at 1.05.
		const workletOnsets = [2.84, 3.44];
		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets);

		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(62);
		expect(merged[0].onsetTime).toBe(0.0);
		expect(merged[0].duration).toBeCloseTo(1.17, 5);
	});

	it('preserves consecutive same-MIDI notes when a worklet onset confirms the attack', () => {
		// Two genuinely articulated D quarter notes — the worklet detected an
		// attack at the boundary, so the segments are real re-articulations.
		const notes: DetectedNote[] = [
			makeNote(62, 0.0, 0.5),
			makeNote(62, 0.5, 0.5)
		];
		const workletOnsets = [0.0, 0.5];
		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets);

		expect(merged).toHaveLength(2);
		expect(merged[0].onsetTime).toBe(0.0);
		expect(merged[1].onsetTime).toBe(0.5);
	});

	it('still merges when a worklet onset is far outside the ±window of the boundary', () => {
		// Boundary at 1.0s, onsets at 0.2 and 2.0 — both > window.
		const notes: DetectedNote[] = [
			makeNote(55, 0.0, 1.0),
			makeNote(55, 1.0, 0.5)
		];
		const workletOnsets = [0.2, 2.0];
		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets);

		expect(merged).toHaveLength(1);
	});

	it('preserves a re-articulation when the worklet onset is within ±window', () => {
		// 0.040s after the boundary — well within the 75ms window.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.3),
			makeNote(60, 0.3, 0.3)
		];
		const workletOnsets = [0.0, 0.340];
		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets);

		expect(merged).toHaveLength(2);
	});

	it('never merges different-MIDI consecutive notes', () => {
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.5),
			makeNote(62, 0.5, 0.5)
		];
		// Even with no worklet onset at the boundary, distinct pitches stay split.
		const merged = mergeSamePitchWithoutAttack(notes, [10.0]);

		expect(merged).toHaveLength(2);
		expect(merged.map((n) => n.midi)).toEqual([60, 62]);
	});

	it('returns input unchanged when workletOnsets is empty', () => {
		// No worklet signal → can't reason about attacks → conservative no-op.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.5),
			makeNote(60, 0.5, 0.5)
		];
		const merged = mergeSamePitchWithoutAttack(notes, []);

		expect(merged).toHaveLength(2);
	});

	it('chains merges across 3+ consecutive same-MIDI segments', () => {
		// Three same-pitch fragments, no worklet onsets near any boundary —
		// should collapse to one note.
		const notes: DetectedNote[] = [
			makeNote(55, 0.0, 0.5),
			makeNote(55, 0.5, 0.3),
			makeNote(55, 0.8, 0.4)
		];
		const merged = mergeSamePitchWithoutAttack(notes, [5.0]);

		expect(merged).toHaveLength(1);
		expect(merged[0].onsetTime).toBe(0.0);
		expect(merged[0].duration).toBeCloseTo(1.2, 5);
	});

	it('weights merged cents and clarity by duration', () => {
		// Long sustain at +5 cents, brief glitch fragment at +30 cents — the
		// long sustain should dominate the merged cents/clarity.
		const notes: DetectedNote[] = [
			makeNote(62, 0.0, 1.0, 5, 0.99),
			makeNote(62, 1.0, 0.1, 30, 0.5)
		];
		const merged = mergeSamePitchWithoutAttack(notes, []);
		// With empty workletOnsets this returns unchanged (sanity), so retry
		// with a non-empty onset list outside the merge window.
		const mergedReal = mergeSamePitchWithoutAttack(notes, [5.0]);

		expect(merged).toHaveLength(2); // baseline guarantee
		expect(mergedReal).toHaveLength(1);
		// Expected: (5*1.0 + 30*0.1) / 1.1 = 8 → rounded to 7 or 8
		expect(mergedReal[0].cents).toBeCloseTo(7, 0);
		// Clarity: (0.99*1.0 + 0.5*0.1) / 1.1 ≈ 0.945
		expect(mergedReal[0].clarity).toBeCloseTo(0.945, 2);
	});

	it('passes through when fewer than 2 notes', () => {
		expect(mergeSamePitchWithoutAttack([], [1.0])).toEqual([]);
		const one: DetectedNote[] = [makeNote(60, 0.0, 0.5)];
		expect(mergeSamePitchWithoutAttack(one, [1.0])).toEqual(one);
	});

	it('handles unsorted workletOnsets without false-merging real re-articulations', () => {
		// Same boundary as the "preserves a re-articulation" case (onset at
		// 0.340, within ±75ms of the 0.3 boundary) but supplied as an
		// unsorted array. A naive early-return scan would skip the
		// in-window onset and incorrectly merge.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.3),
			makeNote(60, 0.3, 0.3)
		];
		const unsorted = [2.0, 0.0, 0.340];
		expect(mergeSamePitchWithoutAttack(notes, unsorted)).toHaveLength(2);
	});

	it('does not mutate the caller-supplied workletOnsets array', () => {
		const notes: DetectedNote[] = [
			makeNote(55, 0.0, 0.5),
			makeNote(55, 0.5, 0.5)
		];
		const onsets = [2.0, 5.0, 0.5];
		const before = [...onsets];
		mergeSamePitchWithoutAttack(notes, onsets);
		expect(onsets).toEqual(before);
	});
});

describe('segmentNotes — workletOnsets parameter (attack-evidence merge)', () => {
	function makeReading(midi: number, time: number, cents = 0, clarity = 0.95): PitchReading {
		return { midi, midiFloat: midi + cents / 100, cents, clarity, time, frequency: 440, rms: 0.1 };
	}

	it('merges a same-MIDI split caused by a reading-gap when the worklet did not fire there', () => {
		// Held D for ~1.2 s with a clarity dropout in the middle — exactly the
		// fixture pattern. Without workletOnsets the old code would emit two
		// notes via splitOnReadingGaps; with the worklet evidence pass, the
		// pieces collapse back into one because there was no real attack.
		const readings: PitchReading[] = [];
		for (let t = 0.0; t < 0.95; t += 0.0167) readings.push(makeReading(62, t));
		// Gap from 0.95 → 1.07 (≥ READING_GAP_SPLIT_THRESHOLD), simulating the
		// pitch tracker losing the signal briefly.
		for (let t = 1.07; t < 1.20; t += 0.0167) readings.push(makeReading(62, t));
		// Single boundary at the start; the split would otherwise come from
		// the internal gap rule.
		const onsets = [0.0];

		// Worklet only saw the initial attack — nothing in the middle.
		const workletOnsets = [0.0];

		const without = segmentNotes(readings, onsets, 1.20);
		const withWorklet = segmentNotes(readings, onsets, 1.20, undefined, undefined, undefined, workletOnsets);

		// Sanity: the gap-split path is actually firing (without workletOnsets,
		// two pieces emerge). With workletOnsets, the merge collapses them.
		expect(without.length).toBeGreaterThanOrEqual(2);
		expect(withWorklet).toHaveLength(1);
		expect(withWorklet[0].midi).toBe(62);
		expect(withWorklet[0].onsetTime).toBeCloseTo(0.0, 3);
	});

	it('does NOT merge a same-MIDI split when the worklet onset confirms a re-articulation', () => {
		// Same shape as above, but the worklet fired at the split moment —
		// a real soft re-tonguing that the pitch tracker also caught via gap.
		const readings: PitchReading[] = [];
		for (let t = 0.0; t < 0.95; t += 0.0167) readings.push(makeReading(53, t));
		for (let t = 1.07; t < 1.50; t += 0.0167) readings.push(makeReading(53, t));
		const onsets = [0.0, 1.07];
		const workletOnsets = [0.0, 1.07];

		const result = segmentNotes(readings, onsets, 1.50, undefined, undefined, undefined, workletOnsets);

		expect(result).toHaveLength(2);
		expect(result[0].midi).toBe(53);
		expect(result[1].midi).toBe(53);
		expect(result[1].onsetTime).toBeCloseTo(1.07, 2);
	});

	it('default (no workletOnsets argument) preserves prior behaviour', () => {
		// The exact same fixture as the merge test — no workletOnsets parameter
		// means no merge pass, so the historical two-note output is preserved
		// for callers that haven't been migrated.
		const readings: PitchReading[] = [];
		for (let t = 0.0; t < 0.95; t += 0.0167) readings.push(makeReading(62, t));
		for (let t = 1.07; t < 1.20; t += 0.0167) readings.push(makeReading(62, t));
		const onsets = [0.0];

		const result = segmentNotes(readings, onsets, 1.20);
		expect(result.length).toBeGreaterThanOrEqual(2);
	});
});

describe('resolveOnsets — MIDI-aware ATTACK_DEDUP', () => {
	it('does NOT replace worklet onset with stable-run start when MIDIs differ', () => {
		// 4 frames of C4 ending at 0.95, worklet onset at 1.0 with E4 readings
		// immediately after. Distance 0.05 < ATTACK_DEDUP_WINDOW (0.15), but
		// the MIDIs differ — distinct attacks, both onsets must remain.
		const readings: PitchReading[] = [
			makeReading(60, 0.90), makeReading(60, 0.917), makeReading(60, 0.934), makeReading(60, 0.950),
			makeReading(64, 1.0), makeReading(64, 1.017), makeReading(64, 1.033)
		];
		const result = resolveOnsets([1.0], readings);
		expect(result).toEqual([0.90, 1.0]);
	});
});

describe('mergeSamePitchWithoutAttack — bleedOnsets evidence', () => {
	function makeNote(midi: number, onsetTime: number, duration: number, cents = 0, clarity = 0.95): DetectedNote {
		return { midi, cents, onsetTime, duration, clarity };
	}

	it('merges same-pitch split when the worklet onset is bleed from a scheduled click', () => {
		// Sustained C broken into two segments by a worklet onset at 1.019,
		// which sits 92 ms after a metronome click at 0.927 — the
		// fingerprint of mic-captured metronome bleed. Without bleedOnsets
		// the function keeps the false split because the worklet "confirmed"
		// an attack; with bleed evidence it correctly collapses.
		const notes: DetectedNote[] = [
			makeNote(60, 0.083, 0.936, 9),
			makeNote(60, 1.019, 0.581, 12)
		];
		const workletOnsets = [1.019];
		const bleedOnsets = [0.327, 0.927, 1.527];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, bleedOnsets);
		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(60);
		expect(merged[0].onsetTime).toBeCloseTo(0.083, 3);
		expect(merged[0].duration).toBeCloseTo(1.517, 3);
	});

	it('preserves a re-articulation when the worklet onset is too close to a beat to be bleed', () => {
		// Player tongues a fresh C exactly on the beat — worklet detects
		// the real attack ~30 ms after the click. That latency is below
		// BLEED_LATENCY_MIN, so the onset is treated as a genuine attack
		// and the two segments stay split.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.6),
			makeNote(60, 0.6, 0.6)
		];
		const workletOnsets = [0.0, 0.630]; // 30ms after beat
		const bleedOnsets = [0.0, 0.6];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, bleedOnsets);
		expect(merged).toHaveLength(2);
	});

	it('preserves a re-articulation when the worklet onset is too far past a beat to be bleed', () => {
		// Worklet onset 300 ms after the previous beat — well past
		// BLEED_LATENCY_MAX. Treated as a real (if late) attack.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.9),
			makeNote(60, 0.9, 0.5)
		];
		const workletOnsets = [0.0, 0.900];
		const bleedOnsets = [0.0, 0.6, 1.2];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, bleedOnsets);
		expect(merged).toHaveLength(2);
	});

	it('falls back to legacy behaviour when bleedOnsets is omitted', () => {
		// A worklet onset at the boundary preserves the split when no bleed
		// evidence is supplied, even if the onset happens to coincide with
		// what would be a beat. Existing callers must see identical results.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.5),
			makeNote(60, 0.5, 0.5)
		];
		const workletOnsets = [0.0, 0.5];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets);
		expect(merged).toHaveLength(2);
	});

	it('falls back to legacy behaviour when bleedOnsets is empty', () => {
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.5),
			makeNote(60, 0.5, 0.5)
		];
		const workletOnsets = [0.0, 0.5];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, []);
		expect(merged).toHaveLength(2);
	});

	it('only flags a worklet onset whose nearest preceding bleed event matches the latency window', () => {
		// Two worklet onsets at the same-pitch boundary. The first (0.300)
		// is 30 ms after the bleed time (below MIN) — counts as a real
		// attack. The second (0.350) is 80 ms after the bleed time (in
		// window) — counts as bleed. The function must spot at least one
		// real attack and preserve the split.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 0.32),
			makeNote(60, 0.32, 0.30)
		];
		const workletOnsets = [0.300, 0.350];
		const bleedOnsets = [0.270];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, bleedOnsets);
		expect(merged).toHaveLength(2);
	});

	it('does not affect different-pitch transitions even when the onset looks like bleed', () => {
		// The worklet onset at 1.6 is 73 ms after the bleed at 1.527 — well
		// inside the bleed window — but the pitches differ across the
		// boundary, so the merge function never tries to merge them.
		const notes: DetectedNote[] = [
			makeNote(60, 0.0, 1.6),
			makeNote(62, 1.6, 0.5)
		];
		const workletOnsets = [1.6];
		const bleedOnsets = [0.6, 1.2, 1.527];

		const merged = mergeSamePitchWithoutAttack(notes, workletOnsets, undefined, bleedOnsets);
		expect(merged).toHaveLength(2);
		expect(merged.map((n) => n.midi)).toEqual([60, 62]);
	});

	// The end-to-end regression that runs the saved diagnostic JSON through
	// resolveOnsets + segmentNotes + scoreAttempt lives in
	// `tests/integration/audio-processing-pipeline.test.ts` under
	// "Flat Seven–Octave metronome-bleed regression".
});

describe('getMetronomeBleedOnsets', () => {
	it('returns beat times in recording-time for the recording window', () => {
		// recordingTransportSeconds = 1.2 (Transport beat 2 at tempo 100),
		// recording is 1.5 s long. With a 250ms lookback, the scan starts
		// at Transport 0.95, so the first beat caught is Transport 1.2 →
		// recording-time 0.0. Subsequent beats every 0.6 s up to the end.
		const result = getMetronomeBleedOnsets(1.2, 100, 1.5);
		expect(result.length).toBeGreaterThan(0);
		// Beats at recording times 0.0, 0.6, 1.2 (still ≤ 1.5).
		expect(result[0]).toBeCloseTo(0.0, 5);
		expect(result[1]).toBeCloseTo(0.6, 5);
		expect(result[2]).toBeCloseTo(1.2, 5);
	});

	it('includes a click that fired just before recording started', () => {
		// recordingTransportSeconds = 1.4 (200 ms past beat 1.2). The beat
		// at Transport 1.2 fired 200 ms before recording start, well inside
		// the 250 ms lookback; its bleed could still reach the mic during
		// the recording window.
		const result = getMetronomeBleedOnsets(1.4, 100, 1.0);
		expect(result[0]).toBeCloseTo(-0.2, 5);
	});

	it('returns an empty array for zero or negative tempo / duration', () => {
		expect(getMetronomeBleedOnsets(0, 0, 1.0)).toEqual([]);
		expect(getMetronomeBleedOnsets(0, 100, 0)).toEqual([]);
		expect(getMetronomeBleedOnsets(0, -1, 1.0)).toEqual([]);
	});

	it('matches the recording from the flat-seven-octave diagnostic', () => {
		// recordingTransportSeconds ≈ 6.273, tempo 100, audio 3.6135 s. The
		// earlier metronome click at Transport 6.0 sits 273 ms before
		// recording — its bleed window (T + 50..200 ms) lands entirely
		// before time 0, so the 250 ms lookback correctly excludes it.
		// The six beats inside the recording (matching the worklet's
		// observed ~92 ms bleed pattern) are what matter.
		const result = getMetronomeBleedOnsets(6.273, 100, 3.6135);
		expect(result[0]).toBeCloseTo(0.327, 3);
		expect(result[1]).toBeCloseTo(0.927, 3);
		expect(result[2]).toBeCloseTo(1.527, 3);
		expect(result[3]).toBeCloseTo(2.127, 3);
		expect(result[4]).toBeCloseTo(2.727, 3);
		expect(result[5]).toBeCloseTo(3.327, 3);
	});
});

describe('mergeOctaveBoundariesWithoutAttack', () => {
	function makeNote(
		midi: number,
		onsetTime: number,
		duration: number,
		cents = 0,
		clarity = 0.95
	): DetectedNote {
		return { midi, cents, onsetTime, duration, clarity };
	}

	/**
	 * Build a synthetic reading stream where most frames carry one midi but
	 * `lowerFundamentalFrameCount` selected frames have their raw frequency
	 * pulled to a lower octave's pitch. Mirrors the McLeod-stabilizer-locked
	 * fingerprint in the bc-016 fixture.
	 */
	function makeMixedReadings(
		startTime: number,
		endTime: number,
		dominantMidi: number,
		lowerFundamentalMidi: number,
		lowerFundamentalFrameCount: number
	): PitchReading[] {
		const dt = 1 / 60;
		const dominantFreq = 440 * Math.pow(2, (dominantMidi - 69) / 12);
		const lowerFreq = 440 * Math.pow(2, (lowerFundamentalMidi - 69) / 12);
		const out: PitchReading[] = [];
		let lowerEmitted = 0;
		for (let t = startTime; t < endTime - 1e-9; t += dt) {
			const isLower = lowerEmitted < lowerFundamentalFrameCount && Math.floor((t - startTime) / dt) % 4 === 0;
			const freq = isLower ? lowerFreq : dominantFreq;
			out.push({
				midi: dominantMidi,
				midiFloat: dominantMidi + 0.1,
				cents: 10,
				clarity: 0.95,
				time: t,
				frequency: freq,
				rms: 0.1
			});
			if (isLower) lowerEmitted++;
		}
		return out;
	}

	it('collapses an octave-up segment when the higher segment shows lower-fundamental evidence', () => {
		// Higher C5 segment (0.0–0.8s) with ≥ 3 raw frames at 263 Hz (rawMidi 60),
		// followed by sustained C4 (0.8–1.6s). No worklet onset at the boundary.
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 5),
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8, 15, 0.95),
			makeNote(60, 0.8, 0.8, 20, 0.9)
		];
		const merged = mergeOctaveBoundariesWithoutAttack(notes, readings, [0.0]);

		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(60);
		expect(merged[0].onsetTime).toBeCloseTo(0.0, 5);
		expect(merged[0].duration).toBeCloseTo(1.6, 5);
		// Duration-weighted cents and clarity (both segments equal duration).
		expect(merged[0].cents).toBe(18); // round((15+20)/2)
	});

	it('preserves a real octave drop when the worklet detected an attack at the boundary', () => {
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 5),
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		// Worklet onset within 75ms of the 0.8 boundary → real attack.
		const merged = mergeOctaveBoundariesWithoutAttack(notes, readings, [0.0, 0.82]);

		expect(merged).toHaveLength(2);
		expect(merged[0].midi).toBe(72);
		expect(merged[1].midi).toBe(60);
	});

	it('does NOT merge when the higher segment lacks lower-fundamental evidence', () => {
		// Real sustained C5 — audio contains only ~523 Hz, no leakage to 263 Hz.
		// Followed by an isolated C4 segment. Without lower-fundamental
		// evidence in the C5 segment, the merge is unsafe.
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 0),
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		const merged = mergeOctaveBoundariesWithoutAttack(notes, readings, [0.0]);

		expect(merged).toHaveLength(2);
	});

	it('does NOT merge with only one or two lower-fundamental frames (below threshold)', () => {
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 2), // below MIN_LOWER_FUNDAMENTAL_FRAMES (3)
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		const merged = mergeOctaveBoundariesWithoutAttack(notes, readings, [0.0]);

		expect(merged).toHaveLength(2);
	});

	it('treats a bleed-coincident worklet onset as not-a-real-attack and still merges', () => {
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 5),
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		// Worklet onset at 0.79 — metronome bleed firing ~90ms after a click
		// at 0.7. With bleedOnsets supplied, the onset is recognised as bleed
		// and the boundary is treated as having no real attack.
		const workletOnsets = [0.0, 0.79];
		const bleedOnsets = [0.7];
		const merged = mergeOctaveBoundariesWithoutAttack(
			notes,
			readings,
			workletOnsets,
			undefined,
			bleedOnsets
		);

		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(60);
	});

	it('never merges when the pitch difference is not exactly one octave', () => {
		// D4 → C5 (diff 10): not an octave, not subject to this rule
		// regardless of evidence.
		const readings = makeMixedReadings(0.0, 1.6, 72, 60, 10);
		const notes: DetectedNote[] = [
			makeNote(62, 0.0, 0.8),
			makeNote(72, 0.8, 0.8)
		];
		const merged = mergeOctaveBoundariesWithoutAttack(notes, readings, [0.0]);

		expect(merged).toHaveLength(2);
	});

	it('passes through when fewer than 2 notes', () => {
		const readings: PitchReading[] = [];
		expect(mergeOctaveBoundariesWithoutAttack([], readings, [1.0])).toEqual([]);
		const one = [makeNote(60, 0.0, 0.5)];
		expect(mergeOctaveBoundariesWithoutAttack(one, readings, [1.0])).toEqual(one);
	});

	it('passes through when workletOnsets is empty', () => {
		const readings = [...makeMixedReadings(0.0, 0.8, 72, 60, 5)];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		expect(mergeOctaveBoundariesWithoutAttack(notes, readings, [])).toEqual(notes);
	});

	it('passes through when readings is empty', () => {
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.8),
			makeNote(60, 0.8, 0.8)
		];
		expect(mergeOctaveBoundariesWithoutAttack(notes, [], [0.0])).toEqual(notes);
	});

	it('chains correctly after same-pitch merge in segmentNotes', () => {
		// Three fragmented C5 segments (split by stabilizer flips) followed by
		// a low C4 — the bc-016 shape. mergeSamePitchWithoutAttack joins the
		// three C5s into one, then mergeOctaveBoundariesWithoutAttack
		// collapses the combined C5 into the C4.
		const readings = [
			...makeMixedReadings(0.0, 0.4, 72, 60, 2),
			...makeMixedReadings(0.4, 0.8, 72, 60, 2),
			...makeMixedReadings(0.8, 1.2, 72, 60, 2),
			...makeMixedReadings(1.2, 2.0, 60, 60, 0)
		];
		const notes: DetectedNote[] = [
			makeNote(72, 0.0, 0.4),
			makeNote(72, 0.4, 0.4),
			makeNote(72, 0.8, 0.4),
			makeNote(60, 1.2, 0.8)
		];
		const samePitchMerged = mergeSamePitchWithoutAttack(notes, [0.0]);
		expect(samePitchMerged).toHaveLength(2); // three C5s → one C5, then the C4

		const merged = mergeOctaveBoundariesWithoutAttack(samePitchMerged, readings, [0.0]);
		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(60);
		expect(merged[0].onsetTime).toBeCloseTo(0.0, 5);
		expect(merged[0].duration).toBeCloseTo(2.0, 5);
	});

	it('segmentNotes hands its bleedOnsets on to this merge — a click at the boundary keeps no harmonic lock alive', () => {
		// The unit above takes bleedOnsets directly; this pins the plumbing.
		// The worklet onset at 0.79 is bleed from the 0.70 click, so the C5→C4
		// boundary has no real attack and the locked C5 collapses into the C4.
		const readings = [
			...makeMixedReadings(0.0, 0.8, 72, 60, 5),
			...makeMixedReadings(0.8, 1.6, 60, 60, 0)
		];
		/** The full segmenter over the fixture with the worklet onsets fixed at 0.0 and 0.79; only the click grid varies. */
		const segment = (bleedOnsets?: number[]) =>
			segmentNotes(readings, [0.0, 0.8], 1.6, undefined, undefined, undefined, [0.0, 0.79], bleedOnsets);

		expect(segment().map((n) => n.midi)).toEqual([72, 60]);
		const merged = segment([0.7]);
		expect(merged).toHaveLength(1);
		expect(merged[0].midi).toBe(60);
	});
});

describe('validateOnsets — a reading vouches only for the onset whose event it heard', () => {
	/** One reading at `time`; readings are ~1/60 s apart and the analyser window is 4096/44100 ≈ 93 ms. */
	function reading(midi: number, time: number, warmup = false): PitchReading {
		const r = makeReading(midi, time);
		if (warmup) r.warmup = true;
		return r;
	}

	it('drops an onset whose only readings already look at the next onset', () => {
		// 2026-09-09 blue-note-drop: the downbeat click (0.259) 135 ms ahead of
		// the A3 attack, whose worklet onset is 0.436. The A3's first reading
		// starts 91 ms after the click — inside the 150 ms window — but its
		// analyser window already contains the A3 onset, so it is the A3's
		// evidence, not the click's.
		const readings = [
			reading(57, 0.35, true),
			reading(57, 0.3667, true),
			reading(57, 0.3833, true),
			reading(57, 0.4, true),
			reading(57, 0.4167, true),
			reading(57, 0.4333),
			reading(57, 0.45),
			reading(57, 0.4667),
			reading(57, 0.4833)
		];
		expect(validateOnsets([0.2587, 0.4357], readings)).toEqual([0.4357]);
	});

	it('keeps an onset that has a reading of its own ahead of the next onset window', () => {
		const readings = [
			reading(60, 0.02),
			reading(60, 0.04),
			reading(60, 0.06),
			reading(60, 0.3),
			reading(64, 0.52),
			reading(64, 0.54)
		];
		expect(validateOnsets([0.0, 0.5], readings)).toEqual([0.0, 0.5]);
	});

	it('bounds the last onset by the window alone', () => {
		expect(validateOnsets([1.0], [reading(60, 1.12)])).toEqual([1.0]);
		expect(validateOnsets([1.0], [reading(60, 1.2)])).toEqual([]);
	});

	it('returns the survivors in ascending order', () => {
		const readings = [reading(60, 0.05), reading(64, 0.55)];
		expect(validateOnsets([0.5, 0.0], readings)).toEqual([0.0, 0.5]);
	});
});

describe('segmentNotes — octave respell of a re-attacked sliver', () => {
	/**
	 * One reading whose `frequency` is the equal-tempered pitch of `rawMidi` —
	 * the respell reads the raw pick, not the stabilised `midi`.
	 */
	function reading(midi: number, time: number, rawMidi = midi, warmup = false): PitchReading {
		const r: PitchReading = {
			midi,
			midiFloat: midi,
			cents: 0,
			clarity: 0.95,
			time,
			frequency: 440 * Math.pow(2, (rawMidi - 69) / 12),
			rms: 0.1
		};
		if (warmup) r.warmup = true;
		return r;
	}
	const FRAME = 1 / 60;
	/** Consecutive 60 fps readings at `midi` over [from, to). */
	function run(midi: number, from: number, to: number, rawMidi = midi): PitchReading[] {
		const out: PitchReading[] = [];
		for (let t = from; t < to - 1e-9; t += FRAME) out.push(reading(midi, +t.toFixed(4), rawMidi));
		return out;
	}

	it('respells a short octave-up sliver back to the note it re-attacks', () => {
		// G3 held, re-tongued at 0.40 (shape-tier articulation), the worklet
		// reporting the same attack's energy rise at 0.48, then A3. The
		// re-attack's first frames speak on the 2nd harmonic: 55, 55, 67, 67, 67.
		const readings = [
			...run(55, 0.0, 0.4),
			reading(55, 0.4),
			reading(55, 0.4167),
			reading(67, 0.4333),
			reading(67, 0.45),
			reading(67, 0.4667),
			...run(57, 0.56, 1.0)
		];
		const notes = segmentNotes(
			readings,
			[0.0, 0.4, 0.48],
			1.0,
			undefined,
			undefined,
			undefined,
			[0.0, 0.48],
			undefined,
			[0.4]
		);
		expect(notes.map((n) => n.midi)).toEqual([55, 55, 57]);
		expect(notes[1].onsetTime).toBeCloseTo(0.4, 5);
		expect(notes[1].duration).toBeCloseTo(0.08, 5);
	});

	it('respells when the fundamental only returns in the window after the boundary that ended the sliver', () => {
		// The 2026-09-09 climb-to-five shape exactly: raw picks 67 67 67 67 55
		// across the sliver (the stabiliser still reports 55 on the first two
		// and 67 on the last), the frame after the worklet boundary reads 55
		// again, and the A3 only begins later.
		const readings = [
			...run(55, 0.0, 0.4),
			reading(55, 0.4, 67),
			reading(55, 0.4167, 67),
			reading(67, 0.4333),
			reading(67, 0.45),
			reading(67, 0.4667, 55),
			reading(55, 0.4833, 55, true),
			...run(57, 0.62, 1.0)
		];
		const notes = segmentNotes(
			readings,
			[0.0, 0.4, 0.48],
			1.0,
			undefined,
			undefined,
			undefined,
			[0.0, 0.48],
			undefined,
			[0.4]
		);
		expect(notes.map((n) => n.midi)).toEqual([55, 55, 57]);
	});

	it('leaves a real short upper-octave note alone when its frames carry no lower fundamental', () => {
		const readings = [
			...run(55, 0.0, 0.4),
			reading(67, 0.4),
			reading(67, 0.4167),
			reading(67, 0.4333),
			reading(67, 0.45),
			reading(67, 0.4667),
			...run(57, 0.56, 1.0)
		];
		const notes = segmentNotes(
			readings,
			[0.0, 0.4, 0.48],
			1.0,
			undefined,
			undefined,
			undefined,
			[0.0, 0.48],
			undefined,
			[0.4]
		);
		expect(notes.map((n) => n.midi)).toEqual([55, 67, 57]);
	});

	it('leaves the head of a real octave leap alone when the upper octave continues', () => {
		// G3 → G4 (the leap's first frames still hear some fundamental) → G4 held.
		const readings = [
			...run(55, 0.0, 0.4),
			reading(55, 0.4),
			reading(55, 0.4167),
			reading(67, 0.4333),
			reading(67, 0.45),
			reading(67, 0.4667),
			...run(67, 0.56, 1.0)
		];
		const notes = segmentNotes(
			readings,
			[0.0, 0.4, 0.48],
			1.0,
			undefined,
			undefined,
			undefined,
			[0.0, 0.4, 0.48],
			undefined,
			undefined
		);
		expect(notes[notes.length - 1].midi).toBe(67);
		expect(notes.some((n) => n.midi === 67 && n.onsetTime < 0.45)).toBe(true);
	});
});

/**
 * The 2026-09-16 "sharp-9-flat-9-dom" A3: an eighth note between a B and a
 * G#, whose tracking the downbeat kick blanked after five frames. Those five
 * frames sat inside the 80 ms onset guard (replay timestamps a reading at its
 * window START, so they were the A's own audio, not the B's tail) and were
 * all octave-stabilizer warmup frames; either rule alone dropped the A, and
 * the G# that followed without an onset took over its segment.
 */
describe('segmentNotes: a short note cut off right after its attack', () => {
	const HOP = 1 / 60;
	/** `count` confident readings of `midi`, one hop apart from `from`. */
	function run(midi: number, from: number, count: number, opts: { warmup?: boolean } = {}): PitchReading[] {
		return Array.from({ length: count }, (_, i) => {
			const r = makeReading(midi, from + i * HOP);
			if (opts.warmup) r.warmup = true;
			return r;
		});
	}
	const b = run(59, 0, 18);
	const gSharp = run(56, 0.6, 24);

	it('keeps a note whose frames complete the stabilizer warmup, all on one pitch', () => {
		// Past the guard window, so only the all-warmup rule is in play.
		const a = run(57, 0.44, 5, { warmup: true });
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 57, 56]);
	});

	it('still drops a partial warmup burst', () => {
		const a = run(57, 0.44, 3, { warmup: true });
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 56]);
	});

	it('keeps frames inside the onset guard that do not read the previous note', () => {
		const a = run(57, 0.353, 5);
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 57, 56]);
		expect(notes[1].onsetTime).toBeCloseTo(0.35, 5);
	});

	it('still skips stale frames of the previous note inside the onset guard', () => {
		const stale = run(59, 0.353, 5);
		const c = run(60, 0.44, 30);
		const notes = segmentNotes([...b, ...stale, ...c], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 60]);
		expect(notes[1].onsetTime).toBeCloseTo(0.35, 5);
	});

	it('keeps the A when both rules apply at once, as on the take', () => {
		const a = run(57, 0.353, 5, { warmup: true });
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 57, 56]);
	});

	// The 2026-10-28 "little-cry" F3: a breathy eighth whose five warmup frames
	// are split 4 + 1 by a 100 ms stretch under the clarity threshold. The
	// stabilizer counts only confident frames, so the five are still ONE
	// completed warmup vote; the gap split hid that from each piece.
	it('keeps a completed warmup window that a reading gap splits in two', () => {
		const a = [...run(57, 0.44, 4, { warmup: true }), ...run(57, 0.59, 1, { warmup: true })];
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 57, 56]);
	});

	it('still drops a split warmup burst that never completed', () => {
		const a = [...run(57, 0.44, 2, { warmup: true }), ...run(57, 0.59, 2, { warmup: true })];
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 56]);
	});

	it('still drops the pieces of a warmup window an onset cuts in two', () => {
		// The boundary claims a new note, so the piece before it is a fragment
		// (2026-05-22 blues-curl-up, 2026-08-10 pent run).
		const a = [...run(57, 0.44, 4, { warmup: true }), ...run(57, 0.507, 1, { warmup: true })];
		const onsets = [0, 0.35, 0.5];
		const notes = segmentNotes([...b, ...a, ...gSharp], onsets, 1.0, undefined, undefined, undefined, onsets);
		expect(notes.map((n) => n.midi)).toEqual([59, 56]);
	});

	it('still drops a split warmup window that voted on two pitches', () => {
		const a = [...run(57, 0.44, 4, { warmup: true }), ...run(58, 0.59, 1, { warmup: true })];
		const notes = segmentNotes([...b, ...a, ...gSharp], [0, 0.35], 1.0, undefined, undefined, undefined, [0, 0.35]);
		expect(notes.map((n) => n.midi)).toEqual([59, 56]);
	});
});

/**
 * The 2026-09-16 "sharp-9-flat-9-dom" first D: a tenor attack that speaks in
 * the octave below for ~110 ms before the octave vent takes over, with no new
 * attack at the switch. The octave stabilizer resets at the attack, so the
 * lower octave's frames are its five warmup frames (raw passthrough), two
 * confirmed frames, and the two frames its octave-confirm inertia keeps
 * reporting after the raw pitch has already moved up. The head spans 190 ms
 * from the attack to the reported switch — past the 150 ms short-glitch rule —
 * and only two of its nine frames read the upper octave, under the 25 %
 * raw-match rule.
 */
describe('segmentNotes — an attack that cracks into the neighbouring octave', () => {
	const FRAME = 1 / 60;
	interface Part {
		midi: number;
		count: number;
		/** The raw pick's MIDI when the stabilizer reports something else. */
		raw?: number;
		warmup?: boolean;
	}
	/** Consecutive 60 fps readings from `from`, one part after another. */
	function frames(parts: Part[], from = 0.04): PitchReading[] {
		const out: PitchReading[] = [];
		let t = from;
		for (const p of parts) {
			for (let i = 0; i < p.count; i++, t += FRAME) {
				const raw = p.raw ?? p.midi;
				const r: PitchReading = {
					midi: p.midi,
					midiFloat: p.midi,
					cents: 0,
					clarity: 0.95,
					time: +t.toFixed(4),
					frequency: 440 * Math.pow(2, (raw - 69) / 12),
					rms: 0.1
				};
				if (p.warmup) r.warmup = true;
				out.push(r);
			}
		}
		return out;
	}
	/** One segment from an attack at 0, the way the take's first D was segmented. */
	function segment(readings: PitchReading[], duration: number): DetectedNote[] {
		return segmentNotes(readings, [0], duration, undefined, undefined, undefined, [0]);
	}
	/** The octave the attack speaks in: five warmup frames, then `confirmed` frames of its own. */
	const head = (midi: number, confirmed: number, upper: number): Part[] => [
		{ midi, count: 5, warmup: true },
		{ midi, count: confirmed },
		{ midi, raw: upper, count: 2 } // the stabilizer still reports `midi`
	];

	it('folds a lower octave the stabilizer never confirmed into the note it cracks into', () => {
		const notes = segment(frames([...head(50, 2, 62), { midi: 62, count: 20 }]), 0.6);
		expect(notes.map((n) => n.midi)).toEqual([62]);
		expect(notes[0].onsetTime).toBe(0);
		expect(notes[0].duration).toBeCloseTo(0.6, 5);
	});

	it('keeps the lower note once it holds for three confirmed frames past the warmup (a slurred leap)', () => {
		const notes = segment(frames([...head(50, 3, 62), { midi: 62, count: 20 }]), 0.6);
		expect(notes.map((n) => n.midi)).toEqual([50, 62]);
	});

	it('keeps a full slurred eighth below a held upper octave', () => {
		// 129 BPM: a straight eighth of D3 (~14 frames tracked), then a quarter of D4.
		const notes = segment(frames([...head(50, 9, 62), { midi: 62, count: 40 }]), 1.0);
		expect(notes.map((n) => n.midi)).toEqual([50, 62]);
		expect(notes[1].onsetTime).toBeCloseTo(0.04 + 16 * FRAME, 3);
	});

	it('folds an attack that speaks an octave HIGH into the note it settles on', () => {
		const notes = segment(frames([...head(62, 2, 50), { midi: 50, count: 20 }]), 0.6);
		expect(notes.map((n) => n.midi)).toEqual([50]);
		expect(notes[0].onsetTime).toBe(0);
	});

	/**
	 * Until 2026-12-17 the crack was folded only when the octave it cracks
	 * into was picked on MORE frames than the crack. The two are about as long
	 * as each other on a quick note, so that was decided by where the frames
	 * fell: the 2026-10-10 Climb Through the Blue D4 reads three crack frames
	 * and six of the note at one frame phase and five of each at another, and
	 * the 2026-10-03 Honeysuckle Rose in G reads seven and five at one and six
	 * and seven at the rest. What does not depend on the count is the order: an
	 * octave never confirmed, and after its last frame the other octave for as
	 * long as the stabilizer asks of any octave change.
	 */
	it('folds a crack as long as the note it cracks into (Climb Through the Blue: five frames each)', () => {
		const notes = segment(
			frames([
				{ midi: 50, count: 5, warmup: true },
				{ midi: 50, raw: 62, count: 2 },
				{ midi: 62, count: 3 }
			]),
			0.04 + 10 * FRAME
		);
		expect(notes.map((n) => n.midi)).toEqual([62]);
		expect(notes[0].onsetTime).toBe(0);
	});

	it('and one longer than it (Honeysuckle Rose in G: seven frames low, five high)', () => {
		const notes = segment(
			frames([
				{ midi: 50, count: 7, warmup: true },
				{ midi: 62, count: 1, warmup: true },
				{ midi: 50, raw: 62, count: 1, warmup: true },
				{ midi: 50, raw: 62, count: 2 },
				{ midi: 62, count: 1 }
			]),
			0.04 + 12 * FRAME
		);
		expect(notes.map((n) => n.midi)).toEqual([62]);
	});

	it('across a gap in the tracking too (the same seven frames of each, 173 ms of span)', () => {
		// The tracker loses the D4 after three frames and finds it for two more.
		// This was the rule's own tie, pinned as two notes on 2026-09-16.
		const readings = [
			...frames([...head(50, 2, 62), { midi: 62, count: 3 }]),
			...frames([{ midi: 62, count: 2 }], 0.33)
		];
		const notes = segment(readings, 0.33 + 2 * FRAME);
		expect(notes.map((n) => n.midi)).toEqual([62]);
	});

	it('leaves the lower octave alone when the upper is picked on fewer frames than the stabilizer asks', () => {
		// Two frames an octave up at the end of a short low note: a squeak on
		// its release, not the note it was heading for.
		const notes = segment(frames(head(50, 2, 62)), 0.04 + 9 * FRAME);
		expect(notes.map((n) => n.midi)).toEqual([50]);
	});

	it('and when the upper octave comes first: the order is the evidence', () => {
		// Three frames an octave up and then seven unconfirmed frames low is no
		// crack INTO the upper octave, and the lower has the more frames.
		const notes = segment(
			frames([
				{ midi: 62, count: 3, warmup: true },
				{ midi: 50, count: 2, warmup: true },
				{ midi: 50, count: 5 }
			]),
			0.04 + 10 * FRAME
		);
		expect(notes.map((n) => n.midi)).toEqual([50]);
	});
});

describe('segmentNotes: third-harmonic (twelfth-up) locks', () => {
/** Frequency of a MIDI note in Hz (A4 = 440). */
	const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
	/** `count` frames at 60 fps from `from`, all on `midi`. */
	function run(midi: number, from: number, count: number, opts: { twelfthUp?: boolean } = {}): PitchReading[] {
		return Array.from({ length: count }, (_, i) => ({
			...makeReading(midi, from + i / 60),
			frequency: hz(midi),
			...(opts.twelfthUp ? { twelfthUp: true } : {})
		}));
	}
	/** A held D3 (one attack) whose middle third of a second reads as A4, its 3rd harmonic. */
	function heldD(lock: PitchReading[]): PitchReading[] {
		return [...run(50, 0, 10), ...lock, ...run(50, 0.5, 30)];
	}
/** Segment readings with no onsets, bleed or weak readings. */
	const segment = (readings: PitchReading[]) =>
		segmentNotes(readings, [0], readings[readings.length - 1].time + 1 / 60, undefined, undefined, undefined, [0]);

	it('folds a stretch flagged on every frame back into the held note', () => {
		const notes = segment(heldD(run(69, 10 / 60, 20, { twelfthUp: true })));
		expect(notes.map((n) => n.midi)).toEqual([50]);
		expect(notes[0].onsetTime).toBe(0);
		expect(notes[0].duration).toBeCloseTo(1, 2);
	});

	it('keeps an unflagged leap as the three notes it reads', () => {
		expect(segment(heldD(run(69, 10 / 60, 20))).map((n) => n.midi)).toEqual([50, 69, 50]);
	});

	it('needs a strong majority of the stretch: half its frames flagged is not a lock', () => {
		const lock = [...run(69, 10 / 60, 10, { twelfthUp: true }), ...run(69, 20 / 60, 10)];
		expect(segment(heldD(lock)).map((n) => n.midi)).toEqual([50, 69, 50]);
	});

	it('folds a whole note that locked from attack to release', () => {
		const notes = segment(run(69, 0, 30, { twelfthUp: true }));
		expect(notes.map((n) => n.midi)).toEqual([50]);
	});

	// CodeRabbit on PR #280: live ear training has no worklet onsets, so
	// resolveOnsets derives them from the readings, and a MIDI change at the
	// lock's edges cut the held note into three segments before the fold ran.
	it('folds the lock when the onsets come from the readings themselves (the live path)', () => {
		const readings = heldD(run(69, 10 / 60, 20, { twelfthUp: true }));
		const onsets = resolveOnsets([], readings);
		expect(onsets).toHaveLength(1);
		const notes = segmentNotes(readings, onsets, readings[readings.length - 1].time + 1 / 60);
		expect(notes.map((n) => n.midi)).toEqual([50]);
		expect(notes[0].duration).toBeCloseTo(1, 2);
	});

	it('an unflagged leap still earns its own onsets from the readings', () => {
		expect(resolveOnsets([], heldD(run(69, 10 / 60, 20)))).toHaveLength(3);
	});

	describe('foldTwelfthUpLockRuns (the stream-level fold the onset extractor reads)', () => {
		it('folds a run of three confident flagged frames a twelfth down, keeping the raw frequency', () => {
			const lock = run(69, 0, 3, { twelfthUp: true });
			const folded = foldTwelfthUpLockRuns(lock);
			expect(folded.map((r) => r.midi)).toEqual([50, 50, 50]);
			expect(folded.map((r) => r.midiFloat)).toEqual([50, 50, 50]);
			expect(folded.map((r) => r.frequency)).toEqual(lock.map((r) => r.frequency));
		});

		it('does not judge a run shorter than three confident frames', () => {
			expect(foldTwelfthUpLockRuns(run(69, 0, 2, { twelfthUp: true })).map((r) => r.midi)).toEqual([69, 69]);
		});

		it('counts no warmup frame toward the run, flagged or not', () => {
			const lock = run(69, 0, 5, { twelfthUp: true }).map((r, i) => ({ ...r, warmup: i < 3 }));
			expect(foldTwelfthUpLockRuns(lock).map((r) => r.midi)).toEqual([69, 69, 69, 69, 69]);
		});

		// 2026-11-04 Through the Blue to the Root: one and two-frame locks
		// at the bottom of a tongue's dip chopped the D3 run the re-articulation
		// tiers scan, so the dip never recovered inside a run.
		describe('a run too short to vote, with the fundamental on both sides', () => {
			/** Puts the given frames between two ten-frame runs of the fundamental. */
			const sandwich = (middle: PitchReading[]) => [
				...run(50, 0, 10),
				...middle,
				...run(50, (10 + middle.length) / 60, 10)
			];

			it('folds a single flagged frame', () => {
				const folded = foldTwelfthUpLockRuns(sandwich(run(69, 10 / 60, 1, { twelfthUp: true })));
				expect(new Set(folded.map((r) => r.midi))).toEqual(new Set([50]));
			});

			it('folds two flagged frames, keeping the raw frequency', () => {
				const stream = sandwich(run(69, 10 / 60, 2, { twelfthUp: true }));
				const folded = foldTwelfthUpLockRuns(stream);
				expect(new Set(folded.map((r) => r.midi))).toEqual(new Set([50]));
				expect(folded.map((r) => r.frequency)).toEqual(stream.map((r) => r.frequency));
			});

			it('folds each of two locks with one fundamental frame between them', () => {
				const stream = sandwich([
					...run(69, 10 / 60, 1, { twelfthUp: true }),
					...run(50, 11 / 60, 1),
					...run(69, 12 / 60, 2, { twelfthUp: true })
				]);
				expect(new Set(foldTwelfthUpLockRuns(stream).map((r) => r.midi))).toEqual(new Set([50]));
			});

			it('leaves an unflagged run alone', () => {
				const stream = sandwich(run(69, 10 / 60, 2));
				expect(foldTwelfthUpLockRuns(stream).filter((r) => r.midi === 69)).toHaveLength(2);
			});

			it('leaves a flagged run that leads to another note: a leap, not a lock', () => {
				const stream = [
					...run(50, 0, 10),
					...run(69, 10 / 60, 2, { twelfthUp: true }),
					...run(52, 12 / 60, 10)
				];
				expect(foldTwelfthUpLockRuns(stream).filter((r) => r.midi === 69)).toHaveLength(2);
			});

			it('leaves a flagged run at the edge of the stream', () => {
				const stream = [...run(69, 0, 2, { twelfthUp: true }), ...run(50, 2 / 60, 10)];
				expect(foldTwelfthUpLockRuns(stream).filter((r) => r.midi === 69)).toHaveLength(2);
			});

			it('leaves a run whose only flagged frames are warmup', () => {
				const stream = sandwich(run(69, 10 / 60, 2, { twelfthUp: true }).map((r) => ({ ...r, warmup: true })));
				expect(foldTwelfthUpLockRuns(stream).filter((r) => r.midi === 69)).toHaveLength(2);
			});
		});

		it('returns a new stream and leaves the caller\'s readings alone', () => {
			const lock = run(69, 0, 3, { twelfthUp: true });
			const folded = foldTwelfthUpLockRuns(lock);
			expect(folded).not.toBe(lock);
			expect(lock.map((r) => r.midi)).toEqual([69, 69, 69]);
		});
	});
});


describe('opening weak note recovery', () => {
	/** A reading at this MIDI whose raw frequency agrees with it. */
	const frame = (midi: number, time: number, extra: Partial<PitchReading> = {}): PitchReading => ({
		...makeReading(midi, time),
		frequency: 440 * 2 ** ((midi - 69) / 12),
		...extra
	});
	/** A four-frame warmup burst that never completes a window on one pitch. */
	const burst = () =>
		[0.35, 0.3667, 0.3833, 0.4].map((t, i) => frame(i === 3 ? 60 : 48, t, { warmup: true }));
	/** The confirmed note that follows the opening burst. */
	const following = () =>
		Array.from({ length: 12 }, (_, i) => frame(58, 0.6 + i / 60, { warmup: i < 5 }));
	/** A low-clarity plateau on the opening note, just ahead of the burst. */
	const weak = () =>
		Array.from({ length: 4 }, (_, i) => frame(48, 0.2833 + i / 60, { weak: true, clarity: 0.65 }));
	/** Segments the readings with the weak side channel and both onsets as worklet evidence. */
	const detect = (rs = [...burst(), ...following()], ws = weak()) =>
		segmentNotes(
			rs,
			[0.3369, 0.5024],
			1,
			undefined,
			undefined,
			undefined,
			[0.3369, 0.5024],
			[],
			[],
			ws
		);
	it('recovers an incomplete opening warmup corroborated by a weak plateau', () => {
		expect(detect().map((n) => n.midi)).toEqual([60, 58]);
	});
	it('keeps rejecting an uncorroborated startup burst', () => {
		expect(detect(undefined, []).map((n) => n.midi)).toEqual([58]);
	});
	it('rejects a weak plateau separated from the burst', () => {
		expect(
			detect(
				undefined,
				weak().map((r) => ({ ...r, time: r.time - 0.15 }))
			).map((n) => n.midi)
		).toEqual([58]);
	});
	it('rejects a plateau on a different pitch class', () => {
		expect(
			detect(
				undefined,
				weak().map((r) => ({ ...r, frequency: 440 * 2 ** ((49 - 69) / 12) }))
			).map((n) => n.midi)
		).toEqual([58]);
	});
	it('rejects low-level ring and non-plateau noise', () => {
		expect(
			detect(
				undefined,
				weak().map((r) => ({ ...r, rms: 0.001 }))
			).map((n) => n.midi)
		).toEqual([58]);
		expect(detect(undefined, weak().slice(0, 2)).map((n) => n.midi)).toEqual([58]);
	});
	// 2026-11-04 Through the Blue to the Root, a take no longer in the corpus,
	// so this test is the rule's only guard. Untrimmed, pre-entrance noise at
	// 0.001 read as both the burst and the frame after it, so a weak plateau
	// 28 dB under the note cleared a level gate measured on noise.
	it('measures the plateau against the note that stabilizes, not a noise-level warmup frame', () => {
		const quietBurst = burst().map((r) => ({ ...r, rms: 0.001 }));
		const note = following().map((r) => ({ ...r, rms: r.warmup ? 0.001 : 0.2 }));
		const quietWeak = weak().map((r) => ({ ...r, rms: 0.007 }));
		expect(detect([...quietBurst, ...note], quietWeak).some((n) => n.ghost)).toBe(false);
	});
	it('does not reinterpret an opening burst on the following note', () => {
		expect(
			detect([...burst().map((r) => frame(58, r.time, { warmup: true })), ...following()]).some(
				(n) => n.ghost
			)
		).toBe(false);
	});
});

describe('segmentNotes: second-harmonic (octave-up) locks at the edges of a note', () => {
	// The 2026-11-02 Root–Flat Third Ab3: its attack and decay read as its
	// 416 Hz 2nd harmonic and the sustain between as the fundamental, so the
	// subs were Ab4 · Ab3 · Ab4 and the sandwich rule took the two outer
	// locks as the note. A flagged sub folds an octave down before the subs
	// merge, in the twelfth-up fold's form.
	/** The equal-tempered frequency of a MIDI note. */
	const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
	/** A run of consecutive 60 fps readings on one MIDI, optionally flagged as an octave-up lock. */
	function run(midi: number, from: number, count: number, opts: { octaveUp?: boolean } = {}): PitchReading[] {
		return Array.from({ length: count }, (_, i) => ({
			...makeReading(midi, from + i / 60),
			frequency: hz(midi),
			...(opts.octaveUp ? { octaveUp: true } : {})
		}));
	}
	/** A held Ab3 (one attack) whose attack and decay read as Ab4. */
	function heldAb(attack: PitchReading[], decay: PitchReading[]): PitchReading[] {
		return [...attack, ...run(56, 12 / 60, 30), ...decay];
	}
	/** Segments readings as one note: a single attack at time zero, through the last frame. */
	const segment = (readings: PitchReading[]) =>
		segmentNotes(readings, [0], readings[readings.length - 1].time + 1 / 60, undefined, undefined, undefined, [0]);

	it('folds flagged attack and decay stretches back onto the fundamental between them', () => {
		const notes = segment(heldAb(run(68, 0, 12, { octaveUp: true }), run(68, 42 / 60, 20, { octaveUp: true })));
		expect(notes.map((n) => n.midi)).toEqual([56]);
		expect(notes[0].onsetTime).toBe(0);
		expect(notes[0].duration).toBeCloseTo(62 / 60, 2);
	});

	it('without the flag the sandwich rule still takes the outer stretches as the note', () => {
		expect(segment(heldAb(run(68, 0, 12), run(68, 42 / 60, 20))).map((n) => n.midi)).toEqual([68]);
	});

	it('needs a strong majority of each stretch: half its frames flagged is not a lock', () => {
		const attack = [...run(68, 0, 6, { octaveUp: true }), ...run(68, 6 / 60, 6)];
		const decay = [...run(68, 42 / 60, 10, { octaveUp: true }), ...run(68, 52 / 60, 10)];
		expect(segment(heldAb(attack, decay)).map((n) => n.midi)).toEqual([68]);
	});

	it('folds a whole note that locked from attack to release, and the whole-note vote does not drop it twice', () => {
		const notes = segment(run(68, 0, 30, { octaveUp: true }));
		expect(notes.map((n) => n.midi)).toEqual([56]);
	});

	it('folds the lock when the onsets come from the readings themselves (the live path)', () => {
		const readings = heldAb(run(68, 0, 12, { octaveUp: true }), run(68, 42 / 60, 20, { octaveUp: true }));
		const onsets = resolveOnsets([], readings);
		expect(onsets).toHaveLength(1);
		const notes = segmentNotes(readings, onsets, readings[readings.length - 1].time + 1 / 60);
		expect(notes.map((n) => n.midi)).toEqual([56]);
		expect(notes[0].duration).toBeCloseTo(62 / 60, 2);
	});

	it('an unflagged octave leap still earns its own onsets from the readings', () => {
		expect(resolveOnsets([], heldAb(run(68, 0, 12), run(68, 42 / 60, 20)))).toHaveLength(3);
	});

	/**
	 * 2026-12-19 Sharp 9 Flat 9 Dom, the last G#3. It reads on its 416 Hz 2nd
	 * harmonic and folds onto G#3, rightly. As it dies away its last three or
	 * four frames read 208 Hz, the fundamental itself, and two or three of them
	 * are flagged too (9–18 dB down, with the band playing). They were folded a
	 * second octave, and the piece, the last of its segment, stood as a G#2
	 * for 0.6 s.
	 */
	describe('a release that reads the fundamental the lock was folded onto', () => {
		/** Frames on one MIDI at the given levels, each flagged or not. */
		const piece = (midi: number, from: number, levels: number[], flags: boolean[]): PitchReading[] =>
			levels.map((rms, i) => ({
				...makeReading(midi, from + i / 60),
				frequency: hz(midi),
				rms,
				...(flags[i] ? { octaveUp: true } : {})
			}));
		const lock = run(68, 0, 14, { octaveUp: true });
		const release = piece(56, 14 / 60, [0.031, 0.023, 0.016], [false, true, true]);
		/**
		 * One attack, and the segment running on 0.6 s past its last frame, as a
		 * take's last note runs to the next one. Cut at the last frame the piece
		 * is a sliver, and the octave respell puts it back; that long it is not.
		 */
		const toNextNote = (readings: PitchReading[]) =>
			segmentNotes(readings, [0], readings[readings.length - 1].time + 0.6, undefined, undefined, undefined, [0]);

		it('is the same note, not a lock of its own an octave further down', () => {
			expect(toNextNote([...lock, ...release]).map((n) => n.midi)).toEqual([56]);
			expect(segment([...lock, ...release]).map((n) => n.midi)).toEqual([56]);
		});

		it('is left where it reads on the stream as well', () => {
			expect(new Set(foldOctaveUpLockRuns([...lock, ...release]).map((r) => r.midi))).toEqual(new Set([56]));
		});

		it('folds when its level rises: that is a note coming in, an octave under the one before', () => {
			const swell = piece(56, 14 / 60, [0.02, 0.05, 0.09], [false, true, true]);
			expect(foldOctaveUpLockRuns([...lock, ...swell]).slice(14).map((r) => r.midi)).toEqual([44, 44, 44]);
			expect(toNextNote([...lock, ...swell]).map((n) => n.midi)).toEqual([56, 44]);
		});

		it('folds when it holds as many flagged frames as the lock before it', () => {
			const brief = run(68, 0, 3, { octaveUp: true });
			const flagged = piece(56, 3 / 60, [0.031, 0.023, 0.016], [true, true, true]);
			expect(foldOctaveUpLockRuns([...brief, ...flagged]).slice(3).map((r) => r.midi)).toEqual([44, 44, 44]);
		});

		it('folds when the note before it was not a lock', () => {
			const plain = run(68, 0, 14);
			expect(foldOctaveUpLockRuns([...plain, ...release]).slice(14).map((r) => r.midi)).toEqual([44, 44, 44]);
		});

		it('folds when the frames do not follow the lock without a break', () => {
			const later = piece(56, 14 / 60 + 0.2, [0.031, 0.023, 0.016], [false, true, true]);
			expect(foldOctaveUpLockRuns([...lock, ...later]).slice(14).map((r) => r.midi)).toEqual([44, 44, 44]);
		});
	});

	describe('a few frames an octave under the note before them, at the end of a segment', () => {
		/**
		 * A note's length is its span, to the next onset or the end of the take,
		 * silence included. The octave clean-ups read that length on purpose
		 * (measured 2026-12-19). By its own frames this tail is a sliver and
		 * would fold into the longer note before it, and the tails the span
		 * keeps are mostly the true octave: a low note read on its second
		 * harmonic, unflagged, until its release lets the fundamental through.
		 * In the private archive (393 takes at five frame phases) that is an
		 * Ab3 of Fats Navarro - Wail in five takes and a G#3 of Chromatic
		 * Below Chord Tones; folded into the misread body, the one correct
		 * reading of the note is gone, which costs a hit wherever the octave
		 * counts. Where the body WAS folded, `isLockRelease` keeps the tail.
		 */
		const body = run(68, 0, 36);
		const tail = run(56, 36 / 60, 4);
		/** Segment the readings as one attack whose segment runs `rest` seconds past its last frame. */
		const untilNextNote = (readings: PitchReading[], rest: number) =>
			segmentNotes(readings, [0], readings[readings.length - 1].time + rest, undefined, undefined, undefined, [0]);

		it('stands as a note of its own while its segment runs on to the next onset', () => {
			expect(untilNextNote([...body, ...tail], 0.4).map((n) => n.midi)).toEqual([68, 56]);
		});
	});

	describe('foldOctaveUpLockRuns (the stream-level fold the onset extractor reads)', () => {
		it('folds a run of three confident flagged frames an octave down, keeping the raw frequency', () => {
			const lock = run(68, 0, 3, { octaveUp: true });
			const folded = foldOctaveUpLockRuns(lock);
			expect(folded.map((r) => r.midi)).toEqual([56, 56, 56]);
			expect(folded.map((r) => r.midiFloat)).toEqual([56, 56, 56]);
			expect(folded.map((r) => r.frequency)).toEqual(lock.map((r) => r.frequency));
		});

		it('does not judge a run shorter than three confident frames', () => {
			expect(foldOctaveUpLockRuns(run(68, 0, 2, { octaveUp: true })).map((r) => r.midi)).toEqual([68, 68]);
		});

		it('counts no warmup frame toward the run, flagged or not', () => {
			const lock = run(68, 0, 5, { octaveUp: true }).map((r, i) => ({ ...r, warmup: i < 3 }));
			expect(foldOctaveUpLockRuns(lock).map((r) => r.midi)).toEqual([68, 68, 68, 68, 68]);
		});

		it('folds a short flagged run with the fundamental on both sides', () => {
			const stream = [...run(56, 0, 10), ...run(68, 10 / 60, 2, { octaveUp: true }), ...run(56, 12 / 60, 10)];
			expect(new Set(foldOctaveUpLockRuns(stream).map((r) => r.midi))).toEqual(new Set([56]));
		});

		it('leaves a short flagged run that leads to another note', () => {
			const stream = [...run(56, 0, 10), ...run(68, 10 / 60, 2, { octaveUp: true }), ...run(58, 12 / 60, 10)];
			expect(foldOctaveUpLockRuns(stream).filter((r) => r.midi === 68)).toHaveLength(2);
		});

		it('leaves a twelfth-up flag to its own fold', () => {
			const lock = run(69, 0, 3).map((r) => ({ ...r, twelfthUp: true }));
			expect(foldOctaveUpLockRuns(lock).map((r) => r.midi)).toEqual([69, 69, 69]);
		});
	});
});

/**
 * 2026-11-15 "through-the-blue-to-the-root-2": the envelope tier found a
 * tongued F3 repeat, and the onset guard then dropped the repeat's first five
 * frames as the previous note's pitch. With no onset for the G3 that follows
 * 0.19 s later, the two F frames left never made a stable run, the G took the
 * segment and the repeat was scored MISSED.
 */
describe('segmentNotes: a tongued repeat too short to outlast the onset guard', () => {
	/**
	 * F3 for half a second, the F again for seven frames, then G3 with no
	 * onset of its own. `stop` collapses the envelope floor over the last
	 * 100 ms of the first F, as a tongue does.
	 */
	function take(stop: boolean): PitchReading[] {
		const out: PitchReading[] = [];
		for (let i = 0; i < 30; i++) out.push({ ...makeReading(53, i / 60), rmsMin: stop && i >= 24 ? 0.02 : 0.09 });
		for (let i = 30; i < 37; i++) out.push({ ...makeReading(53, i / 60), rmsMin: 0.09 });
		for (let i = 40; i < 70; i++) out.push({ ...makeReading(55, i / 60), rmsMin: 0.08 });
		return out;
	}
	const onset = 30 / 60 - 0.003;
	const duration = 70 / 60;
	/** Segment with `onset` as a re-articulation, the way the app passes one. */
	const segment = (readings: PitchReading[]) =>
		segmentNotes(readings, [0, onset], duration, undefined, undefined, undefined, [0], undefined, [onset]);

	it('keeps the repeat when the envelope stopped and restarted across the onset', () => {
		const notes = segment(take(true));
		expect(notes.map((n) => n.midi)).toEqual([53, 53, 55]);
		expect(notes[1].onsetTime).toBeCloseTo(onset, 6);
		// The G starts where its pitch does, not at the repeat's onset.
		expect(notes[2].onsetTime).toBeCloseTo(40 / 60, 6);
	});

	it('still guards when the floor never stopped — the old pitch gliding into a slur is stale', () => {
		const notes = segment(take(false));
		expect(notes.map((n) => n.midi)).toEqual([53, 55]);
		expect(notes[1].onsetTime).toBeCloseTo(onset, 6);
	});

	it('still guards when fewer than three frames of the old pitch sit inside the guard window', () => {
		// Two F frames inside the 80 ms window and one after it. Kept, the three
		// would make a stable run and a note; two frames are too few to say the
		// floor restarted, so the guard drops them and one stray frame is left.
		const kept = new Set([33, 34, 35].map((i) => i / 60));
		const readings = take(true).filter((r) => r.midi !== 53 || r.time < 0.5 || kept.has(r.time));
		expect(segment(readings).map((n) => n.midi)).toEqual([53, 55]);
	});

	it('still guards a worklet onset that no re-articulation backs — it says nothing about pitch', () => {
		const notes = segmentNotes(take(true), [0, onset], duration, undefined, undefined, undefined, [0, onset], undefined, []);
		expect(notes.map((n) => n.midi)).toEqual([53, 55]);
	});

	it('keeps the guard for readings that carry no envelope floor', () => {
		const readings = take(true).map((r) => {
			const { rmsMin: _floor, ...rest } = r;
			return rest;
		});
		expect(segment(readings).map((n) => n.midi)).toEqual([53, 55]);
	});
});
