import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaySamples } from '$lib/audio/replay';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { diagnosticsReplayFrame } from '$lib/audio/capture-window';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { transcribeTakeWithKey } from '$lib/audio/record-transcription';
import { runScorePipeline } from '$lib/scoring/score-pipeline';
import { INSTRUMENTS, isInstrumentId } from '$lib/types/instruments';
import type { PitchReading } from '$lib/audio/pitch-frame';
import type { Note, Phrase } from '$lib/types/music';
import { loadWavFixture } from '../helpers/audio-fixtures';
import { cases as recorderCases } from '../helpers/recorder-baseline';
import { estimateRecorderEdits } from '../helpers/recorder-edit-effort';

/**
 * Every recorded take, read at more than one frame phase (2026-12-16).
 *
 * The detector takes a frame every 735 samples. Where the first one falls
 * against the playing is arbitrary: it depends on the instant the capture
 * was armed, and in lick practice on the display refresh as well. The other
 * corpus files replay each recording from its first sample, so every take
 * was held at ONE value of something the app does not control.
 *
 * The 2026-12-16 Honeysuckle Rose take is why this file exists: saved 3 of
 * 5, replayed 5 of 5, and at 21 frame phases the same recording lost its Db
 * at 10. The first form of the rule that fixed it was clean on 78 recordings
 * at phase zero and wrong on two of them at other phases.
 *
 * Here a phase is `skip` samples dropped before the first frame, with every
 * time moved back onto the recording's own clock, so onsets, bleed evidence
 * and the trim mean what they meant. Each take is read on its own path:
 *   - ear training: the rescore path, as /diagnostics replays it. Frames
 *     stamped at their window start, the armed lead-in trimmed, the take's
 *     instrument and its lock bands, the backing's transients or the click
 *     grid as bleed evidence when the export names them. An export with no
 *     transport stamp (22 of the older takes) is swept without a click grid;
 *   - lick practice: the close path. Frames stamped at their window end, no
 *     trim, the window segmented through its last reading, any octave;
 *   - a take with no export: frames as replayed, no instrument, no evidence;
 *   - the recorder corpus: `transcribeTakeWithKey` with frames stamped at
 *     their window end, as recorder-baseline.test.ts replays it.
 *
 * A reading is the MIDI numbers of the notes, in order, and what they come
 * to: the notes hit and extras charged against the take's phrase, or the
 * corrections the recorder's transcription needs. Onset times and cents
 * move by a frame's worth and are not compared.
 *
 * KNOWN holds every take that reads otherwise at some phase than at phase
 * zero: phase zero's reading, then each one that differs. It is a list of
 * open faults, not of accepted behaviour. A take that starts to read alike
 * fails until its entry is removed; one that starts to differ, or differs
 * another way, fails until someone has looked. When a change to the detector
 * or the segmenter moves an entry, paste the received value from the failure
 * over it and say in the commit which way it moved.
 *
 * Phase zero is the reference because the regression blocks hold it. That
 * does not make it the right reading (the 2026-10-03 Honeysuckle Rose reads
 * 2 of 5 there and 4 of 5 at phase 147), but it is where every rule was
 * fitted, and the first run shows it: of 64 scored takes 26 read other notes
 * at another phase, 11 lose a hit there and one gains two; of 14 recorder
 * takes 10 differ, 9 need more corrections at another phase and none fewer.
 * The last test below counts those from the table.
 *
 * For a saved ear-training take or a recorder take the app itself replays
 * from the first sample, so it reproduces phase zero. What the other phases
 * show is how the same playing would have read had the capture been armed a
 * few milliseconds apart.
 */
const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const RECORDINGS = resolve(FIXTURES, 'recordings');

/** Samples between two detector frames at 44.1 kHz. */
const HOP = 735;
/** Samples dropped before the first frame: fifths of a hop. */
const PHASES = [0, 147, 294, 441, 588];
/** Seconds from a frame's window start to its end. */
const ANALYSER_WINDOW = 4096 / 44100;

/** A take's readings by phase: phase zero's and each one that differs from it. */
type Readings = Record<number, string>;

