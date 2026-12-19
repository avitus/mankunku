import { findReArticulations, insertGhostNotes, resolveOnsets, segmentNotes } from './note-segmenter';
import { findBriefNotes, settleShortNotePitches } from './fine-pitch';
import { dropReleaseTailNotes } from './release-tail';
import { dropUnplayableNotes } from './playable-range';
import { voteOnArticulations } from './phase-vote';
import type { PitchReading, ReadingStream } from './pitch-frame';
import type { StretchNotch } from './level-notch';
import type { InstrumentConfig } from '$lib/types/instruments';

interface PerformanceWindow {
	readings: PitchReading[];
	weakReadings?: PitchReading[];
	workletOnsets: number[];
	bleedOnsets?: number[];
	duration: number;
	onReedReset?: (time: number) => void;
	/**
	 * The player's instrument. Every path that SCORES a take passes it, so a
	 * note below a mechanical floor (playable-range.ts) never reaches the
	 * scorer; `unplayable` reports what was dropped. Omitted, nothing is
	 * dropped: transcription and raw diagnostics keep every note.
	 */
	instrument?: Pick<InstrumentConfig, 'concertRangeLow' | 'mechanicalFloor'>;
	/**
	 * Notches read from the samples (level-notch.ts), on the readings' clock.
	 * Every path that replays a recording passes them (`ReplayResult.notches`);
	 * a live capture has none and keeps the frame checks alone.
	 */
	notches?: StretchNotch[];
	/**
	 * The same take read at other frame phases (`ReplayResult.alternates`,
	 * trimmed with the readings). With them the re-articulation checks run on
	 * every stream and vote (phase-vote.ts), and the take is segmented from
	 * the stream the vote picks: `stream`, `readings` and `weakReadings` in
	 * the result say which.
	 */
	alternates?: ReadingStream[];
	/**
	 * False to leave out the notes the fine pitch track holds and the frames
	 * do not (fine-pitch.ts, `findBriefNotes`). Every path that listens to a
	 * player reads them.
	 */
	briefNotes?: boolean;
	/**
	 * False to leave a short note the pitch its frames gave it
	 * (`settleShortNotePitches`). Every path that scores a player settles it;
	 * the recorder does not: its boundary pass weighs a note by the frames on
	 * its pitch and drops one renamed against them.
	 */
	settleShortNotes?: boolean;
}

/** Shortest piece of a note left standing beside a brief note carved into it: `segmentNotes`' own minimum. */
const BRIEF_MIN_FRAGMENT = 0.05;

/** A reed reset this close to an onset is that onset's (the checks' own dedupe interval). */
const REED_RESET_AT_ONSET = 0.06;

/**
 * Segment a performance after its caller has aligned all evidence to the same window.
 * `detected` holds the notes to score; `unplayable` (playable-range.ts, with
 * `instrument`) and `releaseTail` (release-tail.ts, always) hold what was
 * dropped, in that order: a release-tail note below the horn is reported as
 * unplayable.
 *
 * `readings` and `weakReadings` are the stream the notes were segmented from:
 * the caller's own, or with `alternates` the one the vote picked (`stream`,
 * 0 for the caller's own). Anything read beside the notes afterwards, the
 * score's audio check for one, belongs on those.
 */
export function segmentPerformance({ readings, weakReadings, workletOnsets, bleedOnsets, duration, onReedReset, instrument, notches, alternates, briefNotes = true, settleShortNotes = true }: PerformanceWindow) {
	const streams: { readings: PitchReading[]; weakReadings?: PitchReading[] }[] = [{ readings, weakReadings }, ...(alternates ?? [])];
	const read = streams.map((stream) => {
		const baseOnsets = resolveOnsets(workletOnsets, stream.readings);
		const reedResets: number[] = [];
		const articulationOnsets = findReArticulations(stream.readings, baseOnsets, bleedOnsets, (time) => reedResets.push(time), notches);
		return { baseOnsets, articulationOnsets, reedResets };
	});
	const vote = voteOnArticulations(read.map((r) => r.articulationOnsets));
	const chosen = streams[vote.stream];
	const { baseOnsets, reedResets } = read[vote.stream];
	const articulationOnsets = vote.onsets;
	// A reed reset is reported at its onset's time; one whose onset the vote
	// dropped is not reported. With one stream nothing is dropped.
	const dropped = read[vote.stream].articulationOnsets.filter((time) => !articulationOnsets.includes(time));
	if (onReedReset) {
		for (const time of reedResets) {
			if (!dropped.some((gone) => Math.abs(gone - time) <= REED_RESET_AT_ONSET)) onReedReset(time);
		}
	}
	const resolvedOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
	const framed = segmentNotes(
		chosen.readings, resolvedOnsets, duration, undefined, undefined, undefined,
		workletOnsets, bleedOnsets, articulationOnsets, chosen.weakReadings
	);
	// What the newest part of each frame shows that its whole window blurs
	// (fine-pitch.ts): the pitch of a short note the frames read a semitone
	// off, then the notes shorter than the window that they did not read at
	// all, carved in as ghosts are. Both before the two gates below, which
	// judge these notes like any other.
	let segmented = framed;
	const weak = chosen.weakReadings ?? [];
	if (settleShortNotes) segmented = settleShortNotePitches(chosen.readings, weak, segmented);
	if (briefNotes) segmented = insertGhostNotes(segmented, findBriefNotes(chosen.readings, weak, segmented), BRIEF_MIN_FRAGMENT);
	// The range gate first: the tail rule measures each note against the note
	// kept before it, and a note the horn cannot sound is not a played note to
	// measure against. A soft played note after one was dropped as its tail.
	const { kept: playable, dropped: unplayable } = instrument
		? dropUnplayableNotes(segmented, instrument)
		: { kept: segmented, dropped: [] };
	const { kept: detected, dropped: releaseTail } = dropReleaseTailNotes(playable, chosen.readings);
	return {
		detected, releaseTail, unplayable, articulationOnsets, resolvedOnsets,
		stream: vote.stream, readings: chosen.readings, weakReadings: chosen.weakReadings ?? []
	};
}
