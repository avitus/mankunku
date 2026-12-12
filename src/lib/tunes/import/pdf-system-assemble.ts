/**
 * Assemble the bar-wise extraction doc (the `claudeJsonToTune` v2
 * input) from the three per-system ingredients of the deterministic PDF
 * pipeline:
 *
 *  - geometry (staff bands + barlines) — authoritative bar counts;
 *  - text layer (chords, marks, printed bar numbers) — authoritative
 *    harmony;
 *  - the model's per-system transcription — melody, repeats, endings,
 *    pickup flags (the only parts that genuinely need vision).
 *
 * Pure function: all browser work (rendering, cropping, route calls)
 * happens in the import page; this just merges the results.
 */
import type { SystemGeometry } from './pdf-geometry';
import type { SystemTexts } from './pdf-text-chords';
import { printedPickupBeats } from './system-bar-validation';
import { eventsByBar, type NoteEvent } from './pdf-noteheads';

import { matchPrintedBeams } from './pdf-raster-beams';
import type { Clef, RecognizedBar, Harmony } from './pdf-recognition';
export type ModelBar = RecognizedBar;

export interface AssembleSystemInput {
	geometry: SystemGeometry;
	texts: SystemTexts;
	model: { fifths: number | null; clef?: Clef | null; bars: ModelBar[] };
	/** Detected note events — chord beats anchor to the nearest notehead. */
	noteEvents?: NoteEvent[];
	/** Independent vision harmony is used only where PDF text supplied none. */
	harmony?: Harmony;
}

export interface AssembleMeta {
	title: string;
	composer?: string | null;
	style?: string | null;
	timeSignature: [number, number];
}

/**
 * Bar boundaries for beat interpolation. Single-staff systems draw no
 * initial barline, and the first bar's left edge is hidden behind the
 * clef/key header — approximate it as one median bar width before the
 * first barline.
 */
export function systemBarBoundaries(geometry: SystemGeometry): number[] {
	const bl = geometry.barlines;
	if (bl.length === 0) return [];
	// The measured header end is the real first-bar left edge; fall back to
	// one median bar width for degenerate measurements.
	if (geometry.firstBarLeft > 0 && geometry.firstBarLeft < bl[0] - geometry.interline) {
		return [geometry.firstBarLeft, ...bl];
	}
	const widths = bl
		.slice(1)
		.map((x, i) => x - bl[i])
		.sort((a, b) => a - b);
	const median = widths.length ? widths[Math.floor(widths.length / 2)] : 8 * geometry.interline;
	return [Math.max(0, bl[0] - median), ...bl];
}

/** Match complete treble staff positions before transferring pixel evidence to timed notes. */
function printedBeams(bar: ModelBar, events: NoteEvent[] | undefined, denominator: number): Array<[number, 'join' | 'break']> {
	const notes = bar.melody.filter(note => note[2].toLowerCase() !== 'rest').sort((a, b) => a[0] - b[0]);
	const marks = matchPrintedBeams(notes.map(note => ({ name: note[2], length: note[1] / denominator })), events);
	return marks.map(([i, beam]) => [notes[i][0], beam]);
}

/** How far left of a barline, in interlines, a chord's edge may sit and still open the next bar. */
const CHORD_OVERHANG_INTERLINES = 2.25;

/**
 * A chord symbol is filed by its LEFT edge, and a bar-opening chord can hang
 * a little to the left of the barline it follows: Sibelius sets the symbol
 * left of its note, and the first note sits about 1.5 interlines inside the
 * bar. Read by the edge alone such a chord became the last beat of the bar
 * BEFORE (Silent Night, 2026-12-12: Bm7, Dmaj7, G#7, G#ø7 and Gm6, 2–20 px
 * left of the line at interline 20; Do Nothing Till You Hear From Me has
 * eight more, out to 37 px).
 *
 * The chord opens the next bar when all of these hold:
 *  - its edge is within `CHORD_OVERHANG_INTERLINES` of the barline. A note
 *    or rest on the bar's last beat needs its own width plus clearance, so
 *    its left edge, and the chord over it, sits farther out than that;
 *  - it is past the midpoint between the last beat and the barline, which
 *    keeps a last-beat chord over a held note in a bar only a few
 *    interlines wide;
 *  - no detected note of its own bar lies at or right of it (a chord is
 *    printed at or left of its note: an anticipation over the last eighth
 *    stays). A note is placed by its head estimate or its stem, whichever
 *    is farther right: the estimate can slip a head-width left on a
 *    stem-side misread, and the stem cannot;
 *  - no other chord sits between it and the end of the next bar's first
 *    beat (that chord is the downbeat, so this one is the late change it
 *    looks like);
 *  - the next bar is on the same line.
 */