const KNOWN: Record<string, Readings> = {
	// Ear training and lick practice: notes | notes hit, extras charged.
	// The tongue-noise check finds a second 60 at 1.73 s at phase 588 only.
	'2026-04-19-upper-neighbor-on-root': {
		0: '60 62 60',
		588: '60 62 60 60'
	},
	// The 57 holds two frames at phase 0 and is gone at the others; an octave-low sliver at 0.38 s and a gap-check repeat at 1.65 s come and go as well.
	'2026-05-07-locrian-descent': {
		0: '65 62 60 57 55 53 53',
		294: '65 62 60 55 53 53',
		441: '65 62 60 55 53 53',
		588: '65 62 60 55 53'
	},
	// The 55 reads 67 through its release at 294 and 441, which becomes a second note.
	'2026-06-30-fifth-sixth-step': {
		0: '53 55 | 2 of 2, 0 charged',
		294: '53 55 55 | 2 of 2, 0 charged',
		441: '53 55 55 | 2 of 2, 0 charged'
	},
	// Three frames of 48 ahead of the last 60 make a 50 ms note everywhere but phase 0.
	'2026-07-25-blue-step-down': {
		0: '67 65 65 63 60 | 5 of 5, 0 charged',
		147: '67 65 65 63 60 60 | 5 of 5, 0 charged',
		294: '67 65 65 63 60 60 | 5 of 5, 0 charged',
		441: '67 65 65 63 60 60 | 5 of 5, 0 charged',
		588: '67 65 65 63 60 60 | 5 of 5, 0 charged'
	},
	// A 0.15 s head of 48 on the second 60 survives the octave walk at 294 and 441.
	'2026-07-25-root-frame': {
		0: '60 58 60 67 67 | 4 of 4, 0 charged',
		294: '60 58 48 60 67 67 | 4 of 4, 0 charged',
		441: '60 58 48 60 67 67 | 4 of 4, 0 charged'
	},
	// The tongue-noise check splits the locked 52 at 1.26 s at 441 and 588.
	'2026-07-29-sixth-octave-lift': {
		0: '52 52 55 | 2 of 2, 0 charged',
		441: '52 52 52 55 | 2 of 2, 0 charged',
		588: '52 52 52 55 | 2 of 2, 0 charged'
	},
	// The tongue-noise check finds the second 63 at phases 0 and 147 only.
	'2026-08-01-down-to-the-third': {
		0: '65 63 63 61 | 4 of 4, 0 charged',
		294: '65 63 61 | 3 of 4, 0 charged',
		441: '65 63 61 | 3 of 4, 0 charged',
		588: '65 63 61 | 3 of 4, 0 charged'
	},
	// The 63 to 61 slur holds 62 for three frames everywhere but phase 0.
	'2026-08-13-blue-note-roll-off': {
		0: '65 63 63 61 | 4 of 4, 0 charged',
		147: '65 63 63 62 61 | 4 of 4, 0 charged',
		294: '65 63 63 62 61 | 4 of 4, 0 charged',
		441: '65 63 63 62 61 | 4 of 4, 0 charged',
		588: '65 63 63 62 61 | 4 of 4, 0 charged'
	},
	// The gap check finds the second 65 at phases 0 and 588 only.
	'2026-08-18-blues-curl-up': {
		0: '62 65 65 | 3 of 3, 0 charged',
		147: '62 65 | 2 of 3, 0 charged',
		294: '62 65 | 2 of 3, 0 charged',
		441: '62 65 | 2 of 3, 0 charged'
	},
	// The clarity check misses the re-tongued 55 at 147; the shape check adds a 57 at 2.03 s at 294 and 441.
	'2026-09-09-climb-to-five': {
		0: '53 55 55 57 | 4 of 4, 0 charged',
		147: '53 55 57 | 3 of 4, 0 charged',
		294: '53 55 55 57 57 | 4 of 4, 0 charged',
		441: '53 55 55 57 57 | 4 of 4, 0 charged'
	},
	// The envelope and clarity checks add 62s at 0.69 s and 1.21 s, a reading gap adds a 56, and the ghosted 60s are found differently at every phase.
	'2026-09-16-sharp-9-flat-9-dom': {
		0: '62 61 62 61 62 60 59 57 56 56 | 7 of 9, 0 charged',
		147: '62 61 62 61 62 62 61 59 57 56 56 | 6 of 9, 0 charged',
		294: '62 62 62 62 59 57 56 56 | 6 of 9, 0 charged',
		441: '62 61 62 62 59 57 56 56 | 6 of 9, 0 charged',
		588: '62 62 62 61 62 59 57 56 56 | 6 of 9, 0 charged'
	},
	// The 67 to 65 slur holds 66 for three frames everywhere but 147, where the take reads 4 of 5.
	'2026-10-03-honeysuckle-rose': {
		0: '67 66 65 57 64 | 2 of 5, 0 charged',
		147: '67 65 57 64 | 4 of 5, 0 charged'
	},
	// The cracked first note is voted 50 at phase 0 and 62 elsewhere; the tongue-noise check adds a 59 at 294 and 588.
	'2026-10-03-honeysuckle-rose-b': {
		0: '50 52 59 | 3 of 5, 0 charged',
		147: '62 52 59 | 3 of 5, 0 charged',
		294: '62 52 59 59 | 3 of 5, 0 charged',
		441: '62 52 59 | 3 of 5, 0 charged',
		588: '62 52 59 59 | 3 of 5, 0 charged'
	},
	// The 62 is voted 50 at 294; at 588 a gap and clarity onset cuts a 48 out of the second 60.
	'2026-10-10-climb-through-the-blue': {
		0: '60 60 62 65 | 4 of 4, 0 charged',
		294: '60 60 50 65 | 3 of 4, 0 charged',
		588: '60 60 60 62 65 | 4 of 4, 0 charged'
	},
	// The gap check finds the second 60 at phases 0 and 147 only.
	'2026-10-10-flat-five-chromatic-down': {
		0: '62 60 60 | 3 of 3, 0 charged',
		294: '62 60 | 2 of 3, 0 charged',
		441: '62 60 | 2 of 3, 0 charged',
		588: '62 60 | 2 of 3, 0 charged'
	},
	// A 67 ms ghost on 45 at 2.93 s at 441.
	'2026-10-17-third-walks-back-to-root': {
		0: '50 54 52 50 | 4 of 4, 0 charged',
		441: '50 45 54 52 50 | 4 of 4, 0 charged'
	},
	// Frames a twelfth up before the first 50 become a note at 588, where the attack detector fires on them.
	'2026-10-24-up-to-the-seventh': {
		0: '50 50 52 55 | 4 of 4, 0 charged',
		588: '69 50 50 52 55 | 4 of 4, 0 charged'
	},
	// The opening 60 is recovered at 0, 147 and 294 only; a reading gap splits the 58 at 588.
	'2026-10-30-pent-turn-syncopated': {
		0: '60 58 55 55 58 | 4 of 4, 0 charged',
		441: '58 55 55 58 | 2 of 4, 0 charged',
		588: '58 55 55 58 | 3 of 4, 0 charged'
	},
	// The gap check loses the second 65 at 441 and 588; gap and shape checks add 67s after 3.3 s.
	'2026-11-15-blue-note-step-up': {
		0: '60 63 65 65 67 | 5 of 5, 0 charged',
		147: '60 63 65 65 67 67 | 5 of 5, 0 charged',
		294: '60 63 65 65 67 67 67 | 5 of 5, 0 charged',
		441: '60 63 65 67 67 67 | 4 of 5, 0 charged',
		588: '60 63 65 67 67 | 4 of 5, 0 charged'
	},
	// An onset at 1.89 s at 294 and 441 adds a third 53.
	'2026-11-15-through-the-blue-to-the-root': {
		0: '53 53 55 58 60 | 5 of 5, 0 charged',
		294: '53 53 53 55 58 60 | 5 of 5, 0 charged',
		441: '53 53 53 55 58 60 | 5 of 5, 0 charged'
	},
	// At 441 the envelope check does not fire on the second 53 and an attack-detector onset there is merged away; an onset at 3.06 s adds a 58 at 588.
	'2026-11-15-through-the-blue-to-the-root-3': {
		0: '53 53 55 58 60 | 5 of 5, 0 charged',
		441: '53 55 58 60 | 4 of 5, 0 charged',
		588: '53 53 55 58 58 60 | 5 of 5, 0 charged'
	},
	// The first 60 keeps a 0.17 s head of 48 at 147.
	'2026-11-25-climb-to-five': {
		0: '58 60 60 62 | 4 of 4, 0 charged',
		147: '58 48 60 62 | 3 of 4, 0 charged'
	},
	// The 72 to 74 slur holds 73 for three frames at 441 and 588.
	'2026-12-14-blue-note-step-up': {
		0: '72 74 | 2 of 3, 0 charged',
		441: '72 73 74 | 2 of 3, 0 charged',
		588: '72 73 74 | 2 of 3, 0 charged'
	},
	// The onset at 1.28 s that keeps the second 72 is missing at 588; a 60 fragment at phase 0 and a 73 sliver elsewhere change the notes without the score.
	'2026-12-14-cry-on-the-blue': {
		0: '72 72 74 | 3 of 3, 0 charged',
		147: '72 72 72 74 | 3 of 3, 0 charged',
		294: '72 72 73 74 | 3 of 3, 0 charged',
		441: '72 72 73 74 | 3 of 3, 0 charged',
		588: '72 73 74 | 2 of 3, 0 charged'
	},
	// The 53 to 56 slur, read on its second harmonic, holds 66 at 294.
	'2026-12-16-honeysuckle-rose': {
		0: '63 61 53 68 60 | 5 of 5, 0 charged',
		294: '63 61 53 66 68 60 | 5 of 5, 0 charged'
	},
	// The 68 to 70 slur holds 69 for three frames at 441 and 588.
	'2026-12-16-reach-for-the-high-cry': {
		0: '63 65 68 70 | 3 of 4, 1 charged',
		441: '63 65 68 69 70 | 3 of 4, 1 charged',
		588: '63 65 68 69 70 | 3 of 4, 1 charged'
	},
	// The recorder corpus: notes segmented | corrections its transcription needs.
	// The same notes with onsets up to 12 ms apart cost one more edit.
	'2026-10-06-apple-jump-6bc44e': {
		0: '64 61 59 57 58 67 66 64 59 59 | 0 edits',
		294: '64 61 59 57 58 67 66 64 59 59 | 1 edits',
		441: '64 61 59 57 58 67 66 64 59 59 | 1 edits',
		588: '64 61 59 57 58 67 66 64 59 59 | 1 edits'
	},
	// The 68 at 0.40 s holds exactly three frames at phases 0 and 588 and fewer at the others.
	'2026-11-04-basis-of-everything-2d1dd1': {
		0: '53 68 60 63 62 58 55 55 | 1 edits',
		147: '53 60 63 62 58 55 55 | 4 edits',
		294: '53 60 63 62 58 55 55 | 4 edits',
		441: '53 60 63 62 58 55 55 | 4 edits'
	},
	// The onset at 5.03 s that makes the third 60 is missing at 588.
	'2026-10-06-blue-monk-a0ada5': {
		0: '63 65 63 62 61 51 59 60 60 | 2 edits',
		588: '63 65 63 62 61 51 59 60 | 2 edits'
	},
	// A 50 ms 42 ahead of the last 66 at 294 and 441.
	'2026-10-06-chromatic-below-chord-tones-4fe32e': {
		0: '49 48 49 54 53 54 58 57 58 61 60 61 66 | 0 edits',
		294: '49 48 49 54 53 54 58 57 58 61 60 61 42 66 | 2 edits',
		441: '49 48 49 54 53 54 58 57 58 61 60 61 42 66 | 2 edits'
	},
	// The same notes; the fitted clock offset moves from 0.128 s to 0.160 s or 0.192 s.
	'2026-11-05-dexter-gordon-go-chromatic-03fa32': {
		0: '46 48 51 54 55 56 57 58 55 56 54 55 | 0 edits',
		147: '46 48 51 54 55 56 57 58 55 56 54 55 | 5 edits',
		294: '46 48 51 54 55 56 57 58 55 56 54 55 | 1 edits',
		441: '46 48 51 54 55 56 57 58 55 56 54 55 | 1 edits'
	},
	// Octave-low slivers ahead of the second 62 and the 59, a 61 sliver in the 60 to 62 slur, and a shape-check repeat of 54.
	'2026-11-02-eric-alexander-chord-tone-lick-ef3e65': {
		0: '66 67 69 66 62 64 66 62 59 60 62 59 54 55 57 54 | 1 edits',
		294: '66 67 69 66 62 64 66 62 59 60 61 62 59 54 54 55 57 54 | 1 edits',
		441: '66 67 69 66 62 64 66 62 59 60 61 62 59 54 54 55 57 54 | 4 edits',
		588: '66 67 69 66 62 64 66 62 59 60 61 62 59 54 54 55 57 54 | 1 edits'
	},
	// Slivers in four slurs (67, 55, 64, 61) and a repeat of 53 at an attack-detector onset both phases have.
	'2026-10-06-fats-navarro-wail-beba69': {
		0: '68 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		147: '68 55 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		294: '68 55 53 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		441: '68 53 53 54 68 58 61 65 63 62 60 61 52 55 59 57 55 56 | 2 edits',
		588: '68 67 53 53 54 68 58 61 65 64 63 62 60 61 52 55 59 57 55 56 | 3 edits'
	},
	// The 53 between 55 and 52 holds three frames or two; the rhythm fit moves with it.
	'2026-10-06-sharp-9-flat-9-dom-c36a96': {
		0: '58 56 58 56 58 56 55 52 | 1 edits',
		147: '58 56 58 56 58 56 55 53 52 | 1 edits',
		441: '58 56 58 56 58 56 55 52 | 3 edits',
		588: '58 56 58 56 58 56 55 52 | 3 edits'
	},
	// Octave-low slivers ahead of a 58 and a 62, a 67 in the middle of the last 55, and 63 slivers in two slurs.
	'2026-11-04-sonny-stitt-indiana-a6b07e': {
		0: '62 63 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 63 58 58 60 57 58 58 57 69 55 55 | 0 edits',
		147: '62 63 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 58 58 60 57 58 58 57 69 55 | 3 edits',
		294: '62 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits',
		441: '62 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits',
		588: '62 63 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits'
	},
	// A reading gap repeats the last 51 at phase 0 only; with the same notes the fit needs 5 to 8 edits at the others.
	'2026-10-06-wouldn-t-it-be-loverly-c49eeb': {
		0: '54 56 54 53 54 58 56 54 51 | 2 edits',
		147: '54 56 54 53 54 58 56 54 51 | 7 edits',
		294: '54 56 54 53 54 58 56 54 51 | 5 edits',
		441: '54 56 54 53 54 58 56 54 51 | 8 edits',
		588: '54 56 54 53 54 58 56 54 51 | 6 edits'
	}
};

