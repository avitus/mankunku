import { findReArticulations, resolveOnsets, segmentNotes } from './note-segmenter';
import { dropReleaseTailNotes } from './release-tail';
import { dropUnplayableNotes } from './playable-range';
import type { PitchReading } from './pitch-frame';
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
}

/**
 * Segment a performance after its caller has aligned all evidence to the same window.
 * `detected` holds the notes to score; `unplayable` (playable-range.ts, with
 * `instrument`) and `releaseTail` (release-tail.ts, always) hold what was
 * dropped, in that order: a release-tail note below the horn is reported as
 * unplayable.
 */
export function segmentPerformance({ readings, weakReadings, workletOnsets, bleedOnsets, duration, onReedReset, instrument, notches }: PerformanceWindow) {
	const baseOnsets = resolveOnsets(workletOnsets, readings);
	const articulationOnsets = findReArticulations(readings, baseOnsets, bleedOnsets, onReedReset, notches);
	const resolvedOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
	const segmented = segmentNotes(
		readings, resolvedOnsets, duration, undefined, undefined, undefined,
		workletOnsets, bleedOnsets, articulationOnsets, weakReadings
	);
	// The range gate first: the tail rule measures each note against the note
	// kept before it, and a note the horn cannot sound is not a played note to
	// measure against. A soft played note after one was dropped as its tail.
	const { kept: playable, dropped: unplayable } = instrument
		? dropUnplayableNotes(segmented, instrument)
		: { kept: segmented, dropped: [] };
	const { kept: detected, dropped: releaseTail } = dropReleaseTailNotes(playable, readings);
	return { detected, releaseTail, unplayable, articulationOnsets, resolvedOnsets };
}
