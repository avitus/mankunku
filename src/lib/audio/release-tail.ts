/**
 * A note read on the previous note's release is not a played note.
 *
 * 2026-12-14, soprano, Cry on the Blue. The last D5 was released, and for
 * nine frames (0.13 s) of its decay the detector read G3 at clarity 0.81–0.92,
 * 30 dB and more under the D5. A 196 Hz partial of the backing (the third
 * harmonic of the bass's C2) sat in the microphone at about −40 dB through
 * the whole take. The dying D5 is that partial's own third harmonic, so while
 * the two were level they made one harmonic series and read as a confident
 * G3; once the D5 was gone the 196 Hz alone was a weak reading again.
 * `segmentNotes` runs a take's last note to the end of the recording, so the
 * nine frames were saved as a 1.63 s note and charged as an extra: 0.704 for
 * three notes right.
 *
 * Nothing upstream could have stopped it. `dropSubFloorRuns`
 * (capture-window.ts) drops a RUN of readings that never reaches −30 dB, and
 * this stretch is the tail of a run that did. The pitch-matching bleed filter
 * compares a note with octaves of the scheduled backing notes, and this is a
 * twelfth above the bass. The range gate (playable-range.ts) drops it on a
 * soprano only because G3 happens to be under that horn; on a tenor it is in
 * range.
 *
 * The rule has three parts, and a note is dropped only when all hold:
 *   - it begins within `TAIL_WINDOW_SECONDS` of the last frame of the note
 *     before it, where that note's release still is;
 *   - its loudest frame is more than `TAIL_NOTE_DB` under that note's;
 *   - it never rises more than `TAIL_RISE_DB` above its own first frame. A
 *     tail only falls; a soft note someone played has an attack of its own.
 *
 * The reference is the note BEFORE, never the take. The first form of this
 * rule used the take's loudest note and the recorder corpus refused it: in a
 * 14 s Sonny Stitt line two long, clear low notes sit 21.5 and 22.3 dB under
 * the window's loudest note, and 13 dB at most under the note before them.
 */
import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from './pitch-frame';

/**
 * How far under the note before it a note must peak to be taken for its tail.
 *
 * Surveyed on both corpora, every pair of consecutive notes with per-frame
 * level (284 pairs: 47 ear-training takes from their saved readings, 14
 * lick-practice windows replayed from their WAVs): the steepest step anyone
 * played is 13.3 dB down (Sonny Stitt - Indiana), and the only three pairs
 * beyond it are this artefact, at −26.1 dB (2026-12-14 Blue Note Step-Up, 14
 * frames), −27.9 dB (2026-07-08 Four to Five, seven frames) and −29.9 dB
 * (this take). −20 is the middle of that gap: 6.7 dB under the played side,
 * 6.1 dB over the artefacts. `release-tail.test.ts` recomputes the margins
 * on the ear-training corpus.
 */
export const TAIL_NOTE_DB = -20;

/**
 * A release tail is over within this long of the note's last confident
 * frame. The three artefacts begin 0.017 s, 0.017 s and 0.183 s after it.
 */
export const TAIL_WINDOW_SECONDS = 0.5;

/** A tail only falls: all three artefacts peak on their first frame. */
export const TAIL_RISE_DB = 1;

export interface TailEvidence {
	/** This note's loudest frame against the reference note's, in dB. */
	relativeDb: number;
	/** From the reference note's last frame to this note's first, in seconds. */
	gapSeconds: number;
	/** This note's loudest frame against its own first frame, in dB. */
	riseDb: number;
}

/**
 * The confident frames inside a note's span that read its pitch class and
 * carry a level. Any octave counts, since a folded or collapsed note keeps
 * frames an octave off it.
 */
function levelFrames(note: DetectedNote, readings: PitchReading[]): PitchReading[] {
	const end = note.onsetTime + note.duration;
	return readings.filter(
		(r) =>
			r.time >= note.onsetTime - 1e-6 &&
			r.time < end &&
			r.rms !== undefined &&
			(r.midi - note.midi) % 12 === 0
	);
}

/** The loudest frame's level. */
const peak = (frames: PitchReading[]): number => Math.max(...frames.map((r) => r.rms));

/**
 * Split detected notes into played notes and release-tail artefacts. Each
 * note is measured against the last note KEPT before it. Ghost notes keep
 * their own level gate (`findGhostNotes`) and are neither dropped nor used
 * as a reference; a note with no levelled frame is kept (old exports).
 */
export function dropReleaseTailNotes(
	detected: DetectedNote[],
	readings: PitchReading[]
): { kept: DetectedNote[]; dropped: DetectedNote[]; evidence: (TailEvidence | null)[] } {
	const kept: DetectedNote[] = [];
	const dropped: DetectedNote[] = [];
	const evidence: (TailEvidence | null)[] = [];
	let reference: PitchReading[] | null = null;
	for (const note of detected) {
		const frames = note.ghost ? [] : levelFrames(note, readings);
		if (frames.length === 0) {
			kept.push(note);
			evidence.push(null);
			continue;
		}
		if (reference === null) {
			kept.push(note);
			evidence.push(null);
			reference = frames;
			continue;
		}
		const loudest = peak(frames);
		const found: TailEvidence = {
			relativeDb: 20 * Math.log10(loudest / peak(reference)),
			gapSeconds: frames[0].time - reference[reference.length - 1].time,
			riseDb: 20 * Math.log10(loudest / frames[0].rms)
		};
		evidence.push(found);
		const isTail =
			found.gapSeconds <= TAIL_WINDOW_SECONDS &&
			found.relativeDb < TAIL_NOTE_DB &&
			found.riseDb <= TAIL_RISE_DB;
		if (isTail) {
			dropped.push(note);
		} else {
			kept.push(note);
			reference = frames;
		}
	}
	return { kept, dropped, evidence };
}

/** Each note's evidence against the note kept before it; null where there is none. */
export function tailEvidence(detected: DetectedNote[], readings: PitchReading[]): (TailEvidence | null)[] {
	return dropReleaseTailNotes(detected, readings).evidence;
}
