import { describe, it, expect } from 'vitest';
import { scoreAttempt } from '$lib/scoring/scorer';
import {
	chargeableExtras,
	EXTRA_MIN_DURATION,
	EXTRA_MIN_CLARITY,
	EXTRA_PRE_ENTRY_SECONDS,
	TRANSITION_MAX_SECONDS,
	TRANSITION_MAX_SEMITONES,
	TRAILING_MIN_CLARITY
} from '$lib/scoring/extras';
import { CLARITY_CEILING } from '$lib/audio/bleed-filter';
import type { Note, Phrase, Fraction, HarmonicSegment } from '$lib/types/music';
import type { DetectedNote } from '$lib/types/audio';

/**
 * Extra notes count as a zero in both accuracies — but only the ones the
 * player plausibly made. Measured 2026-10-07 on 1943 production sessions
 * and 356 Firefox lick-practice windows: charging every extra (the docs'
 * original promise) charges a detector artefact on most of the perfect
 * takes it touches — slivers, false splits of a held note, a click read at
 * the window open, a scooped attack cut in three — so the gate below frees
 * every shape that measured as an artefact and charges the rest. Wail (a),
 * the 2026-10-06 take saved "great" with its bar-2 ending fumbled, falls
 * from 0.878 to 0.638 under it; its sibling (b), whose only extras were a
 * short chromatic turn beside a correct note, keeps 0.934.
 */

/** A written note; offset and duration in whole-note fractions, duration an eighth by default. */
function makeNote(pitch: number | null, offset: Fraction, duration: Fraction = [1, 8]): Note {
	return { pitch, offset, duration };
}

/** A detected note at MIDI `midi`, 0 cents, onset and duration in seconds; duration 0.3 s and clarity 0.95 by default, `extra` overrides any field (e.g. `ghost`). */
function det(midi: number, onsetTime: number, duration = 0.3, clarity = 0.95, extra: Partial<DetectedNote> = {}): DetectedNote {
	return { midi, cents: 0, onsetTime, duration, clarity, ...extra };
}

const harmony: HarmonicSegment[] = [
	{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'C-major', startOffset: [0, 1], duration: [2, 1] }
];

/** A curated 4/4 phrase in C holding `notes` over the shared two-bar Cmaj7 harmony. */
function makePhrase(notes: Note[]): Phrase {
	return {
		id: 'test', name: 'Test', timeSignature: [4, 4], key: 'C', notes, harmony,
		difficulty: { level: 10, pitchComplexity: 10, rhythmComplexity: 10, lengthBars: 1 },
		category: 'ii-V-I-major', tags: [], source: 'curated'
	};
}

// C D E F as eighths at 120 BPM: onsets 0, 0.25, 0.5, 0.75; the line ends at 1.0 s
const TEMPO = 120;
const line = [makeNote(60, [0, 1]), makeNote(62, [1, 8]), makeNote(64, [1, 4]), makeNote(65, [3, 8])];
const played = [det(60, 0), det(62, 0.25), det(64, 0.5), det(65, 0.75)];