/**
 * Why each take in KNOWN differs, as traced on 2026-12-16: the first step of
 * the pipeline at which the two phases part, and the evidence there.
 *   - repeat-check: one of the re-articulation checks (or the reading-gap
 *     split) finds a repeated note at some phases and not at others. Five
 *     of the seven checks appear (tongue noise, gap, clarity, envelope,
 *     shape); no one of them is at fault.
 *   - octave-fragment: a few frames on another partial, at a note's attack
 *     or release, either become a note of their own or win the note's vote.
 *   - glide-sliver: a slur passes through a semitone for about three frames,
 *     and whether it is three decides if the semitone becomes a note.
 *   - short-note: a played note that holds two or three frames.
 *   - attack-detector: the onset worklet fires at one phase and not another.
 *   - ghost-recovery: the ghost-note pass recovers a note at some phases.
 *   - rhythm-fit: the recorder fits another rhythm to the same notes.
 * A take with more than one is filed under the one that changes its score,
 * or its edit count. The comment above each KNOWN entry has the detail.
 */
type Cause = 'repeat-check' | 'octave-fragment' | 'glide-sliver' | 'short-note' | 'attack-detector' | 'ghost-recovery' | 'rhythm-fit';

const CAUSE: Record<string, Cause> = {
	'2026-04-19-upper-neighbor-on-root': 'repeat-check',
	'2026-05-07-locrian-descent': 'short-note',
	'2026-06-30-fifth-sixth-step': 'octave-fragment',
	'2026-07-25-blue-step-down': 'octave-fragment',
	'2026-07-25-root-frame': 'octave-fragment',
	'2026-07-29-sixth-octave-lift': 'repeat-check',
	'2026-08-01-down-to-the-third': 'repeat-check',
	'2026-08-13-blue-note-roll-off': 'glide-sliver',
	'2026-08-18-blues-curl-up': 'repeat-check',
	'2026-09-09-climb-to-five': 'repeat-check',
	'2026-09-16-sharp-9-flat-9-dom': 'repeat-check',
	'2026-10-03-honeysuckle-rose': 'glide-sliver',
	'2026-10-03-honeysuckle-rose-b': 'octave-fragment',
	'2026-10-10-climb-through-the-blue': 'octave-fragment',
	'2026-10-10-flat-five-chromatic-down': 'repeat-check',
	'2026-10-17-third-walks-back-to-root': 'ghost-recovery',
	'2026-10-24-up-to-the-seventh': 'octave-fragment',
	'2026-10-30-pent-turn-syncopated': 'ghost-recovery',
	'2026-11-15-blue-note-step-up': 'repeat-check',
	'2026-11-15-through-the-blue-to-the-root': 'attack-detector',
	'2026-11-15-through-the-blue-to-the-root-3': 'repeat-check',
	'2026-11-25-climb-to-five': 'octave-fragment',
	'2026-12-14-blue-note-step-up': 'glide-sliver',
	'2026-12-14-cry-on-the-blue': 'attack-detector',
	'2026-12-16-honeysuckle-rose': 'glide-sliver',
	'2026-12-16-reach-for-the-high-cry': 'glide-sliver',
	'2026-10-06-apple-jump-6bc44e': 'rhythm-fit',
	'2026-11-04-basis-of-everything-2d1dd1': 'short-note',
	'2026-10-06-blue-monk-a0ada5': 'attack-detector',
	'2026-10-06-chromatic-below-chord-tones-4fe32e': 'octave-fragment',
	'2026-11-05-dexter-gordon-go-chromatic-03fa32': 'rhythm-fit',
	'2026-11-02-eric-alexander-chord-tone-lick-ef3e65': 'octave-fragment',
	'2026-10-06-fats-navarro-wail-beba69': 'glide-sliver',
	'2026-10-06-sharp-9-flat-9-dom-c36a96': 'short-note',
	'2026-11-04-sonny-stitt-indiana-a6b07e': 'octave-fragment',
	'2026-10-06-wouldn-t-it-be-loverly-c49eeb': 'rhythm-fit'
};

