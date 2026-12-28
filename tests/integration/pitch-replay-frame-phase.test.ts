import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaySamples } from '$lib/audio/replay';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { diagnosticsReplayFrame } from '$lib/audio/capture-window';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { REPLAY_VOTE_PHASES } from '$lib/audio/phase-vote';
import { transcribeTakeWithKey } from '$lib/audio/record-transcription';
import {
	isNotchInNote, isTonguedNotch, NOTCH_CLEAR_DB, UPPER_NOTCH_DB, UPPER_NOTCH_MIN_WIDTH,
	REATTACK_NOTCH_DB, REATTACK_STEP_DB, REATTACK_UPPER_STEP_DB, REATTACK_MIN_WIDTH, REATTACK_MIN_LEVEL_DB, type LevelNotch
} from '$lib/audio/level-notch';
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
 * fitted, and the first run showed it: of 64 scored takes 26 read other notes
 * at another phase, 11 lost a hit there and one gained two; of 14 recorder
 * takes 10 differed, 9 needed more corrections at another phase and none
 * fewer. The tests at the end count what the table holds now.
 *
 * Since 2026-12-16 the paths that hold the samples also read tongued repeats
 * from them, with no frame grid (level-notch.ts), and each replay here hands
 * the segmenter its notches as the app does: the rescore and the recorder
 * do, lick practice does not. "What the samples hold" at the end keeps the
 * notches themselves: which are tongues, that each is one at every phase,
 * and that nothing sits in the gaps the rule's lines were put in.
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
	// The tongue-noise check finds a second 60 at 1.73 s at phase 588 only. A take with no export, so it is read as replayed: no click grid to tell a click from a tongue, and no vote across phases, which the rescore of an ear-training take has had since 2026-12-18 and which would drop an onset one phase of five found. The samples hold no tongue there (a notch of 1.6–1.8 dB, 8 ms long).
	'2026-04-19-upper-neighbor-on-root': {
		0: '60 62 60',
		588: '60 62 60 60'
	},
	// Three ghosted notes, each about 50 ms of agreeing frames. The first two, between Ds, are read at every phase: the second since 2026-12-17, the first since 2026-12-19, as a dip from the D and back (`findNeighbourDips`). Until then it was lost at 294 and 588, where two of its frames agree and a third reads the note two octaves down, under the detector's floor, or has no pick. The third, before the B, has two agreeing frames at 294, 441 and 588, with a click blanking the frames after them, and reads 60.43 or 60.50 where it is found, a C at phase 0 and a C# at 147. The envelope and clarity checks also add 62s at 0.69 s and 1.21 s.
	'2026-09-16-sharp-9-flat-9-dom': {
		0: '62 61 62 61 62 60 59 57 56 | 7 of 9, 0 charged',
		147: '62 61 62 61 62 62 61 59 57 56 | 6 of 9, 0 charged',
		294: '62 61 62 61 62 59 57 56 | 6 of 9, 0 charged',
		441: '62 61 62 61 62 59 57 56 | 6 of 9, 0 charged',
		588: '62 61 62 61 62 59 57 56 | 6 of 9, 0 charged'
	},
	// A 59 is added at 294 and 588, and the vote across phases (2026-12-18) leaves it: the note is cut there in the frames themselves, not by a re-articulation onset. (The cracked first note reads 62 at every phase since 2026-12-17; it was voted 50 at phase 0, seven raw frames low against five.) The 60 is the line's C4, a 70 ms note 30–40 cents sharp that no frame read at any phase: since 2026-12-19 the fine pitch track holds it at every one (fine-pitch.ts), 4 of 5 where it read 3.
	'2026-10-03-honeysuckle-rose-b': {
		0: '62 60 52 59 | 4 of 5, 0 charged',
		294: '62 60 52 59 59 | 4 of 5, 0 charged',
		588: '62 60 52 59 59 | 4 of 5, 0 charged'
	},
	// Lick practice, with the band. The Ab3 (207.6 Hz) reads at 415 Hz, its 2nd harmonic. Until 2026-12-19 it read 68 at every phase; the series test now reaches it (`LockBand.seriesMaxFrequency`) and flags six of its nine frames at 0, 294 and 441, which the 60% vote folds, and five at 147 and 588. Any octave counts here, so the result is the same; in ear training the 68 would be a wrong note.
	'2026-12-16-honeysuckle-rose': {
		0: '63 61 53 56 60 | 5 of 5, 0 charged',
		147: '63 61 53 68 60 | 5 of 5, 0 charged',
		588: '63 61 53 68 60 | 5 of 5, 0 charged'
	},
	// Lick practice, 165 BPM. The D3 is a soft eighth of about 0.1 s: three confident frames at 294 and 441, a note; two with a weak one either side at 0, 147 and 588, which the ghost pass reads since 2026-12-18 (it used to judge only the longest plateau in the hole, the dying tail of the Bb) in the line's register, a D4. Any octave counts in lick practice: 5 of 5 at every phase, where three read 4.
	'2026-12-18-honeysuckle-rose': {
		0: '60 58 62 53 57 | 5 of 5, 0 charged',
		294: '60 58 50 53 57 | 5 of 5, 0 charged',
		441: '60 58 50 53 57 | 5 of 5, 0 charged'
	},
	// A 50–67 ms transition from the written E to F# reads as 45 except
	// at 294. All five phases must pair the E and leave the transition free.
	'2026-12-28-maj7-arpeggio-dotted-quarter-eig': {
		0: '48 50 45 52 55 | 1 of 4, 0 charged',
		294: '48 50 52 55 | 1 of 4, 0 charged'
	},
	// The recorder corpus: notes segmented | corrections its transcription needs.
	// The same notes; at 294 the last note's release reads an eighth shorter.
	'2026-10-06-apple-jump-6bc44e': {
		0: '64 61 59 57 58 67 66 64 59 59 | 0 edits',
		294: '64 61 59 57 58 67 66 64 59 59 | 1 edits'
	},
	// The second note, an Ab3 read an octave up, holds exactly three confident frames at phases 0 and 588 and is a note there, an Ab4 the recorder's octave pass puts right. At the other three no frame held it (4, 4 and 2 edits); since 2026-12-19 the recorder reads the fine track's brief notes and finds it there, in the line's register: 1 edit at every phase.
	'2026-11-04-basis-of-everything-2d1dd1': {
		0: '53 68 60 63 62 58 55 55 | 1 edits',
		147: '53 56 60 63 62 58 55 55 | 1 edits',
		294: '53 56 60 63 62 58 55 55 | 1 edits',
		441: '53 56 60 63 62 58 55 55 | 1 edits'
	},
	// The same notes; at 294 and 441 the last note's release reads an eighth shorter. (Until every note start was timed by its first pitched window, the pickup was fitted as eighths at 147: 5 edits.)
	'2026-11-05-dexter-gordon-go-chromatic-03fa32': {
		0: '46 48 51 54 55 56 57 58 55 56 54 55 | 0 edits',
		294: '46 48 51 54 55 56 57 58 55 56 54 55 | 1 edits',
		441: '46 48 51 54 55 56 57 58 55 56 54 55 | 1 edits'
	},
	// A shape-check repeat of 54 at three phases, which the transcription drops: 1 edit everywhere.
	'2026-11-02-eric-alexander-chord-tone-lick-ef3e65': {
		0: '66 67 69 66 62 64 66 62 59 60 62 59 54 55 57 54 | 1 edits',
		294: '66 67 69 66 62 64 66 62 59 60 62 59 54 54 55 57 54 | 1 edits',
		441: '66 67 69 66 62 64 66 62 59 60 62 59 54 54 55 57 54 | 1 edits',
		588: '66 67 69 66 62 64 66 62 59 60 62 59 54 54 55 57 54 | 1 edits'
	},
	// Notes whose ends drift half a semitone and read as their neighbour for three frames that stay put (a 67 under the first 68, a 61 over the 60), a 55 where the locked 56 lets go.
	'2026-10-06-fats-navarro-wail-beba69': {
		0: '68 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		147: '68 55 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		294: '68 55 53 54 68 58 61 65 63 62 60 52 55 59 57 55 56 | 2 edits',
		441: '68 53 54 68 58 61 65 63 62 60 61 52 55 59 57 55 56 | 2 edits',
		588: '68 67 53 54 68 58 61 65 63 62 60 61 52 55 59 57 55 56 | 3 edits'
	},
	// A 63 of about 0.1 s that the reference has, at 1.27 s, is missing at 294 and 441, and the 0.15 s C3 fragment at 8.3 s stands as a 48 at 147 and as a 60 at 294. (The last 55 is two in the reference; the attack onset that split it was found at phase 0 only, and by a minority of the detector's block placements.)
	'2026-11-04-sonny-stitt-indiana-a6b07e': {
		0: '62 63 58 55 50 50 55 58 62 60 58 57 55 54 57 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits',
		147: '62 63 58 55 50 50 55 58 62 60 58 57 55 54 57 48 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits',
		294: '62 58 55 50 50 55 58 62 60 58 57 55 54 57 60 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits',
		441: '62 58 55 50 50 55 58 62 60 58 57 55 54 57 60 63 62 58 58 60 57 58 58 57 69 55 | 1 edits'
	},
	// Two readings of the rhythm cost nearly the same (a late triplet pickup, or straight eighths from the and of one), and the recovered 52 comes and goes: 1 edit at phases 0 and 294, 2 to 4 at the others.
	'2026-10-06-wouldn-t-it-be-loverly-c49eeb': {
		0: '54 56 54 53 54 58 56 54 51 | 1 edits',
		147: '54 56 54 53 54 58 56 54 51 | 3 edits',
		441: '54 56 54 53 54 58 56 54 51 | 4 edits',
		588: '54 56 54 53 54 58 56 54 51 | 2 edits'
	}
};

