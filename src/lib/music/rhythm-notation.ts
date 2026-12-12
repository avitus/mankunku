import type { Fraction, Note } from '$lib/types/music';
import { addFractions, subtractFractions, reduceFraction, fractionToFloat, gcd } from './intervals';

/**
 * Convert a note duration (fraction of whole note) to ABC duration string.
 * ABC default unit is 1/8. Duration multipliers:
 *   /2 = sixteenth, (none) = eighth, 2 = quarter, 4 = half, 8 = whole
 */
export function durationToAbc(duration: [number, number], defaultLength: [number, number]): string {
	const noteBeats = fractionToFloat(duration);
	const unitBeats = fractionToFloat(defaultLength);
	const ratio = noteBeats / unitBeats;

	if (ratio === 1) return '';
	if (ratio === 2) return '2';
	if (ratio === 4) return '4';
	if (ratio === 8) return '8';
	if (ratio === 0.5) return '/2';
	if (ratio === 0.25) return '/4';
	if (ratio === 3) return '3';
	if (ratio === 1.5) return '3/2';

	// General case — reduced, so a dotted half at L:1/8 prints as 6, not 24/4
	const g = gcd(duration[0] * defaultLength[1], duration[1] * defaultLength[0]);
	const num = (duration[0] * defaultLength[1]) / g;
	const den = (duration[1] * defaultLength[0]) / g;
	if (den === 1) return `${num}`;
	if (num === 1) return `/${den}`;
	return `${num}/${den}`;
}

/** Map triplet durations to their base (non-triplet) equivalents */
const TRIPLET_BASE: Array<{ triplet: [number, number]; base: [number, number] }> = [
	{ triplet: [2, 3], base: [1, 1] },   // whole-triplet → whole
	{ triplet: [1, 3], base: [1, 2] },   // half-triplet → half
	{ triplet: [1, 6], base: [1, 4] },   // quarter-triplet → quarter
	{ triplet: [1, 12], base: [1, 8] },  // eighth-triplet → eighth
	{ triplet: [1, 24], base: [1, 16] }, // sixteenth-triplet → sixteenth
];

/** Written glyph duration for a triplet, including the smaller split-note grids. */
export function getTripletBase(d: [number, number]): [number, number] | null {
	for (const entry of TRIPLET_BASE) {
		if (d[0] * entry.triplet[1] === entry.triplet[0] * d[1]) return entry.base;
	}
	const reduced = reduceFraction(d[0], d[1]);
	if (reduced[1] % 3 === 0 && isBinaryUnit(reduced[1] / 3) && isGlyphDuration(fractionToFloat(d) * 1.5)) {
		return reduceFraction(d[0] * 3, d[1] * 2);
	}
	return null;
}

/** Compare lengths without requiring fractions to have been reduced first. */
export function sameDuration(a: [number, number], b: [number, number]): boolean {
	return a[0] * b[1] === b[0] * a[1];
}

/** Return whichever of two fractions represents the shorter duration. */
export function shorterFraction(
	a: [number, number],
	b: [number, number]
): [number, number] {
	// a < b  ⇔  a.num * b.den < b.num * a.den  (positive denominators)
	return a[0] * b[1] < b[0] * a[1] ? a : b;
}

/**
 * Duration (in whole notes) of a beam group for the given time signature and
 * the shortest note duration that would fall inside it.
 *
 * In 4/4 and 2/4, runs of eighth-or-longer notes beam in groups of four
 * (half-bar in 4/4, full bar in 2/4) — the traditional lead-sheet convention.
 * Any 16th (or shorter) note anywhere in the span reverts that span to
 * per-beat beaming, since 16ths are conventionally grouped by beat.
 * All other time signatures keep per-beat beaming.
 */
export function getBeamGroupDuration(
	timeSignature: [number, number],
	minDurationInGroup: [number, number]
): number {
	const [num, unit] = timeSignature;
	const beatDuration = 1 / unit;
	const EIGHTH = 1 / 8;
	const minDur = fractionToFloat(minDurationInGroup);

	// Only 4/4 and 2/4, and only when everything in the span is >= an eighth.
	if (unit === 4 && (num === 4 || num === 2) && minDur >= EIGHTH - 1e-9) {
		return 2 * beatDuration; // half-bar in 4/4 = 0.5; full bar in 2/4 = 0.5
	}
	return beatDuration;
}

/** Standard rest durations in descending order (whole notes) */
const REST_DURATIONS: [number, number][] = [[1, 2], [1, 4], [1, 8], [1, 16]];

/** Convert a float to the nearest standard musical fraction */
export function approxToFraction(f: number): [number, number] {
	for (const den of [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 768]) {
		const num = Math.round(f * den);
		if (Math.abs(num / den - f) < 1e-9) return [num, den];
	}
	return [Math.round(f * 24), 24];
}