/** A reading moved `by` seconds later, its in-window offsets kept on the same samples. */
function shifted(r: PitchReading, by: number, windowEnd: boolean): PitchReading {
	return {
		...r,
		time: r.time + by,
		...(windowEnd && r.shapeBreakAt !== undefined ? { shapeBreakAt: r.shapeBreakAt - ANALYSER_WINDOW } : {}),
		...(windowEnd && r.brightnessLiftAt !== undefined ? { brightnessLiftAt: r.brightnessLiftAt - ANALYSER_WINDOW } : {})
	};
}

/**
 * The phrase a take was scored against: the export's own, or, for an export
 * from before 2026-11 that carries none, its notes as the saved score's rows
 * hold them. Null when the export has neither.
 */
function phraseOf(take: any): Phrase | null {
	if (take?.phrase) return take.phrase;
	const rows: { extra?: boolean; expected?: Note }[] | undefined = take?.scoring?.savedScore?.noteResults;
	const notes = rows?.filter((row) => !row.extra && row.expected).map((row) => row.expected!);
	if (!notes?.length) return null;
	return {
		id: take.context.phraseId,
		name: take.context.phraseName,
		timeSignature: [4, 4],
		key: take.context.concertKey,
		notes,
		harmony: [],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 },
		category: 'pentatonic',
		tags: [],
		source: 'curated'
	};
}