/**
 * Why each take in KNOWN differs, as traced on 2026-12-16: for each note the
 * final readings do not share, the step of the pipeline that made or lost it
 * at one phase and not the other. (The first sort filed a take under the
 * first step at which two phases part, which is not always the step that
 * reaches the final notes: four takes filed as octave fragments were not.)
 *   - repeat-check: one of the re-articulation checks (or the reading-gap
 *     split) finds a repeated note at some phases and not at others. Five
 *     of the seven checks appear (tongue noise, gap, clarity, envelope,
 *     shape); no one of them is at fault. The takes whose repeat a frame
 *     check MISSED at some phase left the list on 2026-12-16, when the
 *     paths that hold the samples began to read the tongue from them
 *     (level-notch.ts). Those left are the ones that rule does not reach,
 *     each for the reason its comment gives: a repeat too close to a change
 *     of pitch, no click grid in the export, or a repeat the frame checks
 *     ADD on a held note, which the notch rule never removes.
 *     Since 2026-12-18 an ear-training take is read here as its rescore
 *     reads it: at five frame phases, a repeat being one the majority found
 *     (phase-vote.ts). Four takes left the list by it. The three still
 *     filed here are a take with no export (read as replayed, no vote), a
 *     note the frames themselves cut in two, and a recorder take (the
 *     recorder reads one phase).
 *   - octave-fragment: a few frames on another partial at a note's attack
 *     either become a note of their own or win the note's vote. Three takes
 *     filed here were fixed on 2026-12-16 and left the list (Root Frame,
 *     Climb to Five 2026-11-25, the recorder's Chromatic Below Chord Tones),
 *     and the last three on 2026-12-17: a cracked attack about as long as
 *     its note is now told from it by order and not by which has the more
 *     frames, and a note that begins within one analyser window of the
 *     attack onset for the same pitch is that note.
 *   - glide-sliver: a slur passes through a semitone for about three frames,
 *     and whether it was three decided if the semitone became a note. All
 *     nine takes filed here left the list or this class on 2026-12-16, when
 *     three frames on a MIDI stopped establishing a note unless they stay
 *     within `PITCH_HOLD_SPAN` of each other, and a hole in a slur stopped
 *     counting as a repeat unless the old pitch comes back after it.
 *   - pitch-drift: the end of a note drifts half a semitone and reads as its
 *     neighbour for three frames that do stay put.
 *   - transition: the change between two played notes briefly reads as a third pitch.
 *   - short-note: a played note that holds two or three frames. Since
 *     2026-12-19 each frame also reads its newest 23 ms by itself, and a note
 *     that stands still on that track is a note whatever its frames round
 *     to (fine-pitch.ts): Locrian Descent's 57, lost at one phase of five,
 *     left the list, and the 2026-12-19 Wouldn't It Be Loverly, which read
 *     7 to 10 of 10 across phases when it was played, never entered it. The
 *     recorder reads that track's brief notes since the same day's survey
 *     of its private archive: its Sharp 9 Flat 9 Dom take (a 53 found at one
 *     phase of five) left the list, and Basis of Everything needs one
 *     correction at every phase where three needed 4, 4 and 2.
 *   - attack-detector: the onset detector fired at one phase and not another.
 *     It read blocks of 128 samples at one placement, a block is shorter
 *     than a cycle of most notes, and a swell reached its threshold at some
 *     placements only. All five takes filed here left the list on
 *     2026-12-17, when it began to ask every placement and take the majority
 *     (onset-core.ts); the last describe in this file holds that.
 *   - ghost-recovery: the ghost-note pass recovers a note at some phases.
 *     Two of the three takes filed here left the list on 2026-12-17 (a
 *     third-harmonic reading taken for a ghost, and an opening burst that
 *     fell between two rules' ideas of a complete warmup). The one left has
 *     ghosts of about 50 ms, which three frames 17 ms apart can miss.
 *   - rhythm-fit: the recorder fits another rhythm to the same notes. The
 *     fit itself holds under timing noise (11 of 14 takes never change with
 *     every note moved at random by up to 17 ms); what moved it was the note
 *     starts it was handed, timed two ways about 100 ms apart. Since
 *     2026-12-16 `recorderBoundaries` times every start by its first pitched
 *     window, and the corrections over 14 takes at five phases fell from 111
 *     to 85 (12 at phase zero before and after).
 *   - lock-vote: a note read on its 2nd harmonic folds when 60% of its
 *     frames are flagged as a lock. A short note with the band under it can
 *     sit on that line, a frame over it at one phase and a frame under at
 *     the next (2026-12-19).
 * A take with more than one is filed under the one that changes its score,
 * or its edit count. The comment above each KNOWN entry has the detail.
 */
