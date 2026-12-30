import { scoreTake } from '$lib/audio/take-score';
import { scheduleFromData } from '$lib/audio/backing-track-schedule';
import { REPLAY_VOTE_PHASES } from '$lib/audio/phase-vote';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { describe, it, expect } from 'vitest';
import { replayFromAudioBuffer } from '$lib/audio/replay';
import {
	segmentNotes,
	validateOnsets,
	resolveOnsets,
	findReArticulations,
	getMetronomeBleedOnsets,
	findGhostNotes
} from '$lib/audio/note-segmenter';
import { runScorePipeline } from '$lib/scoring/score-pipeline';
import type { Phrase, PitchClass } from '$lib/types/music';
import type { DetectedNote } from '$lib/types/audio';
import { durationThroughLastReading, trimToPerformance } from '$lib/audio/capture-window';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goertzelMagnitude, type PitchReading, DEFAULT_HARMONIC_LOCK_BANDS } from '$lib/audio/pitch-frame';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { isTonguedNotch, UPPER_NOTCH_DB } from '$lib/audio/level-notch';
import { findFinePlateaus, fineSamples } from '$lib/audio/fine-pitch';
import { INSTRUMENTS, isInstrumentId } from '$lib/types/instruments';
import { loadWavFixture, makeFakeAudioBuffer, type FakeAudioBuffer } from '../helpers/audio-fixtures';

/**
 * Regression tests for the user-reported non-determinism bug.
 *
 * The fixture is a real recording (converted from webm → 16-bit mono WAV)
 * of a "Sixth–Octave Lift" lick played on Bb tenor saxophone. The prompt
 * shows written B4 → D5, which for tenor sax (sounds a major 9th below
 * written) is concert A3 → C4 — MIDI 57 → 60. The recording's measured
 * fundamentals (~220 Hz, ~261 Hz) match this exactly: the user played
 * the lick correctly.
 *
 * Despite the clean performance the live app reported three different
 * answers across three replays of the same recording: (Gb4, D4),
 * (B4, missed), (B4, D5). Non-determinism, not a performance error.
 *
 * Gates:
 *   1. Replay is deterministic (same input → same output).
 *   2. Replay detects the two notes the user actually played (concert
 *      A3 + C4 = MIDI 57, 60). Requires Phase 4 algorithmic fixes:
 *      warmup median seed, per-onset octave reset, clarity-weighted
 *      pitch-class vote, short-note fallback, and pitch-change-based
 *      sub-segmentation to handle legato transitions with no HFC onset.
 */

function loadFixture() {
	const wav = loadWavFixture('recordings/2026-04-14-a4-c5-tenor-sax.wav');
	return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
}

describe('pitch replay regression: A4 → C5 lick', () => {
	it('is deterministic across repeated replays', async () => {
		const buffer = loadFixture();
		const a = await replayFromAudioBuffer(buffer);
		const b = await replayFromAudioBuffer(buffer);

		expect(a.readings.length).toBe(b.readings.length);
		expect(a.onsets).toEqual(b.onsets);
		for (let i = 0; i < a.readings.length; i++) {
			expect(a.readings[i]).toEqual(b.readings[i]);
		}
	});

	it('detects the two notes the user actually played (A3, C4 concert)', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const validOnsets = validateOnsets(onsets, readings);
		const detected = segmentNotes(readings, validOnsets, duration);
		expect(detected.map((n) => n.midi)).toEqual([57, 60]);
	});
});

/**
 * Same lick ("Sixth–Octave Lift", bc-008) a fourth lower — concert G, so
 * E3 → G3 (MIDI 52 → 55) on Bb tenor sax (2026-07-29). The player performed it
 * correctly, but the first note is a textbook octave-UP detection failure:
 *
 *   - E3's 165 Hz fundamental radiates only ~4% of the energy of its 330 Hz
 *     2nd harmonic (the spectrum carries a full harmonic series rooted at
 *     165 Hz — partials at 165, 331, 496, 663, 830, 996 Hz — with the
 *     fundamental the weakest of them).
 *   - McLeod locks onto the dominant 2nd harmonic, so all 93 confident frames
 *     of the note report E4 (MIDI 64). `correctSubharmonic` only lifts
 *     octave-DOWN picks and the segmenter's octave-boundary merge needs an
 *     adjacent correctly-detected E3 segment to collapse toward — there is
 *     none, the whole note is locked — so before the fix the note segmented as
 *     E4 and scored 0 (saved pitchAccuracy 0.5, overall 0.670).
 *
 * The fix flags each frame with `isOctaveUpLock` — the spectral mirror of
 * `correctSubharmonic`, whose odd-harmonic test (energy at 1.5f/2.5f ⇒ a real
 * fundamental at f/2) fires on every locked frame here — and the segmenter drops
 * the whole note an octave when a strong majority of its frames carry the flag
 * (`mergeWholeNoteOctaveUpLocks`). The note-level majority is what keeps genuine
 * low notes safe: the correctly-detected E3 in the Third–Fifth Rise fixture below
 * (empty E2 odd bins) flags ~0% of its frames, and a mid-register note's lone
 * attack-transient frame is outvoted rather than rewritten.
 */
describe('pitch replay regression: Sixth–Octave Lift octave-up lock (concert G, E3→G3)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-07-29-sixth-octave-lift.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// Two-note phrase: E3 (dotted half) → G3 (quarter). Concert G.
	const expectedPhrase: Phrase = {
		id: 'bc-008_G',
		name: 'Sixth–Octave Lift',
		timeSignature: [4, 4],
		key: 'G',
		notes: [
			{ pitch: 52, duration: [3, 4], offset: [0, 1] }, // E3
			{ pitch: 55, duration: [1, 4], offset: [3, 4] }  // G3
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 18, rhythmComplexity: 18, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	it('is deterministic across repeated replays', async () => {
		const buffer = loadFixture();
		const a = await replayFromAudioBuffer(buffer);
		const b = await replayFromAudioBuffer(buffer);

		expect(a.readings.length).toBe(b.readings.length);
		expect(a.onsets).toEqual(b.onsets);
		for (let i = 0; i < a.readings.length; i++) {
			expect(a.readings[i]).toEqual(b.readings[i]);
		}
	});

	it('detects the true fundamentals E3 (52) and G3 (55), not the 2nd-harmonic E4', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const validOnsets = validateOnsets(onsets, readings);
		const detected = segmentNotes(readings, validOnsets, duration);
		expect(detected.map((n) => n.midi)).toEqual([52, 55]);
	});

	it('scores both notes as pitch hits (was 0.5 pitch / 0.670 overall)', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const validOnsets = validateOnsets(onsets, readings);
		const detected = segmentNotes(readings, validOnsets, duration);

		// transportSeconds 0 reproduces the saved alignment: expected times
		// [0, 1.714 s] vs detected onsets [0.151, 1.967 s] give a median offset
		// of 0.202 s, exactly the saved latencyCorrectionMs (201.66).
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 105,
			transportSeconds: 0,
			swing: 0.6,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.notesHit).toBe(2);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * Second regression recording: same lick (concert A3 → C4 on Bb tenor sax)
 * but captured with a noisy mic preamble. Pitchy locks onto ~82 Hz rumble
 * for the first 5 frames with clarity 1.00 before the user starts playing.
 *
 * Before the fix, resolveOnsets blindly prepended readings[0].time = 0.000
 * to the onset list, creating a spurious E2 (40) note covering the silence
 * that preceded the real phrase. The fix caps the prepend to a backward
 * window relative to the first real onset, so island noise bursts are
 * ignored.
 */
describe('pitch replay regression: noisy preamble does not produce a leading ghost note', () => {
	function loadFixture() {
		const wav = loadWavFixture('recordings/2026-04-14-a3-c4-tenor-noisefloor.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	it('is deterministic across repeated replays', async () => {
		const buffer = loadFixture();
		const a = await replayFromAudioBuffer(buffer);
		const b = await replayFromAudioBuffer(buffer);

		expect(a.readings.length).toBe(b.readings.length);
		expect(a.onsets).toEqual(b.onsets);
		for (let i = 0; i < a.readings.length; i++) {
			expect(a.readings[i]).toEqual(b.readings[i]);
		}
	});

	it('ignores the 82 Hz island at capture start', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration);

		expect(detected.map((n) => n.midi)).toEqual([57, 60]);
		expect(detected[0].onsetTime).toBeGreaterThan(1.0); // real A3 starts ~1.37s
	});
});

/**
 * Third regression recording: "Upper Neighbor on Root" (C4 → D4 → C4) played
 * legato with the C4 attack starting at t=0. The HFC-ratio worklet needs a
 * silence-to-signal transition to fire, so it produces only ONE onset (1.355 s)
 * for the whole take — at the *third* C, where there's a brief decay before
 * the re-articulation.
 *
 * Before the fix, resolveOnsets prepended a single anchor at 0.867 s
 * (PREPEND_BACKWARD_WINDOW = 0.5 s before the first worklet onset). The
 * segmenter then discarded readings 0–47 (the entire first C and most of
 * the D), and reported the remaining D-tail as the "first" detected note.
 *
 * After the fix, we walk the pre-onset readings and prepend an onset at the
 * start of every stable pitch run, recovering the missed C and D attacks.
 */
describe('pitch replay regression: legato C-D-C recovers pre-worklet-onset notes', () => {
	function loadFixture() {
		const wav = loadWavFixture('recordings/2026-04-19-upper-neighbor-on-root.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	it('detects the C-D-C pitch sequence the user actually played', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration);

		// Collapse adjacent-same pitch classes so any surviving McLeod
		// subharmonic glitch (Bug 2 — same pitch class, different octave)
		// inside the sustained final C doesn't break this assertion.
		const pcs = detected.map((n) => ((n.midi % 12) + 12) % 12);
		const distinctPcs = pcs.filter((pc, i, a) => i === 0 || pc !== a[i - 1]);
		expect(distinctPcs).toEqual([0, 2, 0]); // C, D, C
	});

	it('places the first detected note within the first ~150 ms', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration);

		// The user's first C attack lands at ~t=0; allow a little slack for
		// the warmup window and the first stable-run anchor.
		expect(detected[0].onsetTime).toBeLessThan(0.15);
		expect(detected[0].midi).toBe(60);
	});

	it('detects exactly the three notes the user played, no ghosts', async () => {
		// Strict assertion for Bug 2: a McLeod subharmonic during the bend
		// at the end of the sustained final C used to leak through as a C3
		// ghost AND split the real C4 into two segments.
		//
		// The detector now lifts that end-of-note subharmonic back to C4 at the
		// source (correctSubharmonic in pitch-frame.ts), so the C3 ghost is gone
		// — but the bend still drops a ~120 ms window of readings, and without
		// attack evidence the segmenter conservatively splits the surrounding
		// same-pitch C4 across that gap. The live path supplies worklet onsets,
		// so mergeSamePitchWithoutAttack rejoins the two halves (no attack at the
		// gap); replay the same way here to assert the production result.
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration, undefined, undefined, undefined, onsets);

		expect(detected.map((n) => n.midi)).toEqual([60, 62, 60]);
	});
});

/**
 * Fourth regression recording: "Locrian Descent" played on Bb tenor sax in
 * concert F. Phrase as written: F D C C A G F F (8 eighth notes). The user
 * actually played F D C A G F F F — they dropped the second C and added one
 * extra F at the end. The live app reported a 49.4% score; the player's
 * actual performance, correctly segmented, should land in the ~73% range.
 *
 * This recording exercises three independent segmentation issues that the
 * earlier fixes left unaddressed:
 *
 *   - **D3 phantom inside the F4-D4 transition.** Pitchy returns the half-
 *     frequency for ~67ms at the D4 attack. The pre-onset Phase 4 octave-
 *     collapse drops it from becoming an onset, but the D3 readings still
 *     live inside the previous segment — fixed post-emit by the cross-
 *     segment ±12 collapse in segmentNotes.
 *   - **A3 lost as a 2-frame outlier.** The real A3 only kept 2 readings
 *     above the clarity threshold, and as the LAST run before the worklet
 *     onset its `gapAfter` was 0 (edge of the filtered preOnset array) —
 *     fixed by threading the upcoming worklet onset as `nextEventTime` into
 *     findStableRunStarts, plus a MIDI-aware ATTACK_DEDUP guard so the
 *     near-coincident A3 stable-run-start isn't merged into the worklet
 *     onset of the differently-pitched G3 attack.
 *   - **Trailing C7 phantom.** 3 reset-induced warmup readings at MIDI 81
 *     formed a stable run inside the final segment — fixed by rejecting
 *     all-warmup sub-segments in emitNote.
 */
describe('pitch replay regression: Locrian Descent (concert F, 2026-05-07)', () => {
	function loadFixture() {
		const wav = loadWavFixture('recordings/2026-05-07-locrian-descent.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// The expected phrase, transposed to chord-root F. 8 eighth notes
	// at sequential 1/8 offsets — the saved phrase data in the original
	// diagnostics export reduces to exactly these tuples.
	const expectedPhrase: Phrase = {
		id: 'fixture',
		name: 'Locrian Descent',
		timeSignature: [4, 4],
		key: 'F',
		notes: [
			{ pitch: 65, duration: [1, 8], offset: [0, 1] }, // F
			{ pitch: 62, duration: [1, 8], offset: [1, 8] }, // D
			{ pitch: 60, duration: [1, 8], offset: [1, 4] }, // C
			{ pitch: 60, duration: [1, 8], offset: [3, 8] }, // C
			{ pitch: 57, duration: [1, 8], offset: [1, 2] }, // A
			{ pitch: 55, duration: [1, 8], offset: [5, 8] }, // G
			{ pitch: 53, duration: [1, 8], offset: [3, 4] }, // F
			{ pitch: 53, duration: [1, 8], offset: [7, 8] }  // F
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 18, rhythmComplexity: 18, lengthBars: 1 },
		category: 'diminished-chord',
		tags: [],
		source: 'curated'
	};

	it('segments the recording into 8 notes matching what the player actually played', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration);

		// Player's performance: F D C A G F F F (8 notes). MIDI:
		expect(detected.map((n) => n.midi)).toEqual([65, 62, 60, 57, 55, 53, 53, 53]);
	});

	it('scores the recording in the expected post-fix range (~73%)', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(readings, resolved, duration);

		// transportSeconds and tempo/swing match the saved alignment context.
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: -0.964,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		// Saved score was 0.494. With all the segmenter fixes the player gets
		// ~5/8 pitch matches via DTW (in-order, three mismatches), and rhythm
		// aligns much better with 8 well-distributed onsets. Bounds allow for
		// DTW tie-break variation across small replay-vs-live timing shifts.
		expect(result.chosen.overall).toBeGreaterThan(0.65);
		expect(result.chosen.overall).toBeLessThan(0.78);
		expect(result.chosen.notesHit).toBeGreaterThanOrEqual(5);
	});
});

/**
 * Fifth regression recording: "Blues Curl Down" (concert F, 2026-05-20).
 * Three-note phrase Ab Ab F (quarter quarter half) played in-time on tenor
 * sax at 100 BPM with the metronome audible in the recording. The user
 * tongued the second Ab cleanly — there's a real envelope dip-and-rise at
 * t ≈ 0.55–0.62 s and a clarity dip-and-recovery at t ≈ 0.42–0.50 s — but
 * the soft attack didn't cross the worklet's 3× HFC ratio against the EMA
 * of the sustained first Ab, so the live segmenter saw only two notes
 * (one long Ab, one F) and the DTW marked the first expected Ab as
 * MISSED. The saved score was 0.580 ("fair"), pitch 2/3, rhythm 0.451.
 *
 * After the fix:
 *   - `findReArticulations` scans inside the same-MIDI run, finds the
 *     paired clarity + RMS dip, and emits a synthetic onset at the RMS
 *     recovery point (~0.6 s).
 *   - The segmenter splits the long Ab into two notes; the articulation
 *     onset is also passed as attack evidence so `mergeSamePitchWithoutAttack`
 *     doesn't collapse it.
 *   - DTW now aligns 3-to-3 with no missed notes; scorer no longer
 *     anchors to the bar grid (the median latency correction handles any
 *     constant offset on its own).
 */