/** Detect compound meters (6/8, 9/8, 12/8, 6/4, etc.) */
function isCompoundMeter(ts: [number, number]): boolean {
	return ts[0] % 3 === 0 && ts[0] / 3 >= 2;
}

/**
 * Merge consecutive non-triplet rests into standard notation groupings.
 *
 * Rules:
 *  - Editors can preserve source rest boundaries so each remains selectable
 *  - Rests never cross barlines
 *  - A rest spanning an entire bar becomes a single whole-bar rest
 *  - Duple meters: rests don't cross the bar midpoint (beat 3 in 4/4)
 *  - Compound meters: rests don't cross compound-beat boundaries (every
 *    3 sub-beats, e.g. every dotted quarter in 6/8)
 *  - Within each segment, use the largest standard duration that fits
 *  - Triplet rests are left untouched (they belong to a triplet group)
 *
 * Returns the merged display list alongside `sourceMap`, where `sourceMap[k]`
 * is the index in the original `notes` array that display element `k` came
 * from, or `null` if `k` is a synthesized rest segment (one source rest can
 * fan out to several display rests; many source rests can collapse to one).
 */
export function mergeConsecutiveRests(
	notes: readonly Note[],
	timeSignature: [number, number],
	preserveRestBoundaries: boolean = false
): { display: Note[]; sourceMap: (number | null)[]; sourceEndMap: (number | null)[] } {
	const barDur = timeSignature[0] / timeSignature[1];
	const compound = isCompoundMeter(timeSignature);

	let splitDur: number;
	let useSplit: boolean;
	let restPalette: [number, number][];

	if (compound) {
		// Compound meters split at each compound-beat boundary (e.g. every 3/8 in 6/8)
		splitDur = 3 / timeSignature[1];
		useSplit = true;
		const compoundBeat: [number, number] = [3, timeSignature[1]];
		restPalette = [compoundBeat, ...REST_DURATIONS.filter(d => d[0] / d[1] < splitDur - 1e-9)];
	} else {
		// Duple meters split at the bar midpoint
		splitDur = barDur / 2;
		useSplit = timeSignature[0] % 2 === 0;
		restPalette = REST_DURATIONS;
	}

	const display: Note[] = [];
	const sourceMap: (number | null)[] = [];
	const sourceEndMap: (number | null)[] = [];
	let i = 0;

	while (i < notes.length) {
		if (notes[i].pitch !== null || getTripletBase(notes[i].duration) !== null) {
			display.push(notes[i]);
			sourceMap.push(i);
			sourceEndMap.push(i);
			i++;
			continue;
		}

		// Collect contiguous non-triplet rests
		let spanEnd = fractionToFloat(notes[i].offset) + fractionToFloat(notes[i].duration);
		let j = i + 1;
		while (!preserveRestBoundaries && j < notes.length && notes[j].pitch === null && getTripletBase(notes[j].duration) === null) {
			const nextStart = fractionToFloat(notes[j].offset);
			if (Math.abs(spanEnd - nextStart) > 1e-9) break;
			spanEnd = nextStart + fractionToFloat(notes[j].duration);
			j++;
		}

		const before = display.length;
		fillRests(display, fractionToFloat(notes[i].offset), spanEnd, barDur, splitDur, useSplit, restPalette, timeSignature);
		// Map each emitted segment back to the source rests it overlaps: the
		// first overlapping index is the representative (click/delete target),
		// the last closes the range so a swallowed rest can still highlight.
		for (let k = before; k < display.length; k++) {
			const segStart = fractionToFloat(display[k].offset);
			const segEnd = segStart + fractionToFloat(display[k].duration);
			let first: number | null = null;
			let last: number | null = null;
			for (let s = i; s < j; s++) {
				const sStart = fractionToFloat(notes[s].offset);
				const sEnd = sStart + fractionToFloat(notes[s].duration);
				if (sStart < segEnd - 1e-9 && sEnd > segStart + 1e-9) {
					if (first === null) first = s;
					last = s;
				}
			}
			sourceMap.push(first);
			sourceEndMap.push(last);
		}
		i = j;
	}

	return { display, sourceMap, sourceEndMap };
}