type Cause = 'repeat-check' | 'pitch-drift' | 'short-note' | 'ghost-recovery' | 'rhythm-fit' | 'lock-vote' | 'transition';

const CAUSE: Record<string, Cause> = {
	'2026-04-19-upper-neighbor-on-root': 'repeat-check',
	'2026-09-16-sharp-9-flat-9-dom': 'ghost-recovery',
	'2026-10-03-honeysuckle-rose-b': 'repeat-check',
	'2026-12-16-honeysuckle-rose': 'lock-vote',
	'2026-12-18-honeysuckle-rose': 'short-note',
	'2026-12-28-maj7-arpeggio-dotted-quarter-eig': 'transition',
	'2026-10-06-apple-jump-6bc44e': 'rhythm-fit',
	'2026-11-04-basis-of-everything-2d1dd1': 'short-note',
	'2026-11-05-dexter-gordon-go-chromatic-03fa32': 'rhythm-fit',
	'2026-11-02-eric-alexander-chord-tone-lick-ef3e65': 'repeat-check',
	'2026-10-06-fats-navarro-wail-beba69': 'pitch-drift',
	'2026-11-04-sonny-stitt-indiana-a6b07e': 'short-note',
	'2026-10-06-wouldn-t-it-be-loverly-c49eeb': 'rhythm-fit'
};

/** Every notch of the horn band's level each replay below read from the samples, by take and phase, on the samples' own clock. */
const NOTCHES = new Map<string, Map<number, LevelNotch[]>>();
/** The same for the notches of the band above 1.5 kHz (`findUpperNotches`). */
const UPPER_NOTCHES = new Map<string, Map<number, LevelNotch[]>>();
/** The attack detector's onsets at each replay, on the recording's own clock. */
const ONSETS = new Map<string, Map<number, number[]>>();

/** File one replay's detector onsets under its take and phase, `lead` seconds into the recording. */
function keepOnsets(name: string, skip: number, onsets: number[], lead: number): void {
	if (!ONSETS.has(name)) ONSETS.set(name, new Map());
	ONSETS.get(name)!.set(skip, onsets.map((t) => t + lead));
}