describe('pitch replay regression: Blues Curl Down re-articulation (concert F, 2026-05-20)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-05-20-blues-curl-down.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// Three-note phrase: Ab Ab F at offsets 0, 1/4, 1/2 (quarter quarter half).
	const expectedPhrase: Phrase = {
		id: 'fixture',
		name: 'Blues Curl Down',
		timeSignature: [4, 4],
		key: 'F',
		notes: [
			{ pitch: 56, duration: [1, 4], offset: [0, 1] }, // Ab
			{ pitch: 56, duration: [1, 4], offset: [1, 4] }, // Ab
			{ pitch: 53, duration: [1, 2], offset: [1, 2] }  // F
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 18, rhythmComplexity: 18, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	it('detects three onsets including the second-Ab re-articulation', async () => {
		const buffer = loadFixture();
		const { readings, onsets } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);

		// The re-articulation detector should add at least one onset that
		// the worklet missed.
		expect(articulationOnsets.length).toBeGreaterThan(0);
		expect(allOnsets.length).toBeGreaterThanOrEqual(3);

		// Expected attack times (±100 ms): 0, 0.6, 1.08 s.
		// The first onset is recovered by the stable-run prepend (user
		// attacked at recording start). The second is the new re-articulation
		// onset. The third is the Ab→F transition (pitch change).
		const target = [0.0, 0.6, 1.08];
		const matched = target.map((t) =>
			allOnsets.find((o) => Math.abs(o - t) < 0.1)
		);
		expect(matched.every((m) => m !== undefined)).toBe(true);
	});

	it('segments into three notes [Ab, Ab, F]', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);

		expect(detected.map((n) => n.midi)).toEqual([56, 56, 53]);
		// Middle note (second Ab) starts somewhere between 0.50 s and 0.70 s.
		expect(detected[1].onsetTime).toBeGreaterThan(0.45);
		expect(detected[1].onsetTime).toBeLessThan(0.75);
	});

	it('scores three matched notes with high overall', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		// All three expected notes should be matched, none missed, no extras.
		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		// Pitch is a perfect 3/3 and rhythm should be tight enough for a
		// passing overall — the user played in time with the metronome.
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

/**
 * Sixth regression recording: "Blues Curl Up" (concert F, 2026-05-20). The
 * mirror image of Blues Curl Down — F quarter, Ab quarter, Ab half — and
 * the same failure mode in a different shape. Here `extractOnsetsFromReadings`
 * *did* produce a baseline onset at the second Ab attack (the clarity-dropout
 * gap was wide enough to register), but `mergeSamePitchWithoutAttack`
 * collapsed it back together because no worklet onset was nearby. The saved
 * score was 0.552 ("fair"), pitch 2/3, rhythm 0.381 with one MISS.
 *
 * This case exercises the second-half of the re-articulation fix: even when
 * a baseline boundary already exists, the articulation onsets emitted by
 * `findReArticulations` must reinforce it as attack evidence so the merge
 * pass doesn't undo the split.
 */
describe('pitch replay regression: Blues Curl Up re-articulation (concert F, 2026-05-20)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-05-20-blues-curl-up.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	const expectedPhrase: Phrase = {
		id: 'fixture',
		name: 'Blues Curl Up',
		timeSignature: [4, 4],
		key: 'F',
		notes: [
			{ pitch: 53, duration: [1, 4], offset: [0, 1] }, // F
			{ pitch: 56, duration: [1, 4], offset: [1, 4] }, // Ab
			{ pitch: 56, duration: [1, 2], offset: [1, 2] }  // Ab
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 18, rhythmComplexity: 18, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	it('emits an articulation onset near the second-Ab attack', async () => {
		const buffer = loadFixture();
		const { readings, onsets } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);

		expect(articulationOnsets.length).toBeGreaterThan(0);
		// At least one articulation onset lands in the expected window for
		// the second Ab attack (beat 2 = 1.2 s; ±200 ms tolerance to absorb
		// the user's small lead and the algorithm's recovery-point pick).
		const nearSecondAb = articulationOnsets.some(
			(t) => Math.abs(t - 1.2) < 0.2
		);
		expect(nearSecondAb).toBe(true);
	});

	it('segments into three notes [F, Ab, Ab]', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);

		expect(detected.map((n) => n.midi)).toEqual([53, 56, 56]);
		// The second Ab starts somewhere between 1.05 s and 1.30 s — the
		// user attacked slightly ahead of beat 2 (real performance, not
		// quantized) and the detector picks up the recovery point.
		expect(detected[2].onsetTime).toBeGreaterThan(1.0);
		expect(detected[2].onsetTime).toBeLessThan(1.35);
	});

	it('scores three matched notes with high overall', async () => {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

/**
 * Seventh regression recording: "Blues Curl Up" (concert G, 2026-05-22). Same
 * phrase shape as the 2026-05-20 concert-F version — root quarter, ♭3 quarter,
 * ♭3 half — and same algorithmic failure mode (player tongues the second ♭3
 * cleanly, segmenter sees only two notes, scorer marks the third expected note
 * MISSED, saved score "fair" ≈ 0.64). The new wrinkle: the tongue stop is
 * clean enough that the pitch detector loses the signal entirely for
 * 130–220 ms around the boundary. The 2026-05-20 fix's findReArticulations
 * scans for a paired clarity-dip + RMS-dip pattern *inside the readings* —
 * but here the RMS dip happens during a stretch where the detector emits no
 * non-warmup readings, so the dip is invisible and findReArticulationsInSegment
 * bails on the RMS-drop test. Two takes captured back-to-back (sessionIds
 * 1779409504311 and 1779409492327) show the same failure.
 *
 * Fix direction: the same-MIDI reading-gap is itself attack evidence — a
 * sustained reed note doesn't lose pitch tracking for >50 ms except at a
 * tongue stop — so findReArticulations also emits an articulation onset at
 * the resumption of any same-MIDI run that contains a non-warmup time gap
 * above RE_ARTICULATION_READING_GAP.
 */
describe('pitch replay regression: Blues Curl Up dropout-gap re-articulation (concert G, 2026-05-22)', () => {
	const expectedPhrase: Phrase = {
		id: 'fixture',
		name: 'Blues Curl Up',
		timeSignature: [4, 4],
		key: 'G',
		notes: [
			{ pitch: 55, duration: [1, 4], offset: [0, 1] }, // G
			{ pitch: 58, duration: [1, 4], offset: [1, 4] }, // B♭
			{ pitch: 58, duration: [1, 2], offset: [1, 2] }  // B♭
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 18, rhythmComplexity: 18, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const takes: { label: string; file: string }[] = [
		{ label: 'take A (session 1779409504311)', file: 'recordings/2026-05-22-blues-curl-up.wav' },
		{ label: 'take B (session 1779409492327)', file: 'recordings/2026-05-22-blues-curl-up-b.wav' }
	];

	for (const { label, file } of takes) {
		describe(label, () => {
			function loadFixture(): FakeAudioBuffer {
				const wav = loadWavFixture(file);
				return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
			}

			it('emits an articulation onset near the second-B♭ attack', async () => {
				const buffer = loadFixture();
				const { readings, onsets } = await replayFromAudioBuffer(buffer);
				const baseOnsets = resolveOnsets(onsets, readings);
				const articulationOnsets = findReArticulations(readings, baseOnsets);

				expect(articulationOnsets.length).toBeGreaterThan(0);
				// Re-articulation lands around beat 2 of the phrase (1.2 s nominal,
				// ±200 ms tolerance for the user's small lead and the detector's
				// recovery-point pick).
				const nearSecondBb = articulationOnsets.some(
					(t) => Math.abs(t - 1.2) < 0.2
				);
				expect(nearSecondBb).toBe(true);
			});

			it('segments into three notes [G, B♭, B♭]', async () => {
				const buffer = loadFixture();
				const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
				const baseOnsets = resolveOnsets(onsets, readings);
				const articulationOnsets = findReArticulations(readings, baseOnsets);
				const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
				const detected = segmentNotes(
					readings,
					allOnsets,
					duration,
					undefined,
					undefined,
					undefined,
					onsets,
					undefined,
					articulationOnsets
				);

				expect(detected.map((n) => n.midi)).toEqual([55, 58, 58]);
				// Third note (second B♭) starts somewhere between 1.0 s and 1.35 s.
				expect(detected[2].onsetTime).toBeGreaterThan(1.0);
				expect(detected[2].onsetTime).toBeLessThan(1.35);
			});

			it('scores three matched notes with high overall', async () => {
				const buffer = loadFixture();
				const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
				const baseOnsets = resolveOnsets(onsets, readings);
				const articulationOnsets = findReArticulations(readings, baseOnsets);
				const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
				const detected = segmentNotes(
					readings,
					allOnsets,
					duration,
					undefined,
					undefined,
					undefined,
					onsets,
					undefined,
					articulationOnsets
				);

				const result = runScorePipeline({
					detected,
					phrase: expectedPhrase,
					tempo: 100,
					transportSeconds: 0,
					swing: 0.65,
					bleedFilterEnabled: false,
					octaveInsensitive: false
				});

				for (const nr of result.chosen.noteResults) {
					expect(nr.missed).toBe(false);
					expect(nr.extra).toBe(false);
				}
				expect(result.chosen.notesHit).toBe(3);
				expect(result.chosen.pitchAccuracy).toBe(1);
				expect(result.chosen.overall).toBeGreaterThan(0.85);
			});
		});
	}
});

/**
 * Eighth regression recording: "Flat Five Chromatic Up" (concert G,
 * 2026-06-21). The app rendered bc-045_G as C4 C4 D4 (quarter quarter half);
 * the player tongued the two C4s in time on tenor sax at 100 BPM, no backing
 * track. The second attack was soft — the HFC worklet missed it — and across
 * the boundary the pitch detector dropped ~6 frames (a 100 ms reading gap at
 * t ≈ 0.33→0.43 s) while the RMS stepped UP ~2× on the re-attack without ever
 * dipping below the pre-gap level.
 *
 * That short-gap-with-rising-RMS shape fell between findReArticulations' two
 * passes: the bare-gap pass wanted a gap ≥ 150 ms (this one is 100 ms) and the
 * dip-and-rise pass wanted a measurable RMS dip (this one only rises). With no
 * articulation onset, mergeSamePitchWithoutAttack collapsed the two C4s into
 * one, the DTW marked the second expected note MISSED, and the saved score was
 * 0.62 ("fair"), pitch 2/3, rhythm 0.547.
 *
 * The fix gives the gap pass a corroborated lower tier: a gap ≥ the segmenter's
 * own 75 ms split threshold counts as a re-articulation when the RMS clearly
 * steps up across it (a re-attack a sustain dropout never produces).
 */
describe('pitch replay regression: Flat Five Chromatic Up short-gap re-articulation (concert G, 2026-06-21)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-06-21-flat-five-chromatic-up.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// bc-045_G as the scorer saw it: a repeated C4 then D4.
	const expectedPhrase: Phrase = {
		id: 'bc-045_G',
		name: 'Flat Five Chromatic Up',
		timeSignature: [4, 4],
		key: 'G',
		notes: [
			{ pitch: 60, duration: [1, 4], offset: [0, 1] }, // C4
			{ pitch: 60, duration: [1, 4], offset: [1, 4] }, // C4
			{ pitch: 62, duration: [1, 2], offset: [1, 2] }  // D4
		],
		harmony: [],
		difficulty: { level: 15, pitchComplexity: 16, rhythmComplexity: 15, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	// Mirror the production ear-training path: resolveOnsets →
	// findReArticulations → segmentNotes(..., articulationOnsets). No backing
	// track was used, so no bleed onsets.
	async function detectFromFixture() {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		return segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);
	}

	it('segments into three notes [C, C, D] instead of merging the two C4s', async () => {
		const detected = await detectFromFixture();

		expect(detected.map((n) => n.midi)).toEqual([60, 60, 62]);
		// Second C4 re-articulation lands in the 0.40–0.55 s window.
		expect(detected[1].onsetTime).toBeGreaterThan(0.35);
		expect(detected[1].onsetTime).toBeLessThan(0.6);
	});

	it('scores three matched notes with high overall', async () => {
		const detected = await detectFromFixture();

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

/**
 * Sixth regression recording: "Blues Curl Up" (concert D, 2026-06-24). The
 * day's tonality (concert D) snapped the lick's E→F# blue note down to F, so
 * bc-041_D rendered as D F F (quarter quarter half); the player tongued the
 * two Fs in time on tenor sax at 100 BPM, no backing track.
 *
 * This is the SAME dead zone the Flat Five Chromatic Up fix targeted — a soft
 * re-attack the HFC worklet missed, leaving a short reading gap with RISING
 * RMS (no dip for the dip-and-rise scan, < 150 ms for the bare-gap tier) — but
 * with a WEAKER step-up: the pitch detector resumed on the new note's decay
 * shoulder (the attack peak fell inside the 117 ms reading gap), so the
 * measured rise across the gap is only ~1.26× rather than the flat-five ~2×.
 * The short-gap tier's 1.5× floor rejected it, mergeSamePitchWithoutAttack
 * collapsed the two Fs, the third expected note was marked MISSED, and the
 * saved score was 0.627 ("fair"), pitch 2/3.
 *
 * The fix adds the discriminating axis the ratio alone can't supply: a genuine
 * soft-tongue silence emits NO frames across the hole (the worklet missed it,
 * so the octave stabilizer never reset), whereas a stabilizer-reset artifact
 * (e.g. the C-D-C upper-neighbor fixture, whose final-C "gap" is bridged by
 * warmup frames and shows an even LARGER 1.27× rise) is warmup-bridged. Gating
 * the short-gap tier on a true reading-time silence lets the rise floor drop to
 * 1.2× to admit this re-attack without re-admitting the warmup-bridged glitch.
 */
describe('pitch replay regression: Blues Curl Up weak-step-up re-articulation (concert D, 2026-06-24)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-06-24-blues-curl-up.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// bc-041_D as the scorer saw it after the tonality snap: D F F.
	const expectedPhrase: Phrase = {
		id: 'bc-041_D',
		name: 'Blues Curl Up',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 62, duration: [1, 4], offset: [0, 1] }, // D
			{ pitch: 65, duration: [1, 4], offset: [1, 4] }, // F
			{ pitch: 65, duration: [1, 2], offset: [1, 2] }  // F
		],
		harmony: [],
		difficulty: { level: 13, pitchComplexity: 11, rhythmComplexity: 15, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	// Mirror the production ear-training path: resolveOnsets →
	// findReArticulations → segmentNotes(..., articulationOnsets). No backing
	// track was used, so no bleed onsets.
	async function detectFromFixture() {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		return segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);
	}

	it('emits an articulation onset near the second-F attack', async () => {
		const buffer = loadFixture();
		const { readings, onsets } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);

		expect(articulationOnsets.length).toBeGreaterThan(0);
		// The re-attack lands around beat 2 of the phrase (~1.05 s), ±200 ms.
		const nearSecondF = articulationOnsets.some((t) => Math.abs(t - 1.05) < 0.2);
		expect(nearSecondF).toBe(true);
	});

	it('segments into three notes [D, F, F] instead of merging the two Fs', async () => {
		const detected = await detectFromFixture();

		expect(detected.map((n) => n.midi)).toEqual([62, 65, 65]);
		// Third note (second F) re-articulation lands in the 1.0–1.35 s window.
		expect(detected[2].onsetTime).toBeGreaterThan(1.0);
		expect(detected[2].onsetTime).toBeLessThan(1.35);
	});

	it('scores three matched notes with high overall', async () => {
		const detected = await detectFromFixture();

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

/**
 * Ninth regression recording: "Blues Curl Down" (concert Bb, 2026-06-25).
 * The softest re-articulation seen so far. Phrase Db Db Bb (quarter quarter
 * half, bc-042_Bb) on tenor sax at 100 BPM, no backing track. The player
 * tongued the second Db with a *legato* tongue at t ≈ 0.47 s — the airflow
 * never stopped, so unlike every prior curl fixture there is NO reading gap
 * and NO envelope dip (rms actually rises across the attack), and the clarity
 * dip is only ~0.04 (under RE_ARTICULATION_CLARITY_DROP). The worklet's
 * amplitude-weighted HFC never moved (it fired only at the Db→Bb transition,
 * 1.09 s, plus three post-phrase key clicks), so the live segmenter saw two
 * notes (one long Db, one Bb) and the DTW marked the second Db MISSED. The
 * saved score was 0.631 ("fair"), pitch 2/3.
 *
 * What the prior passes can't see and the fix adds:
 *   - The re-attack injects a broadband high-frequency burst: the per-frame
 *     `hfRms` (RMS of the first-difference high-pass, captured in detectFrame)
 *     spikes ~0.012 → 0.067 (≈5.5×) at t ≈ 0.47 s while midiFloat dips
 *     61.1 → 60.94 (the reed resetting).
 *   - `findReArticulations`' HF-transient tier fires on that spike, gated on a
 *     coincident fundamental perturbation (≥0.1 st) so a superimposed key
 *     click — broadband but leaving the fundamental steady — is rejected.
 *   - The synthetic onset splits the long Db into two and reinforces the
 *     boundary as attack evidence, so DTW aligns 3-to-3.
 *
 * Because the fix lives in detectFrame (hfRms), only the WAV-replay path
 * exercises it — readings restored from the saved diagnostic JSON predate the
 * hfRms field and deliberately skip the HF tier.
 */
describe('pitch replay regression: Blues Curl Down legato-tongue re-articulation (concert Bb, 2026-06-25)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-06-25-blues-curl-down.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// bc-042_Bb: Db Db Bb (the blue third tongued twice, curling down to root).
	const expectedPhrase: Phrase = {
		id: 'bc-042_Bb',
		name: 'Blues Curl Down',
		timeSignature: [4, 4],
		key: 'Bb',
		notes: [
			{ pitch: 61, duration: [1, 4], offset: [0, 1] }, // Db
			{ pitch: 61, duration: [1, 4], offset: [1, 4] }, // Db
			{ pitch: 58, duration: [1, 2], offset: [1, 2] }  // Bb
		],
		harmony: [],
		difficulty: { level: 13, pitchComplexity: 11, rhythmComplexity: 15, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	// Mirror the production ear-training path. No backing track → no bleed onsets.
	async function detectFromFixture() {
		const buffer = loadFixture();
		const { readings, onsets, duration } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		return segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);
	}

	it('emits an HF-transient articulation onset near the second-Db attack', async () => {
		const buffer = loadFixture();
		const { readings, onsets } = await replayFromAudioBuffer(buffer);
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);

		expect(articulationOnsets.length).toBeGreaterThan(0);
		// The legato re-attack lands around beat 1 (~0.47 s), ±0.2 s.
		const nearSecondDb = articulationOnsets.some((t) => Math.abs(t - 0.47) < 0.2);
		expect(nearSecondDb).toBe(true);
	});

	it('segments into three notes [Db, Db, Bb] instead of merging the two Dbs', async () => {
		const detected = await detectFromFixture();

		expect(detected.map((n) => n.midi)).toEqual([61, 61, 58]);
		// Second Db re-articulation lands in the 0.35–0.65 s window.
		expect(detected[1].onsetTime).toBeGreaterThan(0.35);
		expect(detected[1].onsetTime).toBeLessThan(0.65);
	});

	it('scores three matched notes with high overall', async () => {
		const detected = await detectFromFixture();

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

/**
 * Guard for the HF-transient pass against a McLeod octave artifact, on the
 * WAV-replay path (the JSON-fixture test for this recording exercises the
 * saved-readings path, which predates hfRms and never runs the HF tier).
 *
 * "Octave–Flat Seven Drop" (concert D, 2026-05-19): the true phrase collapses
 * to [D4, C4]. Mid-phrase, McLeod locks onto the C4's second harmonic for a
 * stretch, producing a spurious C5 (midi 72) run. That run is broadband AND
 * pitch-unstable (the detector flips ~0.33 st), so it clears the HF-spike and
 * pitch-perturbation gates — but it sits on a DECAYING envelope (post/pre rms
 * ≈ 0.61). Without the rms-sustain gate the HF pass emitted an articulation
 * onset at ~1.6 s, which blocked mergeOctaveBoundariesWithoutAttack and left
 * the C5 artifact uncollapsed ([62, 72, 72, 72, 60]). The energy-sustain
 * corroborator rejects it, so the octave collapse runs and the result is the
 * correct [D4, C4]. (A real re-attack adds energy; an artifact on a fading note
 * does not — see HF_RE_ARTICULATION_MIN_RMS_SUSTAIN.)
 */
describe('pitch replay regression: HF pass does not split a McLeod octave artifact (concert D, 2026-05-19)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-05-19-octave-flat-seven-drop.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	it('emits no articulation onset inside the C5 artifact region (~1.1–2.0 s)', async () => {
		const { readings, onsets } = await replayFromAudioBuffer(loadFixture());
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);

		const insideArtifact = articulationOnsets.filter((t) => t > 1.1 && t < 2.0);
		expect(insideArtifact).toEqual([]);
	});

	it('collapses to [D4, C4] — the HF split no longer blocks the octave merge', async () => {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const baseOnsets = resolveOnsets(onsets, readings);
		const articulationOnsets = findReArticulations(readings, baseOnsets);
		const allOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			readings,
			allOnsets,
			duration,
			undefined,
			undefined,
			undefined,
			onsets,
			undefined,
			articulationOnsets
		);

		expect(detected.map((n) => n.midi)).toEqual([62, 60]);
	});
});

describe('pitch replay regression: Fifth–Sixth Step subharmonic octave drop (concert Bb, 2026-06-30)', () => {
	// Real recording: the user played a clean F3 → G3 ("Fifth–Sixth Step" in
	// concert Bb) on tenor sax, in the correct octave. On the sustained first
	// note the McLeod detector locked onto the octave-DOWN subharmonic F2
	// (≈87.8 Hz) of the true F3 (≈175.6 Hz) — and because the subharmonic frames
	// carry HIGHER clarity, every downstream octave decision resolved note 1 to
	// the wrong lower octave (MIDI 41), scoring it "octave-low" though it was
	// played right (saved diagnostic: pitch 0.5, "try-again").
	//
	// The autocorrelation can't tell this subharmonic from a genuine low note,
	// nor from the OPPOSITE octave-up 2nd-harmonic lock the Octave–Flat Seven
	// Drop fixture relies on the segmenter to collapse DOWN — they are identical
	// at the MIDI/clarity/NSDF level. The SPECTRUM separates them: a subharmonic
	// has essentially no energy at the reported frequency (all the energy is an
	// octave up), whereas a real low note keeps a substantial fundamental. The
	// detector's correctSubharmonic (pitch-frame.ts) makes exactly that check
	// per frame and lifts note 1 back to F3.
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-06-30-fifth-sixth-step.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// bc-010_Bb rendered in the player's chosen register: concert F3 → G3.
	const phrase: Phrase = {
		id: 'bc-010_Bb',
		name: 'Fifth–Sixth Step',
		timeSignature: [4, 4],
		key: 'Bb',
		notes: [
			{ pitch: 53, duration: [1, 2], offset: [0, 1] }, // F3
			{ pitch: 55, duration: [1, 2], offset: [1, 2] } // G3
		],
		harmony: [],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 },
		category: 'pentatonic',
		tags: ['beginner', 'major-pentatonic', 'interval', 'ascending'],
		source: 'curated'
	};

	it('detects the two notes in the octave the user actually played (F3, G3)', async () => {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(
			readings,
			resolved,
			duration,
			undefined,
			undefined,
			undefined,
			onsets
		);

		// Pre-fix the detector reported the F2 subharmonic and this came out
		// [41, 55]; the subharmonic correction lifts note 1 to its true F3.
		expect(detected.map((n) => n.midi)).toEqual([53, 55]);
	});

	it('scores the correctly-played phrase as a full pitch match', async () => {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(
			readings,
			resolved,
			duration,
			undefined,
			undefined,
			undefined,
			onsets
		);
		const result = runScorePipeline({
			detected,
			phrase,
			tempo: 100,
			transportSeconds: 0,
			swing: 0.65,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		// Saved diagnostic (pre-fix): pitch 0.5, notesHit 1, "try-again".
		expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
		expect(result.chosen.notesHit).toBe(2);
		expect(result.chosen.notesTotal).toBe(2);
	});
});

describe('pitch replay regression: Third–Fifth Rise masked-fundamental octave lift (concert C, 2026-07-14)', () => {
	// Real recording: the user played a clean E3 → G3 ("Third–Fifth Rise" in
	// concert C, rendered an octave below the canonical bc-005 register) on
	// tenor sax. Pitchy detected the E3 correctly (~165 Hz) on essentially
	// every frame — but the note's fundamental radiates almost nothing
	// (mag(f)/mag(2f) ≈ 0.02–0.06), which is INSIDE the band the 2026-06-30
	// subharmonic corrector treats as "no real energy at f ⇒ artifact". So
	// correctSubharmonic doubled every correctly-detected frame to E4
	// (MIDI 64) before it entered the MIDI stream, and the whole first note
	// scored octave-high (saved diagnostic: pitch 0.5, overall 0.66, "fair").
	//
	// This is the mirror-image failure of the Fifth–Sixth Step fixture above:
	// there the reported f was spectrally empty because it was a period-doubling
	// artifact; here it is spectrally empty because low tenor notes can mask
	// their own fundamental. The ODD harmonics break the tie — 3f/5f are
	// full-rank harmonics of a genuine low note (measured (3f+5f)/(2f+4f)
	// ≥ 0.26) but only weak period-doubling sidebands of an artifact (≤ 0.05).
	// correctSubharmonic now requires the odd-harmonic ratio to be low before
	// doubling; the Fifth–Sixth Step tests above pin the artifact side.
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-07-14-third-fifth-rise.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// bc-005_C rendered in the player's chosen register: concert E3 → G3.
	const phrase: Phrase = {
		id: 'bc-005_C',
		name: 'Third–Fifth Rise',
		timeSignature: [4, 4],
		key: 'C',
		notes: [
			{ pitch: 52, duration: [1, 2], offset: [0, 1] }, // E3
			{ pitch: 55, duration: [1, 2], offset: [1, 2] } // G3
		],
		harmony: [],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 },
		category: 'pentatonic',
		tags: ['beginner', 'major-pentatonic', 'interval', 'ascending'],
		source: 'curated'
	};

	it('detects the two notes in the octave the user actually played (E3, G3)', async () => {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(
			readings,
			resolved,
			duration,
			undefined,
			undefined,
			undefined,
			onsets
		);

		// Pre-fix correctSubharmonic doubled the masked-fundamental E3 to E4
		// and this came out [64, 55]; the odd-harmonic gate keeps it at E3.
		expect(detected.map((n) => n.midi)).toEqual([52, 55]);
	});

	it('scores the correctly-played phrase as a full pitch match', async () => {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const resolved = resolveOnsets(onsets, readings);
		const detected = segmentNotes(
			readings,
			resolved,
			duration,
			undefined,
			undefined,
			undefined,
			onsets
		);
		const result = runScorePipeline({
			detected,
			phrase,
			tempo: 105,
			transportSeconds: 0,
			swing: 0.6,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		// Saved diagnostic (pre-fix): pitch 0.5, notesHit 1, overall 0.66 "fair".
		expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
		expect(result.chosen.notesHit).toBe(2);
		expect(result.chosen.notesTotal).toBe(2);
	});
});

/**
 * Blue Monk tied final-note regression (concert C, 2026-07-23). End-to-end
 * companion to the readings-replay test in audio-processing-pipeline.test.ts.
 *
 * The "Blue Monk" head ends on a held E notated as an eighth-note E (offset
 * 7/8) TIED into a half-note E on the next downbeat. The player sustained a
 * single E across the tie, and — replaying the real audio through the
 * production detection path — segmentation captures it as ONE long E segment
 * (~4.9 s), exactly as the live app did (matches the saved diagnostic's
 * `detection.segmentedNotes`).
 *
 * Pre-fix the scorer treated the phrase as all nine notated notes, matched the
 * one detected E to the tied eighth, and marked the half-note continuation
 * MISSED — pitch 0.889 / overall 0.880 "great" with a red final note. Post-fix
 * scoreAttempt collapses tied same-pitch chains (see scorer.ts), so the eight
 * sounding notes all match and the whole chain — real audio → detection →
 * segmentation → scoring — grades "perfect". This guards the fix against a
 * future detection/segmentation change silently re-splitting the held note.
 */
describe('pitch replay regression: Blue Monk tied final note (concert C, 2026-07-23)', () => {
	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-07-23-blue-monk.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// The Blue Monk head as the scorer saw it: G A G F# F g(low) E♭ E–E, the
	// last two E's joined by a tie.
	const expectedPhrase: Phrase = {
		id: 'blue-monk-tied-final-note',
		name: 'Blue Monk',
		timeSignature: [4, 4],
		key: 'C',
		notes: [
			{ pitch: 67, offset: [0, 1], duration: [1, 8] },
			{ pitch: 69, offset: [1, 8], duration: [1, 8] },
			{ pitch: 67, offset: [1, 4], duration: [1, 8] },
			{ pitch: 66, offset: [3, 8], duration: [1, 8] },
			{ pitch: 65, offset: [1, 2], duration: [1, 8] },
			{ pitch: 55, offset: [5, 8], duration: [1, 8] },
			{ pitch: 63, offset: [3, 4], duration: [1, 8], spelling: 'flat' },
			{ pitch: 64, offset: [7, 8], duration: [1, 8], tied: true },
			{ pitch: 64, offset: [1, 1], duration: [1, 2] }
		],
		harmony: [],
		difficulty: { level: 20, pitchComplexity: 20, rhythmComplexity: 20, lengthBars: 2 },
		category: 'blues',
		tags: [],
		source: 'user'
	};

	// Mirror the production replay path (diagnostics / ear-training):
	// resolveOnsets → findReArticulations → segmentNotes(..., worklet, artic).
	// No backing track was used, so no bleed onsets.
	async function detectFromFixture(): Promise<DetectedNote[]> {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		return segmentPerformance({
			readings, duration, workletOnsets: onsets
		}).detected;
	}

	it('captures the tied final E as a single sustained detected note', async () => {
		const detected = await detectFromFixture();

		// The eight notes played. Until 2026-12-17 the low G was doubled, as in
		// the saved diagnostic's segmentation: a ~46 ms G at ~2.97 s ahead of
		// it, read by frames whose windows already held the G's attack. A note
		// that begins within one analyser window of the attack onset for the
		// same pitch is that note (`mergeSamePitchWithoutAttack`).
		expect(detected.map((n) => n.midi)).toEqual([67, 69, 67, 66, 65, 55, 63, 64]);

		// The crux: the tie is ONE detected E, held long — not two notes.
		expect(detected.filter((n) => n.midi === 64)).toHaveLength(1);
		const last = detected[detected.length - 1];
		expect(last.midi).toBe(64);
		expect(last.duration).toBeGreaterThan(2);
	});

	it('scores the tied final note as a hit end-to-end — "perfect"', async () => {
		const detected = await detectFromFixture();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 54,
			transportSeconds: 0,
			swing: 0.6,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		// Eight sounding notes after the tie merge, all matched — no missed note,
		// and no extra since the low G stopped being doubled.
		expect(result.chosen.noteResults.some((n) => n.missed)).toBe(false);
		expect(result.chosen.noteResults.some((n) => n.extra)).toBe(false);
		expect(result.chosen.notesHit).toBe(8);
		expect(result.chosen.notesTotal).toBe(8);

		// Saved diagnostic (pre-fix): pitch 0.889 (final note missed), overall
		// 0.880 "great". Post-fix the whole chain grades "perfect".
		expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
		expect(result.chosen.rhythmAccuracy).toBeGreaterThan(0.9);
		expect(result.chosen.overall).toBeGreaterThan(0.95);
		expect(result.chosen.grade).toBe('perfect');
	});
});

/**
 * 2026-07-25 fixtures: three ear-training takes at 105 BPM (concert C, tenor
 * sax) with the metronome mixed into the recording, each mis-scored by a
 * different interaction of soft on-beat re-articulations and metronome
 * clicks. The clicks sit exactly on the beat grid in recording time (the
 * recorder mixes the metronome electrically, so scheduled time ≈ blob time):
 * root-frame 0.449 + k·0.5714 s, blue-note-step-up 0.080 + k·0.5714 s,
 * blue-step-down 0.387 + k·0.5714 s — reconstructed from the beat-spaced
 * worklet bleed onsets each recording captured. The representative
 * `recordingTransportSeconds` below reproduce those grids through
 * getMetronomeBleedOnsets, mirroring the production ear-training path
 * (metronome was on for all three takes).
 *
 * Three distinct root causes, all fixed at the detection layer:
 *
 *   1. Onset-guard provenance (root-frame): the 80 ms post-onset guard ate
 *      five of the six B♭ frames of a segment whose boundary was a
 *      PITCH-derived stable-run start (no amplitude attack to guard
 *      against), letting a McLeod C3 subharmonic glitch win the segment
 *      vote — the sandwich collapse then swallowed C–B♭–C into one long C.
 *      segmentNotes now guards only amplitude-derived boundaries.
 *
 *   2. Click-fabricated attack evidence (root-frame, blue-step-down): a
 *      click on a held note clears every HF-tier gate (hfRms spike, ~0.14 st
 *      McLeod perturbation, sustained energy) and can silence the pitch
 *      tracker for 150 ms+ on a decaying note (fabricating a bare-gap
 *      re-articulation). The HF tier now suppresses spikes inside a
 *      scheduled click's contamination window, and the bare-gap tier
 *      requires energy sustain across the hole (a real tongue stop ends in
 *      a fresh attack: the 2026-05-22 fixtures measure 0.94–0.97 post/pre;
 *      the click-on-decay counterexample measures 0.67).
 *
 *   3. Envelope aliasing (both blue-note fixtures): the soft on-beat tongue
 *      dips the raw envelope 30–45% for 20–30 ms, which the ~93 ms
 *      window-level RMS smooths down to a 17% wiggle — under every
 *      reading-level threshold. detectFrame now records `rmsMin` (min
 *      sliding ~11.6 ms sub-window RMS) and findReArticulations' envelope
 *      dip-recover pass detects the dip, corroborated by tongue noise
 *      (hfRms) or a reed-reset pitch perturbation — corroborators a
 *      metronome click (which only ADDS energy) cannot fake alongside a
 *      dip, and which a breath pulse on a held note (Blue Monk, ~4.0 s)
 *      lacks.
 */
describe('pitch replay regression: 2026-07-25 metronome-click / soft-tongue trio (concert C)', () => {
	const TEMPO = 105;
	const SWING = 0.6;
	const BEAT = 60 / TEMPO;
	/**
	 * These three exports carry no transport stamp, and the grids below were
	 * fitted to where each click sounds in the audio. The app stamps a grid
	 * one Tone lookahead AHEAD of the sound (0.077–0.101 s on every fixture
	 * that has a stamp, settled 2026-10-03), and `isLikelyBleed` looks for a
	 * click 50–200 ms after its stamp. So the grid is handed over that much
	 * early, as the app would have stamped it.
	 *
	 * It made no difference until 2026-12-17, because the attack detector
	 * found none of the clicks that land on a note. It finds the one on Blue
	 * Step Down's held C at 86 of its 128 block placements; the placement
	 * the recording's first sample sets was one of the 42 that miss it. Now
	 * that every placement is asked, the onset is there, and it is the click
	 * grid that says it is a click.
	 */
	const STAMP_LEAD = 0.09;

	interface TrioCase {
		name: string;
		file: string;
		/** Reproduces the observed click grid (where each click SOUNDS) via getMetronomeBleedOnsets. */
		recordingTransportSeconds: number;
		phrase: Phrase;
		expectedMidis: number[];
		/** [index, minOnset, maxOnset] checks on recovered re-articulations */
		onsetWindows: [number, number, number][];
		/** Pre-fix saved score, for documentation/regression context */
		savedOverall: number;
	}

	const mkPhrase = (id: string, name: string, notes: Phrase['notes']): Phrase => ({
		id,
		name,
		timeSignature: [4, 4],
		key: 'C',
		notes,
		harmony: [],
		difficulty: { level: 14, pitchComplexity: 16, rhythmComplexity: 12, lengthBars: 2 },
		category: 'blues',
		tags: [],
		source: 'curated'
	});

	const cases: TrioCase[] = [
		{
			// blues-039 "Root Frame": C B♭ C G. Saved score 0.445 "try-again" on a
			// clean take — B♭ swallowed (cause 1), held G split by the click at
			// 2.74 s (cause 2/HF).
			name: 'root-frame',
			file: 'recordings/2026-07-25-root-frame.wav',
			recordingTransportSeconds: 16 * BEAT - 0.44875,
			phrase: mkPhrase('blues-039', 'Root Frame', [
				{ pitch: 60, duration: [1, 8], offset: [0, 1] },
				{ pitch: 58, duration: [1, 8], offset: [1, 8] },
				{ pitch: 60, duration: [1, 4], offset: [1, 4] },
				{ pitch: 67, duration: [3, 2], offset: [1, 2] }
			]),
			expectedMidis: [60, 58, 60, 67],
			onsetWindows: [[1, 0.25, 0.32]],
			savedOverall: 0.445
		},
		{
			// bbn-009_C "Blue Note Step-Up" after the day's tonality snapped the
			// F♯ blue note down to F: F F G. Saved score 0.655 "fair" — the two
			// tongued Fs merged (cause 3), second note MISSED.
			name: 'blue-note-step-up',
			file: 'recordings/2026-07-25-blue-note-step-up.wav',
			recordingTransportSeconds: 16 * BEAT - 0.0803,
			phrase: mkPhrase('bbn-009_C', 'Blue Note Step-Up', [
				{ pitch: 53, duration: [1, 4], offset: [0, 1] },
				{ pitch: 53, duration: [1, 4], offset: [1, 4] },
				{ pitch: 55, duration: [1, 2], offset: [1, 2] }
			]),
			expectedMidis: [53, 53, 55],
			onsetWindows: [[1, 0.6, 0.78]],
			savedOverall: 0.655
		},
		{
			// bbn-041 "Blue Step Down" after the same F♯→F snap: G F F E♭ C.
			// Saved score 0.634 "fair" — repeated-F merge (cause 3) plus the
			// held final C split by a click-induced 167 ms tracking hole
			// (cause 2/bare-gap), cascading DTW into two pitch mismatches.
			name: 'blue-step-down',
			file: 'recordings/2026-07-25-blue-step-down.wav',
			recordingTransportSeconds: 16 * BEAT - 0.3874,
			phrase: mkPhrase('bbn-041', 'Blue Step Down', [
				{ pitch: 67, duration: [1, 4], offset: [0, 1] },
				{ pitch: 65, duration: [1, 8], offset: [1, 4] },
				{ pitch: 65, duration: [1, 8], offset: [3, 8] },
				{ pitch: 63, duration: [1, 4], offset: [1, 2] },
				{ pitch: 60, duration: [1, 2], offset: [3, 4] }
			]),
			expectedMidis: [67, 65, 65, 63, 60],
			onsetWindows: [[2, 0.72, 0.9]],
			savedOverall: 0.634
		}
	];

	for (const c of cases) {
		describe(c.name, () => {
			function loadFixture(): FakeAudioBuffer {
				const wav = loadWavFixture(c.file);
				return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
			}

			// Mirror the production ear-training path with metronome enabled:
			// resolveOnsets → bleed onsets → findReArticulations(…, bleed) →
			// segmentNotes(…, worklet, bleed, articulations).
			/** Replay the take with metronome bleed aligned to the specified recording lead. */
			async function detectFromFixture(lead = STAMP_LEAD): Promise<DetectedNote[]> {
				const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
				const bleedOnsets = getMetronomeBleedOnsets(
					c.recordingTransportSeconds + lead,
					TEMPO,
					duration
				);
				return segmentPerformance({
					readings,
					duration,
					workletOnsets: onsets,
					bleedOnsets
				}).detected;
			}

			it('segments exactly the notes the user played — no merges, no click splits', async () => {
				const detected = await detectFromFixture();
				expect(detected.map((n) => n.midi)).toEqual(c.expectedMidis);
				for (const [idx, min, max] of c.onsetWindows) {
					expect(detected[idx].onsetTime).toBeGreaterThan(min);
					expect(detected[idx].onsetTime).toBeLessThan(max);
				}
			});

			it('reads the same notes wherever in its window the stamp falls', async () => {
				for (const lead of [0.077, 0.101]) {
					expect((await detectFromFixture(lead)).map((n) => n.midi), `lead ${lead}`).toEqual(c.expectedMidis);
				}
			});

			if (c.name === 'blue-step-down') {
				it('with the grid on the click\'s own sound, the click on the held C reads as an attack', async () => {
					// A stamp that does not lead the sound is outside the window a
					// click is looked for in, and nothing else says the onset at
					// 2.10 s is not the horn.
					const detected = await detectFromFixture(0);
					expect(detected.map((n) => n.midi)).toEqual([67, 65, 65, 63, 60, 60]);
					expect(detected[5].onsetTime).toBeCloseTo(2.103, 2);
				});
			}

			it('scores every note as a hit with a high overall', async () => {
				const detected = await detectFromFixture();
				const result = runScorePipeline({
					detected,
					phrase: c.phrase,
					tempo: TEMPO,
					transportSeconds: 0,
					swing: SWING,
					bleedFilterEnabled: false,
					octaveInsensitive: false
				});

				for (const nr of result.chosen.noteResults) {
					expect(nr.missed).toBe(false);
					expect(nr.extra).toBe(false);
				}
				expect(result.chosen.notesHit).toBe(c.phrase.notes.length);
				expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
				// Every saved (pre-fix) score sat in the 0.44–0.66 band on what
				// were clean takes; post-fix all three clear 0.9.
				expect(result.chosen.overall).toBeGreaterThan(0.9);
				expect(result.chosen.overall).toBeGreaterThan(c.savedOverall);
			});
		});
	}
});

/**
 * Regression recording: "Pent 1-3-2-5 / Dotted Quarter + Eighths" (concert F,
 * 2026-07-28). A clean four-note take — F (dotted quarter) A (eighth) G C
 * (quarters) on tenor sax at 105 BPM — whose final C was CUT OFF by the
 * scoring path, not by any detection failure.
 *
 * The cause was upstream of the segmenter's algorithms entirely: the
 * ear-training live and rescore paths passed the notional PHRASE duration
 * (4 beats at 105 BPM = 2.286 s) as segmentNotes' `recordingDuration`. The
 * recording deliberately runs past the phrase end (2 grace beats) because the
 * user starts late by their reaction latency (~0.59 s here — later absorbed by
 * the scorer's median latency correction). That shifted the final C's attack
 * to 2.32 s, just past the phrase-length bound, so the segmenter clipped the
 * G at 2.286 s and dropped the C entirely. DTW marked the last expected note
 * MISSED and the saved score was 0.737 ("good", pitch 3/4) on a clean take.
 * The fix segments over the full capture instead.
 */
describe('pitch replay regression: Pent 1-3-2-5 latency-shifted final note (concert F, 2026-07-28)', () => {
	const TEMPO = 105;
	const SWING = 0.6;
	const BEAT = 60 / TEMPO;
	// Metronome clicks observed at 0.0135 + k·BEAT in recording time
	// (worklet onsets at 2.8706 and 3.4424 s, one beat apart, in the
	// post-phrase tail where the user was no longer playing).
	const rts = 16 * BEAT - 0.01346;

	// cmb-sp-pent-skip_rp-4-dotted_F as the scorer saw it: F A G C.
	const phrase: Phrase = {
		id: 'cmb-sp-pent-skip_rp-4-dotted_F',
		name: 'Pent 1-3-2-5 / Dotted Quarter + Eighths',
		timeSignature: [4, 4],
		key: 'F',
		notes: [
			{ pitch: 53, duration: [3, 8], offset: [0, 1] }, // F
			{ pitch: 57, duration: [1, 8], offset: [3, 8] }, // A
			{ pitch: 55, duration: [1, 4], offset: [1, 2] }, // G
			{ pitch: 60, duration: [1, 4], offset: [3, 4] } // C
		],
		harmony: [],
		difficulty: { level: 10, pitchComplexity: 10, rhythmComplexity: 12, lengthBars: 1 },
		category: 'pentatonic',
		tags: [],
		source: 'curated'
	};

	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-07-28-pent-1-3-2-5.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	// Mirror the production ear-training path with metronome enabled,
	// segmenting over the FULL capture duration (the fix under test).
	async function detectFromFixture(): Promise<DetectedNote[]> {
		const { readings, onsets, duration } = await replayFromAudioBuffer(loadFixture());
		const bleedOnsets = getMetronomeBleedOnsets(rts, TEMPO, duration);
		return segmentPerformance({
			readings,
			duration,
			workletOnsets: onsets,
			bleedOnsets
		}).detected;
	}

	it('segments all four notes, with the final C past the notional phrase end', async () => {
		const detected = await detectFromFixture();
		expect(detected.map((n) => n.midi)).toEqual([53, 57, 55, 60]);
		// The final C's attack lands AFTER the 4-beat phrase length — the
		// exact region the pre-fix phrase-length bound discarded.
		expect(detected[3].onsetTime).toBeGreaterThan(4 * BEAT);
	});

	it('scores every note as a hit (saved: 0.737 with the final C MISSED)', async () => {
		const detected = await detectFromFixture();
		const result = runScorePipeline({
			detected,
			phrase,
			tempo: TEMPO,
			transportSeconds: 0,
			swing: SWING,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * "Climb to Five" (bbn-025, concert D — F3 G3 G3 A3), 2026-07-30, 105 BPM
 * tenor sax with the metronome mixed in (clicks at 0.479 + k·0.5714 s).
 *
 * The repeated G3 was re-articulated with a LEGATO ("doodle") tongue: the
 * airflow never stops, so the amplitude envelope has no dip at all — it is
 * still rising through the re-attack (period-synchronous envelope varies < 15%
 * across the whole note, monotonically upward at the articulation). Every
 * amplitude-domain tier is therefore blind to it, and so is every other
 * existing one: no worklet onset (HFC is amplitude-weighted), no reading gap
 * (the tracker never loses lock), no clarity dip, no hfRms spike (brightness
 * rises 1.9× but smeared over 130 ms, nothing like the 3× burst the HF tier
 * wants). Saved score 0.724 with the second G3 MISSED.
 *
 * What the ear hears — and what the waveform shows at 0.889 s — is the reed
 * RESETTING: the cycle-to-cycle shape changes abruptly (deeper troughs, higher
 * peaks, a brighter spectrum) with no loss of energy. That is a pure waveform
 * discontinuity, and `shapeBreak` (see pitch-frame.ts) is the signal that
 * exposes it: short-time period-to-period similarity drops 0.992 → 0.957 over
 * ~6 ms here while rms RISES 1.23× across it.
 */
describe('pitch replay regression: Climb to Five soft G3 re-articulation (concert D)', () => {
	const TEMPO = 105;
	const SWING = 0.6;
	const BEAT = 60 / TEMPO;
	// Clicks observed at 0.479 + k·BEAT in recording time.
	const RECORDING_TRANSPORT_SECONDS = 16 * BEAT - 0.4793;

	const phrase: Phrase = {
		id: 'bbn-025_D',
		name: 'Climb to Five',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 53, duration: [1, 4], offset: [0, 1] },
			{ pitch: 55, duration: [1, 8], offset: [1, 4] },
			{ pitch: 55, duration: [1, 8], offset: [3, 8] },
			{ pitch: 57, duration: [1, 2], offset: [1, 2] }
		],
		harmony: [],
		difficulty: { level: 12, pitchComplexity: 12, rhythmComplexity: 10, lengthBars: 2 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	// Mirrors the production ear-training path with the metronome enabled.
	async function detect(): Promise<DetectedNote[]> {
		const wav = loadWavFixture('recordings/2026-07-30-climb-to-five.wav');
		const { readings, onsets, duration } = await replayFromAudioBuffer(
			makeFakeAudioBuffer(wav.channel, wav.sampleRate)
		);
		const bleedOnsets = getMetronomeBleedOnsets(RECORDING_TRANSPORT_SECONDS, TEMPO, duration);
		return segmentPerformance({
			readings,
			duration,
			workletOnsets: onsets,
			bleedOnsets
		}).detected;
	}

	it('splits the legato-tongued G3 pair the player actually played', async () => {
		const detected = await detect();
		expect(detected.map((n) => n.midi)).toEqual([53, 55, 55, 57]);
		// The re-attack sits on the swung offbeat of the second beat.
		expect(detected[2].onsetTime).toBeGreaterThan(0.83);
		expect(detected[2].onsetTime).toBeLessThan(0.95);
	});

	it('scores every note as a hit (saved: 0.724 with the second G3 MISSED)', async () => {
		const detected = await detect();
		const result = runScorePipeline({
			detected,
			phrase,
			tempo: TEMPO,
			transportSeconds: 0,
			swing: SWING,
			bleedFilterEnabled: false,
			octaveInsensitive: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * 2026-08-01 pair: two ear-training takes at 105 BPM on Bb tenor (concert Bb),
 * metronome on, both mis-scored — in opposite directions — by metronome clicks
 * landing where the player articulated.
 *
 * The new hazard here is the DOWNBEAT KICK. It is not the ride/hi-hat these
 * fixtures have covered so far: it is a MembraneSynth C1 whose pitch envelope
 * sweeps ~2 kHz → 33 Hz over 40 ms with a 200 ms decay (see audio/metronome.ts),
 * making it both far louder (band-limited peak ~0.17 RMS vs ~0.09 for a ride)
 * and far longer than a cymbal. It fires once per bar exactly on the downbeat —
 * exactly where a phrase's notes start — and wipes pitch tracking for 100–150 ms
 * around it. Located in each fixture by band-passing 25–150 Hz, where only the
 * kick has energy: 1.182 s and 2.190 s respectively.
 *
 * Both takes are CLEAN — the player played the prompt. Establishing that took
 * two wrong turns worth recording, because both are easy to repeat:
 *
 *   `measureShapeBreak` is amplitude-NORMALISED, so it detects a reed RESET and
 *   is structurally blind to a tongue that only interrupts the airflow. Reading
 *   "no shape break" as "no articulation" is invalid, and it is what first hid
 *   down-to-the-third's second Eb.
 *
 *   Envelope notch depth is only meaningful WITHIN a note. Down-to-the-third's
 *   Db carries ~4 Hz vibrato rippling to ×0.66–0.85 throughout, while its Eb is
 *   steady at ×0.89–0.95 with one isolated ×0.73 outlier at 1.040 s. Compared
 *   across notes the Db's ripple looks "deeper" than the Eb's real tongue;
 *   compared within each note the answer is unambiguous — the Eb has one
 *   articulation, the Db has none.
 *
 * Three bugs, all rooted in a click sitting on top of the evidence:
 *
 *   1. False NEGATIVE (flat-five-chromatic-down). The third note's attack lands
 *      under the kick, which blanks tracking for 100 ms. That gap falls in the
 *      corroborated step-up tier's band (≥ 75 ms, < 150 ms), whose energy gate
 *      compared the three frames after the hole against the three before it. A
 *      reed re-attack BLOOMS over 100–200 ms: here the note is still 12% BELOW
 *      the dying previous note when tracking resumes and only passes it 170 ms
 *      later (peak 1.20× the pre-gap mean). The tier measured the wrong 50 ms
 *      and the note vanished — saved 0.655 with the third note MISSED. The tier
 *      now also accepts a bloom: dip below the pre-gap level, then climb clear
 *      of both it and the resumption level within 200 ms.
 *
 *   2. False NEGATIVE (down-to-the-third). The second Eb is tongued right on a
 *      RIDE click at 1.046 s. The HF tier found it — but its evidence (an hfRms
 *      burst) is exactly what a cymbal fakes, so the click-schedule veto added
 *      for the 2026-07-25 root-frame fixture discarded it. Since the beat is
 *      where notes start, that veto costs real articulations. It is now
 *      conditional on `bandRmsMin` (250–5000 Hz, the band no part of the
 *      metronome occupies): a click can only ADD energy, so a dip in the
 *      instrument-band envelope floor is evidence it cannot manufacture. Flat
 *      on root-frame's held G (0.98), dipping here (0.82).
 *
 *   3. False POSITIVE (down-to-the-third). The kick at 2.190 s collapses clarity
 *      for 117 ms in the middle of the held Db. The clarity dip-and-recover tier
 *      triggered on that collapse and paired it with one of the Db's ordinary
 *      vibrato troughs 100 ms later, inventing an onset at 2.28 that split the
 *      note. DTW then slid the whole tail by one, reporting the second Eb as a
 *      WRONG PITCH and wrecking rhythm (0.587, per-note offsets ±250–312 ms) on
 *      a take that was in time. Across a reading gap the clarity trigger says
 *      only that tracking was lost, so the tier now falls back on the same
 *      click-immune evidence: the `rmsMin` floor must collapse (0.45 on the
 *      2026-05-20 blues-curl-up tongue behind an identical 117 ms hole; the kick
 *      here only reaches 0.82).
  */
describe('pitch replay regression: 2026-08-01 downbeat-kick pair (concert Bb)', () => {
	const TEMPO = 105;
	const SWING = 0.6;
	const BEAT = 60 / TEMPO;

	interface KickCase {
		name: string;
		file: string;
		/** Reproduces the observed click grid through getMetronomeBleedOnsets. */
		recordingTransportSeconds: number;
		phrase: Phrase;
		expectedMidis: number[];
		savedOverall: number;
	}

	// Both prompts carry a b5 blue note in the catalog (bc-044: G F# F;
	// bbn-005: G F# F Eb, in C). The day's tonality snapped F# down to F, so
	// the phrases actually presented — and the ones the saved scores were
	// computed against — have the repeated note these takes turn on. Both
	// players' takes match their prompt note for note.
	const cases: KickCase[] = [
		{
			// bc-044_Bb "Flat Five Chromatic Down" → F Eb Eb. Kick at 1.182 s,
			// on the third note's attack. Saved 0.655 "fair", third note MISSED.
			name: 'flat-five-chromatic-down',
			file: 'recordings/2026-08-01-flat-five-chromatic-down.wav',
			recordingTransportSeconds: 16 * BEAT - 0.0392,
			phrase: {
				id: 'bc-044_Bb',
				name: 'Flat Five Chromatic Down',
				timeSignature: [4, 4],
				key: 'Bb',
				notes: [
					{ pitch: 65, duration: [1, 4], offset: [0, 1] },
					{ pitch: 63, duration: [1, 4], offset: [1, 4] },
					{ pitch: 63, duration: [1, 2], offset: [1, 2] }
				],
				harmony: [],
				difficulty: { level: 15, pitchComplexity: 16, rhythmComplexity: 15, lengthBars: 1 },
				category: 'blues',
				tags: [],
				source: 'curated'
			},
			expectedMidis: [65, 63, 63],
			savedOverall: 0.655
		},
		{
			// bbn-005_Bb "Down to the Third" → F Eb Eb Db. Two faults at once:
			// the second Eb is tongued right on a RIDE click at 1.046 s and was
			// suppressed, and the KICK at 2.190 s split the held Db. Saved 0.685
			// "fair" with the third note reported as a wrong pitch.
			name: 'down-to-the-third',
			file: 'recordings/2026-08-01-down-to-the-third.wav',
			recordingTransportSeconds: 16 * BEAT - 0.4750,
			phrase: {
				id: 'bbn-005_Bb',
				name: 'Down to the Third',
				timeSignature: [4, 4],
				key: 'Bb',
				notes: [
					{ pitch: 65, duration: [1, 4], offset: [0, 1] },
					{ pitch: 63, duration: [1, 4], offset: [1, 4] },
					{ pitch: 63, duration: [1, 4], offset: [1, 2] },
					{ pitch: 61, duration: [1, 2], offset: [3, 4] }
				],
				harmony: [],
				difficulty: { level: 2, pitchComplexity: 6, rhythmComplexity: 1, lengthBars: 2 },
				category: 'blues',
				tags: [],
				source: 'curated'
			},
			expectedMidis: [65, 63, 63, 61],
			savedOverall: 0.685
		}
	];

	const [flatFiveCase, downToThirdCase] = cases;

	/**
	 * Mirrors the production ear-training path with the metronome enabled:
	 * resolveOnsets → bleed onsets → findReArticulations(…, bleed) →
	 * segmentNotes(…, worklet, bleed, articulations). Shared by every block
	 * below so the nine-argument segmentNotes call cannot drift between them.
	 */
	function makeDetect(c: KickCase): () => Promise<DetectedNote[]> {
		return async (): Promise<DetectedNote[]> => {
			const wav = loadWavFixture(c.file);
			const { readings, onsets, duration } = await replayFromAudioBuffer(
				makeFakeAudioBuffer(wav.channel, wav.sampleRate)
			);
			const bleedOnsets = getMetronomeBleedOnsets(c.recordingTransportSeconds, TEMPO, duration);
			return segmentPerformance({
				readings,
				duration,
				workletOnsets: onsets,
				bleedOnsets
			}).detected;
		};
	}

	for (const c of cases) {
		describe(c.name, () => {
			const detect = makeDetect(c);

			it('segments exactly the notes the waveform says were played', async () => {
				const detected = await detect();
				expect(detected.map((n) => n.midi)).toEqual(c.expectedMidis);
			});

			it('is deterministic across repeated replays', async () => {
				const a = await detect();
				const b = await detect();
				expect(a).toEqual(b);
			});
		});
	}

	// Detection-level specifics, kept separate from the shared table so each
	// case can assert the thing its own bug was about.
	describe('flat-five-chromatic-down specifics', () => {
		const c = flatFiveCase;
		const detect = makeDetect(c);

		it('recovers the third note under the kick, on the beat it was played', async () => {
			const detected = await detect();
			// Guard the index read: without it a regression to two notes reports
			// a TypeError instead of the note count that explains it.
			expect(detected).toHaveLength(3);
			// Kick at 1.182 s; the re-attack sits within a frame or two of it.
			expect(detected[2].onsetTime).toBeGreaterThan(1.12);
			expect(detected[2].onsetTime).toBeLessThan(1.26);
		});

		it('scores a clean take clean (saved: 0.655 with the third note missed)', async () => {
			const detected = await detect();
			const result = runScorePipeline({
				detected,
				phrase: c.phrase,
				tempo: TEMPO,
				transportSeconds: 0,
				swing: SWING,
				bleedFilterEnabled: false,
				octaveInsensitive: false
			});

			for (const nr of result.chosen.noteResults) {
				expect(nr.missed).toBe(false);
				expect(nr.extra).toBe(false);
			}
			expect(result.chosen.notesHit).toBe(3);
			expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
			expect(result.chosen.overall).toBeGreaterThan(c.savedOverall);
			expect(result.chosen.overall).toBeGreaterThan(0.9);
		});
	});

	describe('down-to-the-third specifics', () => {
		const c = downToThirdCase;
		const detect = makeDetect(c);

		it('splits the Eb pair tongued on the ride click', async () => {
			const detected = await detect();
			const eb = detected.filter((n) => n.midi === 63);
			expect(eb).toHaveLength(2);
			// Ride at 1.046 s; the second Eb was tongued right on it.
			expect(eb[1].onsetTime).toBeGreaterThan(0.95);
			expect(eb[1].onsetTime).toBeLessThan(1.15);
		});

		it('leaves the held Db whole — no phantom split at the kick', async () => {
			const detected = await detect();
			const db = detected.filter((n) => n.midi === 61);
			expect(db).toHaveLength(1);
			// One held note spanning the kick at 2.190, not two either side of it.
			expect(db[0].onsetTime).toBeLessThan(1.7);
			expect(db[0].onsetTime + db[0].duration).toBeGreaterThan(2.4);
		});

		it('scores a clean take clean (saved: 0.685, third note reported as a wrong pitch)', async () => {
			const detected = await detect();
			const result = runScorePipeline({
				detected,
				phrase: c.phrase,
				tempo: TEMPO,
				transportSeconds: 0,
				swing: SWING,
				bleedFilterEnabled: false,
				octaveInsensitive: false
			});

			for (const nr of result.chosen.noteResults) {
				expect(nr.missed).toBe(false);
				expect(nr.extra).toBe(false);
			}
			expect(result.chosen.notesHit).toBe(4);
			expect(result.chosen.pitchAccuracy).toBeCloseTo(1, 5);
			expect(result.chosen.overall).toBeGreaterThan(c.savedOverall);
			expect(result.chosen.overall).toBeGreaterThan(0.9);
		});
	});
});

/**
 * 2026-08-10 "Pent 1-2-3-5 / Eighth Run + Hold" — concert C pentatonic run
 * C-D-E-G on Bb tenor, 105 BPM, swing 0.6, metronome on, no backing track.
 *
 * This is the authoritative path: the live score is provisional and gets
 * overwritten by exactly this replay of the saved blob, so the 0.522
 * ("try-again") the user saw was produced here.
 *
 * The WAV opens mid-note — RMS 0.039 at the first sample, no attack transient,
 * no leading silence — because the capture used to be armed by the very note
 * it was meant to record. 190 ms of the C was already gone. That is fixed in
 * the capture layer and cannot be fixed in a recording that never contained
 * the audio, so this fixture still detects three notes rather than four; what
 * it pins is the second defect, which is what turned a one-note loss into a
 * three-note one.
 *
 * The metronome click at 0.856 s wiped McLeod clarity for 167 ms on the held
 * final G, and the bare-gap tier fabricated a re-articulation at 1.08 s. The
 * phantom G restored the detected count to four, so DTW found a clean 1:1
 * diagonal shifted one position — 60→62, 62→64, 64→67 — and scored pitch at
 * 0.25 with one note of four hit.
 */
describe('pitch replay regression: pent run, metronome click on the held G (2026-08-10)', () => {
	const TRANSPORT_SECONDS = 289.4296145124717;
	const TEMPO = 105;
	const SWING = 0.6;

	function loadFixture(): FakeAudioBuffer {
		const wav = loadWavFixture('recordings/2026-08-10-pent-1-2-3-5-eighth-run-hold.wav');
		return makeFakeAudioBuffer(wav.channel, wav.sampleRate);
	}

	const expectedPhrase: Phrase = {
		id: 'cmb-sp-pent-run-4_rp-4-eighths-hold',
		name: 'Pent 1-2-3-5 / Eighth Run + Hold',
		timeSignature: [4, 4],
		key: 'C',
		notes: [
			{ pitch: 60, duration: [1, 8], offset: [0, 1] },
			{ pitch: 62, duration: [1, 8], offset: [1, 8] },
			{ pitch: 64, duration: [1, 8], offset: [1, 4] },
			{ pitch: 67, duration: [5, 8], offset: [3, 8] }
		],
		harmony: [],
		difficulty: { level: 10, pitchComplexity: 10, rhythmComplexity: 10, lengthBars: 1 },
		category: 'pentatonic',
		tags: [],
		source: 'curated'
	};

	/** The ear-training rescore path. `bleed: false` models the evidence going missing. */
	async function replayPipeline(bleed: boolean) {
		const raw = await replayFromAudioBuffer(loadFixture());
		const trimmed = trimToPerformance(raw.readings, raw.onsets, raw.duration);
		const bleedOnsets = bleed
			? getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, trimmed.duration)
			: undefined;
		const { detected, articulationOnsets } = segmentPerformance({
			readings: trimmed.readings,
			duration: trimmed.duration,
			workletOnsets: trimmed.workletOnsets,
			bleedOnsets
		});
		return { trimmed, articulationOnsets, detected };
	}

	it('leaves a pre-fix recording untrimmed', async () => {
		// Captured before the mic was pre-armed, so the audio already starts at
		// the performance and there is no lead-in to remove. Every recording
		// saved before that change must replay exactly as it always did.
		const { trimmed } = await replayPipeline(true);
		expect(trimmed.offset).toBe(0);
	});

	it('keeps the held G in one piece across the click', async () => {
		const { articulationOnsets, detected, trimmed } = await replayPipeline(true);

		expect(articulationOnsets.filter((t) => t > 0.85 && t < 1.2)).toEqual([]);
		expect(detected.map((n) => n.midi)).toEqual([62, 64, 67]);

		const heldG = detected[2];
		expect(heldG.onsetTime).toBeCloseTo(0.733, 2);
		expect(heldG.onsetTime + heldG.duration).toBeCloseTo(trimmed.duration, 2);
	});

	it('scores one missed note instead of three wrong ones', async () => {
		const { detected } = await replayPipeline(true);
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		// Saved diagnostic: pitch 0.250, overall 0.522, 1 of 4 hit.
		expect(result.chosen.pitchAccuracy).toBeCloseTo(0.75, 5);
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.overall).toBeGreaterThan(0.70);
		expect(result.chosen.noteResults[0].missed).toBe(true);
		expect(result.chosen.noteResults.slice(1).map((r) => r.detected?.midi)).toEqual([62, 64, 67]);
	});

	it('reproduces the shipped bug exactly when the bleed evidence is missing', async () => {
		// The suppression is driven entirely by the scheduled click times, and
		// no production caller passes them to `resolveOnsets` — the evidence
		// reaching `findReArticulations` and `segmentNotes` is what does the
		// work. Dropping it at a call site silently restores the split, so pin
		// that this is the load-bearing input rather than a happy accident.
		const { articulationOnsets, detected } = await replayPipeline(false);

		expect(articulationOnsets).toContainEqual(expect.closeTo(1.08, 2));
		expect(detected.map((n) => n.midi)).toEqual([62, 64, 67, 67]);

		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.pitchAccuracy).toBeCloseTo(0.25, 5);
		expect(result.chosen.overall).toBeCloseTo(0.522, 2);
	});
});

/**
 * 2026-08-11 "Curl to the Floor" — concert G on Bb tenor, 105 BPM, swing 0.6,
 * metronome on, no backing track. bbn-019_G after the tonality snap: D4
 * quarter, C4 eighth, C4 eighth, Bb3 quarter, G3 quarter. The player tongued
 * the two swung C4 eighths cleanly; the app merged them into one 0.55 s C4
 * and scored the second MISSED (saved 0.747 "good", pitch 0.8).
 *
 * The second C's attack (~1.33 s) splits its evidence across time in a way no
 * prior fixture covered: the tongue stop collapses the instrument-band floor
 * 0.080 → 0.020 over the ~120 ms BEFORE the attack, the attack transient then
 * blanks pitch tracking for 100 ms, and the hfRms spike only appears on the
 * frames where tracking resumes — so the band-floor dip sits entirely in
 * front of the HF spike span. A metronome click 219 ms before the spike put
 * it inside HF_BLEED_SUPPRESS_AFTER, and `bandFloorDips`' in-span test —
 * whose baseline is the 8 frames before the span, here exactly the dipped
 * frames — saw a floor that only rises and let the suppression stand. Every
 * other tier grazes this take and misses: the short-gap step-up measures
 * 1.19 against the 1.2 floor, the ENV pass defers to the gap tiers (a hole
 * inside its span), the clarity pass triggers only after the dip so its
 * rms-drop test fails against an already-decayed pre-window, and the shape
 * pass is baseline-gated (run median 0.969 < SHAPE_CLEAN_BASELINE).
 *
 * The fix is `bandFloorDips`' second acceptance shape: a pre-span band-floor
 * collapse (≤ 0.6× the sustain level before it) that RECOVERS across the
 * spike span (≥ 1.5× the collapse floor) — the stop-then-attack signature a
 * click can neither create (it only adds energy) nor mask (nothing it emits
 * reaches the 250–5000 Hz band).
 */
/**
 * The authoritative ear-training rescore path for post-pre-arm fixtures,
 * metronome bleed included: replay → trim → bleed schedule → base onsets →
 * re-articulations → segment. Every fixture block below shares it; the
 * `segmentNotes` positional arguments live in exactly one place.
 */
async function replayEarTrainingTake(
	file: string,
	transportSeconds: number,
	tempo: number,
	opts: {
		live?: boolean;
		bleedOnsets?: number[];
		lockBands?: ReturnType<typeof harmonicLockBandsFor>;
		/**
		 * Hand the segmenter the notches the replay read from the samples, as the
		 * app's rescore does (window-start stamps only). The older blocks leave
		 * them out on purpose: they hold the frame checks themselves.
		 */
		notches?: boolean;
	} = {}
) {
	const wav = loadWavFixture(file);
	const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate), { lockBands: opts.lockBands });
	// `live` moves each frame from its window start to its window end, as the
	// live detector stamps it, carrying `shapeBreakAt` and `brightnessLiftAt`
	// with it.
	const window = 4096 / 44100;
	const restamp = (r: PitchReading): PitchReading =>
		opts.live
			? {
					...r,
					time: r.time + window,
					...(r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - window } : {}),
					...(r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - window } : {})
				}
			: r;
	const trimmed = trimToPerformance(
		raw.readings.map(restamp),
		raw.onsets,
		raw.duration,
		undefined,
		raw.weakReadings.map(restamp),
		opts.notches && !opts.live ? raw.notches : undefined
	);
	// `transportSeconds` is the diagnostic export's `context.transportSeconds`,
	// which already describes the TRIMMED frame (stamp + capture trim, since
	// c858635b on 2026-08-09). Until 2026-10-03 this helper added the trim a
	// second time, which shifted every click grid by (trim mod beat) — the
	// "0.25–0.40 s grid drift" the notes chased for a month. With the stamp
	// used as exported, the clicks in every fixture sit 0.077–0.101 s after
	// the grid: Tone's 0.1 s lookahead less the recorder's start delay.
	const bleedOnsets = opts.bleedOnsets ?? getMetronomeBleedOnsets(transportSeconds, tempo, trimmed.duration);
	const { detected, articulationOnsets } = segmentPerformance({
		readings: trimmed.readings,
		duration: trimmed.duration,
		workletOnsets: trimmed.workletOnsets,
		bleedOnsets,
		weakReadings: trimmed.weakReadings,
		notches: trimmed.notches
	});
	return { trimmed, articulationOnsets, detected, notches: raw.notches };
}

describe('pitch replay regression: Third–Fifth Rise — soprano semitone-boundary flutter (2026-11-17)', () => {
	const fixture = 'recordings/2026-11-17-third-fifth-rise';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds } = json.context;
	const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	it('reproduces both credited notes but two charged fragments in the saved score', () => {
		expect(json.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual([70, 71, 70, 71, 70, 74]);
		const score = scoreOf(json.scoring.savedDetectedNotes);
		expect(score.notesHit).toBe(2);
		expect(score.extrasCharged).toBe(2);
		expect(score.overall).toBeCloseTo(json.scoring.savedScore.overall, 12);
	});

	function expectTwoNotes(detected: DetectedNote[]) {
		expect(detected.map(n => n.midi)).toEqual([71, 74]);
		// Preserve the measured flat intonation; never snap toward the prompt.
		expect(detected[0].cents).toBeLessThan(-40);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(2);
		expect(score.extrasCharged).toBe(0);
		expect(score.pitchAccuracy).toBe(1);
		expect(score.overall).toBeGreaterThan(0.9);
	}

	it('keeps the first held note whole from the saved readings', () => {
		const { readings, rawWorkletOnsets, weakReadings } = json.detection;
		const bleed = getMetronomeBleedOnsets(transportSeconds, tempo, json.audio.duration);
		expectTwoNotes(segmentPerformance({
			readings,
			duration: json.audio.duration,
			workletOnsets: rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings
		}).detected);
	});

	for (const live of [false, true]) {
		it(`keeps two notes from the microphone WAV on the ${live ? 'live' : 'replay'} clock`, async () => {
			const { trimmed, detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { live });
			expectTwoNotes(detected);
			const bleed = getMetronomeBleedOnsets(transportSeconds, tempo, trimmed.duration);
			const base = resolveOnsets([], trimmed.readings);
			const articulation = findReArticulations(trimmed.readings, base, bleed);
			expectTwoNotes(segmentNotes(trimmed.readings, [...base, ...articulation].sort((a, b) => a - b),
				trimmed.duration, undefined, undefined, undefined, [], bleed, articulation, trimmed.weakReadings));
		});
	}
});

describe('pitch replay regression: Curl to the Floor pre-spike tongue stop under a click (concert G, 2026-08-11)', () => {
	const TRANSPORT_SECONDS = 72.94741496598644;
	const TEMPO = 105;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bbn-019_G',
		name: 'Curl to the Floor',
		timeSignature: [4, 4],
		key: 'G',
		notes: [
			{ pitch: 62, duration: [1, 4], offset: [0, 1] }, // D4
			{ pitch: 60, duration: [1, 8], offset: [1, 4] }, // C4
			{ pitch: 60, duration: [1, 8], offset: [3, 8] }, // C4
			{ pitch: 58, duration: [1, 4], offset: [1, 2] }, // Bb3
			{ pitch: 55, duration: [1, 4], offset: [3, 4] }  // G3
		],
		harmony: [],
		difficulty: { level: 7, pitchComplexity: 11, rhythmComplexity: 3, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = () =>
		replayEarTrainingTake('recordings/2026-08-11-curl-to-the-floor.wav', TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		// First corpus recording captured AFTER the capture pre-arm shipped:
		// the user took 1.35 s to come in, and the trim must remove exactly
		// that (the saved diagnostic's captureTrimSeconds).
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.35, 2);
	});

	it('splits the tongued C4 pair despite the adjacent metronome click', async () => {
		const { articulationOnsets, detected } = await replayPipeline();

		// The re-articulation must survive WITH the click schedule present —
		// the suppression rescue is what this fixture pins.
		expect(articulationOnsets.some((t) => t > 1.28 && t < 1.42)).toBe(true);
		expect(detected.map((n) => n.midi)).toEqual([62, 60, 60, 58, 55]);
		expect(detected[2].onsetTime).toBeGreaterThan(1.28);
		expect(detected[2].onsetTime).toBeLessThan(1.42);
	});

	it('scores all five notes hit (was 4/5 with the second C4 missed)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(5);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * 2026-08-11 "Blue Note Climb" — concert G, 105 BPM, swing 0.6, metronome on.
 * bbn-001_G after the tonality snap: C4 half, C4 half, D4 half. The take was
 * scored by a stale pre-#223 client, which merged the two tongued C4 halves
 * and marked the second MISSED (saved 0.666 "fair", pitch 2/3).
 *
 * The tongue is ON the beat. The grid puts a click at 1.308 s (it sounds
 * ~0.1 s later), so the worklet onset at 1.412 s reads as the click, and the
 * click sits inside the hole the tongue leaves (tracking blank from 1.317 s
 * to 1.533 s, a 133 ms true hole stretched past RE_ARTICULATION_READING_GAP
 * by the warmup frames findSameMidiRuns skips). With a click in the hole the
 * bare-gap tier demands a 1.2× step-up, and the energy across it is 1.19×.
 * The split comes from the way INTO the hole: the band floor had already
 * fallen to 0.59× before the click sounded (`bandFloorFellIntoHole`), so the
 * plain 0.85 sustain floor applies and the tier adds its onset at 1.513 s.
 *
 * Until 2026-10-03 this replay ran on a click grid shifted by a double-
 * counted capture trim, under which the click missed the hole and the take
 * passed on sustain alone. In the app, on the real grid, it still merged.
 */
describe('pitch replay regression: Blue Note Climb on-beat tongued halves (concert G, 2026-08-11)', () => {
	const TRANSPORT_SECONDS = 205.54866213151925;
	const TEMPO = 105;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bbn-001_G',
		name: 'Blue Note Climb',
		timeSignature: [4, 4],
		key: 'G',
		notes: [
			{ pitch: 60, duration: [1, 2], offset: [0, 1] }, // C4
			{ pitch: 60, duration: [1, 2], offset: [1, 2] }, // C4
			{ pitch: 62, duration: [1, 2], offset: [1, 1] }  // D4
		],
		harmony: [],
		difficulty: { level: 1, pitchComplexity: 5, rhythmComplexity: 1, lengthBars: 2 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = () =>
		replayEarTrainingTake('recordings/2026-08-11-blue-note-climb.wav', TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.233, 2);
	});

	it('splits the tongued C4 halves at the bare-gap articulation', async () => {
		const { articulationOnsets, detected } = await replayPipeline();

		expect(articulationOnsets.some((t) => t > 1.4 && t < 1.6)).toBe(true);
		expect(detected.map((n) => n.midi)).toEqual([60, 60, 62]);
		expect(detected[1].onsetTime).toBeGreaterThan(1.4);
		expect(detected[1].onsetTime).toBeLessThan(1.6);
	});

	it('scores all three notes hit (was 2/3 with the second C4 missed)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * 2026-08-13 pair: "Slide Back Down" (bbn-032_Bb) and "Blue Note Roll-Off"
 * (bbn-010_Bb) — concert Bb on Bb tenor, 105 BPM, swing 0.6, metronome on.
 * Both phrases repeat an Eb4 (MIDI 63), both takes tongued the repeat with a
 * feather-light legato "doodle" tongue ON the beat, and both merged the pair
 * into one long Eb with the second scored MISSED (saved 0.755 / 0.711,
 * 4/5 and 3/4 hit).
 *
 * The articulation's only evidence is the HF tier's home turf — hfRms spikes
 * 0.02 → 0.070 (peak ratios 3.78 / 3.48 over the run median) across five
 * frames with energy sustained, no reading gap, no envelope dip, no
 * instrument-band floor dip at all (the airflow never falters; band floor
 * stays ≥ 0.17 throughout) — and in both takes it is thrown away one gate
 * short, for two DIFFERENT reasons:
 *
 *   - slide-back-down clears every HF gate (fundamental perturbs 0.133 st)
 *     but the tongue landed on the beat: the device's ~290 ms output→capture
 *     latency places the scheduled click's suppression window over the
 *     spike, and neither `bandFloorDips` shape can rescue evidence that
 *     never touches the band floor.
 *   - blue-note-roll-off is so light the fundamental never wobbles
 *     (max perturbation 0.064 st against the 0.1 gate) — the corroborator
 *     built to reject key clicks rejects the tongue itself.
 *
 * What both takes DO carry is the reed-reset signature the shape tier
 * documents: shapeBreak dips shallowly (minima 0.848 / 0.877) and recovers,
 * while every impulsive contaminant measured in the corpus collapses it
 * DEEP (root-frame metronome click 0.54, Blue Monk thump 0.33). The fix
 * accepts a shallow-banded shape dip as (a) a click-suppression rescue and
 * (b) an alternative reed-reset corroborator alongside the pitch
 * perturbation — see HF_SHAPE_TONGUE_FLOOR / HF_SHAPE_TONGUE_CEILING /
 * HF_SHAPE_TONGUE_MIN_FRAMES in note-segmenter.ts.
 */
describe('pitch replay regression: feather-tongued repeated Eb on the beat (concert Bb, 2026-08-13)', () => {
	const TEMPO = 105;
	const SWING = 0.6;

	interface RepeatCase {
		name: string;
		file: string;
		transportSeconds: number;
		/** The saved diagnostic's captureTrimSeconds, re-derived by the replay. */
		expectedTrim: number;
		phrase: Phrase;
		expectedMidis: number[];
		/** [minOnset, maxOnset] window for the recovered second Eb. */
		secondEbWindow: [number, number];
		savedOverall: number;
	}

	const mkPhrase = (id: string, name: string, notes: Phrase['notes']): Phrase => ({
		id,
		name,
		timeSignature: [4, 4],
		key: 'Bb',
		notes,
		harmony: [],
		difficulty: { level: 7, pitchComplexity: 11, rhythmComplexity: 3, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	});

	const cases: RepeatCase[] = [
		{
			name: 'slide-back-down',
			file: 'recordings/2026-08-13-slide-back-down.wav',
			transportSeconds: 239.7871201814059,
			expectedTrim: 1.9,
			phrase: mkPhrase('bbn-032_Bb', 'Slide Back Down', [
				{ pitch: 65, duration: [1, 8], offset: [0, 1] }, // F4
				{ pitch: 63, duration: [1, 8], offset: [1, 8] }, // Eb4
				{ pitch: 63, duration: [1, 8], offset: [1, 4] }, // Eb4
				{ pitch: 61, duration: [1, 8], offset: [3, 8] }, // Db4
				{ pitch: 58, duration: [1, 4], offset: [1, 2] }  // Bb3
			]),
			expectedMidis: [65, 63, 63, 61, 58],
			secondEbWindow: [0.78, 0.95],
			savedOverall: 0.755
		},
		{
			name: 'blue-note-roll-off',
			file: 'recordings/2026-08-13-blue-note-roll-off.wav',
			transportSeconds: 16.91854875283447,
			expectedTrim: 0.167,
			phrase: mkPhrase('bbn-010_Bb', 'Blue Note Roll-Off', [
				{ pitch: 65, duration: [1, 8], offset: [0, 1] }, // F4
				{ pitch: 63, duration: [1, 8], offset: [1, 8] }, // Eb4
				{ pitch: 63, duration: [1, 4], offset: [1, 4] }, // Eb4
				{ pitch: 61, duration: [1, 2], offset: [1, 2] }  // Db4
			]),
			expectedMidis: [65, 63, 63, 61],
			secondEbWindow: [0.78, 0.95],
			savedOverall: 0.711
		}
	];

	for (const c of cases) {
		describe(c.name, () => {
			const replayPipeline = () => replayEarTrainingTake(c.file, c.transportSeconds, TEMPO);

			it('trims the pre-armed lead-in back to the performance', async () => {
				const { trimmed } = await replayPipeline();
				expect(trimmed.offset).toBeCloseTo(c.expectedTrim, 2);
			});

			it('splits the feather-tongued Eb pair despite the on-beat click window', async () => {
				const { detected } = await replayPipeline();
				expect(detected.map((n) => n.midi)).toEqual(c.expectedMidis);
				const [min, max] = c.secondEbWindow;
				expect(detected[2].onsetTime).toBeGreaterThan(min);
				expect(detected[2].onsetTime).toBeLessThan(max);
			});

			it('scores every note hit (the saved take had the second Eb MISSED)', async () => {
				const { detected } = await replayPipeline();
				const result = runScorePipeline({
					detected,
					phrase: c.phrase,
					tempo: TEMPO,
					transportSeconds: c.transportSeconds,
					swing: SWING,
					bleedFilterEnabled: false
				});

				for (const nr of result.chosen.noteResults) {
					expect(nr.missed).toBe(false);
					expect(nr.extra).toBe(false);
				}
				expect(result.chosen.notesHit).toBe(c.phrase.notes.length);
				expect(result.chosen.pitchAccuracy).toBe(1);
				expect(result.chosen.overall).toBeGreaterThan(c.savedOverall);
				expect(result.chosen.overall).toBeGreaterThan(0.9);
			});
		});
	}
});

/**
 * 2026-08-18 "Blues Curl Up" (bc-041_D) — concert D on Bb tenor, 105 BPM,
 * swing 0.6, metronome on. D4 quarter, F4 quarter, F4 half; the player
 * tongued the repeated F ON the beat, crescendoing through it, and the pair
 * merged into one 2.96 s F with the second scored MISSED (saved 0.543,
 * "try-again", 2/3 hit).
 *
 * The articulation's evidence in the saved readings: clarity dips
 * 0.999 → 0.842, pitch tracking drops for ~84 ms (a short gap with true
 * silence), and shapeBreak collapses 0.997 → 0.062 starting a frame BEFORE
 * the hole, recovering in a multi-frame ramp (0.73 / 0.90 / 0.91) after it.
 * Every tier rejects it:
 *
 *   - short-gap step-up measures 1.12 against the 1.2 floor (the player
 *     crescendoed, so there is no trough for the bloom path either: the
 *     resumption level is already ABOVE the pre-gap mean);
 *   - no hfRms spike (soft single tongue, ratio ~1.1 against the 3.0 gate);
 *   - no envelope or band-floor dip (the airflow never stopped — rmsMin
 *     holds ≥ 0.95× through the event);
 *   - the clarity pass needs a 30% RMS drop that a crescendo never shows;
 *   - the shape tier sees the dip but its deepest frame (0.062) is below
 *     SHAPE_MIN_PERIODICITY, the depth band reserved for clicks and thumps.
 *     The beat-coincident click never even reaches the break time: it
 *     arrives ~5 ms after it, and the suppression-window edge misses it by
 *     1 ms — schedule geometry decides nothing here; the depth floor alone
 *     rejects it.
 *
 * What a click cannot fake here is the ORDER of the evidence: the deep
 * shape break and clarity dip begin on readings whose analysis windows
 * close before the scheduled click can have sounded, and the break is a
 * multi-frame dip-and-recover ramp on a clean baseline, where every
 * measured click is a cliff (root-frame 0.54 with no ramp, Blue Monk 0.33).
 */
describe('pitch replay regression: hard-tongued repeated F under a crescendo on the beat (concert D, 2026-08-18)', () => {
	const TRANSPORT_SECONDS = 208.929410430839;
	const TEMPO = 105;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bc-041_D',
		name: 'Blues Curl Up',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 62, duration: [1, 4], offset: [0, 1] }, // D4
			{ pitch: 65, duration: [1, 4], offset: [1, 4] }, // F4
			{ pitch: 65, duration: [1, 2], offset: [1, 2] }  // F4
		],
		harmony: [],
		difficulty: { level: 7, pitchComplexity: 11, rhythmComplexity: 3, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = () =>
		replayEarTrainingTake('recordings/2026-08-18-blues-curl-up.wav', TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.183, 2);
	});

	it('splits the tongued F pair despite the on-beat click inside the reading hole', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([62, 65, 65]);
		expect(detected[2].onsetTime).toBeGreaterThan(1.3);
		expect(detected[2].onsetTime).toBeLessThan(1.6);
	});

	it('scores all three notes hit (the saved take had the second F MISSED at 0.543)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * "Tonic Turn with Leading Tone" (m47-014) in concert C at 100 BPM on tenor
 * sax, 2026-09-03 — played CORRECTLY (C4 B3 D4 C4, quarter notes, the take's
 * fundamentals at 266 / 247 / 294 / 266 Hz) yet saved as try-again: pitch
 * 0.25, overall 0.418, 1 of 4 hit, with the real B, D and C flagged EXTRA.
 *
 * The capture is pre-armed, so it opens on the metronome. Each click leaves a
 * ringing tail in the room — a single pure spectral line at ~271 Hz, 14 dB
 * above anything else in the silence between clicks — that decays over the
 * next ~400 ms at RMS 0.0006–0.0016 (−58 dBFS, inaudible under the click
 * itself). McLeod clarity is amplitude-invariant, so a pure tone at the noise
 * floor reads as CONFIDENT (0.84–0.95): the detector reported C-and-a-quarter-
 * tone for 1.2 s before the player came in, 35–40 dB under the notes that
 * followed (RMS 0.04–0.19).
 *
 * `trimToPerformance` anchored the pre-roll on the first of those readings,
 * the segmenter built three notes out of them (C#−39 / C+44 / C#−19 at 0.25,
 * 0.55 and 0.65 s), and DTW matched the phantoms against the first three
 * expected notes, leaving the real B, D and C as extras. The offline replay
 * reproduces the saved score byte for byte.
 *
 * The fix is one rule in `trimToPerformance`: a run of readings that never
 * comes within `PERFORMANCE_FLOOR_DB` (−30 dB) of the take's loudest reading
 * is not the performance and is dropped before the trim anchors — leading,
 * trailing, or between notes. Runs that DO reach performance level keep every
 * reading, decay tail included, so the segmenter's tiers see exactly the
 * evidence they were tuned on (the corpus tracks real decays down to −46 dB).
 * The same phantom shape sits in the 2026-07-08 four-to-five fixture: a
 * 2.2 s "note" at RMS 0.001 after the one real note.
 */
describe('pitch replay regression: Tonic Turn click-ring phantoms before the entrance (concert C, 2026-09-03)', () => {
	const TRANSPORT_SECONDS = 53.85551020408163;
	const TEMPO = 100;
	const SWING = 0.6;

	// Four quarter notes: C4 B3 D4 C4 — the session ran the curated C5 line
	// an octave down, as the saved noteResults record.
	const expectedPhrase: Phrase = {
		id: 'm47-014_C',
		name: 'Tonic Turn with Leading Tone',
		timeSignature: [4, 4],
		key: 'C',
		notes: [
			{ pitch: 60, duration: [1, 4], offset: [0, 1] }, // C4
			{ pitch: 59, duration: [1, 4], offset: [1, 4] }, // B3
			{ pitch: 62, duration: [1, 4], offset: [1, 2] }, // D4
			{ pitch: 60, duration: [1, 4], offset: [3, 4] }  // C4
		],
		harmony: [],
		difficulty: { level: 11, pitchComplexity: 10, rhythmComplexity: 5, lengthBars: 1 },
		category: 'bebop-lines',
		tags: [],
		source: 'curated'
	};

	const FIXTURE = 'recordings/2026-09-03-tonic-turn-with-leading-tone.wav';
	const replayPipeline = () => replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO);

	it('the click ring reads as confident pitch 35 dB under the performance', async () => {
		// Documents the evidence: every reading in the 1.2 s before the entrance
		// (raw 0.65–1.45 s) is confident yet sits under RMS 0.002, while the
		// take's loudest reading clears 0.15.
		const wav = loadWavFixture(FIXTURE);
		const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate));
		const lead = raw.readings.filter((r) => r.time < 1.5);
		expect(lead.length).toBeGreaterThan(20);
		for (const r of lead) {
			expect(r.clarity).toBeGreaterThanOrEqual(0.8);
			expect(r.rms).toBeLessThan(0.002);
		}
		expect(Math.max(...raw.readings.map((r) => r.rms))).toBeGreaterThan(0.15);
	});

	it('anchors the trim on the entrance, not on the ringing click', async () => {
		// Saved captureTrimSeconds was 0.30 — the pre-roll ahead of the first
		// ring reading at raw 0.65 s. The first performance reading is at
		// raw 1.833 s.
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.833 - 0.35, 2);
		expect(trimmed.readings[0].time).toBeCloseTo(0.35, 2);
	});

	it('detects exactly the four notes played (was C#, C, C#, C, B, D, C)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([60, 59, 62, 60]);
		// The first attack sits inside the pre-roll, where the trim keeps it.
		expect(detected[0].onsetTime).toBeGreaterThan(0.3);
		expect(detected[0].onsetTime).toBeLessThan(0.5);
	});

	it('scores all four hit (saved: pitch 0.25, overall 0.418, try-again)', async () => {
		const { trimmed, detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.pitchAccuracy).toBe(1);
		// Measured 0.975 after the fix (rhythm 0.937).
		expect(result.chosen.overall).toBeGreaterThan(0.9);
		expect(result.chosen.grade).toBe('perfect');
	});
});

/**
 * "Climb to Five" (bbn-025) again — concert D at 100 BPM on tenor sax,
 * 2026-09-09, metronome on. F3 · G3 G3 (tongued eighths) · A3, played
 * correctly, saved as 3 of 4 with the second G3 reported as a WRONG PITCH
 * (G4): pitch 0.75, overall 0.823.
 *
 * The re-tongued G3 speaks on its SECOND harmonic. For the first ~70 ms of
 * the re-attack the 392 Hz partial carries 5–7× the fundamental's energy
 * (measured on the raw audio: h1/h2 = 0.15–0.21 across the 1.38–1.45 s
 * windows) and the fundamental only takes over ~100 ms in. That is the reed
 * settling, not a G4 — the raw autocorrelation says the same thing, and the
 * frame after the transient reads G3 again.
 *
 * Two detectors then cut that transient into a note of its own: the shape
 * tier found the re-attack at 1.38 s (a −0.13 shapeBreak) and the onset
 * worklet reported the same attack's energy rise 78 ms later, at 1.458 s.
 * The 5-frame sliver between them votes G4 (three 392 Hz frames outweigh
 * two 196 Hz ones), and every octave rule already in the segmenter declines
 * it: the within-segment collapse cannot see across an onset boundary, the
 * cross-segment walk only compares a sliver with the note AFTER it, the
 * boundary merge needs the boundary to carry no attack (it does — the
 * tongue is real), and the whole-note lock flag is scoped to fundamentals
 * under 370 Hz.
 *
 * The fix is a cross-segment RESPELL, the counterpart of the deletion walk:
 * a sub-150 ms note exactly an octave from the longer note before it, whose
 * octave the following note does not continue and whose own raw frequencies
 * carry the lower fundamental on ≥ 25% of frames (the same smoking gun the
 * within-segment collapse and the boundary merge already rely on), keeps
 * its attack and takes the previous note's octave.
 */
describe('pitch replay regression: Climb to Five re-tongued G3 speaks on its second harmonic (concert D, 2026-09-09)', () => {
	const TRANSPORT_SECONDS = 212.13526077097507;
	const TEMPO = 100;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bbn-025_D',
		name: 'Climb to Five',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 53, duration: [1, 4], offset: [0, 1] }, // F3
			{ pitch: 55, duration: [1, 8], offset: [1, 4] }, // G3
			{ pitch: 55, duration: [1, 8], offset: [3, 8] }, // G3
			{ pitch: 57, duration: [1, 2], offset: [1, 2] }  // A3
		],
		harmony: [],
		difficulty: { level: 9, pitchComplexity: 13, rhythmComplexity: 5, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const FIXTURE = 'recordings/2026-09-09-climb-to-five.wav';
	const replayPipeline = () => replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.15, 2);
	});

	it('the re-attack transient reads an octave up for three frames, then G3 again', async () => {
		// Documents the evidence the respell acts on.
		const { trimmed } = await replayPipeline();
		const window = trimmed.readings.filter((r) => r.time > 1.37 && r.time < 1.48);
		expect(window.map((r) => r.midi)).toEqual([55, 55, 67, 67, 67, 55]);
	});

	it('keeps both tongued G3s as G3 (saved: the second as G4)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([53, 55, 55, 57]);
		// The re-attack sits where the shape tier found it.
		expect(detected[2].onsetTime).toBeGreaterThan(1.3);
		expect(detected[2].onsetTime).toBeLessThan(1.45);
	});

	it('scores all four hit (saved: pitch 0.75, overall 0.823, second G3 wrong)', async () => {
		const { trimmed, detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});
});

/**
 * "Blue Note Drop" (bbn-013) in concert D at 100 BPM on tenor sax,
 * 2026-09-09, metronome on. A3 · G3 · G3 (quarter, quarter, half), played on
 * the beats, saved as 2 of 3: pitch 0.667, overall 0.712, with the first
 * expected G3 reported as a WRONG PITCH (an A3) and one G3 EXTRA.
 *
 * Three things went wrong, all of them the metronome sitting on the beats
 * the player was playing on:
 *
 *  1. The downbeat click became the first note. The capture is pre-armed,
 *     so the click the player came in on is inside it, 135 ms before the
 *     A3's attack (0.252 vs 0.388 s trimmed). The worklet fired on the
 *     click; `validateOnsets` then accepted that onset because a pitch
 *     reading appeared within 150 ms of it — but that reading was the A3
 *     ITSELF, seen through an analyser window that starts 90 ms after the
 *     click and already reaches past the A3's own worklet onset at 0.436.
 *     The A3 was cut into a 177 ms head (five warmup frames plus the one
 *     confident frame 2 ms before the second onset) and a body, both A3,
 *     and the head's boundary carried a real attack, so nothing merged them.
 *     An onset is validated only by readings that describe ITS event: a
 *     reading whose window already contains the next onset is that attack's
 *     evidence, not this one's.
 *
 *  2. The second G3 was tongued ON beat 3, under the click: a hard tongue
 *     (reed reset, cycle correlation 0.60, a low-band thump) that blanks
 *     tracking for 117 ms, dips the note 20% and shifts its timbre while it
 *     re-blooms. No tier accepts that shape yet.
 *
 *  3. The beat-4 click on the held G3 fabricated a split at 2.03 s.
 */
describe('pitch replay regression: Blue Note Drop — the downbeat click before the entrance (concert D, 2026-09-09)', () => {
	const TRANSPORT_SECONDS = 82.64394557823128;
	const TEMPO = 100;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bbn-013_D',
		name: 'Blue Note Drop',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 57, duration: [1, 4], offset: [0, 1] }, // A3
			{ pitch: 55, duration: [1, 4], offset: [1, 4] }, // G3
			{ pitch: 55, duration: [1, 2], offset: [1, 2] }  // G3
		],
		harmony: [],
		difficulty: { level: 5, pitchComplexity: 9, rhythmComplexity: 1, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const FIXTURE = 'recordings/2026-09-09-blue-note-drop.wav';
	const replayPipeline = () => replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.267, 2);
	});

	it('the click onset has no pitched window of its own before the A3 attack', async () => {
		// Documents the evidence: worklet onsets at the click (0.259) and the
		// A3 (0.436); the first reading starts 91 ms after the click and its
		// 93 ms window already contains the A3 onset.
		const { trimmed } = await replayPipeline();
		expect(trimmed.workletOnsets[0]).toBeCloseTo(0.259, 2);
		expect(trimmed.workletOnsets[1]).toBeCloseTo(0.436, 2);
		const first = trimmed.readings[0];
		expect(first.time).toBeCloseTo(0.35, 2);
		expect(first.time + 4096 / 44100).toBeGreaterThan(trimmed.workletOnsets[1]);
	});

	it('does not make a note out of the downbeat click (saved: two A3s)', async () => {
		const { detected } = await replayPipeline();
		const a3s = detected.filter((n) => n.midi === 57);
		expect(a3s).toHaveLength(1);
		expect(a3s[0].onsetTime).toBeGreaterThan(0.38);
		expect(a3s[0].onsetTime).toBeLessThan(0.46);
		expect(detected[0].midi).toBe(57);
	});

	it('finds the second G3 tongued on beat 3 under the click (saved: MISSED)', async () => {
		// The stop-and-hold path: the instrument-band floor falls to 0.65× across
		// the 117 ms hole and the note then holds ~0.84× — see
		// RE_ARTICULATION_GAP_BAND_STOP.
		const { detected } = await replayPipeline();
		expect(detected.slice(0, 3).map((n) => n.midi)).toEqual([57, 55, 55]);
		expect(detected[2].onsetTime).toBeGreaterThan(1.4);
		expect(detected[2].onsetTime).toBeLessThan(1.56);
	});

	it('scores all three expected notes hit (saved: pitch 0.667, overall 0.712)', async () => {
		const { trimmed, detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		// Measured 0.968 (rhythm 0.92) — the beat-4 phantom below is flagged
		// EXTRA and costs nothing here, but it is still a fourth note the take
		// never had.
		expect(result.chosen.overall).toBeGreaterThan(0.9);
		expect(result.chosen.grade).toBe('perfect');
	});

	/**
	 * OPEN — the beat-4 ride click on the held G3 (2.052 s) still fabricates a
	 * split at 2.03 s. The HF tier's feather-tongue rescue accepts it: an hfRms
	 * spike of 4.1× the run median, shapeBreak 0.806–0.811 across five frames
	 * on a 0.98 baseline, energy sustained at 0.93×, no fundamental wobble
	 * (0.017 st), band floor dented 10.6%. Measured across every HF spike in
	 * the fixture corpus (2026-09-09), that signature is indistinguishable
	 * from the two feather tongues the rescue was built for (2026-08-13:
	 * shape 0.848 / 0.877, spikes 3.6×, wobble 0.04–0.14 st, no band dent) —
	 * and those tongues sat 20–26 ms from their clicks too, so the schedule
	 * cannot separate them either without margins of a frame or less. A ride
	 * on a held note and a feather tongue on the beat leave the same readings.
	 * Left as an expected failure rather than a threshold nudged to fit one
	 * take; the transport-stamp drift documented in the session notes must be
	 * fixed before the click schedule can carry more weight here.
	 */
	it.fails('does not split the held G3 at the beat-4 click (OPEN)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([57, 55, 55]);
	});
});

/**
 * "Sharp 9 Flat 9 Dom" (a user lick) in concert E at 129 BPM on tenor sax,
 * 2026-09-16, Deep Practice (lick-practice, continuous mode, octave-
 * insensitive), metronome on, no backing. Over B7: D C D C D C (#9 b9 ×3)
 * B A, landing on G# — written E D E D E D C# B A#. Saved 6 of 9: pitch
 * 0.667, overall 0.739 ("good"), with the Cs not heard at all.
 *
 * The player GHOSTED the three off-beat Cs, jazz-style: 9–12 dB under the Ds,
 * breathy, half-fingered — they sound C + 40–70 cents (268–272 Hz, stable in
 * a 23 ms window too), with a click landing at the end of each (0.555, 1.020,
 * 1.485 s). Two of them measure far enough sharp to round to C#, and those
 * score as wrong notes: a ghost gets no pitch allowance. McLeod clarity across each C sits at 0.54–0.76, under the 0.80
 * threshold, so the confident stream held three holes and the Ds swallowed
 * them. The live path caught a few frames of the second C and scored D, D, D,
 * C+46, C#, D against D C D C D C.
 *
 * Replayed here the take lost one more note: the A3 is tracked for five
 * frames before the downbeat kick (1.93 s) blanks it, all inside the 80 ms
 * onset guard and all stabilizer warmup — either rule alone dropped it, and
 * the G# that followed without an onset took its segment. Before the fix the
 * replay scored 4 of 9 (0.518).
 *
 * The first D cracks: the horn speaks in the octave below (D3, 147 Hz, its
 * 3rd partial proving the period) from the entrance at ~0.143 s until the
 * octave vent takes over at ~0.253 s, with no new attack. The worklet's only
 * onset near it is the downbeat click at 0.093, which resets the octave
 * stabilizer, so the D3 is five warmup frames, two confirmed frames and the
 * two frames the octave-confirm inertia holds after the raw pitch has moved.
 * Measured from the click to the reported switch it spans 190 ms — past the
 * 150 ms short-glitch rule — and replay emitted D3 @0.093 then D4 @0.283:
 * a free extra in octave-insensitive lick practice, a wrong-octave extra and
 * a first D timed 190 ms late in strict scoring. Fixed 2026-09-16: a head
 * whose octave the stabilizer never confirmed folds into the note it cracks
 * into.
 *
 * Still on the record, not fixed here: the click grid stamped for this
 * window runs 0.08 s ahead of the clicks in the audio.
 */
describe('pitch replay regression: Sharp 9 Flat 9 Dom — ghosted Cs in Deep Practice (concert E, 2026-09-16)', () => {
	const TRANSPORT_SECONDS = 107.89600907029455;
	const TEMPO = 129;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-09-16-sharp-9-flat-9-dom.wav';

	const eighths = [62, 60, 62, 60, 62, 60, 59, 57]; // D C D C D C B A
	const expectedPhrase: Phrase = {
		id: 'user-1775774545194-4dj7_E',
		name: 'Sharp 9 Flat 9 Dom',
		timeSignature: [4, 4],
		key: 'E',
		notes: [
			...eighths.map((pitch, i) => ({
				pitch,
				duration: [1, 8] as [number, number],
				offset: [i, 8] as [number, number]
			})),
			{ pitch: 56, duration: [1, 2], offset: [1, 1] } // G#
		],
		harmony: [],
		difficulty: { level: 30, pitchComplexity: 30, rhythmComplexity: 20, lengthBars: 2 },
		category: 'ii-V-I-major',
		tags: [],
		source: 'user'
	};

	/** Seconds from a replay reading's window start to its end. */
	const ANALYSER_WINDOW = 4096 / 44100;

	/**
	 * The lick-practice close path: no trim (the detector runs for the whole
	 * session and the window opens on a bar line), the metronome grid as bleed
	 * evidence. `live` re-stamps every frame at its window END, the time base
	 * the rAF detector hands the session.
	 */
	async function lickPracticeTake(opts: { weak?: boolean; live?: boolean; strict?: boolean } = {}) {
		const { weak = true, live = false, strict = false } = opts;
		const wav = loadWavFixture(FIXTURE);
		const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate));
		/** Move a replay frame from its window start to its window end, the in-window offsets with it. */
		const restamp = (r: PitchReading): PitchReading =>
			live
				? {
						...r,
						time: r.time + ANALYSER_WINDOW,
						...(r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
						...(r.brightnessLiftAt !== undefined
							? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW }
							: {})
					}
				: r;
		const readings = raw.readings.map(restamp);
		const weakReadings = raw.weakReadings.map(restamp);
		const bleedOnsets = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, raw.duration);
		const { detected } = segmentPerformance({
			readings,
			duration: raw.duration,
			workletOnsets: raw.onsets,
			bleedOnsets,
			weakReadings: weak ? weakReadings : undefined
		});
		const score = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false,
			octaveInsensitive: !strict
		}).chosen;
		return { raw, detected, score };
	}

	/** Where the three Cs sound (the pitch plateaus, measured on the audio). */
	const GHOST_WINDOWS: Array<[number, number]> = [
		[0.45, 0.55],
		[0.9, 1.03],
		[1.35, 1.52]
	];

	it('the ghosted Cs leave holes in the confident readings, filled by weak C frames', async () => {
		// Documents the evidence the ghost pass acts on.
		const { raw } = await lickPracticeTake();
		for (const [from, to] of GHOST_WINDOWS) {
			const confident = raw.readings.filter((r) => r.time > from && r.time < to - 0.03);
			expect(confident.filter((r) => r.midi === 60 || r.midi === 61).length).toBeLessThanOrEqual(1);
			const weakCs = raw.weakReadings.filter(
				(r) => r.time > from && r.time < to && (r.midi === 60 || r.midi === 61 || r.midi === 48)
			);
			expect(weakCs.length).toBeGreaterThanOrEqual(3);
			for (const w of weakCs) expect(w.clarity).toBeLessThan(0.8);
		}
	});

	it('recovers all three ghosted Cs (saved: one C, one C#, one missing)', async () => {
		const { detected } = await lickPracticeTake();
		const ghosts = detected.filter((n) => n.ghost);
		expect(ghosts).toHaveLength(3);
		ghosts.forEach((g, i) => {
			const [from, to] = GHOST_WINDOWS[i];
			expect(g.onsetTime).toBeGreaterThanOrEqual(from - 0.01);
			expect(g.onsetTime).toBeLessThan(to);
			// Kept as measured: C + 43 to + 70 cents, within a semitone above C.
			const measured = g.midi + g.cents / 100;
			expect(measured).toBeGreaterThan(60);
			expect(measured).toBeLessThan(61);
		});
	});

	it('the first D cracks: raw D3 through the stabilizer warmup, then D4 with no attack at the switch', async () => {
		// Documents the evidence the octave-crack rule acts on.
		const { raw } = await lickPracticeTake();
		/** The raw pick's nearest MIDI — `midi` carries the stabilizer's octave. */
		const rawMidi = (r: PitchReading) => Math.round(12 * Math.log2(r.frequency / 440) + 69);
		const lower = raw.readings.filter((r) => r.time < 0.25);
		expect(lower).toHaveLength(7);
		expect(lower.every((r) => rawMidi(r) === 50 && r.midi === 50)).toBe(true);
		// Two onsets, the kick at 0.093 and the horn's entrance at 0.173: the
		// attack detector finds the entrance at 125 of its 128 block placements.
		// Until 2026-12-17 it read one placement, the one this recording's first
		// sample sets, which was one of the three that miss it, and this take
		// was pinned with the kick as its only onset and two of the D3 frames
		// confirmed. The stabilizer starts again at the entrance, so every D3
		// frame is still in its warmup.
		expect(raw.onsets.filter((o) => o < 0.45).map((o) => +o.toFixed(3))).toEqual([0.093, 0.173]);
		expect(lower.filter((r) => !r.warmup)).toHaveLength(0);
		// From 0.25 the raw pick is D4; the stabilizer reports it from 0.300.
		const upper = raw.readings.filter((r) => r.time >= 0.25 && r.time < 0.42);
		expect(upper.every((r) => rawMidi(r) === 62)).toBe(true);
		expect(upper.filter((r) => r.midi === 50)).toHaveLength(3);
		// Nothing marks the switch.
		expect(raw.onsets.some((o) => o > 0.2 && o < 0.45)).toBe(false);
	});

	it('plays the first D from its attack, not as a D3 ahead of a late D4 (replay before the fix: D3 @0.093, D4 @0.283)', async () => {
		const { detected } = await lickPracticeTake();
		expect(detected.some((n) => n.midi === 50)).toBe(false);
		expect(detected[0].midi).toBe(62);
		// The horn's entrance, 80 ms after the kick it comes in on (0.093, where
		// this note was timed from while the entrance went unfound).
		expect(detected[0].onsetTime).toBeCloseTo(0.173, 3);
		// It runs on to the first ghosted C.
		expect(detected[1].ghost).toBe(true);
		expect(detected[0].onsetTime + detected[0].duration).toBeCloseTo(detected[1].onsetTime, 5);
	});

	it('strict scoring: no wrong-octave extra, and the first D timed from its attack (before the fix: rhythm 0.71)', async () => {
		const { score } = await lickPracticeTake({ strict: true });
		expect(score.noteResults.some((nr) => nr.extra && nr.detected?.midi === 50)).toBe(false);
		const first = score.noteResults.find((nr) => !nr.extra);
		expect(first?.detected?.midi).toBe(62);
		expect(first?.pitchScore).toBe(1);
		expect(first?.rhythmScore).toBeGreaterThan(0.85);
		// The register no longer changes this take's score: strict grades it
		// exactly as octave-insensitive lick practice does (before the fix,
		// rhythm 0.922 against 0.943, overall 0.835 against 0.844).
		const { score: insensitive } = await lickPracticeTake();
		expect(score.rhythmAccuracy).toBe(insensitive.rhythmAccuracy);
		expect(score.overall).toBe(insensitive.overall);
	});

	it('keeps the A the downbeat kick cut short (replay: swallowed by the G#)', async () => {
		const { detected } = await lickPracticeTake();
		const a = detected.findIndex((n) => n.midi === 57);
		expect(a).toBeGreaterThan(-1);
		expect(detected[a].onsetTime).toBeCloseTo(1.779, 2);
		expect(detected[a - 1].midi).toBe(59);
		expect(detected[a + 1].midi).toBe(56);
	});

	it('scores the two Cs played 62–70 cents sharp as wrong notes, the third as a C (saved: 6 of 9, 0.739)', async () => {
		// Andy, 2026-09-16: "if a note is that far out of tune, it should count
		// as incorrect" — a ghost is judged by its nearest semitone like any
		// note. Replay before the fix: 4 of 9, 0.518, three Cs never found.
		const { score } = await lickPracticeTake();
		const scored = score.noteResults.filter((nr) => !nr.extra);
		expect(scored).toHaveLength(9);
		for (const nr of scored) expect(nr.missed).toBe(false);
		const cSlots = scored.filter((nr) => nr.expected.pitch === 60);
		expect(cSlots.map((nr) => nr.detected?.ghost)).toEqual([true, true, true]);
		expect(cSlots.map((nr) => nr.detected?.midi)).toEqual([61, 61, 60]);
		expect(cSlots.map((nr) => nr.pitchScore)).toEqual([0, 0, 1]);
		expect(score.notesHit).toBe(7);
		// Measured 0.845 (pitch 0.778, rhythm 0.946).
		expect(score.overall).toBeGreaterThan(0.8);
		expect(score.grade).toBe('good');
	});

	it('scores the same in the live detector time base (frames stamped at window end)', async () => {
		const { detected, score } = await lickPracticeTake({ live: true });
		expect(detected.filter((n) => n.ghost).map((n) => n.midi)).toEqual([61, 61, 60]);
		// The octave crack folds here too, though the head's span grows by a
		// whole analyser window when frames are stamped at their end.
		expect(detected[0].midi).toBe(62);
		expect(detected[0].onsetTime).toBeCloseTo(0.173, 3);
		expect(detected.some((n) => n.midi === 50)).toBe(false);
		expect(score.notesHit).toBe(7);
		for (const nr of score.noteResults) expect(nr.missed).toBe(false);
		// Measured 0.835 (0.828 with the first D timed from the kick).
		expect(score.overall).toBeGreaterThan(0.8);
	});

	it('loses the Cs again when a call site drops the weak readings', async () => {
		// The evidence is supplied by the caller: segmentNotes cannot recover a
		// ghost it was never shown.
		const { detected, score } = await lickPracticeTake({ weak: false });
		expect(detected.some((n) => n.ghost)).toBe(false);
		expect(detected.some((n) => n.midi === 60 || n.midi === 61)).toBe(false);
		expect(score.notesHit).toBeLessThan(9);
	});
});