/**
 * What an ear-training or lick-practice take reads at one phase: the MIDI
 * numbers of its notes and, where the export names the phrase, the notes
 * hit and the extras charged.
 */
async function scoredReading(name: string, skip: number): Promise<string> {
	const wav = loadWavFixture(`recordings/${name}.wav`);
	const exportPath = resolve(RECORDINGS, `${name}.json`);
	const take = existsSync(exportPath) ? JSON.parse(readFileSync(exportPath, 'utf8')) : undefined;
	const ctx = take?.context;
	const id: string | undefined = ctx?.instrument?.id;
	const instrument = id && isInstrumentId(id) ? INSTRUMENTS[id] : undefined;
	const raw = await replaySamples(wav.channel.subarray(skip), wav.sampleRate, {
		lockBands: instrument ? harmonicLockBandsFor(instrument) : undefined
	});
	const live = ctx?.source === 'lick-practice';
	const lead = skip / wav.sampleRate;
	const by = lead + (live ? ANALYSER_WINDOW : 0);
	const frame = diagnosticsReplayFrame(ctx?.source, {
		readings: raw.readings.map((r) => shifted(r, by, live)),
		weakReadings: raw.weakReadings.map((r) => shifted(r, by, live)),
		onsets: raw.onsets.map((t) => t + lead),
		duration: raw.duration + lead
	});
	const bleedOnsets: number[] | undefined = ctx?.backingBleedOnsets ??
		(ctx?.metronomeEnabled && ctx.transportSeconds != null
			? getMetronomeBleedOnsets(ctx.transportSeconds, ctx.tempo, frame.duration, ctx.metronomeDenominator, ctx.metronomeGridOriginSeconds)
			: undefined);
	const { detected } = segmentPerformance({
		readings: frame.readings,
		duration: frame.duration,
		workletOnsets: frame.workletOnsets,
		bleedOnsets,
		weakReadings: frame.weakReadings,
		instrument
	});
	const notes = detected.map((n) => n.midi).join(' ');
	const phrase = phraseOf(take);
	if (!phrase) return notes;
	const score = runScorePipeline({
		detected,
		phrase,
		tempo: ctx.tempo,
		transportSeconds: ctx.transportSeconds ?? 0,
		swing: ctx.swing,
		bleedFilterEnabled: false,
		// Continuous lick practice, the mode all four corpus takes were played in.
		octaveInsensitive: live
	}).chosen;
	return `${notes} | ${score.notesHit} of ${score.notesTotal}, ${score.extrasCharged ?? 0} charged`;
}