describe('chargeableExtras — which extra notes count', () => {
	const expected = line;
	const paired = new Set([0, 1, 2, 3]);

	/**
	 * The chargeable extras when `extras` join the four correctly played notes:
	 * all merged by onset, the played notes paired and the rest unpaired, scored
	 * at 120 BPM straight. Returns indices into that merged, onset-sorted list.
	 */
	function charged(extras: DetectedNote[]): number[] {
		const detected = [...played, ...extras].sort((a, b) => a.onsetTime - b.onsetTime);
		const pairedIdx = new Set(detected.map((d, i) => (played.includes(d) ? i : -1)).filter((i) => i >= 0));
		const extraIdx = detected.map((d, i) => (played.includes(d) ? -1 : i)).filter((i) => i >= 0);
		return chargeableExtras(detected, extraIdx, pairedIdx, expected, TEMPO, 0.5);
	}

	it('charges a confident wrong note of real length inside the line', () => {
		// a G played between the E and the F, 0.3 s, clarity 0.95
		expect(charged([det(67, 0.62)])).toHaveLength(1);
	});

	it('frees a sliver shorter than the minimum duration', () => {
		expect(charged([det(67, 0.62, EXTRA_MIN_DURATION - 0.01)])).toHaveLength(0);
	});

	it('frees a note the detector was not confident in', () => {
		expect(charged([det(67, 0.62, 0.3, EXTRA_MIN_CLARITY - 0.01)])).toHaveLength(0);
	});

	it('frees a ghost note', () => {
		expect(charged([det(67, 0.62, 0.3, 0.95, { ghost: true })])).toHaveLength(0);
	});

	it('frees a false split: an extra sharing its pitch class with the note beside it', () => {
		// the held E split in two — the second half is a detector artefact, not a note
		expect(charged([det(64, 0.6)])).toHaveLength(0);
		expect(charged([det(76, 0.6)])).toHaveLength(0); // any octave
	});

	it('frees anything sounded after the written line ends', () => {
		expect(charged([det(67, 1.05)])).toHaveLength(0);
	});

	it('frees a note that starts before the line, where the window-open click is read as a pitch', () => {
		expect(charged([det(51, -EXTRA_PRE_ENTRY_SECONDS - 0.05)])).toHaveLength(0);
		// but a real pickup played just before the first note still counts
		expect(charged([det(67, -0.05)])).toHaveLength(1);
	});

	it('frees a short transition beside a paired note within two semitones: a scoop or a crack', () => {
		expect(charged([det(63, 0.44, TRANSITION_MAX_SECONDS - 0.05)])).toHaveLength(0); // Eb next to the E
		expect(charged([det(64 + TRANSITION_MAX_SEMITONES, 0.44, 0.2)])).toHaveLength(0);
	});

	it('charges the same note once it is long enough or far enough from its neighbours', () => {
		expect(charged([det(63, 0.44, TRANSITION_MAX_SECONDS + 0.05)])).toHaveLength(1);
		expect(charged([det(69, 0.44, 0.2)])).toHaveLength(1); // a fourth away: not a transition
	});
});

/**
 * Faint notes after the player has finished (Andy, 2026-12-14: "stop
 * counting faint, unclear notes after I have finished playing the line").
 *
 * The written line runs to the written end of its last note, and a player
 * who lets go early leaves a gap in which the detector can read the room:
 * the backing through the speakers, alone or blended with the dying note.
 * Those readings are unclear (clarity 0.80–0.90) where the horn itself reads
 * 0.92 and up, the bleed filter's own line. Four such notes survived the
 * release-tail rule in the tenor takes of 2026-12-12/13 because the line's
 * last note ended quietly. In the saved history since 2026-10-12 (soprano and
 * tenor ear training, 582 charged extras in 427 takes) 234 began after the
 * last paired note and 33 of those, in 32 takes, were under 0.92.
 */
