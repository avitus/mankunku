/**
 * Pure layout math for the lick-practice ChordChart: harmony segments →
 * per-bar cells → rendered rows. Extracted from the component so the row
 * behaviour is Node-testable — the host (UpcomingKeysDisplay) sizes every
 * key row to exactly one chart row, so this module is where that
 * constraint has to hold.
 */
import type { HarmonicSegment } from '$lib/types/music';
import { fractionToFloat } from '$lib/music/intervals';
import { chordSymbol } from '$lib/music/chords';
import { chordDisplayModelFromText, type ChordDisplayModel } from '$lib/music/chord-layout';

export interface ChordChartCell {
	/** Segment index into the source harmony — the component derives the
	 *  displayed symbol (instrument transposition) from the segment. */
	segmentIndex: number;
	startBeat: number;
	durationBeats: number;
	/** Proportion of a full bar (0.5 = half bar, 1 = full bar). */
	widthWeight: number;
}

/**
 * Split harmony segments into chart cells: sub-bar segments become one
 * proportional cell, multi-bar segments split into one cell per bar so the
 * beat dots and highlight advance bar by bar.
 *
 * The component renders ALL cells on one grid row, proportional widths —
 * never wrapped. The host sizes every key row to exactly one chart row
 * (UpcomingKeysDisplay's fixed ROW_HEIGHT), so a wrapped second row can
 * only ever overflow the row box and paint over the key below it — it
 * never has room to render legitimately. Windows longer than 4 bars (the
 * 5-bar enclosure drill was the first) get narrower cells instead.
 */
/** Beat-count slack treated as float dust rather than a real remainder. */
const BEAT_EPSILON = 1e-6;

export function chordChartCells(
	harmony: HarmonicSegment[],
	timeSignature: [number, number]
): ChordChartCell[] {
	const [beatsPerBar, beatUnit] = timeSignature;
	const result: ChordChartCell[] = [];
	harmony.forEach((seg, segmentIndex) => {
		const startBeat = fractionToFloat(seg.startOffset) * beatUnit;
		const durationBeats = fractionToFloat(seg.duration) * beatUnit;

		if (durationBeats > beatsPerBar) {
			// Whole bars become full cells; a partial final bar becomes one
			// proportional remainder cell (rounding it up to a full bar gave
			// the segment more chart width than it has beats). The epsilon
			// absorbs fraction→float dust so a whole-bar count never emits a
			// sliver remainder.
			let remainingBeats = durationBeats;
			let cellStartBeat = startBeat;
			while (remainingBeats > BEAT_EPSILON) {
				const cellDurationBeats = Math.min(remainingBeats, beatsPerBar);
				result.push({
					segmentIndex,
					startBeat: cellStartBeat,
					durationBeats: cellDurationBeats,
					widthWeight: cellDurationBeats / beatsPerBar
				});
				remainingBeats -= cellDurationBeats;
				cellStartBeat += cellDurationBeats;
			}
		} else {
			result.push({
				segmentIndex,
				startBeat,
				durationBeats,
				widthWeight: durationBeats / beatsPerBar
			});
		}
	});
	return result;
}

/** The first beat that falls at or after the cell's start. */
function firstBeatInCell(cell: ChordChartCell): number {
	return Math.ceil(cell.startBeat - BEAT_EPSILON);
}

/**
 * Beat dots a cell draws: the beats that FALL inside it, start included and
 * end excluded. A dot is a beat of the bar and belongs to the chord sounding
 * on it, so a bar's cells always add up to the bar's beats.
 *
 * Rounding each cell's own length instead counted a beat twice wherever a
 * chord changed off the beat: Nostalgia in Times Square's bar 11 (two beats,
 * a beat and a half, then a chord anticipated on the and of four) drew
 * 2 + 2 + 1 = five dots in 4/4 (2026-12-12). The anticipated chord holds no
 * beat, so it draws none.
 */
export function chordCellBeatCount(cell: ChordChartCell): number {
	const end = Math.ceil(cell.startBeat + cell.durationBeats - BEAT_EPSILON);
	return Math.max(0, end - firstBeatInCell(cell));
}

/**
 * Index of the cell's dot for the beat sounding at `currentBeat`; -1 while a
 * chord that entered off the beat waits for its first beat, whose dot the
 * previous cell still holds.
 */
export function chordCellActiveBeat(cell: ChordChartCell, currentBeat: number): number {
	return Math.floor(currentBeat + BEAT_EPSILON) - firstBeatInCell(cell);
}

/**
 * The chart cell's symbol as the app-wide pretty display model — root and the
 * minor "-" on the baseline, everything after them superscript (G⁷⁽♭⁹⁾, Dø⁷),
 * the same engraving the tune charts use. `displayRoot` is the
 * already-respelled written root (the component owns instrument transposition
 * and key context), so no keyContext is passed to the layout — and the text
 * path keeps the letters as written (`chordSymbolSpellings`), which is what
 * makes that safe: a C# handed in for B major prints C♯, not the canonical
 * D♭ (2026-09-17); `displayBass` is the slash bass respelled the same way,
 * when the segment carries one.
 */
export function chordChartSymbol(
	seg: HarmonicSegment,
	displayRoot: string,
	displayBass?: string
): ChordDisplayModel {
	const symbol = chordSymbol(displayRoot, seg.chord.quality);
	return chordDisplayModelFromText(displayBass ? `${symbol}/${displayBass}` : symbol);
}