/**
 * What the recorder makes of a take at one phase: the MIDI numbers it
 * segments, and the corrections its transcription needs.
 */
async function recorderReading(take: (typeof recorderCases)[number], skip: number): Promise<string> {
	const wav = loadWavFixture(`recorder-baseline/${take.file}`);
	const lead = skip / wav.sampleRate;
	const replay = await replaySamples(wav.channel.subarray(skip), wav.sampleRate, { windowAnchor: 'end' });
	// The recorder reads the samples under each reading, so they stay whole
	// and every time is moved onto their clock.
	const result = transcribeTakeWithKey({
		pcm: { samples: wav.channel, sampleRate: wav.sampleRate },
		readings: replay.readings.map((r) => shifted(r, lead, false)),
		weakReadings: replay.weakReadings.map((r) => shifted(r, lead, false)),
		workletOnsets: replay.onsets.map((t) => t + lead),
		anchorOffset: 0,
		tempo: take.tempo
	});
	const notes = (result?.detected ?? []).map((n) => n.midi).join(' ');
	const edits = estimateRecorderEdits(result?.phrase.notes ?? [], take.expected, take.key).total;
	return `${notes} | ${edits} edits`;
}

/**
 * A take's readings by phase when any phase reads otherwise than phase zero:
 * phase zero's, then each one that differs. Empty when all five agree.
 */