describe('chargeableExtras — after the last note the player was paired with', () => {
	// The same four notes, but the F is written as a half note: the line runs
	// to 1.75 s and the player lets go of the F after 0.3 s.
	const longLine = [makeNote(60, [0, 1]), makeNote(62, [1, 8]), makeNote(64, [1, 4]), makeNote(65, [3, 8], [1, 2])];

	/**
	 * The indices `chargeableExtras` charges when `extras` join the played
	 * notes on the long line.
	 */
	function charged(extras: DetectedNote[], playedNotes: DetectedNote[] = played): number[] {
		const detected = [...playedNotes, ...extras].sort((a, b) => a.onsetTime - b.onsetTime);
		const pairedIdx = new Set(detected.map((d, i) => (playedNotes.includes(d) ? i : -1)).filter((i) => i >= 0));
		const extraIdx = detected.map((d, i) => (playedNotes.includes(d) ? -1 : i)).filter((i) => i >= 0);
		return chargeableExtras(detected, extraIdx, pairedIdx, longLine, TEMPO, 0.5);
	}

	it('frees a faint note that starts after the last paired note, inside the written line', () => {
		// a G3 read from the room for "1.2 s" once the F has gone
		expect(charged([det(55, 1.1, 1.2, 0.84)])).toHaveLength(0);
	});

	it('still charges a clear note there: an extra note the player added', () => {
		expect(charged([det(67, 1.1, 0.4, 0.98)])).toHaveLength(1);
	});

	it('draws the line at the bleed filter\'s own clarity', () => {
		expect(TRAILING_MIN_CLARITY).toBe(CLARITY_CEILING);
		expect(charged([det(55, 1.1, 1.2, TRAILING_MIN_CLARITY)])).toHaveLength(1);
		expect(charged([det(55, 1.1, 1.2, TRAILING_MIN_CLARITY - 0.001)])).toHaveLength(0);
	});

	it('still charges a faint note INSIDE the line, between two paired notes', () => {
		expect(charged([det(67, 0.62, 0.3, 0.84)])).toHaveLength(1);
	});

	it('counts from the last PAIRED note, so a clear stray after the faint one changes nothing', () => {
		const result = charged([det(55, 1.1, 0.3, 0.84), det(69, 1.4, 0.3, 0.98)]);
		expect(result).toHaveLength(1); // the clear A, not the faint G
	});

	it('frees nothing extra when no note of the line was paired', () => {
		// Nothing played of the line: there is no "after the player finished".
		const detected = [det(55, 0.3, 0.4, 0.84)];
		expect(chargeableExtras(detected, [0], new Set(), longLine, TEMPO, 0.5)).toEqual([0]);
	});
});

describe('scoreAttempt charges gated extras', () => {
	const phrase = makePhrase(line);

	it('a wrong note of real length widens both denominators and flags the result', () => {
		const clean = scoreAttempt(phrase, played, TEMPO);
		const withExtra = scoreAttempt(phrase, [...played, det(67, 0.62)].sort((a, b) => a.onsetTime - b.onsetTime), TEMPO);
		expect(clean.pitchAccuracy).toBeCloseTo(1, 5);
		expect(withExtra.notesHit).toBe(4);
		expect(withExtra.extrasCharged).toBe(1);
		expect(withExtra.pitchAccuracy).toBeCloseTo(4 / 5, 5);
		expect(withExtra.rhythmAccuracy).toBeCloseTo(clean.rhythmAccuracy * 4 / 5, 5);
		const extra = withExtra.noteResults.find((r) => r.extra)!;
		expect(extra.charged).toBe(true);
	});

	it('a faint note after the last played note costs nothing', () => {
		const long = makePhrase([makeNote(60, [0, 1]), makeNote(62, [1, 8]), makeNote(64, [1, 4]), makeNote(65, [3, 8], [1, 2])]);
		const clean = scoreAttempt(long, played, TEMPO);
		const withRoom = scoreAttempt(long, [...played, det(55, 1.1, 1.2, 0.84)], TEMPO);
		expect(withRoom.extrasCharged).toBe(0);
		expect(withRoom.overall).toBeCloseTo(clean.overall, 5);
		expect(withRoom.noteResults.find((r) => r.extra)!.charged).toBeUndefined();
	});

	it('a detector sliver stays free, as every corpus take relies on', () => {
		const withSliver = scoreAttempt(phrase, [...played, det(67, 0.62, 0.05)].sort((a, b) => a.onsetTime - b.onsetTime), TEMPO);
		expect(withSliver.extrasCharged).toBe(0);
		expect(withSliver.pitchAccuracy).toBeCloseTo(1, 5);
		expect(withSliver.noteResults.find((r) => r.extra)!.charged).toBeUndefined();
	});
});

/**
 * Since 2026-12-19 the Ear Training window opens half a beat before the bar
 * line, while a call held to that bar line still sounds (`getHandoffTicks`).
 * Through speakers the end of the call's last note can then be read as a note
 * of the take, just ahead of the player's first. It must cost nothing: it is
 * the call's last pitch, at most half a beat long, and ends where the player
 * comes in.
 */