/** Recursively decompose a rest span into properly grouped rests */
function fillRests(
	result: Note[], start: number, end: number,
	barDur: number, splitDur: number, useSplit: boolean,
	restDurations: readonly [number, number][], timeSignature: [number, number]
): void {
	if (end - start < 1e-9) return;

	const barIndex = Math.floor(start / barDur + 1e-9);
	const barStart = barIndex * barDur;
	const barEnd = barStart + barDur;

	// Split at barline
	if (end > barEnd + 1e-9) {
		fillRests(result, start, barEnd, barDur, splitDur, useSplit, restDurations, timeSignature);
		fillRests(result, barEnd, end, barDur, splitDur, useSplit, restDurations, timeSignature);
		return;
	}

	// Whole-bar rest
	if (Math.abs(start - barStart) < 1e-9 && Math.abs(end - barEnd) < 1e-9) {
		result.push({ pitch: null, duration: [timeSignature[0], timeSignature[1]], offset: approxToFraction(start) });
		return;
	}

	// Split at beat-group boundary (bar midpoint for duple, compound beat for compound)
	if (useSplit) {
		const posInBar = start - barStart;
		const splitIndex = Math.floor(posInBar / splitDur + 1e-9);
		const nextSplit = barStart + (splitIndex + 1) * splitDur;
		if (nextSplit < barEnd - 1e-9 && end > nextSplit + 1e-9) {
			fillRests(result, start, nextSplit, barDur, splitDur, useSplit, restDurations, timeSignature);
			fillRests(result, nextSplit, end, barDur, splitDur, useSplit, restDurations, timeSignature);
			return;
		}
	}

	// Greedy: largest fitting rest duration first
	let cursor = start;
	while (cursor < end - 1e-9) {
		const remaining = end - cursor;
		let dur: [number, number] = approxToFraction(remaining);
		for (const std of restDurations) {
			if (std[0] / std[1] <= remaining + 1e-9) { dur = std; break; }
		}
		// A tuplet span split after a sixteenth can leave 1/48. Stop if
		// an off-grid residue is too small to engrave.
		if (dur[0] === 0) break;
		result.push({ pitch: null, duration: dur, offset: approxToFraction(cursor) });
		cursor += dur[0] / dur[1];
	}
}

/** A power-of-two value (including whole-note multiples), within float tolerance. */
function isBinaryUnit(value: number): boolean {
	return value > 0 && Math.abs(Math.log2(value) - Math.round(Math.log2(value))) < 1e-9;
}

/** A single ordinary glyph, optionally dotted. */
function isGlyphDuration(value: number): boolean {
	return isBinaryUnit(value) || isBinaryUnit(value / 1.5) || isBinaryUnit(value / 1.75);
}

/** Split an unprintable length into glyphs on its original duple or triplet grid. */
function glyphDurations(duration: Fraction): Fraction[] {
	const value = fractionToFloat(duration);
	if (isGlyphDuration(value) || getTripletBase(duration)) return [duration];
	const reduced = reduceFraction(duration[0], duration[1]);
	const triplet = reduced[1] % 3 === 0 && isBinaryUnit(reduced[1] / 3);
	let remaining = triplet ? value * 1.5 : value;
	const result: Fraction[] = [];
	// Other tuplets are not inferred here. Preserve their exact duration rather
	// than silently round it or invent an attack. The app's rhythm grid is /48.
	if (!isBinaryUnit(triplet ? reduced[1] / 3 : reduced[1])) return [duration];
	while (remaining > 1e-9) {
		const unit = 2 ** Math.floor(Math.log2(remaining) + 1e-9);
		const glyph = [unit * 1.75, unit * 1.5, unit].find(d => d <= remaining + 1e-9)!;
		result.push(approxToFraction(triplet ? glyph * 2 / 3 : glyph));
		remaining -= glyph;
	}
	return result;
}

/** Display-only gap filling, rest grouping, and tied barline/glyph splits.
 * Source indices survive every split/merge; stored notes and audio are untouched.
 * `start` omits a pickup's silent prefix; `end` pads a tune section to its length.
 */