/**
 * "Blues Curl Up" (bc-041_Bb) in concert Bb at 100 BPM on tenor sax,
 * 2026-09-18, ear training, metronome on, no backing. Bb3 quarter, Db4
 * quarter, Db4 half; the player tongued the repeated Db and the pair merged
 * into one 2.91 s Db, with the second scored MISSED (saved 0.570, "fair",
 * 2 of 3). The replay reproduces the saved notes exactly.
 *
 * The tongue sits ~115 ms after the beat-3 click, the same lag as every
 * other attack on this take (the clicks sound at 0.86 / 1.46 / 2.06 s after
 * the trim). It never loses pitch tracking, so the gap tiers have nothing to
 * see. The envelope tier sees all of it: `rmsMin` falls to 0.54× the
 * trailing level across eight frames and window RMS is back at 0.9× within
 * 67 ms. The tier then asks for a corroborator to tell a tongue from a
 * breath pulse, and both of the ones it had fall short. Tongue noise
 * peaks at 1.86× the run's hfRms median against a 2.0 gate, and only on the
 * first dip frame, which still carries the click's decaying burst. The
 * fundamental moves 0.057 st against a 0.08 gate.
 *
 * What the tongue does leave is a reed reset: shapeBreak 0.958–0.961 on the
 * five frames at the floor of the dip, on a 0.988 baseline, every one of
 * them locating its minimum at 1.575 s (the bottom of the dip), with
 * hfRms back at baseline. The click's own shape dip (0.947–0.949, located
 * at 1.476 s) comes 100 ms earlier and ends before the dip begins. The shape
 * tier finds the reset and rejects it on SHAPE_MIN_SUSTAIN, because it
 * exists for tongues that leave NO energy evidence and this one dips the
 * energy. Each tier held half the evidence; the envelope tier now takes a
 * shallow shape break as its third corroborator. Across the corpus, the only
 * other uncorroborated dip carries a DEEP break (2026-09-16 sharp-9-flat-9-dom,
 * 0.842: the D re-blooming after a ghost-note hole), and Blue Monk's breath
 * pulse has none at all.
 *
 * Also on the record, not fixed here: the click grid stamped for this take
 * runs 0.33 s ahead of the clicks in the audio (predicted 0.526 / 1.126 /
 * 1.726 s), the open metronome-grid drift. Nothing here depends on the grid:
 * the envelope tier is click-immune by construction, because a click only
 * adds energy. The same two clicks on the Db read SHALLOW shape breaks
 * (0.947 on beat 3, 0.928 on beat 4), inside the shape tier's reed-reset
 * band, where every click measured before sat deep. Neither splits the note,
 * because the note's energy is falling at both and the shape tier's
 * sustain gate refuses them. `[58, 61, 61]` below pins that.
 */