describe('the end of the call heard at the top of a take', () => {
	// Triplet Blues Up in concert Eb at 100 BPM: a triplet on beat 1, then a
	// Bb held from beat 2 to the end of bar 2.
	const tripletBluesUp = makePhrase([
		makeNote(51, [0, 1], [1, 12]),
		makeNote(54, [1, 12], [1, 12]),
		makeNote(56, [1, 6], [1, 12]),
		makeNote(58, [1, 4], [7, 4])
	]);
	const take = [det(51, 0, 0.2), det(54, 0.2, 0.2), det(56, 0.4, 0.2), det(58, 0.6, 4.2)];

	it.each([
		['100 BPM, the whole half beat', 100, 0.3],
		['100 BPM, a trace', 100, 0.1],
		['200 BPM, the whole half beat', 200, 0.15]
	] as const)('%s: every written note is hit and nothing is charged', (_name, tempo, tail) => {
		const scale = 100 / tempo;
		const played = take.map((n) => ({ ...n, onsetTime: n.onsetTime * scale, duration: n.duration * scale }));
		const clean = scoreAttempt(tripletBluesUp, played, tempo);
		// The call's Bb, quieter and less clear than the horn, ending at the entry.
		const heard = [det(58, 0, tail, 0.9), ...played.map((n) => ({ ...n, onsetTime: n.onsetTime + tail }))];
		const withTail = scoreAttempt(tripletBluesUp, heard, tempo);
		expect(clean.notesHit).toBe(4);
		expect(withTail.notesHit).toBe(4);
		expect(withTail.extrasCharged).toBe(0);
		expect(withTail.overall).toBeCloseTo(clean.overall, 5);
	});

	// 2026-12-22 Pent 1-3-5 Up / Half Then Quarters at 100 BPM: the window
	// opened 0.22 s before the bar line on the call's F4, and the player
	// answered a bar later. A take that waits for that answer holds the
	// call's F4 from its first instant, as a note that runs to the entry.
	const pentUp = makePhrase([
		makeNote(58, [0, 1], [1, 2]),
		makeNote(62, [1, 2], [1, 4]),
		makeNote(65, [3, 4], [1, 4])
	]);
	// A line that starts on the pitch it ends on, so the call's last note is
	// also the pitch of the answer's first.
	const sameAtBothEnds = makePhrase([
		makeNote(65, [0, 1], [1, 2]),
		makeNote(69, [1, 2], [1, 4]),
		makeNote(65, [3, 4], [1, 4])
	]);

	it.each([
		['the 2026-12-22 line, answered a bar later', pentUp, [58, 62, 65], 2.62],
		['the 2026-12-22 line, answered on the downbeat', pentUp, [58, 62, 65], 0.3],
		['a line that ends on its first pitch, answered a bar later', sameAtBothEnds, [65, 69, 65], 2.62],
		['a line that ends on its first pitch, answered on the downbeat', sameAtBothEnds, [65, 69, 65], 0.3]
	] as const)('%s: every written note is hit and nothing is charged', (_name, line, pitches, entry) => {
		const played = [det(pitches[0], 0, 1.2), det(pitches[1], 1.2, 0.6), det(pitches[2], 1.8, 0.6)];
		const clean = scoreAttempt(line, played, 100);
		// The call's F4 from the capture's first instant to the entry, quieter
		// and less clear than the horn.
		const heard = [det(65, 0, entry, 0.89), ...played.map((n) => ({ ...n, onsetTime: n.onsetTime + entry }))];
		const withTail = scoreAttempt(line, heard, 100);
		expect(clean.notesHit).toBe(3);
		expect(withTail.notesHit).toBe(3);
		expect(withTail.extrasCharged).toBe(0);
		expect(withTail.overall).toBeCloseTo(clean.overall, 5);
	});
});