/** File one replay's notches under its take and phase, moved onto the samples' own clock. */
function keepNotches(name: string, skip: number, notches: LevelNotch[], toSamples: number): void {
	for (const [store, upper] of [[NOTCHES, false], [UPPER_NOTCHES, true]] as const) {
		if (!store.has(name)) store.set(name, new Map());
		store.get(name)!.set(skip, notches.filter((n) => Boolean(n.upper) === upper).map((n) => ({ ...n, time: n.time + toSamples })));
	}
}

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
	// An ear-training take as the rescore reads it: at several frame phases,
	// its repeats voted on (phase-vote.ts).
	const raw = await replaySamples(wav.channel.subarray(skip), wav.sampleRate, {
		lockBands: instrument ? harmonicLockBandsFor(instrument) : undefined,
		votePhases: ctx?.source === 'ear-training' ? REPLAY_VOTE_PHASES : 1
	});
	const live = ctx?.source === 'lick-practice';
	const lead = skip / wav.sampleRate;
	const by = lead + (live ? ANALYSER_WINDOW : 0);
	// The stores below hold the five phases of the sweep, not the off-grid ones.
	if (!live && PHASES.includes(skip)) keepNotches(name, skip, raw.notches, lead + ANALYSER_WINDOW / 2);
	if (PHASES.includes(skip)) keepOnsets(name, skip, raw.onsets, lead);
	const frame = diagnosticsReplayFrame(ctx?.source, {
		readings: raw.readings.map((r) => shifted(r, by, live)),
		weakReadings: raw.weakReadings.map((r) => shifted(r, by, live)),
		onsets: raw.onsets.map((t) => t + lead),
		duration: raw.duration + lead,
		// The rescore holds the samples and their notches; lick practice scores
		// its live frames and has neither, and the frame hands it none.
		notches: raw.notches.map((n) => ({ ...n, time: n.time + by, stretchEnd: n.stretchEnd + by })),
		alternates: raw.alternates?.map((stream) => ({
			readings: stream.readings.map((r) => shifted(r, by, live)),
			weakReadings: stream.weakReadings.map((r) => shifted(r, by, live))
		}))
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
		instrument,
		notches: frame.notches,
		alternates: frame.alternates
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
	if (name === '2026-12-28-maj7-arpeggio-dotted-quarter-eig') {
		const paired = score.noteResults.filter(row => !row.extra).map(row => row.detected?.midi);
		expect(paired, `phase ${skip}`).toEqual([48, 50, 52, 55]);
		expect(score.rhythmAccuracy).toBeGreaterThan(0.89);
	}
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
	keepNotches(take.file.replace(/\.wav$/, ''), skip, replay.notches, lead - ANALYSER_WINDOW / 2);
	keepOnsets(take.file.replace(/\.wav$/, ''), skip, replay.onsets, lead);
	// The recorder reads the samples under each reading, so they stay whole
	// and every time is moved onto their clock.
	const result = transcribeTakeWithKey({
		pcm: { samples: wav.channel, sampleRate: wav.sampleRate },
		readings: replay.readings.map((r) => shifted(r, lead, false)),
		weakReadings: replay.weakReadings.map((r) => shifted(r, lead, false)),
		workletOnsets: replay.onsets.map((t) => t + lead),
		notches: replay.notches.map((n) => ({ ...n, time: n.time + lead, stretchEnd: n.stretchEnd + lead })),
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

/**
 * Every place in the corpora where the samples hold a tongue by
 * `isTonguedNotch`: take, seconds into the recording, and which rule. Each
 * was checked against the take's line on 2026-12-16: a repeat the line asks
 * for, or one the player plainly made (the three Fs of Locrian Descent, as
 * its regression block has had them since May; the re-tongued Bb at 12.3 s
 * of Sonny Stitt - Indiana, which the attack detector finds as well).
 */
const TONGUES = [
	'2026-05-07-locrian-descent 1.75 clear',
	'2026-05-07-locrian-descent 2.09 clear',
	'2026-05-22-blues-curl-up 1.15 clear',
	'2026-05-22-blues-curl-up-b 1.07 slight',
	'2026-06-24-blues-curl-up 1.02 slight',
	'2026-07-25-blue-note-step-up 0.69 clear',
	'2026-08-01-down-to-the-third 1.06 slight',
	'2026-08-01-flat-five-chromatic-down 1.22 slight',
	'2026-08-11-blue-note-climb 1.64 slight',
	'2026-08-11-curl-to-the-floor 2.68 clear',
	'2026-08-18-blues-curl-up 1.66 slight',
	'2026-09-09-climb-to-five 1.54 clear',
	'2026-10-03-four-to-five 1.82 clear',
	'2026-10-10-blue-note-step-up 1.28 clear',
	'2026-10-10-climb-through-the-blue 1.15 clear',
	'2026-10-10-flat-five-chromatic-down 1.77 slight',
	'2026-11-04-sonny-stitt-indiana-a6b07e 12.31 clear',
	'2026-11-04-through-the-blue-to-the-root-2 2.17 clear',
	'2026-11-10-blue-note-drop 1.75 clear',
	'2026-11-15-blue-note-step-up 2.70 clear',
	'2026-11-15-blue-note-step-up-2 2.79 clear',
	'2026-11-15-through-the-blue-to-the-root-2 2.22 clear',
	'2026-11-15-through-the-blue-to-the-root-3 2.27 clear',
	'2026-11-25-climb-to-five 1.54 clear',
	'2026-12-14-cry-on-the-blue 1.24 clear',
	'2026-12-16-root-climb 3.45 clear'
];

/**
 * Tongued repeats whose notch is 4.6 to 5.4 dB, under the clear line and
 * with no transient on them. The frame checks find each at all five phases.
 */
/**
 * Tongues the scan judges at some phases only, with the phases that judge
 * them. The scan leaves the last 100 ms of a stretch alone, and this one sits
 * on that line: the second G3 of the 2026-09-09 Climb to Five is tongued 12.6
 * dB deep and then speaks an octave up for two frames or three. Since
 * 2026-12-19 the lock test flags those frames; three of them vote and fold,
 * which carries the stretch 50 ms further and puts the tongue 106 ms from its
 * end, and two cannot vote. The take reads the same notes either way (the
 * frame checks find the repeat and the phase vote keeps it).
 */
const TONGUES_AT_SOME_PHASES: Record<string, number[]> = {
	'2026-09-09-climb-to-five 1.54': [0, 147, 294]
};

const TONGUES_UNDER_THE_LINE = [
	'2026-05-20-blues-curl-down 0.59',
	'2026-07-25-blue-step-down 0.82',
	'2026-09-18-blues-curl-up 3.04',
	'2026-10-24-up-to-the-seventh 2.39'
];

/**
 * Tongues only the band above 1.5 kHz shows (2026-12-18): the tongue rests on
 * the reed, the full level gives under 2 dB, and no frame check and no level
 * notch finds the repeat at any phase. Andy flagged both takes.
 */
const DAMPED_TONGUES = [
	'2026-12-14-blue-note-step-up 1.23',
	'2026-12-18-step-up-blue 2.40'
];

/**
 * A tongue ahead of a louder note (2026-12-20): the first note of a repeated
 * pair ghosted, the second tongued with an accent. The level never comes
 * down, so no frame check and no level notch finds it, and the upper band's
 * notch sits under the ghosted note alone, shallower than UPPER_NOTCH_DB.
 * Andy flagged the take. The REATTACK_* lines in level-notch.ts take it.
 */
const REATTACK_TONGUES = [
	'2026-12-20-blues-walk-down 1.17'
];

/**
 * Every other place where that band's notch is a tongue at some phase. Each
 * is a repeat in TONGUES or TONGUES_UNDER_THE_LINE above, or one the frame
 * checks find at every phase; the upper notch adds no boundary there. A
 * place that joins this list is a new boundary until shown otherwise.
 */
const UPPER_TONGUES_FOUND_ANYWAY = [
	'2026-05-07-locrian-descent 1.75',
	'2026-05-20-blues-curl-down 0.57',
	'2026-05-20-blues-curl-up 1.20',
	'2026-05-22-blues-curl-up 1.15',
	'2026-05-22-blues-curl-up-b 1.07',
	'2026-06-24-blues-curl-up 1.08',
	'2026-07-30-climb-to-five 0.87',
	'2026-08-01-flat-five-chromatic-down 1.23',
	'2026-08-11-blue-note-climb 1.63',
	'2026-08-11-curl-to-the-floor 2.66',
	'2026-09-18-blues-curl-up 3.02',
	'2026-10-03-four-to-five 1.83',
	'2026-10-10-climb-through-the-blue 1.13',
	'2026-11-04-sonny-stitt-indiana-a6b07e 12.30',
	'2026-11-04-through-the-blue-to-the-root-2 2.15',
	'2026-11-10-blue-note-drop 1.75',
	'2026-11-15-blue-note-step-up 2.69',
	'2026-11-15-blue-note-step-up-2 2.76',
	'2026-11-15-through-the-blue-to-the-root 2.16',
	'2026-11-15-through-the-blue-to-the-root-2 2.20',
	'2026-11-25-climb-to-five 1.53',
	'2026-12-14-cry-on-the-blue 1.24',
	'2026-12-16-root-climb 3.44'
];

/**
 * What the band does with no tongue: the ripple 0.14 s after Step Up Blue's
 * tongue (6.9–7.4 dB), and a held E3 (6.0–6.4).
 */
const HELD_UPPER_NOTCHES = [
	'2026-12-18-step-up-blue 2.54',
	'2026-10-24-slow-climb-to-the-third 2.28'
];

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

/**
 * The rescore reads a take at five frame phases a fifth of a hop apart and
 * votes (phase-vote.ts), so at the five phases above it is handed the same
 * five streams in another order, and agreeing there proves little about the
 * vote. These phases fall half-way between: five other streams. The takes
 * are the ones a repeat check made unsteady before the vote (the entries
 * that were filed `repeat-check`), and the two takes the samples' upper band
 * fixed.
 */
const OFF_GRID_PHASES = [73, 220, 367, 514, 661];
const VOTED_TAKES = [
	'2026-06-30-fifth-sixth-step',
	'2026-07-29-sixth-octave-lift',
	'2026-08-11-curl-to-the-floor',
	'2026-09-09-climb-to-five',
	'2026-10-03-honeysuckle-rose-b',
	'2026-10-10-blue-note-step-up',
	'2026-11-15-blue-note-step-up',
	'2026-12-14-blue-note-step-up',
	'2026-12-18-step-up-blue',
	'2026-12-20-blues-walk-down'
];
/** What each of those takes reads at phase zero, which at the five phases above it reads at every one. */
const VOTED_READING: Record<string, string> = {
	// The envelope check's repeat on the held 55, found at two phases of five, is gone.
	'2026-06-30-fifth-sixth-step': '53 55 | 2 of 2, 0 charged',
	// See OFF_GRID_KNOWN: this reading holds at the sweep's five phases only.
	'2026-07-29-sixth-octave-lift': '52 52 55 | 2 of 2, 0 charged',
	'2026-08-11-curl-to-the-floor': '62 60 60 58 55 | 5 of 5, 0 charged',
	// The re-tongued 55, missed at one phase of five, is read at every one; the shape check's second 57, found at two, is gone.
	'2026-09-09-climb-to-five': '53 55 55 57 | 4 of 4, 0 charged',
	// With the 60 the fine pitch track holds since 2026-12-19 (see KNOWN).
	'2026-10-03-honeysuckle-rose-b': '62 60 52 59 | 4 of 5, 0 charged',
	'2026-10-10-blue-note-step-up': '60 60 62 | 3 of 3, 0 charged',
	// The price of a majority: the shape check splits the held last 67 at four phases of five, so that split is now read at every phase, phase zero included (uncharged). The gap check's third 67, found at two, is gone.
	'2026-11-15-blue-note-step-up': '60 63 65 65 67 67 | 5 of 5, 0 charged',
	'2026-12-14-blue-note-step-up': '72 72 74 | 3 of 3, 0 charged',
	'2026-12-18-step-up-blue': '63 65 65 67 | 4 of 4, 0 charged',
	// The second 55 is the attack detector's split of the held last note, uncharged.
	'2026-12-20-blues-walk-down': '62 60 60 58 55 55 | 5 of 5, 0 charged'
};
/** What a voted take reads at an off-grid phase when that is not what it reads at phase zero. */
const OFF_GRID_KNOWN: Record<string, Readings> = {
	// The tongue-noise check's second repeat of the locked 52, at 1.26 s, is found at about half of all frame phases: two of the five the sweep reads and three of these five. A vote of five cannot settle an even split; no click grid in this export.
	'2026-07-29-sixth-octave-lift': {
		0: '52 52 55 | 2 of 2, 0 charged',
		73: '52 52 52 55 | 2 of 2, 0 charged',
		220: '52 52 52 55 | 2 of 2, 0 charged',
		367: '52 52 52 55 | 2 of 2, 0 charged',
		514: '52 52 52 55 | 2 of 2, 0 charged',
		661: '52 52 52 55 | 2 of 2, 0 charged'
	},
	// The 59 its frames cut in two at some phases (see KNOWN): not an onset the vote reads.
	'2026-10-03-honeysuckle-rose-b': {
		0: '62 60 52 59 | 4 of 5, 0 charged',
		367: '62 60 52 59 59 | 4 of 5, 0 charged'
	}
};

describe('frame phase: the vote holds between the phases it reads', () => {
	it.each(VOTED_TAKES)('%s', async (name) => {
		const reference = await scoredReading(name, 0);
		expect(reference).toBe(VOTED_READING[name]);
		const out: Readings = {};
		for (const skip of OFF_GRID_PHASES) {
			const reading = await scoredReading(name, skip);
			if (reading !== reference) out[skip] = reading;
		}
		expect(Object.keys(out).length === 0 ? out : { 0: reference, ...out }).toEqual(OFF_GRID_KNOWN[name] ?? {});
	}, 240_000);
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

	it('every entry names its cause: 3 repeat checks, 1 pitch drift, 3 short notes, 1 ghost recovery, 3 rhythm fit, 1 lock vote, 1 transition', () => {
		expect(Object.keys(CAUSE).sort()).toEqual(Object.keys(KNOWN).sort());
		const tally: Partial<Record<Cause, number>> = {};
		for (const cause of Object.values(CAUSE)) tally[cause] = (tally[cause] ?? 0) + 1;
		expect(tally).toEqual({
			'repeat-check': 3, 'pitch-drift': 1, 'short-note': 3,
			'ghost-recovery': 1, 'rhythm-fit': 3, 'lock-vote': 1, transition: 1
		});
	});

	it('the 1 scored take that loses a hit is ghost recovery', () => {
		const losing = entries.filter(([name, readings]) => {
			if (!scored.includes(name)) return false;
			const { zero, others } = results(readings, /(\d+) of/);
			return Math.min(...others) < zero;
		});
		const tally: Partial<Record<Cause, number>> = {};
		for (const [name] of losing) tally[CAUSE[name]] = (tally[CAUSE[name]] ?? 0) + 1;
		expect(tally).toEqual({ 'ghost-recovery': 1 });
	});

	it('6 of the scored takes read other notes at another phase; 1 loses a hit there and none gains', () => {
		const takes = entries.filter(([name]) => scored.includes(name));
		expect(takes).toHaveLength(6);
		const hits = takes.map(([, readings]) => results(readings, /(\d+) of/)).filter(({ zero }) => !Number.isNaN(zero));
		expect(hits.filter(({ zero, others }) => Math.min(...others) < zero)).toHaveLength(1);
		expect(hits.filter(({ zero, others }) => Math.max(...others) > zero)).toHaveLength(0);
	});

	it('7 of the recorder takes differ; 4 need more corrections at another phase and none fewer', () => {
		const takes = entries.filter(([name]) => !scored.includes(name));
		expect(takes).toHaveLength(7);
		const edits = takes.map(([, readings]) => results(readings, /(\d+) edits/));
		expect(edits.filter(({ zero, others }) => Math.max(...others) > zero)).toHaveLength(4);
		expect(edits.filter(({ zero, others }) => Math.min(...others) < zero)).toHaveLength(0);
	});
});

/**
 * The notches the replays above read from the samples (level-notch.ts). The
 * same place in the recording is the same notch at every phase: within 20 ms.
 */
/**
 * The attack detector reads blocks of 128 samples, and until 2026-12-17 it
 * read them at one placement: the one the first sample of the recording set.
 * A block is shorter than a cycle of most notes, so a swell that reached
 * its threshold at one placement fell short at the next, and 55 of the 371
 * onsets it found in these recordings were found at some phases only. It
 * now asks every placement and takes the majority (onset-core.ts), so what
 * it finds is a property of the samples.
 */
describe('frame phase: the attack detector finds the same onsets wherever its blocks fall', () => {
	/** A stream that starts later has not settled in its first tenth of a second. */
	const SETTLED = 0.1;

	it('was fed by every replay', () => {
		expect(ONSETS.size).toBeGreaterThanOrEqual(78);
		for (const phases of ONSETS.values()) expect([...phases.keys()].sort((a, b) => a - b)).toEqual(PHASES);
	});

	it('every onset is found at every phase, on the same sample', () => {
		const missing: string[] = [];
		const moved: string[] = [];
		let total = 0;
		for (const [take, phases] of ONSETS) {
			const reference = phases.get(0)!.filter((t) => t > SETTLED);
			total += reference.length;
			for (const phase of PHASES.slice(1)) {
				const onsets = phases.get(phase)!.filter((t) => t > SETTLED);
				if (onsets.length !== reference.length) {
					missing.push(`${take} at ${phase}: ${onsets.map((t) => t.toFixed(4)).join(' ')} against ${reference.map((t) => t.toFixed(4)).join(' ')}`);
					continue;
				}
				// A sample is 23 µs; the times are sums of floats.
				onsets.forEach((t, i) => {
					if (Math.abs(t - reference[i]) >= 1e-6) moved.push(`${take} at ${phase}: ${t.toFixed(4)} against ${reference[i].toFixed(4)}`);
				});
			}
		}
		expect(missing).toEqual([]);
		// Two first onsets come a block later at 588, the one phase that drops
		// more than four blocks of the recording's opening: each placement
		// remembers the level it settled on through the quiet before the first
		// note, and the settling blocks are other samples there. Both come out
		// of silence, where the first block over the silence level is the
		// onset; neither is a different answer about an attack.
		expect(moved).toEqual([
			'2026-08-13-slide-back-down at 588: 0.5033 against 0.5017',
			'2026-11-25-climb-to-five at 588: 0.5837 against 0.5825'
		]);
		// The recordings hold a few hundred onsets; an empty comparison would pass.
		expect(total).toBeGreaterThan(300);
	});
});

describe('frame phase: what the samples hold', () => {
	interface Place { take: string; time: number; byPhase: Map<number, LevelNotch> }
	/** Every notch of one band in the corpus, grouped across phases by its place in the recording. */
	const places = (store = NOTCHES): Place[] => {
		const out: Place[] = [];
		for (const [take, phases] of store) {
			const mine: Place[] = [];
			for (const [phase, notches] of phases) {
				for (const notch of notches) {
					let place = mine.find((p) => Math.abs(p.time - notch.time) < 0.02);
					if (!place) mine.push((place = { take, time: notch.time, byPhase: new Map() }));
					place.byPhase.set(phase, notch);
				}
			}
			out.push(...mine);
		}
		return out;
	};
	/** A place as the lists below name it: the take and the time in seconds. */
	const label = (place: Place) => `${place.take} ${place.time.toFixed(2)}`;

	it('was fed by every replay', () => {
		expect(NOTCHES.size).toBeGreaterThanOrEqual(70);
		for (const phases of NOTCHES.values()) expect([...phases.keys()].sort((a, b) => a - b)).toEqual(PHASES);
	});

	it('a tongue read from the samples is a tongue at every phase', () => {
		const partial = places()
			.filter((place) => [...place.byPhase.values()].some(isTonguedNotch))
			.filter((place) => PHASES.some((phase) => !place.byPhase.has(phase) || !isTonguedNotch(place.byPhase.get(phase)!)));
		expect(partial.map(label)).toEqual(Object.keys(TONGUES_AT_SOME_PHASES));
		for (const place of partial) {
			const tongued = PHASES.filter((phase) => place.byPhase.has(phase) && isTonguedNotch(place.byPhase.get(phase)!));
			expect(tongued, label(place)).toEqual(TONGUES_AT_SOME_PHASES[label(place)]);
		}
	});

	it('a notch in a note is as deep at every phase, to 1 dB, and a tongue stands where it stood, to 20 ms', () => {
		for (const place of places()) {
			const notches = [...place.byPhase.values()].filter(isNotchInNote);
			if (notches.length < 2) continue;
			const depths = notches.map((n) => n.depth);
			// One notch is steadier in kind than in depth: Climb Through the Blue's
			// repeated C reads 8.2–9.7 dB, with three frames of the note an octave
			// low across it at every phase since 2026-12-17 (the attack detector's
			// onset there, found at 63 of its 128 block placements, used to start
			// the stabilizer again at some phases). Every reading is 2.7 dB or more
			// clear of the line.
			// And one is cut off by the edge of what the scan judges: 2026-12-20
			// Blues Walk Down's G3 gives 2.6–2.8 dB a tenth of a second after its
			// first frame, and reads 1.7 at the phase where that frame falls 10 ms
			// later. No tongue at any: far under the clear line, nothing on it.
			const cut = label(place) === '2026-12-20-blues-walk-down 1.95';
			if (cut) {
				expect(Math.max(...depths), label(place)).toBeLessThan(NOTCH_CLEAR_DB - 2.5);
				for (const notch of notches) expect(notch.transient, label(place)).toBeGreaterThan(0.95);
			}
			const spread = cut || label(place) === '2026-10-10-climb-through-the-blue 1.15' ? 1.5 : 1;
			if (spread > 1 && !cut) expect(Math.min(...depths), label(place)).toBeGreaterThan(NOTCH_CLEAR_DB + 2.5);
			expect(Math.max(...depths) - Math.min(...depths), label(place)).toBeLessThan(spread);
			// A place is 20 ms wide, so the time a tongue is stamped with moves by
			// about a frame at most: 2026-11-25 Climb to Five's by 17 ms, its notch
			// two dips that read as one at some phases.
			if (notches.some(isTonguedNotch)) {
				expect(place.byPhase.size, label(place)).toBe((TONGUES_AT_SOME_PHASES[label(place)] ?? PHASES).length);
			}
		}
	});

	it('the tongues are these, each a repeat its take\'s line asks for or the player made', () => {
		const tongues = places()
			.filter((place) => [...place.byPhase.values()].some(isTonguedNotch))
			.map((place) => {
				const depths = [...place.byPhase.values()].filter(isTonguedNotch).map((n) => n.depth);
				return `${label(place)} ${Math.min(...depths) >= NOTCH_CLEAR_DB ? 'clear' : 'slight'}`;
			})
			.sort();
		expect(tongues).toEqual(TONGUES);
	});

	it('nothing lies in the gaps the lines were put in', () => {
		const inNote = places().flatMap((place) =>
			[...place.byPhase.values()].filter(isNotchInNote).map((notch) => ({ place, notch })));
		// Clear rule: the deepest notch on a held note is 4.1 dB, the shallowest tongue 4.6.
		expect(inNote.filter(({ notch }) => notch.depth > 4.15 && notch.depth < 4.55).map(({ place }) => label(place))).toEqual([]);
		// The tongues under the clear line, which the frame checks find at five phases.
		const under = new Set(inNote
			.filter(({ notch }) => notch.depth >= 4.55 && !isTonguedNotch(notch))
			.map(({ place }) => label(place)));
		expect([...under].sort()).toEqual(TONGUES_UNDER_THE_LINE);
		// Slight rule: a tongue's transient reads 0.68 at most, a wobble's 0.81 at least...
		const clean = inNote.filter(({ notch }) => notch.depth >= 1.5 && notch.depth < NOTCH_CLEAR_DB && notch.transientBase >= 0.95);
		expect(clean.filter(({ notch }) => notch.width >= 0.015 && notch.transient > 0.69 && notch.transient < 0.8)
			.map(({ place }) => label(place))).toEqual([]);
		// ...and a kick's notch lasts 12 ms at most, a tongue's 20 at least.
		expect(clean.filter(({ notch }) => notch.transient <= 0.75 && notch.width > 0.0135 && notch.width < 0.02)
			.map(({ place }) => label(place))).toEqual([]);
	});

	it('the band above 1.5 kHz holds two tongues nothing else finds, at every phase and clear of the line', () => {
		const upper = places(UPPER_NOTCHES);
		for (const name of DAMPED_TONGUES) {
			const place = upper.find((p) => label(p) === name);
			expect(place, name).toBeDefined();
			expect([...place!.byPhase.keys()].sort((a, b) => a - b), name).toEqual(PHASES);
			for (const notch of place!.byPhase.values()) {
				expect(isTonguedNotch(notch), name).toBe(true);
				expect(notch.depth, name).toBeGreaterThan(UPPER_NOTCH_DB + 1);
			}
		}
	});

	it('every other tongue of that band is on a repeat the other checks find', () => {
		const tongues = places(UPPER_NOTCHES)
			.filter((place) => [...place.byPhase.values()].some(isTonguedNotch))
			.map(label)
			.filter((name) => !DAMPED_TONGUES.includes(name) && !REATTACK_TONGUES.includes(name))
			.sort();
		expect(tongues).toEqual(UPPER_TONGUES_FOUND_ANYWAY);
	});

	/** Whether the rule for a damped reed takes this notch, which leaves the re-attack lines nothing to decide. */
	const isDamped = (notch: LevelNotch) => !notch.early && notch.depth >= UPPER_NOTCH_DB && notch.width >= UPPER_NOTCH_MIN_WIDTH;

	it('that band holds one tongue ahead of a louder note, at every phase and clear of its three lines', () => {
		const upper = places(UPPER_NOTCHES);
		for (const name of REATTACK_TONGUES) {
			const place = upper.find((p) => label(p) === name);
			expect(place, name).toBeDefined();
			expect([...place!.byPhase.keys()].sort((a, b) => a - b), name).toEqual(PHASES);
			for (const notch of place!.byPhase.values()) {
				expect(isTonguedNotch(notch), name).toBe(true);
				expect(isDamped(notch), name).toBe(false);
				expect(notch.depth, name).toBeGreaterThan(REATTACK_NOTCH_DB + 0.6);
				expect(notch.step, name).toBeGreaterThan(REATTACK_STEP_DB + 0.9);
				expect(notch.upperStep, name).toBeGreaterThan(REATTACK_UPPER_STEP_DB + 0.9);
				expect(notch.width, name).toBeGreaterThan(REATTACK_MIN_WIDTH + 0.003);
				// A ghosted note, at the level of the stretch it opens: not the soft start of a louder one.
				expect(notch.level, name).toBeGreaterThan(REATTACK_MIN_LEVEL_DB + 2.5);
			}
		}
	});

	it('a note\'s own attack, 70 ms after its first frame, is not judged: the lead is one hop', () => {
		// The recorder corpus's Chromatic Below Chord Tones, a soft low F#3
		// swelling as it starts (1.83 s): with half a window of lead the first
		// form of the rule took it for a tongue at four phases of five.
		const near = places(UPPER_NOTCHES).filter((place) =>
			place.take === '2026-10-06-chromatic-below-chord-tones-4fe32e' && Math.abs(place.time - 1.82) < 0.05);
		for (const place of near) for (const notch of place.byPhase.values()) expect(isTonguedNotch(notch), label(place)).toBe(false);
		expect(near.flatMap((place) => [...place.byPhase.values()]).filter((notch) => notch.early)).toEqual([]);
	});

	it('nothing lies in the gaps those lines were put in', () => {
		// Every notch of the band in a note that the damped-reed rule leaves to these lines.
		const open = places(UPPER_NOTCHES).flatMap((place) =>
			[...place.byPhase.values()]
				.filter((notch) => isNotchInNote(notch) && !isDamped(notch) && notch.width >= REATTACK_MIN_WIDTH)
				.map((notch) => ({ place, notch })));
		/** The places whose notch passes the other two lines and reads between `from` and `to` on this one. */
		const between = (value: (n: LevelNotch) => number, others: (n: LevelNotch) => boolean, from: number, to: number) =>
			[...new Set(open.filter(({ notch }) => others(notch) && value(notch) > from && value(notch) < to).map(({ place }) => label(place)))].sort();
		/** Whether the notch passes the rule's depth line. */
		const deep = (n: LevelNotch) => n.depth >= REATTACK_NOTCH_DB;
		/** Whether the horn band comes back far enough up across it. */
		const louder = (n: LevelNotch) => n.step >= REATTACK_STEP_DB;
		/** Whether the upper band comes back far enough up across it. */
		const brighter = (n: LevelNotch) => (n.upperStep ?? -Infinity) >= REATTACK_UPPER_STEP_DB;
		/** Whether the note before it stands near enough to its stretch's level. */
		const level = (n: LevelNotch) => n.level >= REATTACK_MIN_LEVEL_DB;
		expect(between((n) => n.depth, (n) => louder(n) && brighter(n) && level(n), REATTACK_NOTCH_DB - 0.6, REATTACK_NOTCH_DB + 0.6)).toEqual([]);
		expect(between((n) => n.step, (n) => deep(n) && brighter(n) && level(n), REATTACK_STEP_DB - 0.9, REATTACK_STEP_DB + 0.9)).toEqual([]);
		expect(between((n) => n.upperStep ?? -Infinity, (n) => deep(n) && louder(n) && level(n), REATTACK_UPPER_STEP_DB - 0.9, REATTACK_UPPER_STEP_DB + 0.9)).toEqual([]);
		// The level line: the tongue stands at −0.9 to −1.2, and what it refuses in the archive starts at −7.8.
		expect(between((n) => n.level, (n) => deep(n) && louder(n) && brighter(n), REATTACK_MIN_LEVEL_DB - 2.5, REATTACK_MIN_LEVEL_DB + 2.5)).toEqual([]);
	});

	it('what that band does on a held note stays a decibel under the line', () => {
		const upper = places(UPPER_NOTCHES);
		for (const name of HELD_UPPER_NOTCHES) {
			const place = upper.find((p) => label(p) === name);
			expect(place, name).toBeDefined();
			for (const notch of place!.byPhase.values()) expect(notch.depth, name).toBeLessThan(UPPER_NOTCH_DB - 1);
		}
	});
});
