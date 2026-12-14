import { describe, expect, test } from 'vitest';
import {
	chordCellActiveBeat,
	chordCellBeatCount,
	chordChartCells,
	chordChartSymbol
} from '$lib/ui/chord-chart-layout';
import type { HarmonicSegment } from '$lib/types/music';

const FOUR_FOUR: [number, number] = [4, 4];

function segment(
	startWholeNotes: number,
	durationWholeNotes: number,
	root: HarmonicSegment['chord']['root'] = 'C'
): HarmonicSegment {
	return {
		chord: { root, quality: 'maj7' },
		scaleId: 'major.ionian',
		startOffset: [startWholeNotes, 1],
		duration: [durationWholeNotes, 1]
	};
}

describe('chordChartCells', () => {
	test('splits a multi-bar segment into one cell per bar', () => {
		const cells = chordChartCells([segment(0, 2)], FOUR_FOUR);
		expect(cells).toHaveLength(2);
		expect(cells.map((c) => c.startBeat)).toEqual([0, 4]);
		expect(cells.every((c) => c.widthWeight === 1)).toBe(true);
	});

	test('keeps sub-bar segments as one proportional cell', () => {
		const cells = chordChartCells(
			[segment(0, 0.5), segment(0.5, 0.5, 'G')],
			FOUR_FOUR
		);
		expect(cells).toHaveLength(2);
		expect(cells.map((c) => c.widthWeight)).toEqual([0.5, 0.5]);
		expect(cells.map((c) => c.segmentIndex)).toEqual([0, 1]);
	});

	// The 5-bar enclosure drill window (pickup bar + 4 content bars over a
	// 2-bar vamp, tail-extended) was the first harmony in lick practice to
	// exceed 4 bars. ChordChart used to wrap cells at 4 bars per row, and
	// the host sizes every key row to exactly one chart row, so the lone
	// wrapped 5th cell overflowed the row box and painted a stray
	// full-width chord symbol over the key below. The component now renders
	// every cell on one structural grid row; this pins the cell math that
	// row consumes — equal-width bar cells covering the whole window.
	test('a 5-bar drill window yields 5 equal single-row cells', () => {
		const cells = chordChartCells([segment(0, 5)], FOUR_FOUR);
		expect(cells).toHaveLength(5);
		expect(cells.map((c) => c.startBeat)).toEqual([0, 4, 8, 12, 16]);
		expect(cells.every((c) => c.widthWeight === 1)).toBe(true);
	});

	// A multi-bar segment need not end on a barline. Rounding 1.5 bars up to
	// two full cells gave the chord 8 beats of chart width for 6 beats of
	// harmony — the final cell's dots and progress bar ran past the segment.
	// Whole bars split as full cells; the remainder becomes one proportional
	// cell, exactly as a sub-bar segment would.
	test('a partial final bar becomes a proportional remainder cell', () => {
		const cells = chordChartCells([segment(0, 1.5)], FOUR_FOUR);
		expect(cells).toHaveLength(2);
		expect(cells.map((c) => c.startBeat)).toEqual([0, 4]);
		expect(cells.map((c) => c.durationBeats)).toEqual([4, 2]);
		expect(cells.map((c) => c.widthWeight)).toEqual([1, 0.5]);
	});

	// Guard against float dust: a duration that is a whole bar count up to
	// rounding error must not emit a sliver remainder cell.
	test('float error near a whole bar count does not add a sliver cell', () => {
		const seg: HarmonicSegment = {
			chord: { root: 'C', quality: 'maj7' },
			scaleId: 'major.ionian',
			startOffset: [0, 1],
			duration: [6000000000001, 3000000000000] // 2 bars + 1e-12 of a whole note
		};
		const cells = chordChartCells([seg], FOUR_FOUR);
		expect(cells).toHaveLength(2);
		expect(cells.every((c) => c.widthWeight === 1)).toBe(true);
	});
});

/** A chord at an exact fraction of a whole note, as an imported chart stores it. */
function chordAt(
	startOffset: [number, number],
	duration: [number, number],
	root: HarmonicSegment['chord']['root'] = 'C'
): HarmonicSegment {
	return { chord: { root, quality: '7' }, scaleId: 'major.mixolydian', startOffset, duration };
}