describe('pitch replay regression: Blues Curl Up — a tongued Db pair with a reed reset at the envelope floor (concert Bb, 2026-09-18)', () => {
	const TRANSPORT_SECONDS = 213.4236507936509;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-09-18-blues-curl-up.wav';

	const expectedPhrase: Phrase = {
		id: 'bc-041_Bb',
		name: 'Blues Curl Up',
		timeSignature: [4, 4],
		key: 'Bb',
		notes: [
			{ pitch: 58, duration: [1, 4], offset: [0, 1] }, // Bb3
			{ pitch: 61, duration: [1, 4], offset: [1, 4] }, // Db4
			{ pitch: 61, duration: [1, 2], offset: [1, 2] }  // Db4
		],
		harmony: [],
		difficulty: { level: 7, pitchComplexity: 11, rhythmComplexity: 3, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = () => replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		// The saved diagnostic's captureTrimSeconds.
		expect(trimmed.offset).toBeCloseTo(1.45, 2);
	});

	it('the tongue leaves an envelope dip with a shallow reed reset at its floor, under both older corroborator gates', async () => {
		// Documents the evidence the fix relies on, measured on the Db run's
		// readings across the dip (1.48–1.61 s after the trim).
		const { trimmed } = await replayPipeline();
		const run = trimmed.readings.filter((r) => r.midi === 61 && r.time >= 1.05);
		const median = (xs: number[]) => {
			const s = [...xs].sort((a, b) => a - b);
			const m = s.length >> 1;
			return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
		};
		const dipStart = run.findIndex((r) => r.time > 1.48);
		const before = run.slice(dipStart - 8, dipStart);
		const dip = run.filter((r) => r.time > 1.48 && r.time < 1.61);
		const level = median(before.map((r) => r.rms));
		const pitch = median(before.map((r) => r.midiFloat));
		const hfMedian = median(run.map((r) => r.hfRms ?? 0));
		const shapeBaseline = median(run.map((r) => r.shapeBreak ?? 1));

		expect(Math.min(...dip.map((r) => r.rmsMin ?? Infinity)) / level).toBeLessThan(0.56);
		expect(Math.max(...dip.map((r) => (r.hfRms ?? 0) / hfMedian))).toBeLessThan(1.9);
		expect(Math.max(...dip.map((r) => Math.abs(r.midiFloat - pitch)))).toBeLessThan(0.06);
		expect(shapeBaseline).toBeGreaterThan(0.985);
		const floorShape = Math.min(...dip.map((r) => r.shapeBreak ?? 1));
		expect(floorShape).toBeGreaterThan(0.955);
		expect(floorShape).toBeLessThan(0.962);
		const deepest = dip.find((r) => r.shapeBreak === floorShape)!;
		expect(deepest.time + (deepest.shapeBreakAt ?? 0)).toBeCloseTo(1.575, 2);
	});

	it('splits the tongued Db pair (saved: one 2.91 s Db)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([58, 61, 61]);
		expect(detected[2].onsetTime).toBeGreaterThan(1.55);
		expect(detected[2].onsetTime).toBeLessThan(1.7);
	});

	it('scores all three notes hit (saved: 2 of 3, 0.570, fair)', async () => {
		const { trimmed, detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});

		for (const nr of result.chosen.noteResults) {
			expect(nr.missed).toBe(false);
			expect(nr.extra).toBe(false);
		}
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.pitchAccuracy).toBe(1);
		// Measured 0.968 (rhythm 0.92).
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('splits the pair the same way in the live detector time base (frames stamped at window end)', async () => {
		const { detected } = await replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO, { live: true });
		expect(detected.map((n) => n.midi)).toEqual([58, 61, 61]);
	});
});

/**
 * "Four to Five" (bbn-004_D) in concert D at 100 BPM on tenor sax, 2026-10-03,
 * ear training, metronome on. G3 quarter, G3 quarter, A3 half, A3 quarter;
 * saved 2 of 4 (0.494, "try-again"): one 1.24 s G and one 3.17 s A.
 *
 * The G pair was tongued, clearly: ~90 ms after the beat-2 click the band
 * floor falls to 0.28× and the window RMS to 0.64×, then the note re-blooms.
 * The envelope tier found the dip (tongue noise and a 0.14 st wobble
 * corroborate it) and refused it at the RECOVERY gate, because the second G
 * landed softer than the first: the window RMS came back to 0.897 of the
 * pre-dip level against the 0.9 ratio. A softer repeat is still a repeat. The
 * tier now also accepts a stop that re-blooms and holds: the level rises
 * ≥ 1.25× from the trough (here 1.41×) and the 100–400 ms after it hold
 * ≥ 0.75× of the pre-dip level (here 0.81×). These are the gap tier's bloom
 * and hold measures. Across the corpus the three other unrecovered dips with
 * a tail to measure are decays: rise 0.92–1.12, hold 0.20–0.51.
 *
 * The final A is correctly MISSED: the A sustains to the downbeat kick at
 * 2.69 s and then decays to silence by 2.95 s. No fourth note sounds.
 */
describe('pitch replay regression: Four to Five — a tongued G pair whose repeat lands softer (concert D, 2026-10-03)', () => {
	const TRANSPORT_SECONDS = 225.38639455782314;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-03-four-to-five.wav';

	const expectedPhrase: Phrase = {
		id: 'bbn-004_D',
		name: 'Four to Five',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 55, duration: [1, 4], offset: [0, 1] }, // G3
			{ pitch: 55, duration: [1, 4], offset: [1, 4] }, // G3
			{ pitch: 57, duration: [1, 2], offset: [1, 2] }, // A3
			{ pitch: 57, duration: [1, 4], offset: [1, 1] }  // A3
		],
		harmony: [],
		difficulty: { level: 5, pitchComplexity: 9, rhythmComplexity: 1, lengthBars: 2 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = () => replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO);

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.833, 2);
	});

	it('the repeat lands softer: the dip recovers to under 0.9 of the first G, but re-blooms 1.4× from its trough and holds', async () => {
		// Documents the evidence, on the G run's window RMS around the stop
		// (dip frames 0.883–1.000 s after the trim).
		const { trimmed } = await replayPipeline();
		const run = trimmed.readings.filter((r) => r.midi === 55);
		const median = (xs: number[]) => {
			const sorted = [...xs].sort((a, b) => a - b);
			const m = sorted.length >> 1;
			return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
		};
		const first = run.findIndex((r) => r.time > 0.88);
		const level = median(run.slice(first - 8, first).map((r) => r.rms));
		const dip = run.filter((r) => r.time > 0.88 && r.time < 1.005);
		const lastDip = dip[dip.length - 1].time;
		const trough = Math.min(...dip.map((r) => r.rms));
		const best = Math.max(...run.filter((r) => r.time > lastDip && r.time - lastDip <= 0.2).map((r) => r.rms));
		const held = run.filter((r) => r.time - lastDip > 0.1 && r.time - lastDip <= 0.4).map((r) => r.rms);
		const hold = held.reduce((a, b) => a + b, 0) / held.length;

		expect(Math.min(...dip.map((r) => r.bandRmsMin ?? Infinity)) / level).toBeLessThan(0.3);
		expect(best / level).toBeGreaterThan(0.88);
		expect(best / level).toBeLessThan(0.9);
		expect(best / trough).toBeGreaterThan(1.35);
		expect(hold / level).toBeGreaterThan(0.78);
	});

	it('splits the tongued G pair (saved: one 1.24 s G)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([55, 55, 57]);
		expect(detected[1].onsetTime).toBeGreaterThan(0.93);
		expect(detected[1].onsetTime).toBeLessThan(1.06);
	});

	it('scores three of four: the final A was never sounded (saved: 2 of 4, 0.494)', async () => {
		const { trimmed, detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(trimmed.readings[trimmed.readings.length - 1].time).toBeLessThan(3);
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.noteResults.map((nr) => nr.missed)).toEqual([false, false, false, true]);
	});

	it('splits the pair the same way in the live detector time base', async () => {
		const { detected } = await replayEarTrainingTake(FIXTURE, TRANSPORT_SECONDS, TEMPO, { live: true });
		expect(detected.map((n) => n.midi)).toEqual([55, 55, 57]);
	});
});

/**
 * Where the metronome clicks really sit against the grid the segmenter is
 * handed. Every diagnostic export stamps `context.transportSeconds` in the
 * frame its readings are in (the capture trim already added), and
 * `getMetronomeBleedOnsets(thatStamp, tempo, …)` is the grid the app scored
 * with.
 *
 * For a month the notes recorded a "0.25–0.40 s grid drift" on every
 * pre-armed ear-training take. It was a measurement error: the survey, and
 * these tests' own replay helper, added the trim to the exported stamp a
 * second time, which shifts the grid by (trim mod beat) and reproduces those
 * figures exactly. Measured against the stamp as exported, the click onsets
 * in every fixture land 0.077–0.101 s after the grid (the burst's energy
 * peak, which this test finds, ~10 ms later). That is Tone's 0.1 s lookahead (`Transport.seconds` reads the
 * position at `currentTime + lookAhead`) less the recorder's start delay,
 * and it is inside the 50–200 ms window the bleed rules were built around.
 * The capture-timing block saved with takes since 2026-09-17 measures the
 * same figure from the live readings (see capture-timing.test.ts).
 *
 * The click phase is found by a comb: the phase, in 1 ms steps across one
 * beat, whose beat-spaced frames carry the most high-frequency energy.
 */
describe('metronome fixtures: the clicks sit one lookahead after the exported grid', () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const recordings = resolve(here, '../fixtures/recordings');
	interface Diagnostic {
		context?: { metronomeEnabled?: boolean; transportSeconds?: number | null; tempo?: number; scoringAudio?: string };
		audio?: { captureTrimSeconds?: number };
	}
	const takes = readdirSync(recordings)
		.filter((f) => f.endsWith('.json') && existsSync(resolve(recordings, f.replace('.json', '.wav'))))
		.map((f) => ({ file: f, diag: JSON.parse(readFileSync(resolve(recordings, f), 'utf8')) as Diagnostic }))
		// This comb measures digitally mixed clicks. Microphone-only scoring
		// WAVs intentionally omit that bus: metronomeEnabled describes playback,
		// not the presence of a click train in the exported PCM.
		.filter((t) => t.diag.context?.metronomeEnabled && t.diag.context.transportSeconds != null &&
			t.diag.context.scoringAudio !== 'microphone');

	/** Seconds from each grid beat to the click nearest after it, folded into one beat. */
	function clickLag(channel: Float32Array, sampleRate: number, diag: Diagnostic): number {
		const beat = 60 / diag.context!.tempo!;
		const trim = diag.audio?.captureTrimSeconds ?? 0;
		// High-frequency energy per 1 ms frame: a fourth difference is a steep
		// high-pass, and the ride and hi-hat clicks live above 6 kHz.
		const hop = Math.round(sampleRate / 1000);
		const frames = Math.floor((channel.length - 4) / hop);
		const hf = new Float64Array(frames);
		for (let f = 0; f < frames; f++) {
			let e = 0;
			for (let i = f * hop + 4; i < (f + 1) * hop + 4; i++) {
				const d = channel[i] - 4 * channel[i - 1] + 6 * channel[i - 2] - 4 * channel[i - 3] + channel[i - 4];
				e += d * d;
			}
			hf[f] = e;
		}
		let best = 0;
		let bestEnergy = -1;
		const steps = Math.round(beat * 1000);
		for (let p = 0; p < steps; p++) {
			let e = 0;
			for (let t = p / 1000; t * 1000 < frames; t += beat) e += hf[Math.round(t * 1000)] ?? 0;
			if (e > bestEnergy) {
				bestEnergy = e;
				best = p / 1000;
			}
		}
		// `best` is a click time in the untrimmed recording; the stamp is in the
		// trimmed frame.
		const lag = (best - trim + diag.context!.transportSeconds!) % beat;
		return ((lag % beat) + beat) % beat;
	}

	it('covers the corpus', () => {
		expect(takes.length).toBeGreaterThanOrEqual(12);
	});

	/**
	 * Lick-practice takes whose stamp is off the click grid (OPEN, 2026-10-06).
	 * The window opens ON a bar line — a transport tick — but
	 * `getMetronomeBleedOnsets` counts beats in multiples of the beat length
	 * from transport zero, and `Transport.seconds` is elapsed time: once the
	 * tempo has changed on the running transport (Daily practice runs each
	 * lick at its own tempo) the tick grid and the seconds grid part company
	 * by (stamp mod beat). On these two takes that residue is 0.078 s and
	 * 0.063 s; add the lookahead and the clicks sit 0.174 s and 0.163 s after
	 * the grid handed to the segmenter — still inside its 50–200 ms bleed
	 * windows, which is why the click suppression kept working, but not the
	 * one-lookahead lag this test pins. The 2026-09-16 lick-practice fixture
	 * passes only because its residue happens to be ~0 (107.896 s at 129 BPM).
	 * The grid for lick practice should be anchored at the window's own bar
	 * line, not at transport zero; pinned until that lands.
	 */
	const OFF_GRID_LICK_PRACTICE = new Set(['2026-10-03-honeysuckle-rose.json', '2026-10-03-honeysuckle-rose-b.json']);

	/** Seconds from the grid to the clicks in this fixture's recording. */
	const lagOf = (take: (typeof takes)[number]) => {
		const wav = loadWavFixture(`recordings/${take.file.replace('.json', '.wav')}`);
		return clickLag(wav.channel, wav.sampleRate, take.diag);
	};

	it.each(takes.filter((t) => !OFF_GRID_LICK_PRACTICE.has(t.file)).map((t) => [t.file, t] as const))('%s', (_file, take) => {
		const lag = lagOf(take);
		expect(lag).toBeGreaterThan(0.06);
		expect(lag).toBeLessThan(0.13);
	});

	for (const take of takes.filter((t) => OFF_GRID_LICK_PRACTICE.has(t.file))) {
		it.fails(`${take.file} (lick practice after a tempo change: the stamp is off the tick grid by stamp mod beat)`, () => {
			const beat = 60 / take.diag.context!.tempo!;
			const residue = take.diag.context!.transportSeconds! % beat;
			const lag = lagOf(take);
			// The excess over one lookahead is the stamp's residue on the beat grid.
			expect(lag - 0.1).toBeCloseTo(residue, 1);
			expect(lag).toBeLessThan(0.13);
		});
	}
});

/**
 * The ghost-note pass must not find notes nobody played. Across the fixture
 * corpus (2026-09-16) the only plateaus clear of both neighbours are the three
 * ghosted Cs; every other hole's frames are a neighbour's decay or attack.
 */
describe('pitch replay regression: ghost notes appear only where they were played', () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const recordings = resolve(here, '../fixtures/recordings');
	const wavs = readdirSync(recordings).filter((f) => f.endsWith('.wav'));
	const EXPECTED_GHOSTS: Record<string, number> = {
		'2026-09-16-sharp-9-flat-9-dom.wav': 3,
		'2026-10-30-pent-turn-syncopated.wav': 1,
		// The two Cs that dip from a D and return to it; the third is a note.
		'2026-12-19-sharp-9-flat-9-dom.wav': 2,
		// The soft D3 behind the dying Bb, at this frame phase two confident frames.
		'2026-12-18-honeysuckle-rose.wav': 1
	};

	it.each(wavs)('%s', async (file) => {
		const wav = loadWavFixture(`recordings/${file}`);
		const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate));
		expect(findGhostNotes(raw.readings, raw.weakReadings)).toHaveLength(EXPECTED_GHOSTS[file] ?? 0);
		// The ear-training frame shifts both streams together; nothing moves.
		const trimmed = trimToPerformance(raw.readings, raw.onsets, raw.duration, undefined, raw.weakReadings);
		expect(findGhostNotes(trimmed.readings, trimmed.weakReadings)).toHaveLength(EXPECTED_GHOSTS[file] ?? 0);
	});
});

/**
 * Honeysuckle Rose — two Daily-practice takes, concert C and G, 162 BPM
 * (2026-10-03). Both saved 2 of 5. On the audio the concert-C take plays G4
 * (its attack cracking an octave low for ~100 ms), F4, A3 and E4, with the C4
 * a ~60 ms smear scooping into the E; the concert-G take plays D4 (cracked
 * the same way), E3 (its attack overblowing an octave for ~110 ms) and B3,
 * with the C4 a 70 ms note 30–40 cents sharp and the G3 ghosted at −27 dB.
 *
 * The live path saved each crack as its own note: it recorded NO onsets
 * (`captureTiming.liveOnsets` is empty — the worklet never attaches to the
 * mic), so the stabilizer never reset and the 2026-09-16 crack fold had no
 * warmup frames to count. With a stray at the front and a swallowed note
 * behind it, the aligner paired every detected note with the PREVIOUS
 * written one, and F and A (C take) and B (G take, whose slot a −38 dB stray
 * tone 0.6 s after the line took) were marked wrong although played. Two
 * things made the shifted pairing cheaper: timing read off the raw clock,
 * which runs ~0.2 s behind the written line in lick practice — an eighth at
 * 162 BPM — and a stray plus a miss costing two skips of 2.0 against three
 * wrong pitches at 1.0. Fixed 2026-10-06 in the aligner: the constant delay
 * is removed before pairing and a skip costs 1.5.
 */
describe('pitch replay regression: Honeysuckle Rose — a cracked attack shifted the pairing (2026-10-03)', () => {
	const TEMPO = 162;
	const SWING = 0.6;
	/** Seconds from a replay reading's window start to its end. */
	const ANALYSER_WINDOW = 4096 / 44100;
	const FIXTURE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'recordings');

	interface Take {
		file: string;
		key: PitchClass;
		/** The lick in this key: four eighths from beat 1, a half note on beat 3. */
		pitches: number[];
		transportSeconds: number;
	}
	const TAKES: Record<'C' | 'G', Take> = {
		C: { file: '2026-10-03-honeysuckle-rose', key: 'C', pitches: [67, 65, 57, 60, 64], transportSeconds: 832.300544217687 },
		G: { file: '2026-10-03-honeysuckle-rose-b', key: 'G', pitches: [62, 60, 52, 55, 59], transportSeconds: 841.1937868480725 }
	};

	function phraseFor(take: Take): Phrase {
		return {
			id: `user-1775696356551-tiq6_${take.key}`,
			name: 'Honeysuckle Rose',
			timeSignature: [4, 4],
			key: take.key,
			notes: take.pitches.map((pitch, i) =>
				i < 4
					? { pitch, duration: [1, 8] as [number, number], offset: [i, 8] as [number, number] }
					: { pitch, duration: [1, 2] as [number, number], offset: [1, 2] as [number, number] }
			),
			harmony: [],
			difficulty: { level: 30, pitchComplexity: 30, rhythmComplexity: 20, lengthBars: 1 },
			category: 'ii-V-I-major',
			tags: [],
			source: 'user'
		};
	}

	/** The diagnostics export saved with the take. */
	function savedTake(take: Take) {
		return JSON.parse(readFileSync(resolve(FIXTURE_DIR, `${take.file}.json`), 'utf8'));
	}

	type Scored = ReturnType<typeof runScorePipeline>['chosen'];

	/** The notes the live path saved, through the scorer as the session scored them. */
	function scoreSaved(take: Take): Scored {
		return runScorePipeline({
			detected: savedTake(take).scoring.savedDetectedNotes,
			phrase: phraseFor(take),
			tempo: TEMPO,
			transportSeconds: take.transportSeconds,
			swing: SWING,
			bleedFilterEnabled: false,
			octaveInsensitive: true
		}).chosen;
	}

	/**
	 * The lick-practice close path over the recording: no trim, the metronome
	 * grid as bleed evidence, every frame re-stamped at its window END as the
	 * live detector stamps it.
	 */
	async function replayTake(take: Take) {
		const wav = loadWavFixture(`recordings/${take.file}.wav`);
		const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate));
		const restamp = (r: PitchReading): PitchReading => ({
			...r,
			time: r.time + ANALYSER_WINDOW,
			...(r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
			...(r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
		});
		const readings = raw.readings.map(restamp);
		const weakReadings = raw.weakReadings.map(restamp);
		const bleedOnsets = getMetronomeBleedOnsets(take.transportSeconds, TEMPO, raw.duration);
		const { detected } = segmentPerformance({
			readings, duration: raw.duration, workletOnsets: raw.onsets, bleedOnsets, weakReadings
		});
		const score = runScorePipeline({
			detected,
			phrase: phraseFor(take),
			tempo: TEMPO,
			transportSeconds: take.transportSeconds,
			swing: SWING,
			bleedFilterEnabled: false,
			octaveInsensitive: true
		}).chosen;
		return { detected, score };
	}

	/** The result row for the written note `pitch` (each pitch occurs once in these licks). */
	const rowFor = (score: Scored, pitch: number) =>
		score.noteResults.find((r) => !r.extra && r.expected.pitch === pitch)!;

	it('the live path recorded no onsets and saved each cracked attack as a note of its own', () => {
		// Documents the evidence: the worklet never attaches, so no warmup frames
		// reach the segmenter and the crack fold cannot fire live.
		for (const take of [TAKES.C, TAKES.G]) {
			const json = savedTake(take);
			expect(json.captureTiming.liveOnsets).toEqual([]);
			const [head, body] = json.scoring.savedDetectedNotes;
			expect(body.midi - head.midi).toBe(12);
			expect(body.onsetTime - head.onsetTime).toBeLessThan(0.16);
			expect(json.scoring.savedScore.notesHit).toBe(2);
		}
	});

	it('concert C, the saved notes: G, F, A and E are the notes played and the C is missed (saved: 2 of 5, F and A marked wrong)', () => {
		const score = scoreSaved(TAKES.C);
		expect(score.notesHit).toBe(4);
		expect(rowFor(score, 65).detected?.midi).toBe(65);
		expect(rowFor(score, 57).detected?.midi).toBe(57);
		expect(rowFor(score, 60).missed).toBe(true);
		expect(rowFor(score, 64).detected?.midi).toBe(64);
		// One of the two head notes is the G, the other the stray.
		expect(score.noteResults.filter((r) => r.extra)).toHaveLength(1);
		expect(score.overall).toBeGreaterThan(0.75);
	});

	it('concert G, the saved notes: D, E and B are the notes played; the −38 dB tone after the line is the stray, not the B (saved: 2 of 5)', () => {
		const score = scoreSaved(TAKES.G);
		expect(score.notesHit).toBe(3);
		expect(rowFor(score, 59).detected?.midi).toBe(59);
		expect(rowFor(score, 55).missed).toBe(true);
		const extra = score.noteResults.filter((r) => r.extra);
		expect(extra).toHaveLength(1);
		expect(extra[0].detected?.midi).toBe(57);
		expect(score.overall).toBeGreaterThan(0.6);
	});

	/**
	 * Until 2026-12-16 the recording's own segmentation added a stray the
	 * aligner did not see through: the G→F slur read as a 50 ms F# (66 @0.426)
	 * a semitone from the F, so pairing it into the F's slot cost 0.5, and
	 * with the F and A stamped 0.16 s and 0.14 s behind their slots the
	 * shifted pairing was the cheaper one. The take read 2 of 5 here where the
	 * saved live notes (no sliver) read 4, and this test was an `it.fails`
	 * for two months ("a segmentation question, the slur's glide frames").
	 *
	 * The F# is the slur crossing a semitone in three frames (66.30 · 65.97 ·
	 * 65.53), a pitch passing through. Three frames on one MIDI no longer
	 * establish a note unless they stay within `PITCH_HOLD_SPAN` of each
	 * other, and at every frame phase the take now reads the four notes
	 * played.
	 */
	it("concert C replayed: G, F, A and E, with the C missed (the F# the slur passes through is not a note)", async () => {
		const { detected, score } = await replayTake(TAKES.C);
		expect(detected.map((n) => n.midi)).toEqual([67, 65, 57, 64]);
		expect(score.notesHit).toBe(4);
		expect(rowFor(score, 60).missed).toBe(true);
	});

	// Until 2026-12-19 this read D, E and B, three of five. The C4 is 70 ms
	// long, shorter than the detector's window, and no frame read it; the fine
	// pitch track (fine-pitch.ts) holds it 30–40 cents over C for 46–55 ms at
	// 0.6–0.7 of the D's level, and it is scored as the C it rounds to.
	it('concert G replayed: D, the 70 ms C, E and B, with the ghosted G missed', async () => {
		const { score, detected } = await replayTake(TAKES.G);
		expect(score.notesHit).toBe(4);
		expect(rowFor(score, 55).missed).toBe(true);
		const c = detected.find((n) => n.midi === 60)!;
		expect(c.brief).toBe(true);
		expect(c.cents).toBeGreaterThanOrEqual(25);
		expect(c.cents).toBeLessThanOrEqual(40);
	});
});

/**
 * 2026-10-17 "Third Walks Back to Root" — pfl-035 in concert D on Bb tenor,
 * 100 BPM, swing 0.6, metronome on, no backing track: D3, F#3, E3, D3 as even
 * half notes. The player held the final D cleanly to the end of the capture;
 * the app saved it as THREE notes — a 67 ms D3, a 333 ms "A4" and a 2.17 s
 * D3 — charged the A4 and the second D3 as extras, and scored 0.657 "fair"
 * (pitch 4 of 6).
 *
 * The A4 is D3's third harmonic. As the D blooms (window RMS 0.06 → 0.15)
 * its 440 Hz partial carries ~10× the energy of the 147 Hz fundamental and
 * ~8× the 2nd harmonic, McLeod reports 440 for 19 frames at clarity 0.9, and
 * the octave stabilizer waves it through — a 19-semitone jump is not an
 * octave. The spectrum tells the lock from a real A4: the bins at thirds of
 * 440 (147, 293, 587, 733 — D3's 1st, 2nd, 4th and 5th harmonics) carry
 * 0.35–0.47 of the 440 + 880 energy, while the half-series bins between
 * them (220, 367, 513, 660) are empty, 11–37× down. On every other in-band
 * frame of the corpus that reaches the first ratio (attack transients, slur
 * glides) the half-series bins are lifted just as much — at most 3.2× apart.
 * `isTwelfthUpLock` flags such a frame; the segmenter folds a sub-segment
 * flagged on a strong majority of its frames a twelfth down, where the
 * same-pitch merge reunites it with the D on either side.
 */
describe('pitch replay regression: Third Walks Back to Root — the final D speaks on its third harmonic (concert D, 2026-10-17)', () => {
	const TRANSPORT_SECONDS = 398.21891156462584;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-17-third-walks-back-to-root';

	const expectedPhrase: Phrase = {
		id: 'pfl-035_D',
		name: 'Third Walks Back to Root',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 50, duration: [1, 2], offset: [0, 1] }, // D3
			{ pitch: 54, duration: [1, 2], offset: [1, 2] }, // F#3
			{ pitch: 52, duration: [1, 2], offset: [1, 1] }, // E3
			{ pitch: 50, duration: [1, 2], offset: [3, 2] }  // D3
		],
		harmony: [],
		difficulty: { level: 3, pitchComplexity: 6, rhythmComplexity: 1, lengthBars: 2 },
		category: 'pentatonic',
		tags: [],
		source: 'curated'
	};