async function differences(read: (skip: number) => Promise<string>): Promise<Readings> {
	const reference = await read(0);
	const out: Readings = {};
	for (const skip of PHASES.slice(1)) {
		const reading = await read(skip);
		if (reading !== reference) out[skip] = reading;
	}
	return Object.keys(out).length === 0 ? out : { 0: reference, ...out };
}

const scored = readdirSync(RECORDINGS)
	.filter((file) => file.endsWith('.wav'))
	.map((file) => file.replace(/\.wav$/, ''))
	.sort();

describe('frame phase: every scored take reads the same notes wherever its frames fall', () => {
	it('covers the whole corpus, at phases inside one hop', () => {
		expect(scored.length).toBeGreaterThanOrEqual(64);
		expect(PHASES[0]).toBe(0);
		expect(Math.max(...PHASES)).toBeLessThan(HOP);
		// An entry for a take that is gone would hold nothing.
		const names = new Set([...scored, ...recorderCases.map((take) => take.file.replace(/\.wav$/, ''))]);
		expect(Object.keys(KNOWN).filter((name) => !names.has(name))).toEqual([]);
	});

	it.each(scored)('%s', async (name) => {
		expect(await differences((skip) => scoredReading(name, skip))).toEqual(KNOWN[name] ?? {});
	}, 120_000);
});