function opensNextBar(
	chordX: number,
	barIdx: number,
	boundaries: number[],
	sys: AssembleSystemInput,
	barEvents: NoteEvent[] | undefined,
	tsNum: number
): boolean {
	if (barIdx + 2 >= boundaries.length) return false;
	const il = sys.geometry.interline;
	const pad = 0.75 * il;
	const barline = boundaries[barIdx + 1];
	const gap = barline - chordX;
	const halfBeat = (barline - boundaries[barIdx] - pad) / (2 * tsNum);
	if (gap > CHORD_OVERHANG_INTERLINES * il || gap > halfBeat) return false;
	if (barEvents?.some((event) => Math.max(event.x, event.anchorX) >= chordX - 0.3 * il)) return false;
	const nextBeat = (boundaries[barIdx + 2] - barline - pad) / tsNum;
	const downbeatEnd = barline + pad + 0.8 * nextBeat;
	return !sys.texts.chords.some((other) => other.x > chordX && other.x < downbeatEnd);
}

/**
 * Assembles the per-system model readings and their measured geometry into
 * the bar-wise document `claudeJsonToTune` converts: chords and marks filed
 * by position, endings and repeats placed, failed lines padded to empty bars.
 */
export function assembleClaudeDoc(systems: AssembleSystemInput[], meta: AssembleMeta): unknown {
	const [tsNum] = meta.timeSignature;

	// The opening explicit signature defines the tune key. An omitted later
	// signature is not a vote for C major. Printed changes remain in pitches.
	const fifths = systems.find((s) => s.model.fifths !== null)?.model.fifths ?? 0;

	const docSystems = systems.map((sys, sysIndex) => {
		const boundaries = systemBarBoundaries(sys.geometry);
		const barCount = sys.geometry.barlines.length;

		// Bars come from the model but the COUNT comes from geometry: pad or
		// truncate a disagreeing transcription (the route already retried).
		const bars = Array.from({ length: barCount }, (_, i): ModelBar => {
			return (
				sys.model.bars[i] ?? {
					startRepeat: false,
					endRepeat: false,
					ending: null,
					pickup: false,
					melody: []
				}
			);
		});

		// Chord beats from raw interpolation, then musical snapping: a bar's
		// leading chord sits on the downbeat, and TWO chords in a 4/4 bar
		// usually land on beats 1 and 3 unless the print position is decisively
		// earlier or later (interpolation noise cannot distinguish 2.4 from 2.6, but
		// no jazz chart splits a bar 1/2.5).
		const contentPad = 0.75 * sys.geometry.interline;
		const eventsPerBar = sys.noteEvents ? eventsByBar(sys.noteEvents, sys.geometry) : null;
		const rawByBar = new Map<number, Array<{ raw: number; x: number; text: string }>>();
		for (const chord of sys.texts.chords) {
			if (boundaries.length < 2) continue;
			if (chord.x > boundaries[boundaries.length - 1]) continue;
			let barIdx = 0;
			for (let b = 0; b + 1 < boundaries.length; b++) {
				if (chord.x < boundaries[b + 1]) {
					barIdx = b;
					break;
				}
				barIdx = b;
			}
			if (opensNextBar(chord.x, barIdx, boundaries, sys, eventsPerBar?.[barIdx], tsNum)) barIdx++;
			const start = boundaries[barIdx] + contentPad;
			const width = boundaries[barIdx + 1] - start;
			const raw = width > 0 ? Math.max(0, ((chord.x - start) / width) * tsNum) : 0;
			const list = rawByBar.get(barIdx) ?? [];
			list.push({ raw, x: chord.x, text: chord.text });
			rawByBar.set(barIdx, list);
		}
		// Chord beats anchor to the nearest detected notehead when the
		// detector and the model agree on the bar's note count — a chord is
		// printed at the x of the note ON its beat, which resolves the
		// beat-3-vs-4 cases interpolation cannot. Otherwise the
		// interpolation + musical-convention rules apply.
		const anchorBeat = (barIdx: number, chordX: number): number | null => {
			const barEvents = eventsPerBar?.[barIdx];
			if (!barEvents || barEvents.length === 0) return null;
			const modelNotes = (bars[barIdx]?.melody ?? [])
				.filter((note) => note[2].trim().toLowerCase() !== 'rest')
				.slice()
				.sort((a, b) => a[0] - b[0]);
			if (modelNotes.length !== barEvents.length) return null;
			let best = -1;
			let bestDist = 1.5 * sys.geometry.interline;
			barEvents.forEach((ev, k) => {
				const dist = Math.abs(ev.x - chordX);
				if (dist < bestDist) {
					bestDist = dist;
					best = k;
				}
			});
			return best >= 0 ? modelNotes[best][0] : null;
		};
		const chordsByBar = new Map<number, Array<[number, string]>>();
		for (const [barIdx, list] of rawByBar) {
			list.sort((a, b) => a.raw - b.raw);
			const beats = list.map(({ raw, x }, k) => {
				if (k === 0 && (barIdx === 0 || raw < 0.8) && !bars[barIdx]?.pickup) return 0;
				const anchored = anchorBeat(barIdx, x);
				if (anchored !== null && Number.isFinite(anchored)) return anchored;
				if (k === 0 && (barIdx === 0 || raw < 0.8)) return 0;
				if (tsNum === 4 && list.length === 2 && k === 1) return raw >= 3 ? 3 : raw < 1.5 ? 1 : 2;
				if (tsNum === 4 && list.length === 3) return Math.min(Math.round(raw), 3);
				return Math.min(Math.round(raw * 2) / 2, tsNum - 0.5);
			});
			chordsByBar.set(
				barIdx,
				list.map(({ text }, k) => [beats[k], text])
			);
		}

		// Volta labels are printed facts; the model's per-bar ending flags
		// are its least reliable output. When labels exist, they win: ending
		// n runs from its label's bar to the bar before the next label, or
		// the system end (lead-sheet endings don't span systems).
		const endingByBar = new Map<number, 1 | 2>();
		if (sys.texts.endings.length > 0) {
			const labeled = sys.texts.endings
				.filter((e) => e.n === 1 || e.n === 2)
				.map((e) => {
					let b = barCount - 1;
					for (let i = 0; i + 1 < boundaries.length; i++) {
						if (e.x < boundaries[i + 1] - sys.geometry.interline) {
							b = i;
							break;
						}
					}
					return { bar: b, n: e.n as 1 | 2, endX: e.endX };
				})
				.sort((a, b) => a.bar - b.bar);
			for (let i = 0; i < labeled.length; i++) {
				const endX = labeled[i].endX;
				const explicitEnd =
					endX === undefined
						? -1
						: boundaries.slice(1).findIndex((x) => endX <= x + sys.geometry.interline);
				const to =
					explicitEnd >= 0
						? explicitEnd
						: i + 1 < labeled.length
							? labeled[i + 1].bar - 1
							: barCount - 1;
				for (let b = labeled[i].bar; b <= to; b++) endingByBar.set(b, labeled[i].n);
			}
		}

		// A rehearsal mark labels the bar whose start boundary it sits at.
		const markByBar = new Map<number, string>();
		for (const mark of sys.texts.marks) {
			let nearest = 0;
			let bestDist = Number.POSITIVE_INFINITY;
			for (let b = 0; b < barCount; b++) {
				const dist = Math.abs(mark.x - boundaries[b]);
				if (dist < bestDist) {
					bestDist = dist;
					nearest = b;
				}
			}
			if (!markByBar.has(nearest)) markByBar.set(nearest, mark.text);
		}

		// Volta semantics are universal: ending 1 closes with :|, and repeat
		// flags never live on other ending bars — normalize the model's
		// attribution, which drifts around the winged repeat barline.
		let lastEnding1 = -1;
		if (!sys.texts.endings.some((e) => e.endX !== undefined)) {
			for (const [b, n] of endingByBar) if (n === 1 && b > lastEnding1) lastEnding1 = b;
		}

		// Sheet-opening pickup decision, hoisted so the mark shift below can
		// use it: the model's flag, the narrow-first-bar evidence (time
		// signature to first barline well under the median bar width), or a
		// melody that only starts in the back half of the meter.
		let firstBarPickup = false;
		if (sysIndex === 0 && bars.length > 0) {
			firstBarPickup = bars[0].pickup;
			if (!firstBarPickup) {
				const bl = sys.geometry.barlines;
				const widths = bl
					.slice(1)
					.map((x, k) => x - bl[k])
					.sort((a, b) => a - b);
				const median = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
				const bar0Width = bl.length ? bl[0] - sys.geometry.firstBarLeft : 0;
				if (median > 0 && bar0Width < 0.8 * median) firstBarPickup = true;
			}
			if (!firstBarPickup && bars[0].melody.length > 0) {
				const firstOnset = Math.min(...bars[0].melody.map((n) => n[0]));
				if (firstOnset >= tsNum / 2) firstBarPickup = true;
			}
		}
		// A rehearsal mark never labels a pickup bar — engraving may print
		// the label over the pickup, but it anchors to the first FULL bar.
		if (firstBarPickup && markByBar.has(0) && !markByBar.has(1) && barCount > 1) {
			markByBar.set(1, markByBar.get(0) as string);
			markByBar.delete(0);
		}
		return {
			firstBarNumber: sys.texts.barNumber,
			bars: bars.map((bar, i) => {
				const ending =
					sys.texts.endings.length > 0
						? (endingByBar.get(i) ?? null)
						: bar.ending === 1 || bar.ending === 2
							? bar.ending
							: null;
				const pickup = sysIndex === 0 && i === 0 ? firstBarPickup : bar.pickup;
				const beams = sys.model.clef === 'treble' ? printedBeams(bar, eventsPerBar?.[i], meta.timeSignature[1]) : [];
				const pickupBeats = pickup ? bar.pickupBeats ?? printedPickupBeats(bar.melody, tsNum) : undefined;
				const underLabel = endingByBar.has(i);
				// Repeat flags are the model's least reliable output; the
				// printed dots beside a barline are the evidence. A |: needs
				// dots RIGHT of the boundary starting the bar (bar 0 of a
				// system may have dots on the removed opening border); a
				// :| needs dots LEFT of the boundary ending it. Volta labels
				// stay authoritative for the ending bars themselves.
				const dotsConfirmStart =
					i === 0
						? (sys.geometry.initialRepeat ?? false)
						: (sys.geometry.repeatDots[i - 1]?.right ?? false);
				const dotsConfirmEnd = sys.geometry.repeatDots[i]?.left ?? false;
				return {
					mark: markByBar.get(i) ?? null,
					...(beams.length ? { beams } : {}),
					...(bar.directions?.length ? { directions: bar.directions } : {}),
					...(bar.printedAccidentals?.length ? { printedAccidentals: bar.printedAccidentals } : {}),
					startRepeat: underLabel ? false : bar.startRepeat && dotsConfirmStart,
					endRepeat:
						endingByBar.get(i) === 2
							? false
							: lastEnding1 >= 0
								? i === lastEnding1
								: bar.endRepeat && dotsConfirmEnd,
					ending,
					pickup,
					...(pickup && pickupBeats !== undefined ? { pickupBeats } : {}),
					chords: chordsByBar.get(i) ?? sys.harmony?.[i] ?? [],
					melody: bar.melody
				};
			})
		};
	});

	return {
		title: meta.title,
		composer: meta.composer ?? null,
		style: meta.style ?? null,
		keySignature: { fifths },
		timeSignature: meta.timeSignature,
		systems: docSystems
	};
}