/** Run the take through the full segmentation pipeline, trimmed or live-stamped. */
	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	it('the live path saved the held D as D, A4, D and charged both as extras', () => {
		// Documents the evidence from the diagnostic export saved with the take.
		const json = JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([50, 54, 52, 50, 69, 50]);
		expect(saved[4].duration).toBeCloseTo(0.333, 2);
		expect(saved[4].onsetTime - saved[3].onsetTime).toBeCloseTo(0.067, 2);
		expect(json.scoring.savedScore.extrasCharged).toBe(2);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.657, 2);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.467, 2);
	});

	it('flags every frame of the 440 Hz stretch as a twelfth-up lock and none of the D itself', async () => {
		const { trimmed } = await replayPipeline();
		const lock = trimmed.readings.filter((r) => r.time > 3.97 && r.time < 4.31 && r.midi === 69);
		expect(lock.length).toBeGreaterThanOrEqual(15);
		expect(lock.every((r) => r.twelfthUp)).toBe(true);
		const d = trimmed.readings.filter((r) => r.midi === 50);
		expect(d.length).toBeGreaterThan(100);
		expect(d.some((r) => r.twelfthUp)).toBe(false);
	});

	it('replayed: the held D is one note from its attack to the end of the capture (saved: D, A4, D)', async () => {
		const { trimmed, detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([50, 54, 52, 50]);
		expect(detected[3].onsetTime).toBeCloseTo(3.917, 2);
		expect(detected[3].onsetTime + detected[3].duration).toBeCloseTo(trimmed.duration, 1);
	});

	it('scores four of four with no extras (saved: 0.657 "fair", two charged)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('folds the lock the same way in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([50, 54, 52, 50]);
	});
});

/**
 * 2026-10-17 "Blue Note Step-Up" — bbn-009 in concert A on Bb tenor (the
 * blue note snapped to the scale: D3, D3, E3 as quarter, quarter, half),
 * 100 BPM, swing 0.6, metronome on. The player tongued the second D lightly
 * and the app saved ONE 1.2 s D3: the second D missed, 2 of 3, 0.667 "fair".
 *
 * The tongue sits at ~1.0 s on the trimmed clock, a beat after the first D,
 * and it leaves almost nothing the five tiers measure: no reading gap, no
 * tongue noise (hfRms flat), a 6-cent sag, and a 15% / 20 ms level notch
 * inside a swell, so window RMS never dips at all. The reed reset spreads
 * over three cycles, so cycle-to-cycle similarity stays at its 0.99 baseline.
 * What changes is the tone: across the notch the 5th–9th partials come back
 * 6–10 dB stronger and stay — brightness (the share of the harmonic energy
 * under 2 kHz carried from 600 Hz up) lifts 5.4 dB inside ~40 ms while the
 * level dips, the tone after it is 4.7 dB brighter than the tone before, and
 * it is no louder than a held note gets (×1.13). `measureTimbre` stamps each
 * reading with that brightness and lift; the timbre-switch tier in
 * `findReArticulations` splits on lift, persistence and held-not-swelling
 * energy together. Across the 43 fixture takes nothing else passes all three
 * (see the TIMBRE_* constants), and no other take segments differently.
 *
 * The export's readings predate the brightness fields, so the fix shows on
 * the WAV only.
 */
describe('pitch replay regression: Blue Note Step-Up — a tongue that only changes the tone (concert A, 2026-10-17)', () => {
	const TRANSPORT_SECONDS = 325.037052154195;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-17-blue-note-step-up';
	const WINDOW = 4096 / 44100;

	const expectedPhrase: Phrase = {
		id: 'bbn-009_A',
		name: 'Blue Note Step-Up',
		timeSignature: [4, 4],
		key: 'A',
		notes: [
			{ pitch: 50, duration: [1, 4], offset: [0, 1] }, // D3
			{ pitch: 50, duration: [1, 4], offset: [1, 4] }, // D3
			{ pitch: 52, duration: [1, 2], offset: [1, 2] } // E3
		],
		harmony: [],
		difficulty: { level: 3, pitchComplexity: 7, rhythmComplexity: 1, lengthBars: 1 },
		category: 'blues',
		tags: [],
		source: 'curated'
	};

	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

	it('the app saved one 1.2 s D3 and missed the second D (2 of 3, 0.667)', () => {
		// Documents the evidence from the diagnostic export saved with the take.
		const json = JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([50, 52]);
		expect(saved[0].duration).toBeCloseTo(1.2, 1);
		expect(json.scoring.savedScore.notesHit).toBe(2);
		expect(json.scoring.savedScore.noteResults[1].missed).toBe(true);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.667, 2);
		// Recorded before `measureTimbre`: no reading carries the timbre fields.
		const readings: PitchReading[] = json.detection.readings;
		expect(readings.some((r) => r.brightness !== undefined)).toBe(false);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.267, 2);
	});

	it('the tongue leaves the energy and shape signals where a held note has them', async () => {
		const { trimmed } = await replayPipeline();
		const d = trimmed.readings.filter((r) => r.midi === 50 && r.time > 0.5 && r.time < 1.4);
		// No reading gap anywhere in the D.
		for (let k = 1; k < d.length; k++) expect(d[k].time - d[k - 1].time).toBeLessThan(0.02);
		// Every window holding the tongue: no RMS dip (the note is swelling), no
		// tongue noise, cycle-to-cycle shape at its baseline.
		const across = d.filter((r) => r.time <= 1.0 && r.time + WINDOW >= 1.0);
		expect(across.length).toBeGreaterThan(4);
		for (const r of across) {
			expect(r.rms).toBeGreaterThan(0.18);
			expect(r.hfRms!).toBeLessThan(0.0155);
			expect(r.shapeBreak!).toBeGreaterThan(0.985);
		}
	});

	it('the tone switches brighter across the notch, stays brighter, and is no louder', async () => {
		const { trimmed } = await replayPipeline();
		const d = trimmed.readings.filter((r) => r.midi === 50 && !r.warmup);
		const lifted = d.reduce((a, b) => ((b.brightnessLift ?? -Infinity) > (a.brightnessLift ?? -Infinity) ? b : a));
		const t = lifted.time + lifted.brightnessLiftAt!;
		expect(lifted.brightnessLift!).toBeGreaterThan(5.2);
		expect(t).toBeGreaterThan(0.97);
		expect(t).toBeLessThan(1.01);
		const before = d.filter((r) => r.time + WINDOW <= t - 0.01).slice(-2);
		const after = d.filter((r) => r.time >= t + 0.01).slice(0, 2);
		const persist = mean(after.map((r) => r.brightness!)) - mean(before.map((r) => r.brightness!));
		expect(persist).toBeGreaterThan(4.5);
		expect(persist).toBeLessThan(5);
		const sustain = mean(after.map((r) => r.rms)) / mean(before.map((r) => r.rms));
		expect(sustain).toBeGreaterThan(1.05);
		expect(sustain).toBeLessThan(1.2);
	});

	it('replayed: D3, D3, E3, the second D at the switch (saved: D3, E3)', async () => {
		const { detected, articulationOnsets } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52]);
		expect(articulationOnsets).toHaveLength(1);
		expect(detected[1].onsetTime).toBeGreaterThan(0.97);
		expect(detected[1].onsetTime).toBeLessThan(1.01);
	});

	it('scores three of three with no extras (saved: 2 of 3, 0.667)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('splits the pair the same way in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52]);
	});
});

describe('pitch replay regression: Up to the Seventh — a tongued D3 pair under a third-harmonic lock (concert A, 2026-10-24)', () => {
	// Flagged from /progress ("Missed articulation between first two notes").
	// Ear training, tenor, 100 BPM, metronome only. The line is D3 · D3 · E3 ·
	// G3, a quarter each; the player tongued the second D on beat 2 and the
	// app saved ONE 1.22 s D3 — 3 of 4, 0.747 "good".
	//
	// Two things met. The D3's third harmonic (A4, 440 Hz) took the pick for
	// most of both notes — 46 of the 63 confident frames inside the saved D
	// read MIDI 69, every one flagged `twelfthUp` — and the tongue at 0.92 s
	// left ordinary evidence: the envelope floor falls 0.195 → 0.113 and the
	// instrument-band floor 0.175 → 0.101 across it, tongue noise doubles
	// (hfRms 0.015 → 0.032), the four frames at the trough read D3 at 0.98
	// shape and the lock resumes once the note re-blooms. But the tiers scan
	// contiguous same-MIDI runs, and the lock chopped the D into runs of 6,
	// 18, 4 and 16 frames with the dip's edges in different runs. The
	// segmenter folds the lock later (`foldTwelfthUpLocks`, on the
	// sub-segment), which is why the saved note is a single D3 and not
	// D3 · A4 · D3 — the fold reunited the note AFTER the tiers had already
	// run on the fragments. `findReArticulations` now folds lock RUNS on its
	// stream first (`foldTwelfthUpLockRuns`, the live onset extractor's
	// fold), so the tiers see one D3 run and the envelope tier takes the dip.
	const TRANSPORT_SECONDS = 448.58598639455784;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-24-up-to-the-seventh';
	const WINDOW = 4096 / 44100;

	const expectedPhrase: Phrase = {
		id: 'bbn-006_A',
		name: 'Up to the Seventh',
		timeSignature: [4, 4],
		key: 'A',
		notes: [
			{ pitch: 50, duration: [1, 4], offset: [0, 1] }, // D3
			{ pitch: 50, duration: [1, 4], offset: [1, 4] }, // D3
			{ pitch: 52, duration: [1, 4], offset: [1, 2] }, // E3
			{ pitch: 55, duration: [1, 4], offset: [3, 4] } // G3
		],
		harmony: [
			{ chord: { root: 'A', quality: '7' }, scaleId: 'blues.minor', startOffset: [0, 1], duration: [1, 1] }
		],
		difficulty: { level: 2, pitchComplexity: 6, rhythmComplexity: 1, lengthBars: 1 },
		category: 'blues',
		tags: ['blue-note', 'ascending', 'passing-up', 'reach-b7'],
		source: 'curated'
	};

	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	const readJson = () =>
		JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);

	it('the app saved one 1.22 s D3 and missed the second D (3 of 4, 0.747)', () => {
		const json = readJson();
		expect(json.flag.note).toMatch(/articulation/i);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([50, 52, 55]);
		expect(saved[0].duration).toBeCloseTo(1.22, 2);
		expect(json.scoring.savedScore.notesHit).toBe(3);
		expect(json.scoring.savedScore.noteResults[1].missed).toBe(true);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.747, 3);
	});

	it('the saved readings reproduce the saved score through the pipeline as it was', () => {
		// The export carries every per-frame flag the detector has, so the
		// saved-readings path shows the fix as well as the WAV does.
		const json = readJson();
		const readings: PitchReading[] = json.detection.readings;
		const duration: number = json.audio.duration;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, duration);
		const base = resolveOnsets(json.detection.rawWorkletOnsets, readings);
		expect(base).toEqual([json.detection.rawWorkletOnsets[0]]);
		const { detected, articulationOnsets: articulation } = segmentPerformance({
			readings,
			duration,
			workletOnsets: json.detection.rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings: json.detection.weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55]);
		expect(articulation).toHaveLength(1);
		expect(articulation[0]).toBeGreaterThan(0.88);
		expect(articulation[0]).toBeLessThan(1.0);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.4, 2);
	});

	it('the third harmonic carries most of the D, flagged, and the tongue dips the floors between the locked runs', async () => {
		const { trimmed } = await replayPipeline();
		const inD = trimmed.readings.filter((r) => !r.warmup && r.time >= 0.295 && r.time < 1.45);
		const locked = inD.filter((r) => r.midi === 69);
		expect(locked.length).toBeGreaterThan(inD.length * 0.6);
		expect(locked.every((r) => r.twelfthUp)).toBe(true);
		expect(inD.filter((r) => r.midi === 50).every((r) => !r.twelfthUp)).toBe(true);
		// The dip: floors before (0.80–0.87, locked) against the trough
		// (0.93–0.99, read as D3), tongue noise doubled on the way down.
		const before = inD.filter((r) => r.time >= 0.8 && r.time < 0.875);
		const trough = inD.filter((r) => r.time >= 0.93 && r.time < 0.99);
		expect(before.every((r) => r.midi === 69)).toBe(true);
		expect(trough.every((r) => r.midi === 50)).toBe(true);
		const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
		expect(med(trough.map((r) => r.rmsMin!)) / med(before.map((r) => r.rmsMin!))).toBeLessThan(0.65);
		expect(med(trough.map((r) => r.bandRmsMin!)) / med(before.map((r) => r.bandRmsMin!))).toBeLessThan(0.65);
		const noise = inD.filter((r) => r.time >= 0.84 && r.time < 0.93).map((r) => r.hfRms!);
		expect(Math.min(...noise)).toBeGreaterThan(0.028);
		expect(med(before.slice(0, 2).map((r) => r.hfRms!))).toBeLessThan(0.016);
		// Bleed grid: the beat-2 click (0.814) sits a lookahead before its sound
		// and well clear of the tongue.
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, trimmed.duration);
		expect(bleed[1]).toBeCloseTo(0.814, 2);
		expect(trimmed.readings.some((r) => r.time > bleed[1] && r.time < bleed[1] + WINDOW)).toBe(true);
	});

	it('replayed: D3, D3, E3, G3 with the second D at the tongue (saved: D3, E3, G3)', async () => {
		const { detected, articulationOnsets } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55]);
		expect(articulationOnsets).toHaveLength(1);
		expect(detected[1].onsetTime).toBeGreaterThan(0.88);
		expect(detected[1].onsetTime).toBeLessThan(1.0);
	});

	it('scores four of four with no extras (saved: 3 of 4, 0.747)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.notesHit).toBe(4);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('splits the pair the same way in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55]);
	});
});

describe('pitch replay regression: Slow Climb to the Third — an E3 locked on its 2nd harmonic with weak odd partials (concert D, 2026-10-24)', () => {
	// Ear training, tenor, 100 BPM, metronome only. The line is D3 · E3 · F#3,
	// a half note each; Andy flagged "Second note was scored in octave above".
	// The app saved D3 · E4 · F#3 — 2 of 3, 0.775 "good".
	//
	// The E3's 2nd harmonic (330 Hz) carries ~20× its 165 Hz fundamental, and
	// McLeod reported E4 on 52 of the note's 63 confident frames. That is the
	// 2026-07-29 Sixth–Octave Lift lock, which `mergeWholeNoteOctaveUpLocks`
	// drops an octave once ≥ 60% of a note's frames carry `octaveUp`. But the
	// flag's test reads the ODD partials (3rd and 5th: the bins at 1.5f and
	// 2.5f), and on this E3 they come and go — strong for a stretch mid-note,
	// nearly absent for most of it — so only 10 of the 63 frames were flagged.
	// The fundamental itself never left: it reads 0.034–0.088 of the reported
	// partial on every lock frame, and on the frames where the 3rd and 5th
	// surge McLeod picks the 164.5 Hz period outright at clarity 0.99.
	// `isOctaveUpLock` now also accepts the lower note's own odd series
	// (fundamental, 3rd, 5th) when it carries ≥ 0.05 of the reported partials
	// and stands ≥ 4× above the bins between its partials — the twelfth-up
	// lock's two-ratio form. 51 of the 52 lock frames pass it. Twelve of them
	// are frames where McLeod picked the E3 and `correctSubharmonic` doubled
	// it (weak 3rd and 5th again); the flag used to skip every doubled frame,
	// which held the vote at 40 of 63 even with the series test.
	const TRANSPORT_SECONDS = 338.25351473922905;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-24-slow-climb-to-the-third';

	const expectedPhrase: Phrase = {
		id: 'pfl-012_D',
		name: 'Slow Climb to the Third',
		timeSignature: [4, 4],
		key: 'D',
		notes: [
			{ pitch: 50, duration: [1, 2], offset: [0, 1] }, // D3
			{ pitch: 52, duration: [1, 2], offset: [1, 2] }, // E3
			{ pitch: 54, duration: [1, 2], offset: [1, 1] } // F#3
		],
		harmony: [
			{ chord: { root: 'D', quality: 'maj7' }, scaleId: 'pentatonic.major', startOffset: [0, 1], duration: [2, 1] }
		],
		difficulty: { level: 2, pitchComplexity: 3, rhythmComplexity: 1, lengthBars: 2 },
		category: 'pentatonic',
		tags: ['major-pentatonic', 'beginner', 'stepwise', 'ascending'],
		source: 'curated'
	};

	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	const readJson = () =>
		JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);

	/** Confident frames inside the second note (E3, 1.517–2.667 s on the trimmed clock). */
	const inE = (readings: PitchReading[]) => readings.filter((r) => !r.warmup && r.time >= 1.5 && r.time < 2.65);

	it('the app saved the E3 as E4 (2 of 3, 0.775)', () => {
		const json = readJson();
		expect(json.flag.note).toMatch(/octave above/i);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([50, 64, 54]);
		expect(json.scoring.savedScore.notesHit).toBe(2);
		expect(json.scoring.savedScore.noteResults[1].pitchScore).toBe(0);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.775, 3);
	});

	it('the saved readings reproduce the saved detection: their flags predate the series test', () => {
		// The export's `octaveUp` flags were computed by the odd-partial test
		// alone, so this path can only show the miss.
		const json = readJson();
		const readings: PitchReading[] = json.detection.readings;
		const duration: number = json.audio.duration;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, duration);
		const { detected } = segmentPerformance({
			readings,
			duration,
			workletOnsets: json.detection.rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings: json.detection.weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([50, 64, 54]);
		const e = inE(readings);
		expect(e.filter((r) => r.octaveUp).length / e.length).toBeLessThan(0.2);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(0.3, 2);
	});

	it('the E3 surfaces under the lock and most of the note is flagged', async () => {
		const { trimmed } = await replayPipeline();
		const e = inE(trimmed.readings);
		expect(e.length).toBeGreaterThan(55);
		const lock = e.filter((r) => r.midi === 64);
		expect(lock.length).toBeGreaterThan(e.length * 0.75);
		// Where the odd partials surge, McLeod picks the E3 period itself.
		const fundamental = e.filter((r) => Math.abs(r.frequency - 164.6) < 1 && r.clarity > 0.99);
		expect(fundamental.length).toBeGreaterThanOrEqual(3);
		// The vote needs 60% of the note's confident frames.
		expect(e.filter((r) => r.octaveUp && r.midi === 64).length / e.length).toBeGreaterThan(0.75);
	});

	it('replayed: D3, E3, F#3 (saved: D3, E4, F#3)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([50, 52, 54]);
	});

	it('scores three of three (saved: 2 of 3, 0.775)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.notesHit).toBe(3);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('drops the lock the same way in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([50, 52, 54]);
	});
});

describe('pitch replay regression: Little Cry — a breathy F whose warmup window a clarity dip split (concert Bb, 2026-10-28)', () => {
	// Ear training, tenor, 100 BPM, metronome only. The line is F3 · Eb3 · F3 ·
	// Eb3 · Bb2; Andy flagged "Some breathy notes were missed". The app saved
	// F3 · Eb3 (1.2 s) · Bb2 — 3 of 5, 0.590.
	//
	// The second F (1.418 s on the trimmed clock) is breathy: it carries a
	// worklet onset, which resets the octave stabilizer, and then only five
	// confident frames, all F, before it slurs into the Eb — the 100 ms
	// between its 4th and 5th frame read under the 0.80 clarity threshold
	// (weak readings at 0.65–0.80). The stabilizer counts only confident
	// frames, so those five are its completed warmup vote, on F, and every one
	// is flagged warmup. But `splitByPitchChange` cuts a same-pitch run at a
	// reading gap, which left a 4-frame and a 1-frame piece, and `emitNote`
	// judged each piece alone: neither held the five frames a completed
	// warmup needs, so both were dropped as a partial warmup burst, the Eb
	// after the F took the segment, and the same-pitch merge joined it to the
	// Eb before. Completion is now judged across the whole segment's run of
	// warmup frames. Only this take changes across the corpus (46 takes ×
	// saved / trimmed / untrimmed × both time bases); judging it across an
	// onset instead grew a phantom repeat in two others (see the unit tests).
	const TRANSPORT_SECONDS = 266.24249433106576;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-10-28-little-cry';

	const expectedPhrase: Phrase = {
		id: 'bbn-033_Bb',
		name: 'Little Cry',
		timeSignature: [4, 4],
		key: 'Bb',
		notes: [
			{ pitch: 53, duration: [1, 4], offset: [0, 1] }, // F3
			{ pitch: 51, duration: [1, 8], offset: [1, 4] }, // Eb3
			{ pitch: 53, duration: [1, 8], offset: [3, 8] }, // F3
			{ pitch: 51, duration: [1, 4], offset: [1, 2] }, // Eb3
			{ pitch: 46, duration: [1, 4], offset: [3, 4] } // Bb2
		],
		harmony: [{ chord: { root: 'Bb', quality: '7' }, scaleId: 'blues.minor', startOffset: [0, 1], duration: [1, 1] }],
		difficulty: { level: 11, pitchComplexity: 15, rhythmComplexity: 7, lengthBars: 1 },
		category: 'blues',
		tags: ['blue-note', 'neighbor', 'cry'],
		source: 'curated'
	};

	/** Replays this take's WAV through the real detector and segmenter. */
	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	/** Reads this take's saved diagnostic export. */
	const readJson = () =>
		JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);

	/** Scores detected notes against this take's phrase, bleed filter off, as the take was saved. */
	const score = (detected: DetectedNote[]) =>
		runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		}).chosen;

	it('the app saved F3 · Eb3 · Bb2 (3 of 5, 0.590)', () => {
		const json = readJson();
		expect(json.flag.note).toMatch(/breathy/i);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([53, 51, 46]);
		expect(json.scoring.savedScore.notesHit).toBe(3);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.59, 3);
	});

	it('the second F is five warmup frames on F with a reading gap between the 4th and 5th', () => {
		const json = readJson();
		const readings: PitchReading[] = json.detection.readings;
		const f = readings.filter((r) => r.time > 1.418 && r.time < 1.6);
		expect(f.map((r) => r.midi)).toEqual([53, 53, 53, 53, 53]);
		expect(f.every((r) => r.warmup)).toBe(true);
		expect(f[4].time - f[3].time).toBeGreaterThan(0.09);
		const weak: PitchReading[] = json.detection.weakReadings;
		expect(weak.filter((r) => r.time > f[3].time && r.time < f[4].time).length).toBeGreaterThanOrEqual(3);
	});

	it('the saved readings now segment all five notes', () => {
		const json = readJson();
		const readings: PitchReading[] = json.detection.readings;
		const duration: number = json.audio.duration;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, duration);
		const { detected } = segmentPerformance({
			readings,
			duration,
			workletOnsets: json.detection.rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings: json.detection.weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([53, 51, 53, 51, 46]);
		expect(score(detected).notesHit).toBe(5);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.467, 2);
	});

	it('replayed: F3, Eb3, F3, Eb3, Bb2 (saved: F3, Eb3, Bb2)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([53, 51, 53, 51, 46]);
		expect(detected[2].onsetTime).toBeCloseTo(1.418, 2);
	});

	it('scores five of five (saved: 3 of 5, 0.590)', async () => {
		const { detected } = await replayPipeline();
		const result = score(detected);
		expect(result.notesHit).toBe(5);
		expect(result.extrasCharged).toBe(0);
		expect(result.pitchAccuracy).toBe(1);
		expect(result.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.overall).toBeGreaterThan(0.9);
	});

	it('keeps all five in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([53, 51, 53, 51, 46]);
	});
});

// The opening C has four warmup-only frames (three an octave low), preceded
// by a stable weak C plateau. The incomplete warmup was discarded, and the
// interior-only ghost pass had no left neighbour from which to recover it.
describe('pitch replay regression: Pent Turn / Syncopated missed opening C (2026-10-30)', () => {
	const FIXTURE = 'recordings/2026-10-30-pent-turn-syncopated';
	const TRANSPORT_SECONDS = 417.20009070294793;
	const expectedPhrase: Phrase = {
		id: 'cmb-sp-pent-turn_rp-4-synco_Bb',
		name: 'Pent Turn / Syncopated',
		timeSignature: [4, 4],
		key: 'Bb',
		notes: [
			{ pitch: 60, duration: [1, 8], offset: [1, 8] },
			{ pitch: 58, duration: [1, 4], offset: [1, 4] },
			{ pitch: 55, duration: [1, 8], offset: [5, 8] },
			{ pitch: 58, duration: [1, 4], offset: [3, 4] }
		],
		harmony: [
			{
				chord: { root: 'Bb', quality: 'maj7' },
				scaleId: 'pentatonic.major',
				startOffset: [0, 1],
				duration: [1, 1]
			}
		],
		difficulty: { level: 25, pitchComplexity: 6, rhythmComplexity: 49, lengthBars: 1 },
		category: 'pentatonic',
		tags: ['turn', 'ornament', 'syncopated', 'off-beat', 'combined'],
		source: 'combined'
	};
	/** Reads this take's saved diagnostic export. */
	const readJson = () =>
		JSON.parse(
			readFileSync(
				resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures', `${FIXTURE}.json`),
				'utf8'
			)
		);
	/** Scores detected notes against this take's phrase, bleed filter off, as the take was saved. */
	const score = (detected: DetectedNote[]) =>
		runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: 100,
			transportSeconds: TRANSPORT_SECONDS,
			swing: 0.6,
			bleedFilterEnabled: false
		}).chosen;
	it('pins the saved miss and reproduces the original score from its saved notes', () => {
		const json = readJson();
		expect(json.flag.note).toBe('First note was missed');
		expect(json.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual([
			58, 55, 55, 58
		]);
		const { audioCheck: _audioCheck, ...savedScore } = json.scoring.savedScore;
		expect(score(json.scoring.savedDetectedNotes)).toEqual(savedScore);
	});
	it('recovers the opening C from the saved reading evidence', () => {
		const json = readJson();
		const readings = json.detection.readings;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, 100, json.audio.duration);
		const { detected } = segmentPerformance({
			readings,
			duration: json.audio.duration,
			workletOnsets: json.detection.rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings: json.detection.weakReadings
		});
		expect(detected[0].midi).toBe(60);
		expect(score(detected).notesHit).toBe(4);
	});
	it.each([false, true])(
		'recovers and scores all four notes (live time base: %s)',
		async (live) => {
			const { trimmed, detected } = await replayEarTrainingTake(
				`${FIXTURE}.wav`,
				TRANSPORT_SECONDS,
				100,
				{ live }
			);
			expect(trimmed.offset).toBeCloseTo(1.2333333333333334 + (live ? 4096 / 44100 : 0), 6);
			// The four notes played, on both clocks. Until 2026-12-17 the replay
			// clock read the G twice: 61 ms of it from frames whose windows already
			// held its attack, then the attack onset.
			expect(detected.map((n) => n.midi)).toEqual([60, 58, 55, 58]);
			expect(detected[0].ghost).toBe(true);
			const result = score(detected);
			expect(result.notesHit).toBe(4);
			expect(result.extrasCharged).toBe(0);
			expect(result.pitchAccuracy).toBe(1);
			expect(result.overall).toBeGreaterThan(0.9);
		}
	);
});

