import { findReArticulations, resolveOnsets, segmentNotes } from './note-segmenter';
import type { PitchReading } from './pitch-frame';

interface PerformanceWindow {
	readings: PitchReading[];
	weakReadings?: PitchReading[];
	workletOnsets: number[];
	bleedOnsets?: number[];
	duration: number;
	onReedReset?: (time: number) => void;
}

/** Segment a performance after its caller has aligned all evidence to the same window. */
export function segmentPerformance({ readings, weakReadings, workletOnsets, bleedOnsets, duration, onReedReset }: PerformanceWindow) {
	const baseOnsets = resolveOnsets(workletOnsets, readings);
	const articulationOnsets = findReArticulations(readings, baseOnsets, bleedOnsets, onReedReset);
	const resolvedOnsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
	const detected = segmentNotes(
		readings, resolvedOnsets, duration, undefined, undefined, undefined,
		workletOnsets, bleedOnsets, articulationOnsets, weakReadings
	);
	return { detected, articulationOnsets, resolvedOnsets };
}