export function prepareRhythmNotation(
	notes: readonly Note[], timeSignature: [number, number],
	options: { preserveRestBoundaries?: boolean; start?: number; end?: number } = {}
): { display: Note[]; sourceMap: (number | null)[]; sourceEndMap: (number | null)[] } {
	const input: Note[] = [];
	const sources: (number | null)[] = [];
	let cursor = options.start ?? 0;
	/** Fill missing time without assigning the synthesized rest a stored-note index. */
	const restUntil = (end: number): void => {
		if (end > cursor + 1e-9) {
			input.push({ pitch: null, offset: approxToFraction(cursor), duration: approxToFraction(end - cursor) });
			sources.push(null);
			cursor = end;
		}
	};
	for (const [i, note] of notes.entries()) {
		const at = fractionToFloat(note.offset), end = at + fractionToFloat(note.duration);
		if (note.pitch === null && at < (options.start ?? 0) - 1e-9) {
			restUntil(end);
			continue;
		}
		restUntil(at);
		input.push(note);
		sources.push(i);
		cursor = Math.max(cursor, end);
	}
	if (options.end !== undefined) restUntil(options.end);
	const merged = mergeConsecutiveRests(input, timeSignature, options.preserveRestBoundaries);
	const display: Note[] = [], sourceMap: (number | null)[] = [], sourceEndMap: (number | null)[] = [];
	const barLength = timeSignature[0] / timeSignature[1];
	for (const [k, note] of merged.display.entries()) {
		const lo = merged.sourceMap[k], hi = merged.sourceEndMap[k];
		const mapped = lo === null || hi === null ? [] : sources.slice(lo, hi + 1).filter(s => s !== null);
		let at = note.offset;
		const end = addFractions(note.offset, note.duration);
		const pieces: Note[] = [];
		// A whole-measure rest is a special glyph in every meter, including 5/4.
		const wholeBarRest = note.pitch === null && Math.abs(fractionToFloat(note.duration) - barLength) < 1e-9 &&
			Math.abs(fractionToFloat(at) / barLength - Math.round(fractionToFloat(at) / barLength)) < 1e-9;
		while (fractionToFloat(at) < fractionToFloat(end) - 1e-9) {
			const barEnd = approxToFraction((Math.floor(fractionToFloat(at) / barLength + 1e-9) + 1) * barLength);
			const stop = fractionToFloat(end) < fractionToFloat(barEnd) ? end : barEnd;
			const span = subtractFractions(stop, at);
			for (const duration of wholeBarRest ? [span] : glyphDurations(span)) {
				pieces.push({ ...note, offset: at, duration });
				at = addFractions(at, duration);
			}
		}
		for (const [j, piece] of pieces.entries()) {
			if (pieces.length > 1) {
				if (piece.pitch !== null && j < pieces.length - 1) piece.tied = true;
				if (j > 0) {
					delete piece.articulation;
					delete piece.showAccidental;
					delete piece.beamFromPrevious;
				}
				if (j < pieces.length - 1) delete piece.gliss;
			}
			display.push(piece);
			sourceMap.push(mapped[0] ?? null);
			sourceEndMap.push(mapped.at(-1) ?? null);
		}
	}
	return { display, sourceMap, sourceEndMap };
}

export interface RhythmGroup {
	from: number;
	bar: number;
	breakBeam: boolean;
	/** Explicit ABC tuplet ratio/count; empty for ordinary notation. */
	prefix: string;
	/** Written glyph lengths, before applying the tuplet ratio. */
	durations: Fraction[];
}

/** Plan beams and complete/partial/mixed triplets identically for both layouts.
 * Tuplet groups stop at barlines and gaps. An explicit member count also handles
 * a split quarter triplet followed by an eighth triplet, including rests.
 */
export function rhythmGroups(notes: readonly Note[], meter: [number, number]): RhythmGroup[] {
	const result: RhythmGroup[] = [];
	const shortest = new Map<number, Fraction>();
	for (const note of notes) {
		const group = Math.floor(fractionToFloat(note.offset) * 2 + 1e-9);
		shortest.set(group, shorterFraction(shortest.get(group) ?? note.duration, note.duration));
	}
	const barLength = meter[0] / meter[1];
	for (let i = 0; i < notes.length;) {
		const note = notes[i], at = fractionToFloat(note.offset);
		const bar = Math.floor(at / barLength + 1e-9);
		let j = i + 1;
		const durations = [getTripletBase(note.duration) ?? note.duration];
		const triplet = getTripletBase(note.duration) !== null;
		if (triplet) {
			let end = at + fractionToFloat(note.duration);
			// abcjs accepts a single digit for the explicit tuplet count.
			while (j < notes.length && j - i < 9) {
				const next = notes[j], nextAt = fractionToFloat(next.offset), base = getTripletBase(next.duration);
				// Close at a regular metrical span (three eighth triplets = one
				// beat, three quarter triplets = two), not an arbitrary note count.
				const span = end - at;
				// Complete triplets may start off the beat (e.g. after an eighth rest).
				if (isBinaryUnit(span)) break;
				if (!base || Math.abs(nextAt - end) > 1e-9 || Math.floor(nextAt / barLength + 1e-9) !== bar) break;
				durations.push(base);
				end = nextAt + fractionToFloat(next.duration);
				j++;
			}
		}
		const previous = notes[i - 1];
		const beamLength = previous ? getBeamGroupDuration(meter, shortest.get(Math.floor(at * 2 + 1e-9))!) : 0;
		const previousAt = previous ? fractionToFloat(previous.offset) : 0;
		const sameBar = previous && Math.floor(previousAt / barLength + 1e-9) === bar;
		const breakBeam = !!sameBar && (note.beamFromPrevious === 'break' || (note.beamFromPrevious !== 'join' &&
			Math.floor((at - bar * barLength) / beamLength + 1e-9) !== Math.floor((previousAt - bar * barLength) / beamLength + 1e-9)));
		result.push({ from: i, bar, breakBeam, prefix: triplet ? (j - i === 3 ? '(3' : `(3:2:${j - i}`) : '', durations });
		i = j;
	}
	return result;
}