describe('pitch replay regression: Root–Flat Third — an Ab3 whose attack and decay speak on the 2nd harmonic (concert F, 2026-11-02)', () => {
	// Ear training, tenor, 100 BPM, metronome only. The line is F3 · Ab3, a
	// half note each; Andy flagged "Second note was scored in octave above".
	// The app saved F3 · Ab4 — 1 of 2, 0.675 "fair".
	//
	// The Ab3 (207.6 Hz) reads as its 416 Hz 2nd harmonic for the first
	// 0.2 s and the whole decay — 36 of the note's 72 confident frames — and
	// as its own fundamental, at clarity 1.00, for the sustain between. The
	// 2nd-harmonic lock rule (`isOctaveUpLock`) stopped at 370 Hz on the
	// belief that notes from G3 up never mislock, so no frame was flagged;
	// `splitByPitchChange` then cut the note into Ab4 · Ab3 · Ab4, and the
	// sandwich rule, which takes the two matching outer notes as the real
	// pitch, swallowed the fundamental into the lock. The odd-partial test
	// now runs up to 500 Hz (the 2nd harmonic of the tenor's lower-register
	// top): it flags 85% of the attack stretch and 74% of the decay, and the
	// segmenter folds a flagged sub-segment an octave down before the subs
	// merge (`foldOctaveUpLocks`, the twelfth-up fold's form), so the three
	// read Ab3 and rejoin. The series test keeps its 370 Hz ceiling: a
	// genuine upper-register note leaks its fingering's first mode an
	// octave down (the 2026-05-19 Octave–Flat-Seven Drop C5 at 526 Hz reads
	// 0.13–0.16 of its partials there, with the odd bins empty), and the
	// series test would have flagged 28 of its 34 frames.
	const TRANSPORT_SECONDS = 259.0109750566894;
	const TEMPO = 100;
	const SWING = 0.6;
	const FIXTURE = 'recordings/2026-11-02-root-flat-third';

	const expectedPhrase: Phrase = {
		id: 'bc-011_F',
		name: 'Root–Flat Third',
		timeSignature: [4, 4],
		key: 'F',
		notes: [
			{ pitch: 53, duration: [1, 2], offset: [0, 1] }, // F3
			{ pitch: 56, duration: [1, 2], offset: [1, 2] } // Ab3
		],
		harmony: [
			{ chord: { root: 'F', quality: 'min7' }, scaleId: 'pentatonic.minor', startOffset: [0, 1], duration: [1, 1] }
		],
		difficulty: { level: 6, pitchComplexity: 11, rhythmComplexity: 1, lengthBars: 1 },
		category: 'pentatonic',
		tags: ['beginner', 'minor-pentatonic', 'interval', 'ascending'],
		source: 'curated'
	};

	/** Replays this take's WAV through the real detector and segmenter. */
	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	/** Reads this take's saved diagnostic export. */
	const readJson = () =>
		JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${FIXTURE}.json`), 'utf8')
		);

	/** Confident frames inside the second note (Ab3, 1.4–2.6 s on the trimmed clock). */
	const inAb = (readings: PitchReading[]) => readings.filter((r) => !r.warmup && r.time >= 1.35 && r.time < 2.65);

	it('the app saved the Ab3 as Ab4 (1 of 2, 0.675)', () => {
		const json = readJson();
		expect(json.flag.note).toMatch(/octave above/i);
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([53, 68]);
		expect(json.scoring.savedScore.notesHit).toBe(1);
		expect(json.scoring.savedScore.noteResults[1].pitchScore).toBe(0);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.6748, 3);
	});

	it('the saved readings reproduce the saved detection: the lock sat above the old 370 Hz ceiling, so nothing was flagged', () => {
		const json = readJson();
		const readings: PitchReading[] = json.detection.readings;
		const duration: number = json.audio.duration;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, duration);
		const { detected } = segmentPerformance({
			readings,
			duration,
			workletOnsets: json.detection.rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings: json.detection.weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([53, 68]);
		const ab = inAb(readings);
		expect(ab.filter((r) => r.midi === 68).length).toBe(36);
		expect(ab.filter((r) => r.midi === 56).length).toBe(36);
		expect(ab.some((r) => r.octaveUp)).toBe(false);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.433, 2);
	});

	it('the Ab3 reads at 416 Hz on its attack and decay and both stretches carry the flag', async () => {
		const { trimmed } = await replayPipeline();
		const ab = inAb(trimmed.readings);
		expect(ab.length).toBe(72);
		const attack = ab.filter((r) => r.midi === 68 && r.time < 1.61);
		const decay = ab.filter((r) => r.midi === 68 && r.time > 2.21);
		expect(attack.length).toBe(13);
		expect(decay.length).toBe(23);
		expect(attack.filter((r) => Math.abs(r.frequency - 415.3) < 2).length).toBe(11);
		expect(decay.every((r) => Math.abs(r.frequency - 416) < 2)).toBe(true);
		// The sub-segment fold needs 60% of each stretch's confident frames.
		expect(attack.filter((r) => r.octaveUp).length / attack.length).toBeGreaterThan(0.75);
		expect(decay.filter((r) => r.octaveUp).length / decay.length).toBeGreaterThan(0.7);
		// The fundamental between them reads at clarity 1.00 and is never flagged.
		const sustain = ab.filter((r) => r.midi === 56);
		expect(sustain.length).toBe(36);
		expect(sustain.filter((r) => r.clarity >= 0.98).length).toBeGreaterThan(30);
		expect(sustain.some((r) => r.octaveUp)).toBe(false);
	});

	it('replayed: F3, Ab3 (saved: F3, Ab4)', async () => {
		const { detected } = await replayPipeline();
		expect(detected.map((n) => n.midi)).toEqual([53, 56]);
		expect(detected[1].onsetTime).toBeCloseTo(1.4, 1);
	});

	it('scores two of two (saved: 1 of 2, 0.675)', async () => {
		const { detected } = await replayPipeline();
		const result = runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds: TRANSPORT_SECONDS,
			swing: SWING,
			bleedFilterEnabled: false
		});
		expect(result.chosen.notesHit).toBe(2);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.chosen.overall).toBeGreaterThan(0.9);
	});

	it('folds the lock the same way in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([53, 56]);
	});
});

describe('pitch replay regression: Through the Blue to the Root — a tongued D3 pair under short third-harmonic locks (concert A, 2026-11-04)', () => {
	// Ear training, tenor, 100 BPM, metronome only. The line is D3 · D3 · E3 ·
	// G3 · A3 on swung eighths and quarters. The take saved 4 of 5 with the
	// repeated D merged, 0.793. (The fixture is "-2": Andy's first take that
	// night, a far subtler tongue the signal cannot separate from a held note,
	// was left out of the corpus at his call. AGENTS.md has the note.)
	//
	// The tongue is plain: 2-cycle RMS 0.21 → 0.055 (−12 dB) at
	// 0.79 s, every partial falling with it, back at 0.25 by 0.85 s. Each tier
	// that could read it scans contiguous same-MIDI runs. But the D3's 3rd
	// harmonic carries ~20 dB over its fundamental, and McLeod took that 440 Hz
	// partial for 4 frames, then 1 frame at the very bottom of the dip, then 2
	// more, all flagged `twelfthUp`. `foldLockRuns` folded the 4 and left the
	// short ones, whose 3-frame vote exists to outvote an attack frame, so the
	// run the tiers saw ended at the floor (0.767 s) and nothing ever recovered
	// inside it. A flagged run of 1–2 frames with the fundamental on BOTH sides
	// now folds too. A flagged frame leading on to another note stays a leap.
	//
	// Across all 50 takes, both time bases, trimmed and untrimmed, with worklet
	// onsets and without, plus the saved-readings path, only this take changes.
	const TEMPO = 100;
	const SWING = 0.6;

	const expectedPhrase: Phrase = {
		id: 'bbn-011_A',
		name: 'Through the Blue to the Root',
		timeSignature: [4, 4],
		key: 'A',
		notes: [
			{ pitch: 50, duration: [1, 8], offset: [0, 1] }, // D3
			{ pitch: 50, duration: [1, 8], offset: [1, 8] }, // D3
			{ pitch: 52, duration: [1, 4], offset: [1, 4] }, // E3
			{ pitch: 55, duration: [1, 4], offset: [1, 2] }, // G3
			{ pitch: 57, duration: [1, 4], offset: [3, 4] } // A3
		],
		harmony: [
			{ chord: { root: 'A', quality: '7' }, scaleId: 'blues.minor', startOffset: [0, 1], duration: [1, 1] }
		],
		difficulty: { level: 4, pitchComplexity: 8, rhythmComplexity: 1, lengthBars: 1 },
		category: 'blues',
		tags: ['blue-note', 'blues', 'beginner', 'passing-up'],
		source: 'curated'
	};

	/** Reads a saved diagnostic export by its fixture path. */
	const readJson = (fixture: string) =>
		JSON.parse(
			readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8')
		);

	/** Scores detected notes on the given transport clock, bleed filter off, as the take was saved. */
	const scoreOf = (detected: DetectedNote[], transportSeconds: number) =>
		runScorePipeline({
			detected,
			phrase: expectedPhrase,
			tempo: TEMPO,
			transportSeconds,
			swing: SWING,
			bleedFilterEnabled: false
		}).chosen;

	const TRANSPORT_SECONDS = 83.76641723356006;
	const FIXTURE = 'recordings/2026-11-04-through-the-blue-to-the-root-2';
	/** Replays this take's WAV through the real detector and segmenter. */
	const replayPipeline = (opts: { live?: boolean } = {}) =>
		replayEarTrainingTake(`${FIXTURE}.wav`, TRANSPORT_SECONDS, TEMPO, opts);

	it('the app saved one long D3 (4 of 5, 0.793)', () => {
		const { scoring } = readJson(FIXTURE);
		const saved: DetectedNote[] = scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([50, 52, 55, 57]);
		expect(scoring.savedScore.notesHit).toBe(4);
		expect(scoring.savedScore.noteResults[1].missed).toBe(true);
		expect(scoring.savedScore.overall).toBeCloseTo(0.793, 3);
	});

	it('the floor collapses inside a D3 chopped by flagged locks of 4, 1 and 2 frames', () => {
		const readings: PitchReading[] = readJson(FIXTURE).detection.readings;
		const dip = readings.filter((r) => r.time >= 0.64 && r.time < 0.86);
		expect(dip.map((r) => r.midi)).toEqual([
			69, 69, 69, 69, 50, 50, 50, 50, 69, 50, 50, 69, 69
		]);
		expect(dip.filter((r) => r.midi === 69).every((r) => r.twelfthUp)).toBe(true);
		const floor = Math.min(...dip.map((r) => r.rmsMin ?? Infinity));
		expect(floor).toBeLessThan(0.06);
		expect(Math.max(...readings.filter((r) => r.time > 0.8 && r.time < 0.86).map((r) => r.rms))).toBeGreaterThan(0.22);
	});

	it('the saved readings carry the flags, so they show the fix too', () => {
		const json = readJson(FIXTURE);
		const { readings, rawWorkletOnsets, weakReadings } = json.detection;
		const duration: number = json.audio.duration;
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, duration);
		const { detected } = segmentPerformance({
			readings,
			duration,
			workletOnsets: rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55, 57]);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replayPipeline();
		expect(trimmed.offset).toBeCloseTo(1.3833, 3);
	});

	it('replayed: finds the tongue and keeps both Ds (saved: one)', async () => {
		const { articulationOnsets, detected } = await replayPipeline();
		expect(articulationOnsets).toHaveLength(1);
		expect(articulationOnsets[0]).toBeGreaterThan(0.72);
		expect(articulationOnsets[0]).toBeLessThan(0.82);
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55, 57]);
	});

	it('scores five of five (saved: 4 of 5, 0.793)', async () => {
		const { detected } = await replayPipeline();
		const score = scoreOf(detected, TRANSPORT_SECONDS);
		expect(score.notesHit).toBe(5);
		expect(score.extrasCharged).toBe(0);
		expect(score.pitchAccuracy).toBe(1);
		expect(score.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(score.overall).toBeGreaterThan(0.95);
	});

	it('keeps both Ds in the live detector time base', async () => {
		const { detected } = await replayPipeline({ live: true });
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55, 57]);
	});

	it('keeps two Ds, not three fragments, with no worklet onsets (live ear training)', async () => {
		const { trimmed } = await replayPipeline({ live: true });
		const bleed = getMetronomeBleedOnsets(TRANSPORT_SECONDS, TEMPO, trimmed.duration);
		const base = resolveOnsets([], trimmed.readings);
		const articulation = findReArticulations(trimmed.readings, base, bleed);
		const detected = segmentNotes(
			trimmed.readings,
			[...base, ...articulation].sort((a, b) => a - b),
			trimmed.duration,
			undefined,
			undefined,
			undefined,
			[],
			bleed,
			articulation,
			trimmed.weakReadings
		);
		expect(detected.map((n) => n.midi)).toEqual([50, 50, 52, 55, 57]);
	});
});

// The G3 · F3 · F3 take saved as G3 · F3 (2/3, 0.5605). The tongue
// drops the band floor to 0.208× BEFORE a 100 ms tracking hole; across the
// hole it has already recovered to 1.036×, then holds at 1.213×. The short-gap
// stop-and-hold path now also accepts the existing pre-hole stop evidence.
// The saved readings reproduce the miss exactly; replay and live timestamps
// both recover the repeat, with the click grid and weak readings retained.
describe('pitch replay regression: Blue Note Drop — F3 stops before the tracking gap (concert C, 2026-11-10)', () => {
	const fixture = 'recordings/2026-11-10-blue-note-drop';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds } = json.context;
	/** Score this fixture with the saved ear-training settings. */
	const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	it('preserves the original merged F3 and reproduces the saved score', () => {
		expect(json.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual([55, 53]);
		const score = scoreOf(json.scoring.savedDetectedNotes);
		expect(score.notesHit).toBe(2);
		expect(score.overall).toBeCloseTo(json.scoring.savedScore.overall, 12);
	});

	it('recovers the repeat from the saved readings', () => {
		const { readings, rawWorkletOnsets, weakReadings } = json.detection;
		const bleed = getMetronomeBleedOnsets(transportSeconds, tempo, json.audio.duration);
		const { detected } = segmentPerformance({
			readings,
			duration: json.audio.duration,
			workletOnsets: rawWorkletOnsets,
			bleedOnsets: bleed,
			weakReadings
		});
		expect(detected.map((n) => n.midi)).toEqual([55, 53, 53]);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(3);
		expect(score.extrasCharged).toBe(0);
		expect(score.overall).toBeCloseTo(0.9932098765, 8);
	});

	for (const live of [false, true]) {
		it(`keeps and scores both Fs in the ${live ? 'live' : 'replay'} time base`, async () => {
			const { trimmed, detected, articulationOnsets } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { live });
			expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds + (live ? 4096 / 44100 : 0), 3);
			expect(detected.map((n) => n.midi)).toEqual([55, 53, 53]);
			expect(articulationOnsets).toHaveLength(1);
			expect(articulationOnsets[0]).toBeGreaterThan(1.4);
			expect(articulationOnsets[0]).toBeLessThan(1.7);
			const score = scoreOf(detected);
			expect(score.notesHit).toBe(3);
			expect(score.extrasCharged).toBe(0);
			expect(score.pitchAccuracy).toBe(1);
			expect(score.overall).toBeGreaterThan(0.95);

			const bleed = getMetronomeBleedOnsets(transportSeconds, tempo, trimmed.duration);
			const base = resolveOnsets([], trimmed.readings);
			const articulation = findReArticulations(trimmed.readings, base, bleed);
			const withoutWorklet = segmentNotes(trimmed.readings,
				[...base, ...articulation].sort((a, b) => a - b), trimmed.duration,
				undefined, undefined, undefined, [], bleed, articulation, trimmed.weakReadings);
			expect(withoutWorklet.map((n) => n.midi)).toEqual([55, 53, 53]);
			expect(scoreOf(withoutWorklet).extrasCharged).toBe(0);
		});
	}
});

/**
 * Five ear-training takes from one session (2026-11-15 UTC; tenor, concert C,
 * 100 BPM, metronome on), each flagged "Missed articulation" and each saved
 * 4 of 5, "good" (0.781–0.790), with the second note of a tongued pair
 * MISSED: Blue Note Step Up twice (C4 Eb4 F4 F4 G4, the F pair) and Through
 * the Blue to the Root three times (F3 F3 G3 Bb3 C4, the F pair). Every
 * tongue is plain on the audio: the envelope floor falls to 12–54% of the
 * note and comes back. What the pairs share is that the repeat is a swung
 * eighth that lands SOFTER than the note before it (0.79–0.90 of its level)
 * and is over within 0.2 s, when the line moves on. Four rules each assumed
 * otherwise, and each take needed at least one of them:
 *
 *  - step-up-2, through-the-blue, through-the-blue-3: the envelope tier's
 *    recovery asked the window RMS back to 0.9 of the pre-dip level, or
 *    (`reBloomsAndHolds`) a level HELD for 100–400 ms after the dip. A soft
 *    eighth does neither (0.899 with six frames to hold over; 0.812 with
 *    three; 0.786 with one). `floorDipUndone` is the third recovery shape:
 *    the short-window floor climbs back at least half of the way it fell.
 *  - through-the-blue: its tongue is the shallowest (floor 0.54) and leaves
 *    no tongue noise and a 0.05 st wobble. Its reed reset reads 0.843 on a
 *    0.985 tone, but the run's own shape median was 0.883, because a 28-frame
 *    note holding a seven-frame dip and a six-frame click has too few clean
 *    frames left. `resetsReed`'s deep path also takes the tone BEFORE the dip
 *    as its baseline.
 *  - step-up: the re-attack spoke on two stray pitches (one frame each, G4
 *    and E4), which ended the same-MIDI run the tiers scan at the bottom of
 *    the dip, so the fall and the recovery sat in different runs. A run now
 *    continues across an excursion too short to be a note
 *    (`PITCH_CHANGE_MIN_HOLD`), as the segmenter's own pitch-change split
 *    already ruled, and the gap tier sees a 1.9× step-up across the hole.
 *  - through-the-blue-2: the tongue WAS found (0.863 s), and the segmenter
 *    then threw the repeat away. The onset guard drops frames that still read
 *    the previous note, which for a repeat is every frame it has; with no
 *    onset for the G3 that follows, two F frames were left and the G took the
 *    segment. `envelopeRestartsAt` keeps those frames when the floor stopped
 *    before the onset and they carry it restarted.
 */
describe('pitch replay regression: 2026-11-15 soft swung-eighth repeats (concert C)', () => {
	const cases = [
		{ name: 'blue-note-step-up', midis: [60, 63, 65, 65, 67], repeat: [1.75, 2.0] },
		{ name: 'blue-note-step-up-2', midis: [60, 63, 65, 65, 67], repeat: [1.8, 2.05] },
		{ name: 'through-the-blue-to-the-root', midis: [53, 53, 55, 58, 60], repeat: [0.6, 0.85] },
		{ name: 'through-the-blue-to-the-root-2', midis: [53, 53, 55, 58, 60], repeat: [0.7, 0.95] },
		{ name: 'through-the-blue-to-the-root-3', midis: [53, 53, 55, 58, 60], repeat: [0.75, 1.0] }
	];

	describe.each(cases)('$name', ({ name, midis, repeat }) => {
		const fixture = `recordings/2026-11-15-${name}`;
		const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
		const phrase: Phrase = json.phrase;
		const { tempo, swing, transportSeconds } = json.context;
		/** Score this fixture with the saved ear-training settings. */
		const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
			detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
		}).chosen;
		const merged = midis.filter((m, i) => i === 0 || m !== midis[i - 1]);

		it('preserves the saved merged pair and reproduces the saved score', () => {
			expect(json.flag.note).toBe('Missed articulation');
			expect(json.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual(merged);
			const score = scoreOf(json.scoring.savedDetectedNotes);
			expect(score.notesHit).toBe(4);
			expect(score.overall).toBeCloseTo(json.scoring.savedScore.overall, 12);
		});

		it('recovers the repeat from the saved readings', () => {
			const { readings, rawWorkletOnsets, weakReadings } = json.detection;
			const bleed = getMetronomeBleedOnsets(transportSeconds, tempo, json.audio.duration);
			const { detected } = segmentPerformance({
				readings,
				duration: json.audio.duration,
				workletOnsets: rawWorkletOnsets,
				bleedOnsets: bleed,
				weakReadings
			});
			expect(detected.map((n) => n.midi)).toEqual(midis);
			const score = scoreOf(detected);
			expect(score.notesHit).toBe(5);
			expect(score.extrasCharged).toBe(0);
			expect(score.pitchAccuracy).toBe(1);
			expect(score.overall).toBeGreaterThan(0.93);
		});

		for (const live of [false, true]) {
			it(`keeps and scores both notes of the pair in the ${live ? 'live' : 'replay'} time base`, async () => {
				const { trimmed, detected, articulationOnsets } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { live });
				const shift = live ? 4096 / 44100 : 0;
				expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds + shift, 3);
				expect(detected.map((n) => n.midi)).toEqual(midis);
				// One re-articulation, at the repeat and nowhere else.
				expect(articulationOnsets).toHaveLength(1);
				expect(articulationOnsets[0]).toBeGreaterThan(repeat[0]);
				expect(articulationOnsets[0]).toBeLessThan(repeat[1] + shift);
				const score = scoreOf(detected);
				expect(score.notesHit).toBe(5);
				expect(score.extrasCharged).toBe(0);
				expect(score.pitchAccuracy).toBe(1);
				expect(score.overall).toBeGreaterThan(0.93);
			});
		}
	});
});

// Both written Ds (concert C4) start with a short 132 Hz pick. The stronger
// odd partials fade as each attack settles at 264 Hz. The tongue takes the
// band floor from 0.15 to 0.04 and back above 0.14, all within this pitch class.
describe('pitch replay regression: Climb to Five — written D repeat (2026-11-25)', () => {
	const fixture = 'recordings/2026-11-25-climb-to-five';
	const path = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures', fixture + '.json');
	const take = JSON.parse(readFileSync(path, 'utf8'));
	const { tempo, transportSeconds, swing, backingBleedOnsets } = take.context;
	const score = (detected: DetectedNote[], readings: PitchReading[]) => runScorePipeline({
		detected, readings, phrase: take.phrase, tempo, transportSeconds, swing
	}).chosen;

	it('reproduces the saved 2/4 score from the original readings', () => {
		const { readings, rawWorkletOnsets, weakReadings } = take.detection;
		const { detected } = segmentPerformance({
			readings,
			duration: take.audio.duration,
			workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets,
			weakReadings
		});
		expect(detected.map(note => note.midi)).toEqual([58, 48, 62]);
		expect(detected).toEqual(take.scoring.savedDetectedNotes);
		expect(score(detected, readings)).toEqual(take.scoring.savedScore);
	});

	it.each([false, true])('scores both concert Cs from the WAV (live clock %s)', async (live) => {
		const { trimmed, articulationOnsets, detected } = await replayEarTrainingTake(
			fixture + '.wav', transportSeconds, tempo, { live, bleedOnsets: backingBleedOnsets }
		);
		expect(trimmed.offset).toBeCloseTo(take.audio.captureTrimSeconds + (live ? 4096 / 44100 : 0), 4);
		expect(detected.map(note => note.midi)).toEqual([58, 60, 60, 62]);
		expect(articulationOnsets).toHaveLength(1);
		expect(articulationOnsets[0]).toBeCloseTo(1.38, 2);
		// Above the bleed filter's unconditional keep threshold, even with matching backing pitches.
		expect(detected.every(note => note.clarity >= 0.92)).toBe(true);
		const result = score(detected, trimmed.readings);
		expect(result).toMatchObject({ notesHit: 4, extrasCharged: 0, pitchAccuracy: 1 });
		// The first note's onset is stamped on the sample that completes it,
		// 1 ms before the block boundary it used to be stamped on.
		expect(result.overall).toBeCloseTo(live ? 0.9819 : 0.9948, 4);
	});
});

describe('pitch replay regression: Up to the Seventh — a tongue that only damps the reed (concert A, 2026-12-12)', () => {
	// Ear training, tenor, 100 BPM over the backing track. The line is
	// D4 · D4 · E4 · G4, a quarter note each; Andy flagged "Articulation
	// missed". The app saved D4 · E4 · G4: one 1.16 s D, 3 of 4, 0.737 "good".
	//
	// Nothing an energy tier reads moved. Across the repeat the fundamental
	// holds (it GROWS about 1 dB), so `rms` and the `rmsMin` floor never dip,
	// no frame is lost, the pitch does not wobble and cycle-to-cycle shape
	// stays at 0.987. What the tongue did is damp the reed: from 0.84 s the
	// partials from the 4th up fall 10–25 dB, sit there for a quarter of a
	// second, and come back inside 40 ms at 1.09 s. The timbre-switch tier
	// measures the share of the harmonic energy under 2 kHz carried from
	// 600 Hz up, and on a D4 that band is blind to this: the 2nd partial
	// (592 Hz) sits under the split, and the 3rd (888 Hz) RISES 3 dB as the
	// rest collapse and falls back as they return, so the largest
	// `brightnessLift` across the repeat is 2.96 dB against a 4.25 floor.
	//
	// `upperRms` (pitch-frame.ts) is the window's 1.5–5 kHz level, read with
	// no reference to the pitch pick, and the damped-reed tier splits where
	// that level falls from the note's own bright level and comes back while
	// the full-band level never dips. See the UPPER_* block in
	// note-segmenter.ts for the corpus margins.
	const fixture = 'recordings/2026-12-12-up-to-the-seventh';
	const path = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures', fixture + '.json');
	const take = JSON.parse(readFileSync(path, 'utf8'));
	const { tempo, transportSeconds, swing, backingBleedOnsets } = take.context;
	/** The score the app would save for these notes against the take's phrase. */
	const score = (detected: DetectedNote[], readings: PitchReading[]) => runScorePipeline({
		detected, readings, phrase: take.phrase, tempo, transportSeconds, swing
	}).chosen;
	/** The take's WAV through the real detector, on the replay or the live clock. */
	const replay = (live = false) => replayEarTrainingTake(
		fixture + '.wav', transportSeconds, tempo, { live, bleedOnsets: backingBleedOnsets }
	);
	/** Amplitude ratio in decibels. */
	const db = (x: number) => 20 * Math.log10(x);
	/** Upper median of a list. */
	const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

	it('the app saved one long D4 (3 of 4, 0.737)', () => {
		expect(take.flag.note).toMatch(/articulation missed/i);
		expect(take.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual([62, 64, 67]);
		expect(take.scoring.savedDetectedNotes[0].duration).toBeCloseTo(1.156, 3);
		expect(take.scoring.savedScore.notesHit).toBe(3);
		expect(take.scoring.savedScore.noteResults[1].missed).toBe(true);
		expect(take.scoring.savedScore.overall).toBeCloseTo(0.737, 3);
	});

	it('the saved readings reproduce the saved detection and score: they predate the band measure', () => {
		// The export's readings carry no `upperRms`, so this path can only
		// show the miss.
		const { readings, rawWorkletOnsets, weakReadings } = take.detection;
		expect(readings.some((r: PitchReading) => r.upperRms != null)).toBe(false);
		const { detected, articulationOnsets } = segmentPerformance({
			readings,
			duration: take.audio.duration,
			workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets,
			weakReadings
		});
		expect(articulationOnsets).toEqual([]);
		expect(detected).toEqual(take.scoring.savedDetectedNotes);
		expect(score(detected, readings)).toEqual(take.scoring.savedScore);
	});

	it('trims the pre-armed lead-in back to the performance', async () => {
		const { trimmed } = await replay();
		expect(trimmed.offset).toBeCloseTo(take.audio.captureTrimSeconds, 3);
	});

	it('the level never dips across the repeat while the upper partials fall and come back', async () => {
		const { trimmed } = await replay();
		const inD = trimmed.readings.filter((r) => !r.warmup && r.midi === 62);
		/** The D's confident readings in [from, to) seconds. */
		const at = (from: number, to: number) => inD.filter((r) => r.time >= from && r.time < to);
		const bright = at(0.65, 0.75);
		const dark = at(0.93, 1.0);
		const back = at(1.2, 1.3);
		expect(bright.length).toBeGreaterThanOrEqual(5);
		expect(dark.length).toBeGreaterThanOrEqual(4);
		expect(back.length).toBeGreaterThanOrEqual(5);
		// No energy evidence: through the dark stretch the window level and
		// its floor both sit ABOVE the bright stretch before it.
		expect(median(dark.map((r) => r.rms)) / median(bright.map((r) => r.rms))).toBeGreaterThan(1.1);
		expect(Math.min(...at(0.75, 1.3).map((r) => r.rmsMin!)) / median(bright.map((r) => r.rmsMin!))).toBeGreaterThan(0.95);
		// No reading lost, no shape break.
		const times = at(0.5, 1.45).map((r) => r.time);
		expect(Math.max(...times.slice(1).map((t, i) => t - times[i]))).toBeLessThan(0.02);
		expect(Math.min(...at(0.65, 1.4).map((r) => r.shapeBreak!))).toBeGreaterThan(0.975);
		// The timbre-switch tier's band saw less than its floor.
		expect(Math.max(...at(0.85, 1.25).map((r) => r.brightnessLift ?? 0))).toBeLessThan(4.25);
		// The band above the 3rd partial: down by more than 12 dB, back by more than 9.
		/** Median 1.5–5 kHz level of the readings, in dB. */
		const level = (rs: PitchReading[]) => median(rs.map((r) => db(r.upperRms!)));
		expect(level(bright) - level(dark)).toBeGreaterThan(12);
		expect(level(back) - level(dark)).toBeGreaterThan(9);
	});

	it.each([false, true])('scores both Ds from the WAV (live clock %s)', async (live) => {
		const { trimmed, articulationOnsets, detected } = await replay(live);
		const shift = live ? 4096 / 44100 : 0;
		expect(trimmed.offset).toBeCloseTo(take.audio.captureTrimSeconds + shift, 3);
		expect(detected.map((n) => n.midi)).toEqual([62, 62, 64, 67]);
		// One re-articulation, where the upper partials come back: the first
		// reading whose window is half new tone. The trim re-origins both time
		// bases on the first performance reading, so the stamp is the same.
		expect(articulationOnsets).toHaveLength(1);
		expect(articulationOnsets[0]).toBeCloseTo(1.05, 2);
		expect(detected[1].onsetTime).toBeCloseTo(1.05, 2);
		const result = score(detected, trimmed.readings);
		expect(result).toMatchObject({ notesHit: 4, extrasCharged: 0, pitchAccuracy: 1 });
		expect(result.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.overall).toBeGreaterThan(0.9);
	});
});

/**
 * Cry on the Blue, soprano, concert G, 100 BPM, backing on (2026-12-14).
 *
 * C5 · C5 · D5, all three right, saved 0.704 with a charged extra: a concert
 * G3 "1.63 s long" after the last note. The G3 is nine frames (0.13 s) on the
 * release tail of the D5, 30–42 dB under the take's loudest frame. A 196 Hz
 * partial of the backing (the third harmonic of the bass's C2 on that beat)
 * is in the microphone at about −40 dB from the first sample to the last; the
 * dying D5 is that partial's third harmonic, so while the two were level the
 * detector read one harmonic series on G3 at clarity 0.81–0.92. Then the D5
 * was gone and the 196 Hz alone read weakly again. The last note of a take
 * runs to the end of the recording, which made nine frames a 1.63 s note.
 *
 * The pitch-matching bleed filter kept it (`bleedFilterLog`: 4 of 4): it
 * compares a note with octaves of the scheduled notes, and G3 is a twelfth
 * over the C2. `dropReleaseTailNotes` (release-tail.ts) drops it for any
 * instrument; on a soprano the range gate would too.
 */
describe('pitch replay regression: Cry on the Blue — a backing partial read on the last note\'s release (concert G, 2026-12-14)', () => {
	const fixture = 'recordings/2026-12-14-cry-on-the-blue';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	/** Score detected notes against the take's phrase, bleed filter off. */
	const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	/** The three played notes, all hit, and nothing charged as an extra. */
	function expectThreeNotes(detected: DetectedNote[]) {
		expect(detected.map((n) => n.midi)).toEqual([72, 72, 74]);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(3);
		expect(score.extrasCharged).toBe(0);
		expect(score.noteResults.filter((r) => r.extra)).toEqual([]);
		expect(score.pitchAccuracy).toBe(1);
		expect(score.overall).toBeGreaterThan(0.9);
	}

	it('was saved with three notes right and a charged G3', () => {
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([72, 72, 74, 55]);
		expect(saved[3].duration).toBeGreaterThan(1.6);
		expect(json.scoring.savedScore.notesHit).toBe(3);
		expect(json.scoring.savedScore.extrasCharged).toBe(1);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.7039, 4);
	});

	it('the saved notes alone no longer charge it: a faint note after the last played one', () => {
		// TRAILING_MIN_CLARITY (extras.ts, 2026-12-14). The G3 is still in the
		// notes here, so it is reported, free; the segmenter rules remove it.
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved[3].clarity).toBeLessThan(0.92);
		const score = scoreOf(saved);
		expect(score.notesHit).toBe(3);
		expect(score.extrasCharged).toBe(0);
		expect(score.noteResults.filter((r) => r.extra)).toHaveLength(1);
		expect(score.overall).toBeGreaterThan(0.9);
	});

	it('holds the evidence: nine frames of G3 on the D5\'s decay, 30 dB and more under the take', () => {
		const readings: PitchReading[] = json.detection.readings;
		const peak = Math.max(...readings.map((r) => r.rms));
		const g3 = readings.filter((r) => r.midi === 55);
		expect(g3).toHaveLength(9);
		expect(g3[0].time).toBeCloseTo(2.417, 2);
		expect(g3[g3.length - 1].time - g3[0].time).toBeLessThan(0.15);
		expect(20 * Math.log10(Math.max(...g3.map((r) => r.rms)) / peak)).toBeLessThan(-29);
		// The frame before is still the D5, a twelfth above, and already 27 dB down.
		const before = readings[readings.indexOf(g3[0]) - 1];
		expect(before.midi).toBe(74);
		expect(g3[0].midiFloat - before.midiFloat).toBeCloseTo(-19.07, 1);
		// The filter that knows the backing's notes kept all four.
		expect(json.bleedFilterLog.filteredNotes).toEqual([]);
	});

	it('drops the G3 from the saved readings, with no instrument given', () => {
		const { readings, rawWorkletOnsets, weakReadings } = json.detection;
		const result = segmentPerformance({
			readings, duration: json.audio.duration, workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets, weakReadings
		});
		expect(result.releaseTail.map((n) => n.midi)).toEqual([55]);
		expectThreeNotes(result.detected);
	});

	it('scores three of three from the WAV', async () => {
		const { trimmed, detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { bleedOnsets: backingBleedOnsets });
		expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
		expectThreeNotes(detected);
	});

	it('and on the live time base', async () => {
		const { detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { live: true, bleedOnsets: backingBleedOnsets });
		expectThreeNotes(detected);
	});
});

/**
 * Blue Note Step-Up, soprano, concert G, 100 BPM, backing on (2026-12-14).
 *
 * C5 · C5 · D5, saved 0.496: two of three, with a charged "G2, 1.32 s" after
 * the last note. Two separate things.
 *
 * The G2 is Cry on the Blue's artefact again (the take before this one in
 * the file): 14 frames of G3 on the release of the D5, 26 dB and more under
 * it, where the backing's G and the dying D5 read as one series. Twelve of
 * the 14 carry `octaveUp`, so the octave-up rule folded the G3 to G2. The
 * pitch-matching bleed filter kept it at clarity 0.883: over its 0.88 line a
 * note is dropped only when a backing onset falls within 50 ms of it, and
 * none did. `dropReleaseTailNotes` drops it.
 *
 * The two Cs were saved as one 1.17 s note, and the frames still read them
 * so. Where the second C should begin (about 1.0 s) the level dips 1.2 dB
 * for 25 ms, the 1.5–5 kHz band 2.6 dB as the frames measure it,
 * `shapeBreak` reads 0.989 and no frame is lost. The same note moves more
 * than that in the frames with no tongue at all: its upper band falls 3.6 dB
 * over 1.38–1.50 s on the way into the slur to D. It was filed with the
 * 2026-11-03 class, a repeat too subtle to measure.
 *
 * It is measurable in the samples (2026-12-18, `findUpperNotches`). In 6 ms
 * steps the band above 1.5 kHz falls 9.6–10.1 dB and is back within 22 ms at
 * the tongue, a V that 93 ms frames smear to a quarter of its depth, and
 * holds no notch of 6 dB anywhere on the way into the slur. The rescore,
 * which holds the samples, reads both Cs; the frame checks alone, which is
 * all Lick Practice has, still read one.
 *
 * Every take since the microphone-only capture began (2026-11-16) peaks at
 * full scale with a crest factor of 1.6–2.1, and here both notes hold
 * 0.57–0.59 rms for two seconds: something ahead of the page is limiting the
 * microphone, which is one reason a tongue leaves so little.
 */
describe('pitch replay regression: Blue Note Step-Up — a release-tail G folded to G2, and a repeat too faint to find (concert G, 2026-12-14)', () => {
	const fixture = 'recordings/2026-12-14-blue-note-step-up';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	const readings: PitchReading[] = json.detection.readings;
	/** Score detected notes against the take's phrase, bleed filter off. */
	const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	/**
	 * Two of the three notes found and no extra charged: the missed repeat is
	 * the only cost.
	 */
	function expectTwoNotesAndNoExtra(detected: DetectedNote[]) {
		expect(detected.map((n) => n.midi)).toEqual([72, 74]);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(2);
		expect(score.extrasCharged).toBe(0);
		expect(score.noteResults.filter((r) => r.extra)).toEqual([]);
		// Two of three with nothing charged: the missed repeat is all it costs
		// (0.56 on the replay clock, 0.66 on the live one, against 0.496 saved).
		expect(score.overall).toBeGreaterThan(json.scoring.savedScore.overall + 0.05);
		expect(score.overall).toBeLessThan(0.7);
	}

	it('was saved with two of three and a charged G2', () => {
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([72, 74, 43]);
		expect(json.scoring.savedScore.notesHit).toBe(2);
		expect(json.scoring.savedScore.extrasCharged).toBe(1);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.4963, 4);
	});

	it('the saved notes alone no longer charge it: a faint note after the last played one', () => {
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved[2].clarity).toBeLessThan(0.92);
		const score = scoreOf(saved);
		expect(score.notesHit).toBe(2);
		expect(score.extrasCharged).toBe(0);
		expect(score.overall).toBeGreaterThan(json.scoring.savedScore.overall + 0.05);
	});

	it('holds the evidence for the G2: 14 frames of G3 on the D5\'s decay, all flagged octave-up', () => {
		const g3 = readings.filter((r) => r.midi === 55);
		expect(g3).toHaveLength(14);
		expect(g3.filter((r) => r.octaveUp)).toHaveLength(12);
		expect(g3[g3.length - 1].time - g3[0].time).toBeLessThan(0.25);
		const d5 = Math.max(...readings.filter((r) => r.midi === 74).map((r) => r.rms));
		expect(20 * Math.log10(g3[0].rms / d5)).toBeCloseTo(-26.1, 1);
		// It only falls from its first frame.
		expect(Math.max(...g3.map((r) => r.rms))).toBe(g3[0].rms);
		// Kept by the filter that knows the backing's notes.
		expect(json.bleedFilterLog.filteredNotes).toEqual([]);
		expect(json.scoring.savedDetectedNotes[2].clarity).toBeGreaterThan(0.88);
	});

	it('holds the evidence for the repeat: where the second C begins, less moves than before the slur', () => {
		/** The readings from `from` up to `to` seconds. */
		const at = (from: number, to: number) => readings.filter((r) => r.time >= from && r.time < to);
		const steady = at(0.6, 0.9);
		const level = steady.reduce((sum, r) => sum + r.rms, 0) / steady.length;
		// No frame is lost, and the level never leaves 3% of the held note's.
		const tongue = at(0.9, 1.1);
		expect(tongue).toHaveLength(12);
		expect(Math.min(...tongue.map((r) => r.rms)) / level).toBeGreaterThan(0.97);
		expect(Math.min(...tongue.map((r) => r.shapeBreak ?? 1))).toBeGreaterThan(0.98);
		/**
		 * How far, in dB, the upper band's lowest frame sits under the highest of
		 * the frames before.
		 */
		const upperDip = (frames: PitchReading[], before: PitchReading[]) =>
			20 * Math.log10(Math.min(...frames.map((r) => r.upperRms ?? 1)) / Math.max(...before.map((r) => r.upperRms ?? 0)));
		const atTongue = upperDip(tongue, at(0.8, 0.9));
		const beforeSlur = upperDip(at(1.38, 1.51), at(1.28, 1.38));
		expect(atTongue).toBeGreaterThan(-3);
		expect(beforeSlur).toBeLessThan(atTongue);
	});

	it('drops the G2 from the saved readings and keeps the two notes it heard', () => {
		const { rawWorkletOnsets, weakReadings } = json.detection;
		const result = segmentPerformance({
			readings, duration: json.audio.duration, workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets, weakReadings
		});
		expect(result.releaseTail.map((n) => n.midi)).toEqual([43]);
		expectTwoNotesAndNoExtra(result.detected);
	});

	it('the same from the WAV', async () => {
		const { trimmed, detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { bleedOnsets: backingBleedOnsets });
		expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
		expectTwoNotesAndNoExtra(detected);
	});

	it('and on the live time base', async () => {
		const { detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, { live: true, bleedOnsets: backingBleedOnsets });
		expectTwoNotesAndNoExtra(detected);
	});

	it('the rescore reads the second C from the samples: three of three, and the slur left alone', async () => {
		const { detected, notches } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			bleedOnsets: backingBleedOnsets, notches: true, lockBands: harmonicLockBandsFor(INSTRUMENTS['soprano-sax'])
		});
		expect(detected.map((n) => n.midi)).toEqual([72, 72, 74]);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(3);
		expect(score.extrasCharged).toBe(0);
		expect(score.overall).toBeGreaterThan(0.9);
		// One tongue in the upper band, where the level's own notch is no tongue.
		const tongued = notches.filter(isTonguedNotch);
		expect(tongued).toHaveLength(1);
		expect(tongued[0].upper).toBe(true);
		expect(tongued[0].depth).toBeGreaterThan(9.5);
		expect(tongued[0].depth).toBeLessThan(10.5);
	});
});

/**
 * Step Up Blue, soprano, concert C, 100 BPM, backing on (2026-12-18).
 *
 * Eb4 · F4 · F4 · G4 in quarter notes, saved 3 of 4 (0.748) with the two Fs
 * as one 1.18 s note. Andy flagged it: "Missed articulation".
 *
 * The second F is tongued by resting on the reed. Across it the frames lose
 * nothing: the level gives 1.4 dB over a tenth of a second (0.454 → 0.386),
 * the floor 1.6 dB, `shapeBreak` stays at 0.993, the pitch moves 3 cents and
 * the attack detector, which found one onset in the whole take, hears
 * nothing. The 1.5–5 kHz band reads 5.7 dB down and 5.2 back in the frames,
 * where the damped-reed check asks 10 and 9, and the same note's upper band
 * wanders 3.5 dB with no tongue. No check fires at any of five frame phases.
 *
 * In the samples the tongue is plain. In 6 ms steps the band above 1.5 kHz
 * falls 11.2–11.6 dB and comes back inside 41 ms, 0.76 s into the trimmed
 * take, 0.55 s after the first F began. It ripples once more 0.14 s later
 * (6.9–7.4 dB), and the only other notch of 6 dB in the take is the slur
 * into the G; the 1.8 s G holds none. `findUpperNotches` reads that band and
 * the rescore takes a notch of UPPER_NOTCH_DB in a note for a tongue.
 *
 * Lick Practice scores live frames and has no samples: there this tongue is
 * still missed.
 */
describe('pitch replay regression: Step Up Blue — a tongue that only rests on the reed (concert C, 2026-12-18)', () => {
	const fixture = 'recordings/2026-12-18-step-up-blue';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	const soprano = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']);
	/** Score detected notes against the take's phrase, bleed filter off. */
	const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	it('was saved with three of four: the two Fs as one note', () => {
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([63, 65, 67]);
		expect(saved[1].duration).toBeGreaterThan(1.1);
		expect(json.scoring.savedScore.notesHit).toBe(3);
		expect(json.scoring.savedScore.notesTotal).toBe(4);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.7477, 4);
		expect(json.flag.note).toBe('Missed articulation');
	});

	it('the frames hold nothing a check can use: the level 1.4 dB down, the upper band under 6', () => {
		const readings: PitchReading[] = json.detection.readings;
		const f = readings.filter((r) => r.midi === 65);
		/** The F's readings from `from` up to `to` seconds. */
		const at = (from: number, to: number) => f.filter((r) => r.time >= from && r.time < to);
		const before = at(1.3, 1.45);
		const tongue = at(1.45, 1.7);
		/** Express an amplitude relative to its reference in decibels. */
		const db = (a: number, b: number) => 20 * Math.log10(a / b);
		const level = Math.max(...before.map((r) => r.rms));
		expect(db(Math.min(...tongue.map((r) => r.rms)), level)).toBeGreaterThan(-1.7);
		expect(Math.min(...tongue.map((r) => r.shapeBreak ?? 1))).toBeGreaterThan(0.985);
		const upper = Math.max(...before.map((r) => r.upperRms ?? 0));
		const dip = db(Math.min(...tongue.map((r) => r.upperRms ?? 1)), upper);
		expect(dip).toBeGreaterThan(-6.5);
		expect(dip).toBeLessThan(-5);
		// No frame is lost across it.
		for (let i = 1; i < f.length; i++) expect(f[i].time - f[i - 1].time).toBeLessThan(0.02);
	});

	it('the frame checks alone still read three notes, on both clocks', async () => {
		for (const live of [false, true]) {
			const { detected, articulationOnsets } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
				live, bleedOnsets: backingBleedOnsets, lockBands: soprano
			});
			expect(articulationOnsets).toEqual([]);
			expect(detected.map((n) => n.midi)).toEqual([63, 65, 67]);
			expect(scoreOf(detected).notesHit).toBe(3);
		}
	});

	it('the samples hold the tongue: the upper band 11 dB down and back, the level\'s notch no tongue', async () => {
		const { trimmed, notches } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			bleedOnsets: backingBleedOnsets, notches: true, lockBands: soprano
		});
		expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
		const tongued = notches.filter(isTonguedNotch);
		expect(tongued).toHaveLength(1);
		expect(tongued[0].upper).toBe(true);
		expect(tongued[0].depth).toBeGreaterThan(11);
		expect(tongued[0].depth).toBeLessThan(12);
		expect(tongued[0].width).toBeGreaterThan(0.035);
		// Seconds into the trimmed take, by the readings' clock.
		expect(tongued[0].time - trimmed.offset).toBeCloseTo(1.53, 1);
		expect(notches.filter((n) => !n.upper && isTonguedNotch(n))).toEqual([]);
		// The ripple after it is reported and is under the line.
		const ripple = notches.filter((n) => n.upper && n !== tongued[0] && Math.abs(n.time - tongued[0].time) < 0.2);
		expect(ripple).toHaveLength(1);
		expect(ripple[0].depth).toBeLessThan(UPPER_NOTCH_DB - 1);
	});

	it('the rescore reads four of four', async () => {
		const { detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			bleedOnsets: backingBleedOnsets, notches: true, lockBands: soprano
		});
		expect(detected.map((n) => n.midi)).toEqual([63, 65, 65, 67]);
		// The second F starts a beat (0.6 s) after the first, less the tongue's own
		// length: a notch is stamped at its middle, ahead of the tone's return.
		expect(detected[2].onsetTime - detected[1].onsetTime).toBeGreaterThan(0.45);
		expect(detected[2].onsetTime - detected[1].onsetTime).toBeLessThan(0.65);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(4);
		expect(score.extrasCharged).toBe(0);
		expect(score.overall).toBeGreaterThan(0.95);
	});
});

/**
 * Reach for the High Cry on soprano, two takes eleven seconds apart
 * (2026-12-16 UTC, the afternoon of the 15th) — a lower-register note read
 * an octave high, above the octave-up test's tenor ceiling.
 *
 * The line is concert C4 · Eb4 · F4 · Bb4 (written D4 · F4 · G4 · C5). Andy
 * flagged both takes because the low D was marked missed. The recordings
 * hold four notes each and neither holds a C4: the microphone is at room
 * level (−45 to −60 dBFS, the click's bleed) until the first note, which
 * sounds at 313 Hz, and the notes are Eb4 · F4 · Ab4 · Bb4 in the take saved
 * 0.533 and Eb4 · F4 · Ab4 · C5 in the one saved 0.476 — the written line a
 * pentatonic step up on its first three notes. The live analyser, a separate
 * path from the scoring capture, heard the same first note at the same time
 * (`captureAlignment`: 132 and 138 frames matched, within 0.01 st). So the
 * miss charged for the D is what the microphone recorded, and no rule here
 * changes it.
 *
 * What the detector did get wrong is the third note. The Ab4 (419 Hz, written
 * Bb4, no octave key) reached the microphone with its 2nd harmonic 20 dB over
 * its fundamental; McLeod reported 838 Hz on every frame, and both takes were
 * saved with an Ab5: a leap of a tenth inside a stepwise line. `isOctaveUpLock`
 * never looked: its odd-partial test stopped at 500 Hz, the 2nd harmonic of
 * the TENOR's lower-register top. A soprano's lower register runs to concert
 * B4, so its locks report up to 988 Hz, and every note from its low D (262 Hz
 * → 523 Hz) up was outside the rule.
 *
 * The odd-partial rank, (mag(1.5f) + mag(2.5f)) / (mag(f) + mag(2f)), on
 * every confident frame reported above 500 Hz:
 *   - these two Ab4s, 66 frames: 0.047, 0.053, 0.058, then 0.087–0.246;
 *   - the corpus's genuine notes there (a tenor C5 with its leaked first
 *     mode; soprano C5s and D5s; 372 frames in 10 runs): one attack frame at
 *     0.068, every other frame under 0.04;
 *   - the app's soprano demo samples, another horn in a studio (MTG Solo
 *     Sax): the 34 genuine notes from 500 to 1340 Hz read 0.059 at most
 *     (about 7000 frames), and each of the 24 lower-register notes read at
 *     twice its pitch is at 0.08 or over on 96–100% of its frames.
 * So above 500 Hz the test asks 0.08 where it asks 0.12 below (genuine frames
 * in 370–500 Hz reach 0.11), and it runs to 1020 Hz. At 0.12 the second take's
 * Ab4 flags 52% of its frames, under the 60% vote; at 0.08, 97% and 94%.
 *
 * Neither score moves much: an Ab is not in the line in any octave. The
 * exports' flags are the old rule's, so the saved-readings path pins only the
 * miss.
 */
for (const take of [
	{
		name: 'the take saved 0.533',
		fixture: 'recordings/2026-12-16-reach-for-the-high-cry',
		saved: [63, 65, 80, 70], played: [63, 65, 68, 70], savedOverall: 0.5333, savedHit: 3, hit: 3
	},
	{
		name: 'the take saved 0.476',
		fixture: 'recordings/2026-12-16-reach-for-the-high-cry-2',
		saved: [63, 65, 80, 72], played: [63, 65, 68, 72], savedOverall: 0.4763, savedHit: 2, hit: 2
	}
]) {
	describe(`pitch replay regression: Reach for the High Cry — a soprano Ab4 read as Ab5, ${take.name} (concert F, 2026-12-16)`, () => {
		const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${take.fixture}.json`), 'utf8'));
		const phrase: Phrase = json.phrase;
		const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
		const readings: PitchReading[] = json.detection.readings;
		/** Score detected notes against the take's phrase, bleed filter off. */
		const scoreOf = (detected: DetectedNote[]) => runScorePipeline({
			detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
		}).chosen;

		/** The four notes the recording holds, the third in its own octave. */
		function expectThePlayedNotes(detected: DetectedNote[]) {
			expect(detected.map((n) => n.midi)).toEqual(take.played);
			const score = scoreOf(detected);
			expect(score.notesHit).toBe(take.hit);
			// The C4 the line opens on is not in the recording.
			const first = score.noteResults.find((r) => !r.extra && r.expected.pitch === 60);
			expect(first?.missed).toBe(true);
		}

		it('was saved with the third note an octave high', () => {
			expect(phrase.notes.map((n) => n.pitch)).toEqual([60, 63, 65, 70]);
			expect(json.context.instrument.id).toBe('soprano-sax');
			const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
			expect(saved.map((n) => n.midi)).toEqual(take.saved);
			expect(json.scoring.savedScore.notesHit).toBe(take.savedHit);
			expect(json.scoring.savedScore.overall).toBeCloseTo(take.savedOverall, 4);
			expect(scoreOf(saved).overall).toBeCloseTo(json.scoring.savedScore.overall, 12);
		});

		it('holds the evidence: 838 Hz across the note, no frame flagged, since the test stopped at 500 Hz', () => {
			const ab = readings.filter((r) => r.midi === 80);
			expect(ab.length).toBeGreaterThan(30);
			// McLeod picked the 419 Hz fundamental once, on the second take's last
			// frame of the note, and the stabilizer held that frame on Ab5 too.
			const onTheSecondHarmonic = ab.filter((r) => r.frequency > 825 && r.frequency < 850);
			expect(ab.length - onTheSecondHarmonic.length).toBeLessThanOrEqual(1);
			expect(ab.filter((r) => r.octaveUp)).toEqual([]);
		});

		it('holds no C4: the recording opens on the Eb4, and nothing sounds before it', async () => {
			const wav = loadWavFixture(`${take.fixture}.wav`);
			const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate));
			expect(raw.readings[0].midi).toBe(63);
			// No frame reads C4 until the line is past its third note. (The second
			// take's last note, a C5, is held an octave low for three frames as it
			// speaks; that is the end of the line, not its opening.)
			const third = raw.readings.find((r) => r.frequency > 800)!.time;
			expect(raw.readings.filter((r) => r.midi === 60 && r.time < third)).toEqual([]);
			expect(raw.weakReadings.filter((r) => r.midi === 60 && r.time < third)).toEqual([]);
			// Room level until the note: 30 dB and more under it.
			/** RMS level of the recording between two times in seconds. */
			const rms = (from: number, to: number) => {
				const a = Math.round(from * wav.sampleRate);
				const b = Math.round(to * wav.sampleRate);
				let sum = 0;
				for (let i = a; i < b; i++) sum += wav.channel[i] * wav.channel[i];
				return Math.sqrt(sum / (b - a));
			};
			const start = raw.readings[0].time;
			expect(start).toBeGreaterThan(0.5);
			expect(20 * Math.log10(rms(0, start - 0.05) / rms(start + 0.1, start + 0.5))).toBeLessThan(-30);
		});

		it('from the saved readings the note is still an Ab5: the export carries the old flags', () => {
			const { rawWorkletOnsets, weakReadings } = json.detection;
			const { detected } = segmentPerformance({
				readings, duration: json.audio.duration, workletOnsets: rawWorkletOnsets,
				bleedOnsets: backingBleedOnsets, weakReadings
			});
			expect(detected.map((n) => n.midi)).toEqual(take.saved);
		});

		it('reads the Ab4 in its own octave from the WAV', async () => {
			const { trimmed, detected } = await replayEarTrainingTake(`${take.fixture}.wav`, transportSeconds, tempo, { bleedOnsets: backingBleedOnsets, lockBands: harmonicLockBandsFor(INSTRUMENTS['soprano-sax']) });
			expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
			const ab = trimmed.readings.filter((r) => r.frequency > 825 && r.frequency < 850);
			expect(ab.filter((r) => r.octaveUp).length / ab.length).toBeGreaterThan(0.9);
			expectThePlayedNotes(detected);
		});

		it('and on the live time base', async () => {
			const { detected } = await replayEarTrainingTake(`${take.fixture}.wav`, transportSeconds, tempo, { live: true, bleedOnsets: backingBleedOnsets, lockBands: harmonicLockBandsFor(INSTRUMENTS['soprano-sax']) });
			expectThePlayedNotes(detected);
		});
	});
}