/** One system's inputs for the import review summary. */
export interface SystemReviewInput {
	/** Geometry bar count for this system. */
	barCount: number;
	/** Route warnings for this system ("bar N: ..." with system-local N). */
	warnings: string[];
	/** Final per-bar melody note counts (rests excluded). */
	modelNoteCounts: number[];
	/** Detected notehead counts per bar. */
	evidenceCounts: number[];
	/**
	 * The model never returned this system (every attempt failed). Its bars
	 * are padded to empty by `assembleClaudeDoc`, so the reviewer has to be
	 * told they are blank by FAILURE and not blank on the page.
	 */
	untranscribed?: boolean;
}

/**
 * The reviewer-facing summary of an import: warnings re-addressed to
 * ABSOLUTE bar numbers (notation order across all systems), plus the list
 * of suspect bars — bars with surviving rhythm issues or where the
 * transcription still disagrees with the detected notehead count. This is
 * what the entry editor highlights so mandatory review starts at the bars
 * the pipeline knows are uncertain.
 */
export function importReviewNotes(systems: SystemReviewInput[]): {
	warnings: string[];
	suspectBars: number[];
} {
	const warnings: string[] = [];
	const suspects = new Set<number>();
	let offset = 0;
	for (const sys of systems) {
		if (sys.untranscribed) {
			const from = offset + 1;
			const to = offset + sys.barCount;
			warnings.push(
				`${from === to ? `bar ${from}` : `bars ${from}-${to}`}: this line could not be ` +
					`transcribed — the chords and bar layout are from the page, but the melody is empty ` +
					`and needs entering by hand`
			);
			for (let i = from; i <= to; i++) suspects.add(i);
			offset += sys.barCount;
			continue;
		}
		for (const warning of sys.warnings) {
			const m = /^bar (\d+):\s*(.*)$/.exec(warning);
			if (m) {
				const abs = offset + Number.parseInt(m[1], 10);
				warnings.push(`bar ${abs}: ${m[2]}`);
				suspects.add(abs);
			} else {
				warnings.push(warning);
			}
		}
		for (let i = 0; i < sys.barCount; i++) {
			const model = sys.modelNoteCounts[i];
			const evidence = sys.evidenceCounts[i];
			if (typeof model === 'number' && typeof evidence === 'number' && model !== evidence) {
				const abs = offset + i + 1;
				if (!suspects.has(abs)) {
					warnings.push(
						`bar ${abs}: the print shows ${evidence} notehead${evidence === 1 ? '' : 's'} but the transcription has ${model} note${model === 1 ? '' : 's'} — check this bar`
					);
					suspects.add(abs);
				}
			}
		}
		offset += sys.barCount;
	}
	return { warnings, suspectBars: [...suspects].sort((a, b) => a - b) };
}