describe('frame phase: every recorder take segments into the same notes wherever its frames fall', () => {
	it('covers the recorder corpus', () => {
		expect(recorderCases.length).toBeGreaterThanOrEqual(14);
	});

	it.each(recorderCases.map((take) => [take.file.replace(/\.wav$/, ''), take] as const))('%s', async (name, take) => {
		expect(await differences((skip) => recorderReading(take, skip))).toEqual(KNOWN[name] ?? {});
	}, 120_000);
});

describe('frame phase: what is open', () => {
	const entries = Object.entries(KNOWN);
	/** The number before `unit` in a reading's result, e.g. the 3 of "3 of 4". */
	const count = (reading: string, unit: RegExp) => Number(reading.split(' | ')[1]?.match(unit)?.[1]);
	/** A take's result at phase zero and at each phase listed after it. */
	const results = (readings: Readings, unit: RegExp) => {
		const [zero, ...others] = Object.keys(readings).map(Number).sort((a, b) => a - b).map((phase) => count(readings[phase], unit));
		return { zero, others };
	};

	it('every entry starts from phase zero and lists a phase that differs from it', () => {
		for (const [name, readings] of entries) {
			const phases = Object.keys(readings).map(Number);
			expect(phases, name).toContain(0);
			expect(phases.length, name).toBeGreaterThan(1);
			for (const phase of phases) {
				expect(PHASES, name).toContain(phase);
				if (phase !== 0) expect(readings[phase], name).not.toBe(readings[0]);
			}
		}
	});

	it('every entry names its cause: 9 repeat checks, 10 octave fragments, 6 glide slivers, 3 short notes, 3 attack detector, 2 ghost recovery, 3 rhythm fit', () => {
		expect(Object.keys(CAUSE).sort()).toEqual(Object.keys(KNOWN).sort());
		const tally: Partial<Record<Cause, number>> = {};
		for (const cause of Object.values(CAUSE)) tally[cause] = (tally[cause] ?? 0) + 1;
		expect(tally).toEqual({
			'repeat-check': 9, 'octave-fragment': 10, 'glide-sliver': 6, 'short-note': 3,
			'attack-detector': 3, 'ghost-recovery': 2, 'rhythm-fit': 3
		});
	});

	it('of the 11 scored takes that lose a hit, 7 are repeat checks, 2 octave fragments, 1 ghost recovery and 1 the attack detector', () => {
		const losing = entries.filter(([name, readings]) => {
			if (!scored.includes(name)) return false;
			const { zero, others } = results(readings, /(\d+) of/);
			return Math.min(...others) < zero;
		});
		const tally: Partial<Record<Cause, number>> = {};
		for (const [name] of losing) tally[CAUSE[name]] = (tally[CAUSE[name]] ?? 0) + 1;
		expect(tally).toEqual({ 'repeat-check': 7, 'octave-fragment': 2, 'ghost-recovery': 1, 'attack-detector': 1 });
	});

	it('26 of the scored takes read other notes at another phase; 11 lose a hit there and one gains', () => {
		const takes = entries.filter(([name]) => scored.includes(name));
		expect(takes).toHaveLength(26);
		const hits = takes.map(([, readings]) => results(readings, /(\d+) of/)).filter(({ zero }) => !Number.isNaN(zero));
		expect(hits.filter(({ zero, others }) => Math.min(...others) < zero)).toHaveLength(11);
		expect(hits.filter(({ zero, others }) => Math.max(...others) > zero)).toHaveLength(1);
	});

	it('10 of the recorder takes differ; 9 need more corrections at another phase and none fewer', () => {
		const takes = entries.filter(([name]) => !scored.includes(name));
		expect(takes).toHaveLength(10);
		const edits = takes.map(([, readings]) => results(readings, /(\d+) edits/));
		expect(edits.filter(({ zero, others }) => Math.max(...others) > zero)).toHaveLength(9);
		expect(edits.filter(({ zero, others }) => Math.min(...others) < zero)).toHaveLength(0);
	});
});