/**
 * Root Climb, soprano, concert F, 100 BPM, backing on (2026-12-16 export,
 * played 2026-12-15).
 *
 * F4 · Ab4 · Bb4 · Bb4 · C5 (written G · Bb · C · C · D), the Bbs swung
 * eighths. Andy flagged "Articulation between C and C was missed". The app
 * saved F4 · Ab4 · Bb4 · C5: one 0.62 s Bb, 4 of 5, 0.792 "good".
 *
 * The tongue is in the level. The first Bb sits at 0.20; from 1.83 s the
 * sub-window floor falls to 0.58 of that for about 100 ms (the window level
 * to 0.80), and the second Bb comes back at 1.77× the first and holds until
 * the C. The envelope tier found that dip and its recovery and refused it,
 * because a dip that recovers is also a breath pulse on a held note and none
 * of its three corroborators moved: tongue noise 1.2× the run (it asks 2×),
 * the fundamental 0.02 st (0.08), cycle shape 0.991 on a 0.99 tone.
 *
 * What the tongue did before it stopped the air is rest on the reed. The
 * 1.5–5 kHz level (`upperRms`) starts down at 1.75 s, while the window level
 * is still steady, reaches 10 dB under the note's bright level at the bottom
 * of the dip and is back 11 dB above that 80 ms later, at the level it left,
 * on a note now 1.7× louder. That is the 2026-12-12 damped-reed V, and the
 * damped-reed tier refuses it by its own rule: the level dipped and came
 * back swelling, and "a tongue with a level dip is the envelope tier's".
 * Each tier held half the evidence, as the envelope and shape tiers did on
 * 2026-09-18. `dampsReed` is the envelope tier's fourth corroborator; the
 * ENV_DAMPED_DB block in note-segmenter.ts has the corpus margins.
 *
 * This export carries `upperRms` (it postdates 2026-12-12), so the saved
 * readings show the fix too.
 */
describe('pitch replay regression: Root Climb — a tongued Bb pair whose dip only the upper partials corroborate (concert F, 2026-12-16)', () => {
	const fixture = 'recordings/2026-12-16-root-climb';
	const take = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const { tempo, swing, transportSeconds, backingBleedOnsets } = take.context;
	const readings: PitchReading[] = take.detection.readings;
	/** The score the app would save for these notes against the take's phrase. */
	const score = (detected: DetectedNote[], scored: PitchReading[]) => runScorePipeline({
		detected, readings: scored, phrase: take.phrase, tempo, transportSeconds, swing
	}).chosen;
	/** Amplitude ratio in decibels. */
	const db = (x: number) => 20 * Math.log10(x);
	/** Upper median of a list. */
	const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

	/** Five of five, both Bbs, the repeat where the level comes back. */
	function expectBothBbs(detected: DetectedNote[], articulationOnsets: number[], scored: PitchReading[]) {
		expect(detected.map((n) => n.midi)).toEqual([65, 68, 70, 70, 72]);
		expect(articulationOnsets).toHaveLength(1);
		expect(articulationOnsets[0]).toBeCloseTo(1.93, 2);
		expect(detected[3].onsetTime).toBeCloseTo(1.93, 2);
		const result = score(detected, scored);
		expect(result).toMatchObject({ notesHit: 5, extrasCharged: 0, pitchAccuracy: 1 });
		expect(result.noteResults.some((nr) => nr.missed || nr.extra)).toBe(false);
		expect(result.overall).toBeGreaterThan(0.9);
	}

	it('the app saved one long Bb4 (4 of 5, 0.792)', () => {
		expect(take.flag.note).toMatch(/articulation between C and C was missed/i);
		expect(take.context.instrument.id).toBe('soprano-sax');
		expect(take.scoring.savedDetectedNotes.map((n: DetectedNote) => n.midi)).toEqual([65, 68, 70, 72]);
		expect(take.scoring.savedDetectedNotes[2].duration).toBeCloseTo(0.617, 3);
		expect(take.scoring.savedScore.notesHit).toBe(4);
		expect(take.scoring.savedScore.noteResults[3].missed).toBe(true);
		expect(take.scoring.savedScore.overall).toBeCloseTo(0.792, 3);
	});

	it('holds the evidence: a level dip that comes back louder, with no tongue noise, wobble or shape break', () => {
		const bb = readings.filter((r) => !r.warmup && r.midi === 70);
		/** The Bb's confident readings in [from, to) seconds. */
		const at = (from: number, to: number) => bb.filter((r) => r.time >= from && r.time < to);
		const before = at(1.69, 1.83);
		const dip = at(1.83, 1.94);
		const after = at(1.98, 2.06);
		expect(before).toHaveLength(8);
		expect(dip).toHaveLength(7);
		expect(after.length).toBeGreaterThanOrEqual(4);
		const level = median(before.map((r) => r.rms));
		// The floor falls under the envelope tier's 0.72; the window level
		// only to 0.80. No reading is lost.
		expect(Math.min(...dip.map((r) => r.rmsMin!)) / level).toBeCloseTo(0.585, 2);
		expect(Math.min(...dip.map((r) => r.rms)) / level).toBeCloseTo(0.80, 2);
		const times = at(1.6, 2.11).map((r) => r.time);
		expect(Math.max(...times.slice(1).map((t, i) => t - times[i]))).toBeLessThan(0.02);
		// It comes back at 1.7× the first Bb and holds.
		expect(median(after.map((r) => r.rms)) / level).toBeGreaterThan(1.7);
		// None of the three corroborators the tier had: tongue noise under 2×
		// the run, the fundamental inside 0.08 st, the cycle shape unbroken.
		const runHf = median(bb.map((r) => r.hfRms!));
		expect(Math.max(...dip.map((r) => r.hfRms!)) / runHf).toBeLessThan(1.3);
		const pitch = median(before.map((r) => r.midiFloat));
		expect(Math.max(...dip.map((r) => Math.abs(r.midiFloat - pitch)))).toBeLessThan(0.03);
		expect(Math.min(...dip.map((r) => r.shapeBreak!))).toBeGreaterThan(0.99);
	});

	it('holds the evidence: the upper partials fall before the level does, 10 dB in all, and come back', () => {
		const bb = readings.filter((r) => !r.warmup && r.midi === 70);
		/** The Bb's confident readings in [from, to) seconds. */
		const at = (from: number, to: number) => bb.filter((r) => r.time >= from && r.time < to);
		/** Median 1.5–5 kHz level of the readings, in dB. */
		const upper = (rs: PitchReading[]) => median(rs.map((r) => db(r.upperRms!)));
		const bright = upper(at(1.6, 1.69));
		const trough = Math.min(...at(1.83, 1.94).map((r) => db(r.upperRms!)));
		// Already 5.9 dB down by 1.82 s, over five readings whose window level
		// stays within 8% of the held note's.
		const leadIn = at(1.75, 1.83);
		const steady = median(at(1.6, 1.75).map((r) => r.rms));
		expect(leadIn).toHaveLength(5);
		expect(bright - db(leadIn[leadIn.length - 1].upperRms!)).toBeGreaterThan(5.5);
		for (const r of leadIn) expect(Math.abs(r.rms / steady - 1)).toBeLessThan(0.08);
		expect(bright - trough).toBeGreaterThan(10);
		// Back where it was, not brighter: the swell did not make this.
		const back = upper(at(1.96, 2.06));
		expect(back - trough).toBeGreaterThan(10);
		expect(Math.abs(back - bright)).toBeLessThan(1.5);
	});

	it('scores both Bbs from the saved readings', () => {
		const { rawWorkletOnsets, weakReadings } = take.detection;
		const { detected, articulationOnsets } = segmentPerformance({
			readings, duration: take.audio.duration, workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets, weakReadings
		});
		expectBothBbs(detected, articulationOnsets, readings);
		// The notes it already had are untouched.
		const saved: DetectedNote[] = take.scoring.savedDetectedNotes;
		expect(detected[0]).toEqual(saved[0]);
		expect(detected[1]).toEqual(saved[1]);
		expect(detected[2].onsetTime).toBe(saved[2].onsetTime);
		expect(detected[4].midi).toBe(saved[3].midi);
		expect(detected[4].onsetTime).toBe(saved[3].onsetTime);
	});

	it.each([false, true])('scores both Bbs from the WAV (live clock %s)', async (live) => {
		const { trimmed, articulationOnsets, detected } = await replayEarTrainingTake(
			`${fixture}.wav`, transportSeconds, tempo, { live, bleedOnsets: backingBleedOnsets }
		);
		expect(trimmed.offset).toBeCloseTo(take.audio.captureTrimSeconds + (live ? 4096 / 44100 : 0), 3);
		expectBothBbs(detected, articulationOnsets, trimmed.readings);
	});
});

/**
 * Honeysuckle Rose, lick practice (continuous, any octave), tenor, concert
 * F, 165 BPM, backing on (2026-12-18).
 *
 * C4 · Bb3 · D3 · F3 · A3, saved 3 of 5 (0.584): the Bb ran 0.46 s through
 * the D's and the F's time. Two days after the take above, the same lick a
 * minor third down, and another note lost.
 *
 * The F is read by the code since: four confident frames, a note at every
 * frame phase. The D is a soft eighth of about 0.1 s, a quarter of the
 * level of the notes around it. At three frame phases of five it holds two
 * confident frames with a weak one either side, which is a ghost's shape
 * and not a note's. The ghost pass did not take it. It judged one plateau
 * to a hole, the longest, and here the longest is the Bb dying away through
 * six weak frames (57.3 to 57.75): too near the Bb to be a ghost, rightly.
 * The D's three frames behind it were never looked at. `findGhostPlateaus`
 * now offers every plateau of a hole, longest first, none sharing a frame
 * with another, so a refused plateau is refused whole.
 *
 * Both corpora at five frame phases, each take on its own path: only this
 * take changes, at those three phases. It reads 5 of 5 at all five, the D
 * as a ghost in the line's register (D4) at three and as a D3 at two; any
 * octave counts here.
 */
describe('pitch replay regression: Honeysuckle Rose — a soft D behind the dying Bb (concert F, lick practice, 2026-12-18)', () => {
	const fixture = 'recordings/2026-12-18-honeysuckle-rose';
	const take = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const { tempo, swing, transportSeconds, backingBleedOnsets } = take.context;
	const tenor = INSTRUMENTS['tenor-sax'];
	const ANALYSER_WINDOW = 4096 / 44100;
	const phrase: Phrase = {
		id: take.context.phraseId,
		name: take.context.phraseName,
		timeSignature: [4, 4],
		key: take.context.concertKey,
		// The export of a lick-practice take names no phrase; the saved score's rows hold its notes.
		notes: take.scoring.savedScore.noteResults.filter((r: { extra?: boolean }) => !r.extra).map((r: { expected: Phrase['notes'][number] }) => r.expected),
		harmony: [],
		difficulty: { level: 30, pitchComplexity: 30, rhythmComplexity: 20, lengthBars: 1 },
		category: 'ii-V-I-major',
		tags: [],
		source: 'user'
	};
	/** Score the detected notes using the saved lick practice settings. */
	const score = (detected: DetectedNote[]) => runScorePipeline({
		detected, phrase, tempo, transportSeconds, swing, bleedFilterEnabled: false, octaveInsensitive: true
	}).chosen;

	/** The lick-practice close path over the recording, its first frame `skip` samples in. */
	async function closePath(skip: number) {
		const wav = loadWavFixture(`${fixture}.wav`);
		const raw = await replayFromAudioBuffer(
			makeFakeAudioBuffer(wav.channel.subarray(skip), wav.sampleRate),
			{ lockBands: harmonicLockBandsFor(tenor) }
		);
		const by = skip / wav.sampleRate + ANALYSER_WINDOW;
		/** Move the reading to the capture clock while keeping feature offsets relative to it. */
		const restamp = (r: PitchReading): PitchReading => ({
			...r,
			time: r.time + by,
			...(r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
			...(r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
		});
		const readings = raw.readings.map(restamp);
		const { detected } = segmentPerformance({
			readings,
			duration: durationThroughLastReading(readings),
			workletOnsets: raw.onsets.map((t) => t + skip / wav.sampleRate),
			bleedOnsets: backingBleedOnsets,
			weakReadings: raw.weakReadings.map(restamp),
			instrument: tenor
		});
		return { detected, readings, weak: raw.weakReadings.map(restamp) };
	}

	it('was saved 3 of 5: the Bb through the D\'s and the F\'s time', () => {
		expect(take.context.source).toBe('lick-practice');
		expect(phrase.notes.map((n) => n.pitch)).toEqual([60, 58, 50, 53, 57]);
		const saved: DetectedNote[] = take.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([60, 58, 57]);
		expect(saved[1].duration).toBeGreaterThan(0.45);
		expect(take.scoring.savedScore.notesHit).toBe(3);
		expect(take.scoring.savedScore.overall).toBeCloseTo(0.5835, 4);
	});

	it('the D is two confident frames a quarter as loud as the Bb, behind six weak frames of the Bb dying', async () => {
		const { readings, weak } = await closePath(0);
		const d = readings.filter((r) => r.midi === 50);
		expect(d).toHaveLength(2);
		const bb = readings.filter((r) => r.midi === 58);
		expect(Math.max(...d.map((r) => r.rms)) / Math.max(...bb.map((r) => r.rms))).toBeLessThan(0.3);
		// Between the Bb's last confident frame and the D's first.
		const tail = weak.filter((r) => r.time > bb[bb.length - 1].time && r.time < d[0].time && r.midiFloat > 57 && r.midiFloat < 58);
		expect(tail.length).toBeGreaterThanOrEqual(5);
	});

	it.each([0, 147, 294, 441, 588])('reads all five notes with the first frame %i samples in', async (skip) => {
		const { detected } = await closePath(skip);
		expect(detected.map((n) => n.midi % 12)).toEqual([0, 10, 2, 5, 9]);
		const result = score(detected);
		expect(result.notesHit).toBe(5);
		expect(result.extrasCharged).toBe(0);
		expect(result.overall).toBeGreaterThan(0.9);
	});

	it('the D is a ghost in the line\'s register where it holds two confident frames, a note where it holds three', async () => {
		const ghosted = (await closePath(0)).detected[2];
		expect(ghosted.ghost).toBe(true);
		expect(ghosted.midi).toBe(62);
		const played = (await closePath(294)).detected[2];
		expect(played.ghost).toBeUndefined();
		expect(played.midi).toBe(50);
	});
});

/**
 * Honeysuckle Rose, Deep Practice, concert Ab on Bb tenor, 166 BPM, swing
 * 0.64, backing on, speaker reduction on (2026-12-16 export, played
 * 2026-12-15). Continuous mode, so any octave of the right note counts.
 *
 * Eb4 · Db4 · F3 · Ab3 as eighths, then C4 (written F · Eb · G · Bb · D).
 * The app saved Eb4 (0.48 s) · F3 · F#4 (81 ms) · Ab4 · C4: 3 of 5, 0.671
 * "fair", with the F paired to the Db's slot and the F#4 sliver to the F's.
 *
 * The Db is in the recording. It is a soft passing note slurred from the Eb,
 * a third of its level and about 90 ms long: through its body 46 ms windows
 * put the fundamental at 279–280 Hz, 11–16 cents over Db4. The detector's
 * window is 93 ms, as long as the note, so every frame of the Db also holds
 * the end of the Eb's glide or the note's own dying rise, and the frames read
 * 61.38–61.67: on the rounding boundary between Db and D. Which side each
 * frame rounds to depends on where the frame falls. The live frames read
 * 61.59 · 61.45 · 61.40 · 61.55 · 61.53, by rounding 62 · 61 · 61 · 62 · 62,
 * so no MIDI held the three frames `splitByPitchChange` asks of a pitch
 * change, the Eb's segment kept all five and the Db was never a note. The
 * same recording replayed from its first sample reads 62 · 61 · 61 · 61 · 61
 * and scores 5 of 5: across 21 frame phases 10 lose the Db.
 *
 * Fixed in the segmenter (`settleBoundaryRuns`): three or more frames in a
 * row within 0.15 st of one rounding boundary, after a note that is neither
 * of its two semitones, are one pitch, on the semitone farther from the note
 * they left, because what the long window blends in is that note.
 *
 * At 4 more of the 21 phases the Db was heard and folded to Db3. The band was
 * playing: about 0.13 of the soft Db's own two partials sat in the 426 Hz
 * bin, 1.5 times its pitch, with nothing at 142 Hz, and the octave-up test
 * read that bin as the third partial of a note an octave down. Any octave
 * counts in this mode, so it cost this take nothing; in ear training it is a
 * wrong note. Fixed in `isOctaveUpLock`: a lock has a fundamental an octave
 * down (OCTAVE_UP_FUNDAMENTAL_FLOOR).
 *
 * Still open, and pinned below: the Ab3 is read as Ab4 on every frame. Its
 * 415 Hz partial carries the note, with the fundamental at 0.04–0.10 of it,
 * and the odd-partial rank sits at 0.10–0.15 around the 0.12 the test asks,
 * so 3 or 4 of its 9 frames are flagged and the 60% vote never forms.
 *
 * Lick practice scores its live readings and the export keeps only their
 * time, pitch and level, so the saved-readings path can show the flicker and
 * the saved score, not the fix. The fix is held on the recording, at every
 * frame phase.
 */
describe('pitch replay regression: Honeysuckle Rose — a slurred Db on the rounding boundary never held one MIDI (concert Ab, 2026-12-16)', () => {
	const fixture = 'recordings/2026-12-16-honeysuckle-rose';
	const take = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const { tempo, swing, transportSeconds, backingBleedOnsets } = take.context;
	const tenor = INSTRUMENTS['tenor-sax'];
	/** Seconds from a replay reading's window start to its end. */
	const ANALYSER_WINDOW = 4096 / 44100;
	/** Samples between two detector frames at 44.1 kHz. */
	const HOP = 735;

	const phrase: Phrase = {
		id: 'user-1775696356551-tiq6_Ab',
		name: 'Honeysuckle Rose',
		timeSignature: [4, 4],
		key: 'Ab',
		notes: [63, 61, 53, 56, 60].map((pitch, i) =>
			i < 4
				? { pitch, duration: [1, 8] as [number, number], offset: [i, 8] as [number, number] }
				: { pitch, duration: [1, 2] as [number, number], offset: [1, 2] as [number, number] }
		),
		harmony: [],
		difficulty: { level: 30, pitchComplexity: 30, rhythmComplexity: 20, lengthBars: 1 },
		category: 'ii-V-I-major',
		tags: [],
		source: 'user'
	};

	/** The score the session saves for these notes: continuous mode, any octave. */
	const score = (detected: DetectedNote[], readings?: PitchReading[]) => runScorePipeline({
		detected, readings, phrase, tempo, transportSeconds, swing, bleedFilterEnabled: false, octaveInsensitive: true
	}).chosen;

	/**
	 * The lick-practice close path over the recording: no trim, the window
	 * segmented through its last reading, the backing's transients as bleed
	 * evidence, the tenor's lock bands and range. `skip` drops that many
	 * samples before the first frame, which moves every frame by the same
	 * fraction of a hop: the live detector's frames fall wherever the display
	 * refresh puts them. `live` stamps each frame at its window end.
	 */
	async function closePath(skip: number, opts: { live?: boolean; onsets?: boolean } = {}) {
		const { live = true, onsets = true } = opts;
		const wav = loadWavFixture(`${fixture}.wav`);
		const raw = await replayFromAudioBuffer(
			makeFakeAudioBuffer(wav.channel.subarray(skip), wav.sampleRate),
			{ lockBands: harmonicLockBandsFor(tenor) }
		);
		const by = skip / wav.sampleRate + (live ? ANALYSER_WINDOW : 0);
		/** Move a reading to the close path's clock, its in-window offsets with it. */
		const restamp = (r: PitchReading): PitchReading => ({
			...r,
			time: r.time + by,
			...(live && r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
			...(live && r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
		});
		const readings = raw.readings.map(restamp);
		const { detected } = segmentPerformance({
			readings,
			duration: durationThroughLastReading(readings),
			workletOnsets: onsets ? raw.onsets.map((t) => t + skip / wav.sampleRate) : [],
			bleedOnsets: backingBleedOnsets,
			weakReadings: raw.weakReadings.map(restamp),
			instrument: tenor
		});
		return { detected, readings, score: score(detected, readings) };
	}

	it('the app saved the Eb through the Db\'s time and no Db (3 of 5, 0.671)', () => {
		expect(take.context.source).toBe('lick-practice');
		expect(take.context.instrument.id).toBe('tenor-sax');
		const saved: DetectedNote[] = take.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([63, 53, 66, 68, 60]);
		expect(saved[0].duration).toBeCloseTo(0.482, 3);
		// One onset, at the Eb: everything after it rides on the pitch-change rule.
		expect(take.captureTiming.liveOnsets).toHaveLength(1);
		const rescored = score(saved);
		expect(rescored.notesHit).toBe(3);
		expect(rescored.overall).toBeCloseTo(take.scoring.savedScore.overall, 12);
		/** The result for the written note at a pitch. */
		const row = (pitch: number) => rescored.noteResults.find((r) => !r.extra && r.expected.pitch === pitch)!;
		expect(row(61).detected?.midi).toBe(53);
		expect(row(53).detected?.midi).toBe(66);
	});

	it('holds the evidence: the live frames of the Db sit on the Db–D boundary and round 62 · 61 · 61 · 62 · 62', () => {
		const live: [number, number, number][] = take.captureTiming.liveReadings;
		const db = live.filter(([time]) => time > 0.48 && time < 0.57);
		expect(db).toHaveLength(5);
		expect(db.map(([, pitch]) => Math.round(pitch))).toEqual([62, 61, 61, 62, 62]);
		for (const [, pitch] of db) expect(Math.abs(pitch - 61.5)).toBeLessThan(0.15);
		// A third of the Eb's level, and no frame lost between the two.
		const eb = Math.max(...live.filter(([time]) => time < 0.48).map(([, , rms]) => rms));
		expect(Math.max(...db.map(([, , rms]) => rms)) / eb).toBeLessThan(0.4);
		const times = live.filter(([time]) => time > 0.2 && time < 0.57).map(([time]) => time);
		expect(Math.max(...times.slice(1).map((t, i) => t - times[i]))).toBeLessThan(0.035);
	});

	it('holds the evidence: the Db is in the recording, 11–16 cents sharp through its body', () => {
		const wav = loadWavFixture(`${fixture}.wav`);
		/** The fundamental in 250–330 Hz whose first four partials carry most, over 46 ms from `time`. */
		const fundamentalAt = (time: number) => {
			const start = Math.round(time * wav.sampleRate);
			const window = wav.channel.subarray(start, start + 2048);
			let best = 0;
			let bestHz = 0;
			for (let hz = 250; hz <= 330; hz += 0.25) {
				let sum = 0;
				for (let k = 1; k <= 4; k++) sum += goertzelMagnitude(window, hz * k, wav.sampleRate);
				if (sum > best) { best = sum; bestHz = hz; }
			}
			return 69 + 12 * Math.log2(bestHz / 440);
		};
		for (const time of [0.405, 0.42, 0.435, 0.45]) {
			const pitch = fundamentalAt(time);
			expect(pitch).toBeGreaterThan(61.1);
			expect(pitch).toBeLessThan(61.17);
		}
		// The Eb before it, for scale.
		expect(fundamentalAt(0.3)).toBeCloseTo(62.98, 1);
	});

	it('hears the Db at every frame phase, in its own octave (five of five)', async () => {
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected, score: result } = await closePath(skip);
			expect(detected.slice(0, 3).map((n) => n.midi), `phase ${skip}`).toEqual([63, 61, 53]);
			expect(detected[detected.length - 1].midi, `phase ${skip}`).toBe(60);
			expect(detected[1].onsetTime, `phase ${skip}`).toBeGreaterThan(0.48);
			expect(detected[1].onsetTime, `phase ${skip}`).toBeLessThan(0.53);
			// Measured, not snapped: 38–50 cents over the Db.
			expect(detected[1].cents, `phase ${skip}`).toBeGreaterThanOrEqual(38);
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 5, extrasCharged: 0, pitchAccuracy: 1 });
			expect(result.overall, `phase ${skip}`).toBeGreaterThan(0.9);
		}
	}, 60_000);

	it('holds the evidence: the Db\'s frames carry another sound at 1.5 times their pitch and nothing an octave down', async () => {
		// The phase that flagged three of the note's frames and folded it to Db3.
		const { readings } = await closePath(350, { live: false });
		const wav = loadWavFixture(`${fixture}.wav`);
		const db = readings.filter((r) => r.time > 0.4 && r.time < 0.45);
		expect(db).toHaveLength(3);
		for (const r of db) {
			const start = Math.round(r.time * wav.sampleRate);
			const window = wav.channel.subarray(start, start + 4096);
			/** Magnitude at `k` times the frame's pitch, against the pitch and its octave. */
			const share = (k: number) =>
				goertzelMagnitude(window, r.frequency * k, wav.sampleRate) /
				(goertzelMagnitude(window, r.frequency, wav.sampleRate) + goertzelMagnitude(window, r.frequency * 2, wav.sampleRate));
			// Over the odd test's 0.12, nearly all of it in the one bin.
			expect(share(1.5) + share(2.5)).toBeGreaterThan(0.12);
			expect(share(2.5)).toBeLessThan(0.025);
			expect(share(0.5)).toBeLessThan(0.01);
			expect(r.octaveUp).toBeUndefined();
		}
	});

	// The Ab3's odd partials rank 0.10–0.15 against the odd test's 0.12 line,
	// so 3 or 4 of its 9 frames were flagged and the note stayed Ab4. The
	// series test, which reads the fundamental with them, stopped at 370 Hz
	// and this note reads at 415. It was left on 2026-12-16 because lowering
	// either line also reached two notes of the recorder corpus that looked
	// genuine (Sonny Stitt - Indiana's A4, Wail's opening Ab); by their takes'
	// written lines both are the low note. Since 2026-12-19 the series test
	// reads a saxophone's whole band (`LockBand.seriesMaxFrequency`) and flags
	// six of the nine at three frame phases of five, which is the vote.
	it('reads the Ab in its own octave at three frame phases of five', async () => {
		for (const skip of [0, 294, 441]) {
			const { detected } = await closePath(skip);
			expect(detected.map((n) => n.midi), `phase ${skip}`).toEqual([63, 61, 53, 56, 60]);
		}
	}, 60_000);

	// OPEN. The note is nine frames with the band under it. Its first two and
	// its last two read the series no clearer than an attack does, so six
	// flagged frames is the most it gives, and at these phases it gives five.
	// The form of the test that flagged seven folded a genuine opening G4 in
	// two other takes (see OCTAVE_UP_SERIES_HIGH_RANK).
	for (const skip of [147, 588]) {
		it.fails(`and at phase ${skip} the vote is one frame short: still Ab4`, async () => {
			const { detected } = await closePath(skip);
			expect(detected.map((n) => n.midi)).toEqual([63, 61, 53, 56, 60]);
		});
	}

	it('and on the replay clock, as the diagnostics page replays it', async () => {
		for (const skip of [0, 140, 455]) {
			const { score: result } = await closePath(skip, { live: false });
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 5, extrasCharged: 0 });
		}
	});

	it('and with no worklet onset, where every MIDI change is an onset', async () => {
		for (const skip of [0, 140, 455]) {
			const { score: result } = await closePath(skip, { onsets: false });
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 5, extrasCharged: 0 });
		}
	});
});

/**
 * "Sharp 9 Flat 9 Dom" (a user lick), Deep Practice, concert E on Bb tenor,
 * 148 BPM, swing 0.64, backing on (2026-12-19 export, played 2026-12-18).
 * Continuous mode, so any octave of the right note counts.
 *
 * D C D C D C B A as eighths, then G#: the lick of the 2026-09-16 take above,
 * with the three off-beat Cs ghosted again. Saved 5 of 9 (0.626 "fair"): D ·
 * C# (46 ms) · D (0.74 s) · C# · B · A · G#, with the second C and the third
 * D missed and the other two Cs scored as wrong notes.
 *
 * All nine notes are in the recording. In 20 ms windows the Cs sit at 271 Hz
 * (C + 61 cents, 0.47–0.52 s), 269 Hz (C + 51, 0.875–0.93 s) and 267 Hz
 * (C + 38, 1.225–1.32 s): half-fingered, 6–9 dB under the Ds. The first two
 * are about 100 ms from leaving the D to being back on it, as long as the
 * 93 ms analyser window, so every frame of them also holds a D and they read
 * as a V: two to four frames at 60.7–61.4 behind a hole of weak ones, then
 * the climb back. Where the analysis frames fell decided the rest. The same
 * recording at five frame phases read 6, 2, 5, 5 and 6 of 9; the third
 * (294 samples in) is the saved result to the note.
 *
 * Two faults.
 *
 * The dips. Three confident frames of a dip that slid more than
 * PITCH_HOLD_SPAN (60.86 · 60.92 · 61.34 live, on the second C) are "a pitch
 * passing through" to the pitch-change rule, and two are not a note at all;
 * the ghost pass asks a plateau, and a V has none. So the Ds either side
 * joined across the dip: a 0.74 s D saved, a 1.08 s one at phase 147. But a
 * pitch that leaves a note and comes back to the SAME note passed through
 * nothing. `findNeighbourDips`: in a hole between two stretches of one note,
 * three frames in a row (weak, or confident and never held) that sit off the
 * note on one side are a neighbour tone at their median. Both corpora at five
 * phases hold such a run in two takes, this one and the 2026-09-16 one, on
 * the same Cs; every other candidate is two frames.
 *
 * The third C. It runs on to a B, so it is long enough to read: 60.39–60.58
 * on every frame at every phase, within 0.1 st of the C/C# rounding line.
 * Rounded frame by frame that is 61 · 61 · 60 · 60 · 61 · 61 · 61 · 60, and
 * the three 61s in a row stood as a C# with the frames before them left in
 * the D. `settleBoundaryRuns` already gives such a run one MIDI, the one
 * farther from the note it left, but stepped aside when three of its frames
 * in a row rounded alike. Inside a run that is all within 0.15 st of the line
 * that is rounding, not a pitch held.
 *
 * What the fix cannot change: the first two Cs still score as wrong notes.
 * Their frames read 60.8–61.1 and the samples say C + 61 and C + 51 cents, so
 * the nearest semitone is C# for one and a coin toss for the other, and a
 * ghost gets no pitch allowance (Andy, 2026-09-16). 7 of 9 at every phase,
 * 0.842–0.848.
 *
 * A third thing, after the line and never charged: the saved notes end in a
 * G#2, 0.6 s long. The last G#3 reads on its 416 Hz 2nd harmonic and folds
 * onto G#3, rightly. Its last three or four frames read 208 Hz, the
 * fundamental itself, and two or three of them are flagged as a lock as well
 * (9–18 dB down, the band playing), so they were folded a second octave, and
 * as the last piece of its segment the fragment ran to the next note. Frames
 * that follow a folded lock, read the pitch it was folded onto, carry fewer
 * flags and only fall are that note's release (`isLockRelease`).
 *
 * Lick practice scores its live readings and the export keeps only their
 * time, pitch and level, so the saved-readings path shows the saved score and
 * the fix is held on the recording.
 */