describe('beat dots', () => {
	// 2026-12-12, Nostalgia in Times Square. Bar 11 of the solo chart is
	// Bb-7 for two beats, Eb7 for a beat and a half, and F anticipated on the
	// and of four. Each cell rounded its own length to a dot count, so the
	// bar drew 2 + 2 + 1 = five dots over four beats. A dot stands for a beat
	// of the bar, and a beat belongs to the chord sounding on it, so the
	// anticipated F has none.
	const NOSTALGIA_BAR_11 = [
		chordAt([0, 1], [1, 2], 'Bb'),
		chordAt([1, 2], [3, 8], 'Eb'),
		chordAt([7, 8], [1, 8], 'F')
	];

	test('Nostalgia in Times Square bar 11 draws four dots, none under the anticipated chord', () => {
		const cells = chordChartCells(NOSTALGIA_BAR_11, FOUR_FOUR);
		expect(cells.map((c) => c.durationBeats)).toEqual([2, 1.5, 0.5]);
		expect(cells.map(chordCellBeatCount)).toEqual([2, 2, 0]);
	});

	test('a bar draws one dot per beat wherever its chords change', () => {
		/** `n` eighth notes as a fraction. */
		const eighths = (n: number): [number, number] => [n, 8];
		for (let first = 1; first < 8; first++) {
			for (let second = first + 1; second <= 8; second++) {
				const harmony = [
					chordAt(eighths(0), eighths(first)),
					chordAt(eighths(first), eighths(second - first)),
					...(second < 8 ? [chordAt(eighths(second), eighths(8 - second))] : [])
				];
				const dots = chordChartCells(harmony, FOUR_FOUR).map(chordCellBeatCount);
				expect(dots.reduce((sum, n) => sum + n, 0), `changes at ${first}/8 and ${second}/8`).toBe(4);
			}
		}
	});

	test('chords that change on the beat keep one dot per beat of their length', () => {
		const cells = chordChartCells([segment(0, 0.5), segment(0.5, 0.5, 'G'), segment(1, 1, 'F')], FOUR_FOUR);
		expect(cells.map(chordCellBeatCount)).toEqual([2, 2, 4]);
		expect(chordChartCells([chordAt([0, 1], [3, 8]), chordAt([3, 8], [3, 8])], [6, 8]).map(chordCellBeatCount))
			.toEqual([3, 3]);
	});

	test('the lit dot is the beat of the bar that is sounding', () => {
		const [bb, eb, f] = chordChartCells(NOSTALGIA_BAR_11, FOUR_FOUR);
		expect([0, 0.9, 1, 1.99].map((beat) => chordCellActiveBeat(bb, beat))).toEqual([0, 0, 1, 1]);
		expect([2, 2.5, 3, 3.49].map((beat) => chordCellActiveBeat(eb, beat))).toEqual([0, 0, 1, 1]);
		// The F sounds from the and of four; beat four's dot is the Eb7's.
		expect(chordCellActiveBeat(f, 3.75)).toBe(-1);
	});

	test('a chord entering off the beat lights nothing until its first beat arrives', () => {
		const [, late] = chordChartCells([chordAt([0, 1], [3, 8]), chordAt([3, 8], [5, 8])], FOUR_FOUR);
		expect(chordCellBeatCount(late)).toBe(2);
		expect([1.5, 1.9, 2, 3.2].map((beat) => chordCellActiveBeat(late, beat))).toEqual([-1, -1, 0, 1]);
	});
});

describe('chordChartSymbol — pretty display model for a chart cell', () => {
	const seg = (quality: HarmonicSegment['chord']['quality']): HarmonicSegment => ({
		chord: { root: 'C', quality },
		scaleId: 'major.ionian',
		startOffset: [0, 1],
		duration: [1, 1]
	});

	test('a b9 dominant carries its parenthesized alteration in the sup run', () => {
		expect(chordChartSymbol(seg('7b9'), 'A')).toEqual({
			root: 'A',
			baselineQuality: '',
			sup: '7(♭9)',
			supStack: null,
			bass: null
		});
	});

	test('half-diminished reads ø7; minor keeps the minus on the baseline', () => {
		expect(chordChartSymbol(seg('min7b5'), 'E')).toMatchObject({
			root: 'E',
			baselineQuality: '',
			sup: 'ø7'
		});
		expect(chordChartSymbol(seg('min7'), 'D')).toMatchObject({
			root: 'D',
			baselineQuality: '-',
			sup: '7'
		});
	});

	test('an altered dominant keeps "alt" bare in the sup run', () => {
		expect(chordChartSymbol(seg('7alt'), 'G')).toMatchObject({ root: 'G', sup: '7alt' });
	});

	test('flat roots display the real flat glyph', () => {
		expect(chordChartSymbol(seg('min7'), 'Bb').root).toBe('B♭');
	});

	test('a slash chord keeps its bass in the display model', () => {
		// Native lick harmony carries slash basses through transposition
		// (data/progressions.ts), so the session chart must not drop them.
		expect(chordChartSymbol(seg('maj7'), 'C', 'E')).toMatchObject({
			root: 'C',
			bass: 'E'
		});
		expect(chordChartSymbol(seg('maj7'), 'C', 'Eb').bass).toBe('E♭');
		expect(chordChartSymbol(seg('maj7'), 'C').bass).toBeNull();
	});
});

describe('chordChartSymbol — a written sharp root stays sharp (2026-09-17)', () => {
	// ChordChart hands in the root already respelled for the written key
	// (`displayPitchClass`: C# is diatonic to B major). The model must print
	// that spelling, not the canonical Db the parser normalises it to.
	const seg = (quality: HarmonicSegment['chord']['quality']): HarmonicSegment => ({
		chord: { root: 'Db', quality },
		scaleId: 'major.dorian',
		startOffset: [0, 1],
		duration: [1, 1]
	});

	test('C#-7 in B major prints C♯, not D♭', () => {
		expect(chordChartSymbol(seg('min7'), 'C#')).toMatchObject({
			root: 'C♯',
			baselineQuality: '-',
			sup: '7'
		});
	});

	test('a sharp slash bass prints sharp too', () => {
		expect(chordChartSymbol(seg('maj7'), 'E', 'G#').bass).toBe('G♯');
	});
});