describe('pitch replay regression: Sharp 9 Flat 9 Dom — ghosted Cs that dip from a D and return to it (concert E, lick practice, 2026-12-19)', () => {
	const fixture = 'recordings/2026-12-19-sharp-9-flat-9-dom';
	const take = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const { tempo, swing, transportSeconds, backingBleedOnsets } = take.context;
	const tenor = INSTRUMENTS['tenor-sax'];
	const ANALYSER_WINDOW = 4096 / 44100;
	const PHASES = [0, 147, 294, 441, 588];
	const phrase: Phrase = {
		id: take.context.phraseId,
		name: take.context.phraseName,
		timeSignature: [4, 4],
		key: take.context.concertKey,
		// The export of a lick-practice take names no phrase; the saved score's rows hold its notes.
		notes: take.scoring.savedScore.noteResults.filter((r: { extra?: boolean }) => !r.extra).map((r: { expected: Phrase['notes'][number] }) => r.expected),
		harmony: [],
		difficulty: { level: 30, pitchComplexity: 30, rhythmComplexity: 20, lengthBars: 2 },
		category: 'ii-V-I-major',
		tags: [],
		source: 'user'
	};
	/** Score the detected notes with the take's own lick-practice settings. */
	const score = (detected: DetectedNote[]): ReturnType<typeof runScorePipeline>['chosen'] => runScorePipeline({
		detected, phrase, tempo, transportSeconds, swing, bleedFilterEnabled: false, octaveInsensitive: true
	}).chosen;

	/** The lick-practice close path over the recording, its first frame `skip` samples in. */
	async function closePath(skip: number): Promise<{ detected: DetectedNote[]; readings: PitchReading[]; weak: PitchReading[] }> {
		const wav = loadWavFixture(`${fixture}.wav`);
		const raw = await replayFromAudioBuffer(
			makeFakeAudioBuffer(wav.channel.subarray(skip), wav.sampleRate),
			{ lockBands: harmonicLockBandsFor(tenor) }
		);
		const by = skip / wav.sampleRate + ANALYSER_WINDOW;
		/** Move a frame onto the capture clock, stamped at its window end as the live detector stamps it. */
		const restamp = (r: PitchReading): PitchReading => ({
			...r,
			time: r.time + by,
			...(r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
			...(r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
		});
		const readings = raw.readings.map(restamp);
		const weak = raw.weakReadings.map(restamp);
		const { detected } = segmentPerformance({
			readings,
			duration: durationThroughLastReading(readings),
			workletOnsets: raw.onsets.map((t) => t + skip / wav.sampleRate),
			bleedOnsets: backingBleedOnsets,
			weakReadings: weak,
			instrument: tenor
		});
		return { detected, readings, weak };
	}
	/** The line: what was detected up to the end of the G#, the tail of the recording left out. */
	const line = (detected: DetectedNote[]): DetectedNote[] => detected.filter((n) => n.onsetTime < 2.4);

	it('was saved 5 of 9: a C and a D missed, two Cs read as C#', () => {
		expect(take.context.source).toBe('lick-practice');
		expect(phrase.notes.map((n) => n.pitch)).toEqual([62, 60, 62, 60, 62, 60, 59, 57, 56]);
		const saved: DetectedNote[] = take.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([62, 61, 62, 61, 59, 57, 56, 44]);
		// The D that swallowed the second C and the D after it.
		expect(saved[2].duration).toBeGreaterThan(0.7);
		// The third C, voted C# from frames that averaged 60.55.
		expect(saved[3].cents).toBe(-45);
		const rows = take.scoring.savedScore.noteResults.filter((r: { extra?: boolean }) => !r.extra);
		expect(rows.map((r: { missed: boolean }) => r.missed)).toEqual([false, false, false, true, true, false, false, false, false]);
		expect(take.scoring.savedScore.notesHit).toBe(5);
		expect(take.scoring.savedScore.overall).toBeCloseTo(0.626, 3);
	});

	it('the live frames of the second C slid 0.48 st in three frames, and the third C sat on the rounding line', () => {
		// [time, pitch, level], all the export keeps of a lick-practice take's frames.
		const live: [number, number, number][] = take.captureTiming.liveReadings;
		const second = live.filter(([t]) => t > 0.94 && t < 0.99).map(([, pitch]) => pitch);
		expect(second.map(Math.round)).toEqual([61, 61, 61]);
		expect(Math.max(...second) - Math.min(...second)).toBeGreaterThan(0.4);
		const third = live.filter(([t]) => t > 1.27 && t < 1.37).map(([, pitch]) => pitch);
		expect(third.map(Math.round)).toEqual([61, 60, 60, 61, 61, 61]);
		for (const pitch of third) expect(Math.abs(pitch - 60.5)).toBeLessThan(0.1);
	});

	it.each(PHASES)('the third C reads within 0.15 st of the rounding line on six frames or more, the first frame %i samples in', async (skip) => {
		const { readings } = await closePath(skip);
		const c = readings.filter((r) => r.time > 1.27 && r.time < 1.4 && Math.abs(r.midiFloat - 60.5) <= 0.15);
		expect(c.length).toBeGreaterThanOrEqual(6);
		expect(new Set(c.map((r) => r.midi))).toEqual(new Set([60, 61]));
	});

	it.each(PHASES)('reads all nine notes with the first frame %i samples in (before: 6, 2, 5, 5 and 6 of 9)', async (skip) => {
		const { detected } = await closePath(skip);
		expect(line(detected).map((n) => n.midi % 12)).toEqual([2, 1, 2, 1, 2, 0, 11, 9, 8]);
		const result = score(detected);
		const rows = result.noteResults.filter((r) => !r.extra);
		for (const row of rows) expect(row.missed).toBe(false);
		// The first two Cs as measured, a semitone sharp by their frames; the third a C.
		expect(rows.filter((r) => r.expected.pitch === 60).map((r) => r.pitchScore)).toEqual([0, 0, 1]);
		expect(result.notesHit).toBe(7);
		expect(result.extrasCharged).toBe(0);
		// Measured 0.842–0.848 across the five phases.
		expect(result.overall).toBeGreaterThan(0.8);
		expect(result.grade).toBe('good');
	});

	it.each(PHASES)('no D runs through a C\'s time, the first frame %i samples in (saved: 0.74 s; at phase 147: 1.08 s)', async (skip) => {
		const { detected } = await closePath(skip);
		for (const d of line(detected).filter((n) => n.midi === 62)) expect(d.duration).toBeLessThan(0.45);
	});

	it.each(PHASES)('the last G# ends as a G#: no G#2 from its release, the first frame %i samples in (saved: a 0.6 s G#2)', async (skip) => {
		const { detected, readings } = await closePath(skip);
		// The evidence: after the frames on the 2nd harmonic, three or four on
		// the fundamental itself, most of them flagged as a lock.
		const release = readings.filter((r) => r.time > 2.5 && r.time < 2.65 && r.midi === 56);
		expect(release.length).toBeGreaterThanOrEqual(3);
		expect(release.filter((r) => r.octaveUp).length).toBeGreaterThanOrEqual(2);
		for (const r of release) expect(Math.round(12 * Math.log2(r.frequency / 440) + 69)).toBe(56);
		expect(detected.some((n) => n.midi === 44)).toBe(false);
		expect(detected.filter((n) => n.midi === 56)).toHaveLength(1);
	});

	it('the third C is one note from its first frame on the line, not a C# from its fifth', async () => {
		// Phase 294 is the saved take: 61 · 61 · 60 · 60 · 61 · 61 · 61 · 60, a C# at 1.333 s.
		const { detected, readings } = await closePath(294);
		const c = line(detected)[5];
		expect(c.midi).toBe(60);
		expect(c.ghost).toBeUndefined();
		const first = readings.find((r) => r.time > 1.27 && Math.abs(r.midiFloat - 60.5) <= 0.15)!;
		expect(c.onsetTime).toBeCloseTo(first.time, 5);
		// Kept as measured: 45–55 cents over the C.
		expect(c.cents).toBeGreaterThanOrEqual(40);
		expect(c.cents).toBeLessThanOrEqual(60);
	});
});

/**
 * The harmonic-lock bands come from the instrument (2026-12-16).
 *
 * Until then the octave-up and twelfth-up tests read fixed bands, measured on
 * tenor takes and applied to every instrument. `harmonicLockBandsFor` derives
 * them from the horn: a lock must be a harmonic of a note it has. Every app
 * path that listens to a player passes the bands; the blocks above replay
 * without them, as an export with no instrument would.
 *
 * Two things are held here over every take whose export names an instrument.
 * The name is a label, not a record: these exports were made before a take
 * stored its instrument (`instrumentSource`), so it is the one selected when
 * the take was exported. The
 * notes are the same with the bands as without, so no correction the corpus
 * relies on is lost. And no frame is flagged where the fold would leave the
 * horn: 12 takes lose such flags (attack and release frames; Blue Note
 * Step-Up's release-tail G3 on soprano, which the fixed band folded to G2,
 * goes from 15 flagged frames to 2).
 */
describe('pitch replay: every take reads the same notes under the lock bands of the instrument its export names (2026-12-16)', () => {
	const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'recordings');
	const takes = readdirSync(dir)
		.filter((name) => name.endsWith('.json') && existsSync(resolve(dir, name.replace(/\.json$/, '.wav'))))
		.sort()
		.flatMap((name) => {
			const json = JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
			const id: string | undefined = json.context?.instrument?.id;
			return id && isInstrumentId(id) ? [{ name: name.replace(/\.json$/, ''), json, instrument: INSTRUMENTS[id] }] : [];
		});

	it('covers the tenor and the soprano takes', () => {
		expect(takes.length).toBeGreaterThanOrEqual(58);
		expect(takes.filter((t) => t.json.context.instrument.id === 'soprano-sax').length).toBeGreaterThanOrEqual(6);
		expect(takes.filter((t) => t.json.context.instrument.id === 'tenor-sax').length).toBeGreaterThanOrEqual(50);
	});

	it('finds the same notes, and flags no frame whose fold would leave the horn', async () => {
		let takesThatLostFlags = 0;
		for (const take of takes) {
			const wav = loadWavFixture(`recordings/${take.name}.wav`);
			const ctx = take.json.context;
			const bands = harmonicLockBandsFor(take.instrument);
			const lowest = 440 * 2 ** ((take.instrument.concertRangeLow - 0.5 - 69) / 12);
			/** The take's notes, as the scoring path finds them, with or without the bands. */
			const run = async (lockBands?: typeof bands) => {
				const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate), { lockBands });
				const trimmed = trimToPerformance(raw.readings, raw.onsets, raw.duration, undefined, raw.weakReadings);
				const bleedOnsets: number[] | undefined = ctx.backingBleedOnsets ??
					(ctx.transportSeconds != null && ctx.tempo
						? getMetronomeBleedOnsets(ctx.transportSeconds, ctx.tempo, trimmed.duration)
						: undefined);
				const { detected } = segmentPerformance({
					readings: trimmed.readings, duration: trimmed.duration, workletOnsets: trimmed.workletOnsets,
					bleedOnsets, weakReadings: trimmed.weakReadings, instrument: take.instrument
				});
				return { raw, notes: detected.map((n) => `${n.midi}@${n.onsetTime.toFixed(3)}+${n.duration.toFixed(3)}`) };
			};
			// The widest band, reading the series as far up as the instrument's
			// does (2026-12-19): the instrument's band is then that band made
			// narrower, and narrowing may only drop flags. With no instrument at
			// all the series test stops at 370 Hz, and a tenor's Ab3 stays Ab4.
			const widest = {
				...DEFAULT_HARMONIC_LOCK_BANDS,
				octaveUp: { ...DEFAULT_HARMONIC_LOCK_BANDS.octaveUp, seriesMaxFrequency: bands.octaveUp.seriesMaxFrequency }
			};
			const fixed = await run(widest);
			const own = await run(bands);
			expect(own.notes, take.name).toEqual(fixed.notes);
			for (const r of own.raw.readings) {
				if (r.octaveUp) expect(r.frequency / 2, `${take.name} octave fold at ${r.time}`).toBeGreaterThanOrEqual(lowest);
				if (r.twelfthUp) expect(r.frequency / 3, `${take.name} twelfth fold at ${r.time}`).toBeGreaterThanOrEqual(lowest);
			}
			/** How many frames carry either lock flag. */
			const flags = (readings: PitchReading[]) => readings.filter((r) => r.octaveUp || r.twelfthUp).length;
			expect(flags(own.raw.readings), take.name).toBeLessThanOrEqual(flags(fixed.raw.readings));
			if (flags(own.raw.readings) < flags(fixed.raw.readings)) takesThatLostFlags++;
		}
		expect(takesThatLostFlags).toBeGreaterThanOrEqual(10);
	}, 180_000);

	it('keeps the soprano Ab4s\' flags and drops the release-tail G3\'s', async () => {
		const soprano = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']);
		/** A take's raw readings under the soprano's bands. */
		const readingsOf = async (name: string) => {
			const wav = loadWavFixture(`recordings/${name}.wav`);
			return (await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate), { lockBands: soprano })).readings;
		};
		const cry = await readingsOf('2026-12-16-reach-for-the-high-cry');
		const ab = cry.filter((r) => r.frequency > 825 && r.frequency < 850);
		expect(ab.filter((r) => r.octaveUp).length / ab.length).toBeGreaterThan(0.9);
		// Blue Note Step-Up: 14 frames of G3 (196 Hz) on the D5's release, 12 of
		// them flagged by the fixed band and folded to G2. A soprano has no G2.
		const stepUp = await readingsOf('2026-12-14-blue-note-step-up');
		expect(stepUp.filter((r) => r.octaveUp && r.frequency < 250)).toEqual([]);
	});
});

/**
 * Wouldn't It Be Loverly, lick practice (continuous, any octave), concert Ab
 * on Bb tenor, 154 BPM, swing 0.64, backing on (2026-12-19 export, played
 * 2026-12-18).
 *
 * Eb4 · F4 · Eb4 as a triplet, then D4 · Eb4 · G4 · F4 · Eb4 · Db4 as
 * eighths and a C4. The app saved Eb4 (0.50 s) · D4 · Eb4 · G4 · F4 · Eb4 ·
 * C4: 7 of 10, 0.667 "fair", with the triplet's F and its second Eb and the
 * Db all missed.
 *
 * All ten notes are in the recording. Two of them are shorter than the
 * detector's 93 ms window. The F is about 65 ms long, a flick between two
 * Ebs; the Db about 90 ms and soft, 0.6 of the Eb's level. A note that short
 * never fills a frame, so every frame that holds it holds its neighbours as
 * well and reads a blend. Through the F the live frames read 63.77 · 64.42 ·
 * 64.65 · 64.87 and then lost the pitch for 70 ms: two frames round to F
 * where the pitch-change rule asks three, and none reads the F's own 65.1.
 * Through the Db they slide 61.28 · 60.86 · 60.62, on Db by rounding but
 * moving 0.66 st, which `holdsPitch` takes for a pitch passing through. The
 * same recording replayed at 21 frame phases, through the code the take was
 * played on, read the F at 7 of them and the Db at 17, all ten notes at 4;
 * the saved take is one of the others.
 *
 * The same day's `findNeighbourDips` (a pitch the line leaves a note for and
 * comes straight back from, for the Sharp 9 Flat 9 Dom take above) finds the
 * F at every phase, as a ghost at the median of its blend frames. That
 * median is 64.5–64.7 at 8 of the 14 phases where the frames miss the F, and
 * 64.1–64.5 at 6, where the take reads an E for an F.
 *
 * Fixed in fine-pitch.ts. Each frame also reads its newest 23 ms by itself,
 * seven times 7 ms apart, and on that track the F stands at 65.0–65.2 for
 * 38–44 ms and the Db at 61.0–61.4 for 35–56 ms wherever the frames fall.
 * `findBriefNotes` carves a stretch that stands still into the notes where
 * the frames found none: a whole tone or more from the note that holds it,
 * in tune with a note beside it, at half its level or more. That is the Db.
 *
 * `settleShortNotePitches` gives a note under 0.2 s the pitch the fine track
 * holds through it, which names the F where the dip rule read an E. It also
 * settles a fault that only the replay clock shows. Replayed as /diagnostics
 * reads a recording, the opening Eb is five warmup frames on Eb, which count
 * a quarter each, and two frames of the glide into the F at 63.6 and 64.2,
 * which round to E and outvoted them: the export's own replay opens on an
 * E4.
 *
 * Lick practice scores its live readings and the export keeps only their
 * time, pitch and level, so the saved-readings path can show the blends and
 * the saved score, not the fix. The fix is held on the recording, at every
 * frame phase.
 */
describe('pitch replay regression: Wouldn\'t It Be Loverly — two notes shorter than the detector\'s window (concert Ab, lick practice, 2026-12-19)', () => {
	const fixture = 'recordings/2026-12-19-wouldn-t-it-be-loverly';
	const take = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const { tempo, swing, transportSeconds, backingBleedOnsets } = take.context;
	const tenor = INSTRUMENTS['tenor-sax'];
	/** Seconds from a replay reading's window start to its end. */
	const ANALYSER_WINDOW = 4096 / 44100;
	/** Samples between two detector frames at 44.1 kHz. */
	const HOP = 735;
	const LINE = [63, 65, 63, 62, 63, 67, 65, 63, 61, 60];

	const phrase: Phrase = {
		id: 'user-1775775003144-sc5m_Ab',
		name: 'Wouldn\'t It Be Loverly',
		timeSignature: [4, 4],
		key: 'Ab',
		// A triplet on the first beat, six eighths, and a half note on the next bar's downbeat.
		notes: LINE.map((pitch, i) => ({
			pitch,
			duration: (i < 3 ? [1, 12] : i < 9 ? [1, 8] : [1, 2]) as [number, number],
			offset: ([[0, 1], [1, 12], [1, 6], [1, 4], [3, 8], [1, 2], [5, 8], [3, 4], [7, 8], [1, 1]] as [number, number][])[i]
		})),
		harmony: [],
		difficulty: { level: 40, pitchComplexity: 30, rhythmComplexity: 40, lengthBars: 2 },
		category: 'ii-V-I-major',
		tags: [],
		source: 'user'
	};

	/** The score the session saves for these notes: continuous mode, any octave. */
	const score = (detected: DetectedNote[]): ReturnType<typeof runScorePipeline>['chosen'] => runScorePipeline({
		detected, phrase, tempo, transportSeconds, swing, bleedFilterEnabled: false, octaveInsensitive: true
	}).chosen;

	/**
	 * The lick-practice close path over the recording: no trim, the window
	 * segmented through its last reading, the backing's transients as bleed
	 * evidence, the tenor's lock bands and range. `skip` drops that many
	 * samples before the first frame. `live` stamps each frame at its window
	 * end, as the session does; without it the frames keep the window-start
	 * stamps /diagnostics replays with. `briefNotes: false` leaves the fine
	 * track unread, both its brief notes and its pitch rule, as the code did
	 * when the take was played.
	 */
	async function closePath(skip: number, opts: { live?: boolean; onsets?: boolean; briefNotes?: boolean } = {}): Promise<{ detected: DetectedNote[]; readings: PitchReading[]; weak: PitchReading[]; score: ReturnType<typeof runScorePipeline>['chosen'] }> {
		const { live = true, onsets = true, briefNotes = true } = opts;
		const wav = loadWavFixture(`${fixture}.wav`);
		const raw = await replayFromAudioBuffer(
			makeFakeAudioBuffer(wav.channel.subarray(skip), wav.sampleRate),
			{ lockBands: harmonicLockBandsFor(tenor) }
		);
		const by = skip / wav.sampleRate + (live ? ANALYSER_WINDOW : 0);
		/** Move a reading to the close path's clock, its in-window offsets with it. */
		const restamp = (r: PitchReading): PitchReading => ({
			...r,
			time: r.time + by,
			...(live && r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
			...(live && r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
		});
		const readings = raw.readings.map(restamp);
		const weak = raw.weakReadings.map(restamp);
		const { detected } = segmentPerformance({
			readings,
			duration: durationThroughLastReading(readings),
			workletOnsets: onsets ? raw.onsets.map((t) => t + skip / wav.sampleRate) : [],
			bleedOnsets: backingBleedOnsets,
			weakReadings: weak,
			instrument: tenor,
			briefNotes,
			settleShortNotes: briefNotes
		});
		return { detected, readings, weak, score: score(detected) };
	}

	it('the phrase is the line the saved score was scored against', () => {
		const rows: { extra?: boolean; expected: Phrase['notes'][number] }[] = take.scoring.savedScore.noteResults;
		expect(phrase.notes).toEqual(rows.filter((row) => !row.extra).map((row) => row.expected));
		expect(take.context.source).toBe('lick-practice');
		expect(take.context.instrument.id).toBe('tenor-sax');
		expect(take.context.scoringAudio).toBe('microphone');
	});

	it('the app saved the Eb through the triplet and no Db (7 of 10, 0.667)', () => {
		const saved: DetectedNote[] = take.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([63, 62, 63, 67, 65, 63, 60]);
		expect(saved[0].duration).toBeCloseTo(0.499, 3);
		const rescored = score(saved);
		expect(rescored.notesHit).toBe(7);
		expect(rescored.overall).toBeCloseTo(take.scoring.savedScore.overall, 12);
		expect(rescored.noteResults.filter((r) => r.missed).map((r) => r.expected.pitch)).toEqual([65, 63, 61]);
	});

	it('holds the evidence: the live frames of the F round to it twice and never read it, and the Db\'s slide', () => {
		const live: [number, number, number][] = take.captureTiming.liveReadings;
		// The F: two frames on it by rounding, the highest 0.2 st under its pitch, then no frame for 70 ms.
		const f = live.filter(([time, pitch]) => time > 0.35 && time < 0.48 && Math.round(pitch) === 65);
		expect(f.map(([, pitch]) => pitch.toFixed(2))).toEqual(['64.65', '64.87']);
		const after = live.find(([time]) => time > f[1][0])!;
		expect(after[0] - f[1][0]).toBeGreaterThan(0.065);
		// By then the pitch is most of the way back down to the Eb.
		expect(after[1]).toBeLessThan(63.7);
		// The Db: three frames on it by rounding that move two thirds of a semitone.
		const db = live.filter(([time, pitch]) => time > 1.7 && time < 1.8 && Math.round(pitch) === 61);
		expect(db.map(([, pitch]) => pitch.toFixed(2))).toEqual(['61.28', '60.86', '60.62']);
		expect(db[0][1] - db[2][1]).toBeGreaterThan(0.4);
	});

	it('holds the evidence: read 23 ms at a time the F and the Db stand still, at every frame phase', async () => {
		for (const skip of [0, 147, 294, 441, 588]) {
			const { readings, weak } = await closePath(skip);
			const plateaus = findFinePlateaus(fineSamples([...readings, ...weak]), 0.03);
			/** The plateau between two times whose pitch rounds to a MIDI number. */
			const at = (midi: number, from: number, to: number): (typeof plateaus)[number] | undefined =>
				plateaus.find((p) => Math.round(p.pitch) === midi && p.from > from && p.to < to);
			const f = at(65, 0.3, 0.42);
			expect(f, `F, phase ${skip}`).toBeDefined();
			expect(f!.pitch, `phase ${skip}`).toBeGreaterThan(65);
			expect(f!.pitch, `phase ${skip}`).toBeLessThan(65.2);
			expect(f!.to - f!.from, `phase ${skip}`).toBeGreaterThan(0.036);
			const db = at(61, 1.6, 1.76);
			expect(db, `Db, phase ${skip}`).toBeDefined();
			expect(db!.pitch, `phase ${skip}`).toBeGreaterThan(61);
			expect(db!.pitch, `phase ${skip}`).toBeLessThan(61.45);
			// A fifth to two thirds of the Eb's level.
			const eb = at(63, 1.38, 1.66)!;
			expect(db!.level / eb.level, `phase ${skip}`).toBeGreaterThan(0.5);
			expect(db!.level / eb.level, `phase ${skip}`).toBeLessThan(0.8);
			// The ledge on the way up to the F, 0.8 st over the Eb: under the 36 ms a brief note stands.
			const ledge = plateaus.find((p) => p.pitch > 63.7 && p.pitch < 64.3 && p.from > 0.25 && p.to < 0.36);
			if (ledge) expect(ledge.to - ledge.from, `phase ${skip}`).toBeLessThan(0.034);
		}
	}, 60_000);

	it('reads all ten notes at every frame phase (ten of ten)', async () => {
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected, score: result } = await closePath(skip);
			expect(detected.map((n) => n.midi), `phase ${skip}`).toEqual(LINE);
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 10, extrasCharged: 0, pitchAccuracy: 1 });
			expect(result.overall, `phase ${skip}`).toBeGreaterThan(0.95);
			// The F and the Db where they were played, on the session's clock.
			expect(detected[1].onsetTime, `phase ${skip}`).toBeGreaterThan(0.34);
			expect(detected[1].onsetTime, `phase ${skip}`).toBeLessThan(0.41);
			expect(detected[8].onsetTime, `phase ${skip}`).toBeGreaterThan(1.68);
			expect(detected[8].onsetTime, `phase ${skip}`).toBeLessThan(1.75);
		}
	}, 120_000);

	it('with the fine track unread the F is an E at 6 of 21 phases and the Db is lost at 4', async () => {
		let asE = 0;
		let asGhost = 0;
		let noDb = 0;
		let whole = 0;
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected, score: result } = await closePath(skip, { briefNotes: false });
			// The dip rule finds a second note at every phase; the frames find it themselves at 7.
			expect([64, 65], `phase ${skip}`).toContain(detected[1].midi);
			if (detected[1].ghost) asGhost++;
			if (detected[1].midi === 64) {
				asE++;
				// Read from the blend: 14 to 46 cents over E, where the F sounds at 65.05.
				expect(detected[1].ghost, `phase ${skip}`).toBe(true);
				expect(detected[1].cents, `phase ${skip}`).toBeGreaterThan(10);
			}
			if (!detected.some((n) => n.midi === 61)) noDb++;
			if (result.notesHit === 10) whole++;
		}
		expect({ asGhost, asE, noDb, whole }).toEqual({ asGhost: 14, asE: 6, noDb: 4, whole: 12 });
	}, 120_000);

	it('the Db it adds is marked brief, the F the dip rule found stays a ghost, and the frames\' own notes are neither', async () => {
		// Phase 0: the frames find the F and lose the Db.
		const first = await closePath(0);
		expect(first.detected.map((n) => n.brief === true)).toEqual([false, false, false, false, false, false, false, false, true, false]);
		expect(first.detected.some((n) => n.ghost)).toBe(false);
		// Phase 70: the frames find neither. The dip rule read the F as an E, 21 cents sharp.
		const unread = await closePath(70, { briefNotes: false });
		expect(unread.detected[1]).toMatchObject({ midi: 64, cents: 21, ghost: true });
		const { detected } = await closePath(70);
		expect(detected[1]).toMatchObject({ midi: 65, ghost: true });
		expect(detected[1].brief).toBeUndefined();
		expect(detected[1].cents).toBeGreaterThanOrEqual(0);
		expect(detected[1].cents).toBeLessThan(20);
		expect(detected[8].brief).toBe(true);
		// Phase 490: the frames find both.
		const found = await closePath(490);
		expect(found.detected.some((n) => n.brief || n.ghost)).toBe(false);
	});

	it('and on the replay clock, as the diagnostics page replays it, opens on the Eb', async () => {
		// The export's own replay, made before the fix: an E4, then the F.
		expect(take.detection.segmentedNotes.slice(0, 3).map((n: DetectedNote) => n.midi)).toEqual([64, 65, 63]);
		const before = await closePath(0, { live: false, briefNotes: false });
		expect(before.detected.slice(0, 3).map((n) => n.midi)).toEqual([64, 65, 63]);
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected, score: result } = await closePath(skip, { live: false });
			expect(detected.map((n) => n.midi), `phase ${skip}`).toEqual(LINE);
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 10, extrasCharged: 0 });
		}
	}, 120_000);

	it('and with no attack onset, where every MIDI change is an onset', async () => {
		for (const skip of [0, 140, 455]) {
			const { detected, score: result } = await closePath(skip, { onsets: false });
			expect(detected.map((n) => n.midi), `phase ${skip}`).toEqual(LINE);
			expect(result, `phase ${skip}`).toMatchObject({ notesHit: 10, extrasCharged: 0 });
		}
	});

	// OPEN, on a path this take was not scored on, and as far as this replay
	// can stand in for it: the frames here come from a replay whose stabilizer
	// was reset at the attack onset the segmenter is then not given. At two
	// phases of 21 the opening Eb is dropped (its frames all carry the warmup
	// flag); the F and the Db are read at all 21. The session had its attack
	// onset (`captureTiming.liveOnsets`).
	it.fails('reads all ten at every frame phase with no attack onset (19 of 21)', async () => {
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected } = await closePath(skip, { onsets: false });
			expect(detected.map((n) => n.midi), `phase ${skip}`).toEqual(LINE);
		}
	}, 120_000);

	it('with no attack onset the F and the Db are read at every phase', async () => {
		for (let skip = 0; skip < HOP; skip += 35) {
			const { detected } = await closePath(skip, { onsets: false });
			expect(detected.map((n) => n.midi).slice(-9), `phase ${skip}`).toEqual(LINE.slice(-9));
		}
	}, 120_000);
});

/**
 * Blues Walk Down, tenor, concert G, 100 BPM, backing on (2026-12-20 UTC,
 * played the evening of the 19th).
 *
 * D4 · C4 · C4 · Bb3 · G3 (written E · D · D · C · A), the Cs swung eighths,
 * the second on beat 2. Andy flagged "Missed articulation between same
 * note". The app saved D4 · C4 · Bb3 · G3 with one 0.52 s C: 4 of 5, 0.790.
 * Replayed, production's code and dev's of that evening read the same.
 *
 * The first C is ghosted: slurred from the D at a quarter of its level. The
 * second is tongued and accented, 6 dB over the first. So nothing dips. The
 * window level only rises across the tongue (0.082 → 0.156), the floors
 * rise with it, the upper band rises, no frame is lost, the pitch holds to
 * 3 cents, and the attack detector asks three times the recent level where
 * this is less than twice. The timbre check saw the tone change (a
 * `brightnessLift` of 4.8 against its 4.25) and refused it as a swell, the
 * level being 1.9 times up where it allows 1.3. No frame check fires.
 *
 * In the samples the tongue is there: for about 30 ms, 0.17 s after the C
 * began, the band above 1.5 kHz sits 5 to 6 dB under the ghosted note it
 * interrupts, and the note comes back 6 dB up in both bands inside 50 ms.
 * The upper band's scan asked a notch to sit 6 dB under BOTH its sides
 * before it reported one, 8.5 for a tongue, and judged nothing within a
 * tenth of a second of where the frames first read the pitch, which is
 * where an eighth note's repeat falls: this one lies 0.100 to 0.114 s in,
 * with the frame phase. `findUpperNotches` now reports a shallower notch
 * ahead of a louder note, from one frame hop sooner, and `isTonguedNotch`
 * takes it by the REATTACK_* lines (level-notch.ts has the margins, and the
 * two forms of the rule that were wrong).
 *
 * Lick Practice scores live frames and has no samples: there this tongue is
 * still missed.
 */
describe('pitch replay regression: Blues Walk Down — a ghosted C and its accented repeat, with no dip between (concert G, 2026-12-20)', () => {
	const fixture = 'recordings/2026-12-20-blues-walk-down';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']);
	/** Score detected notes against the take's phrase, bleed filter off. */
	const scoreOf = (detected: DetectedNote[]): ReturnType<typeof runScorePipeline>['chosen'] => runScorePipeline({
		detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
	}).chosen;

	it('was saved with four of five: the two Cs as one note', () => {
		expect(phrase.notes.map((n) => n.pitch)).toEqual([62, 60, 60, 58, 55]);
		expect(json.context.instrument.id).toBe('tenor-sax');
		const saved: DetectedNote[] = json.scoring.savedDetectedNotes;
		expect(saved.map((n) => n.midi)).toEqual([62, 60, 58, 55, 55]);
		expect(saved[1].duration).toBeGreaterThan(0.5);
		expect(json.scoring.savedScore.notesHit).toBe(4);
		expect(json.scoring.savedScore.notesTotal).toBe(5);
		expect(json.scoring.savedScore.overall).toBeCloseTo(0.7903, 4);
		expect(scoreOf(saved).overall).toBeCloseTo(json.scoring.savedScore.overall, 12);
		expect(json.flag.note).toBe('Missed articulation between same note');
	});

	it('the frames hold a level that only rises: no floor dips, no frame is lost, the timbre check reads a swell', () => {
		const readings: PitchReading[] = json.detection.readings;
		const c = readings.filter((r) => r.midi === 60);
		expect(c.length).toBeGreaterThan(25);
		for (let i = 1; i < c.length; i++) expect(c[i].time - c[i - 1].time).toBeLessThan(0.02);
		// From the settled first C to the top of the second.
		const first = c.filter((r) => r.time >= 0.86 && r.time < 0.9);
		const across = c.filter((r) => r.time >= 0.9 && r.time < 1.02);
		/** The lowest value of one field across the tongue over its lowest on the first C. */
		const floorRatio = (field: 'rms' | 'rmsMin' | 'bandRmsMin' | 'upperRms'): number =>
			Math.min(...across.map((r) => r[field] ?? 0)) / Math.min(...first.map((r) => r[field] ?? 1));
		for (const field of ['rms', 'rmsMin', 'bandRmsMin', 'upperRms'] as const) expect(floorRatio(field), field).toBeGreaterThan(1);
		// The second C at nearly twice the first: over the timbre check's swell bound of 1.3.
		const swell = Math.max(...across.map((r) => r.rms)) / Math.max(...first.map((r) => r.rms));
		expect(swell).toBeGreaterThan(1.8);
		expect(swell).toBeLessThan(2);
		expect(Math.max(...across.map((r) => r.brightnessLift ?? 0))).toBeGreaterThan(4.25);
		// The attack detector found the take's first note and a split of its last, nothing between.
		expect(json.detection.rawWorkletOnsets).toHaveLength(2);
	});

	it('the frame checks alone still read one C, on both clocks', async () => {
		for (const live of [false, true]) {
			const { detected, articulationOnsets } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
				live, bleedOnsets: backingBleedOnsets, lockBands: tenor
			});
			expect(articulationOnsets).toEqual([]);
			// One C. (Stamped at window ends, the attack detector's split of the last G is not kept.)
			expect(detected.map((n) => n.midi)).toEqual(live ? [62, 60, 58, 55] : [62, 60, 58, 55, 55]);
			expect(scoreOf(detected).notesHit).toBe(4);
		}
	});

	it('the samples hold the tongue: the upper band under the ghosted C, then the note 6 dB up', async () => {
		const { trimmed, notches } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			bleedOnsets: backingBleedOnsets, notches: true, lockBands: tenor
		});
		expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
		const tongued = notches.filter(isTonguedNotch);
		expect(tongued).toHaveLength(1);
		const [tongue] = tongued;
		expect(tongue.upper).toBe(true);
		// Under the old lines on both counts: 6 dB to be reported, 8.5 for a tongue.
		expect(tongue.depth).toBeGreaterThan(5);
		expect(tongue.depth).toBeLessThan(6);
		expect(tongue.width).toBeGreaterThan(0.012);
		expect(tongue.width).toBeLessThan(0.02);
		expect(tongue.step).toBeGreaterThan(5.5);
		expect(tongue.step).toBeLessThan(6.6);
		expect(tongue.upperStep).toBeGreaterThan(5.5);
		expect(tongue.upperStep).toBeLessThan(6.6);
		// The first C at the level of the stretch it opens: no soft start of a louder note.
		expect(tongue.level).toBeGreaterThan(-2);
		// Seconds into the trimmed take, by the readings' clock: 0.1 s after the C's first frame.
		expect(tongue.time - trimmed.offset).toBeCloseTo(0.93, 1);
		// The level's own curve holds no tongue: it never comes down.
		expect(notches.filter((n) => !n.upper && isTonguedNotch(n))).toEqual([]);
	});

	it('the rescore reads five of five', async () => {
		const { detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			bleedOnsets: backingBleedOnsets, notches: true, lockBands: tenor
		});
		// The second G is the attack detector's split of the held last note, as saved; it is not charged.
		expect(detected.map((n) => n.midi)).toEqual([62, 60, 60, 58, 55, 55]);
		const score = scoreOf(detected);
		expect(score.notesHit).toBe(5);
		expect(score.extrasCharged).toBe(0);
		expect(score.pitchAccuracy).toBe(1);
		expect(score.overall).toBeGreaterThan(0.9);
	});
});

/**
 * Written tenor D E F# A over D F# A C. The E is a deliberate eighth on
 * the swung offbeat, followed by two substitutions on beats 3 and 4.
 * The late D was the sole pitch anchor. Taking its delay for the whole
 * bar shifted the last two notes back a slot and left the E unpaired.
 */
describe('pitch replay regression: Maj7 Arpeggio — late entry, then three substitutions (2026-12-28)', () => {
	const fixture = 'recordings/2026-12-28-maj7-arpeggio-dotted-quarter-eig';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	/** Check every expected slot and return the chosen result for the replay assertions. */
	function checkPairing(detected: DetectedNote[]): ReturnType<typeof runScorePipeline>['chosen'] {
		const score = runScorePipeline({
			detected, phrase, tempo, swing, transportSeconds, bleedFilterEnabled: false
		}).chosen;
		const rows = score.noteResults.filter(row => !row.extra);
		expect(rows.map(row => row.detected?.midi)).toEqual([48, 50, 52, 55]);
		expect(rows.map(row => row.pitchScore)).toEqual([1, 0, 0, 0]);
		expect(score.notesHit).toBe(1);
		expect(score.extrasCharged).toBe(0);
		expect(score.pitchAccuracy).toBe(0.25);
		expect(score.rhythmAccuracy).toBeGreaterThan(0.85);
		return score;
	}

	it('reconstructs the saved take from the exported frames', () => {
		const { readings, weakReadings, rawWorkletOnsets } = json.detection;
		const { detected } = segmentPerformance({
			readings, weakReadings, workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets, duration: json.audio.duration, instrument: INSTRUMENTS['tenor-sax']
		});
		const saved = json.scoring.savedScore;
		expect(saved.notesHit).toBe(3);
		expect(saved.overall).toBeCloseTo(0.702513, 6);
		expect(detected.map(n => n.midi)).toEqual([48, 50, 45, 52, 55]);
		expect(detected[1].onsetTime).toBeCloseTo(1.2, 4);
		expect(detected[2].duration).toBeCloseTo(0.067, 3);
		expect(checkPairing(json.scoring.savedDetectedNotes).overall).toBeCloseTo(0.509431, 6);
		expect(checkPairing(detected).overall).toBeCloseTo(0.509431, 6);
	});

	it.each([false, true])('keeps the E in the second slot on the WAV (live=%s)', async (live) => {
		const { trimmed, detected } = await replayEarTrainingTake(`${fixture}.wav`, transportSeconds, tempo, {
			live, bleedOnsets: backingBleedOnsets, notches: true, lockBands: harmonicLockBandsFor(INSTRUMENTS['tenor-sax'])
		});
		expect(detected.map(n => n.midi)).toEqual([48, 50, 45, 52, 55]);
		if (!live) expect(trimmed.offset).toBeCloseTo(json.audio.captureTrimSeconds, 2);
		checkPairing(detected);
	});
});

/**
 * The microphone opened on the call's Eb4. Its 0.23 s of readings survived
 * the level gate. A brief G split the Eb across the wait for the answer,
 * leaving the two Ebs paired and both played notes marked extra.
 */
describe('pitch replay regression: Fifth–Octave Resolve — call still sounding at capture (2026-12-30)', () => {
	const fixture = 'recordings/2026-12-30-fifth-octave-resolve';
	const json = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', `${fixture}.json`), 'utf8'));
	const phrase: Phrase = json.phrase;
	const { tempo, swing, transportSeconds, backingBleedOnsets } = json.context;
	const instrument = INSTRUMENTS['tenor-sax'];

	it('reproduces the saved pairing from the original untrimmed readings', () => {
		const { readings, weakReadings, rawWorkletOnsets } = json.detection;
		expect(json.audio.captureTrimSeconds).toBe(0);
		const { detected } = segmentPerformance({
			readings, weakReadings, workletOnsets: rawWorkletOnsets,
			bleedOnsets: backingBleedOnsets, duration: json.audio.duration, instrument
		});
		expect(detected.map(n => n.midi)).toEqual([63, 67, 63, 50, 58, 63]);
		expect(json.bleedFilterLog.filteredNotes.map((n: DetectedNote) => n.midi)).toEqual([67]);
		const score = runScorePipeline({
			detected: json.scoring.savedDetectedNotes, phrase, tempo, swing, transportSeconds, readings
		}).chosen;
		expect(score.noteResults.filter(r => !r.extra).map(r => r.detected?.midi)).toEqual([63, 63]);
		expect(score.notesHit).toBe(1);
		expect(score.overall).toBeCloseTo(0.616667, 6);
		expect(score.overall).toBe(json.scoring.savedScore.overall);
	});

	it.each([false, true])('credits only the tenor answer on the WAV (live=%s)', async (live) => {
		const wav = loadWavFixture(`${fixture}.wav`);
		const raw = await replayFromAudioBuffer(makeFakeAudioBuffer(wav.channel, wav.sampleRate), {
			lockBands: harmonicLockBandsFor(instrument),
			windowAnchor: live ? 'end' : 'start',
			votePhases: live ? 1 : REPLAY_VOTE_PHASES
		});
		// The export's original trim was zero. Put its backing attacks on the
		// transport so scoreTake can place them on the new clock. No pitch filtering.
		const schedule = scheduleFromData({
			notes: [], transientOnsets: backingBleedOnsets.map((t: number) => transportSeconds + t),
			offsetSeconds: 0, loopSeconds: null
		});
		const { frame, detected, result } = scoreTake(live ? { ...raw, notches: undefined } : raw, {
			source: 'ear-training', phrase, instrument, tempo, swing, transportSeconds,
			schedule, backingTrackEnabled: true
		});
		expect(frame.offset).toBeCloseTo(2.667 + (live ? 4096 / wav.sampleRate : 0) - 0.35, 2);
		expect(detected.map(n => n.midi)).toEqual([58, 63]);
		expect(detected[1].onsetTime - detected[0].onsetTime).toBeCloseTo(live ? 1.885 : 1.833, 2);
		expect(result.chosen.notesHit).toBe(2);
		expect(result.chosen.extrasCharged).toBe(0);
		expect(result.chosen.pitchAccuracy).toBe(1);
		expect(result.chosen.overall).toBeCloseTo(live ? 0.97648 : 0.99074, 5);
	});
});
