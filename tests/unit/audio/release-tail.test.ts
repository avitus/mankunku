/**
 * A note read on the previous note's release is not a played note.
 *
 * 2026-12-14, soprano, Cry on the Blue: the last D5 was released and for nine
 * frames (0.13 s) of its decay the detector read G3, 30 dB and more under the
 * D5. A 196 Hz partial of the backing sat in the microphone at about −40 dB
 * all through the take; the dying D5 is its third harmonic, and while the two
 * were level they read as one confident G3. The segmenter runs a take's last
 * note to the end of the recording, so the nine frames were saved as a 1.63 s
 * note and charged as an extra (0.704 for three notes right).
 *
 * The first form of this rule measured a note against the loudest note of the
 * whole take. The recorder corpus refused it: in a 14 s Sonny Stitt line two
 * long, clear low notes sit 21.5 and 22.3 dB under the window's loudest note.
 * Against the note BEFORE them they are 13 dB under at most.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { dropReleaseTailNotes, tailEvidence, TAIL_NOTE_DB, TAIL_WINDOW_SECONDS } from '$lib/audio/release-tail';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';
import { INSTRUMENTS } from '$lib/types/instruments';
import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from '$lib/audio/pitch-frame';

/** A detected note, clear and in tune unless `extra` says otherwise. */
const note = (midi: number, onsetTime: number, duration: number, extra: Partial<DetectedNote> = {}): DetectedNote =>
	({ midi, cents: 0, onsetTime, duration, clarity: 0.95, ...extra });

/** A dB value as an amplitude ratio. */
const db = (value: number) => 10 ** (value / 20);

/** Confident frames on one pitch, 60 a second, at a level that may move. */
function run(midi: number, from: number, to: number, rms: number | undefined | ((t: number) => number)): PitchReading[] {
	const frequency = 440 * 2 ** ((midi - 69) / 12);
	const out: PitchReading[] = [];
	for (let t = from; t < to - 1e-9; t += 1 / 60) {
		const level = typeof rms === 'function' ? rms(t - from) : rms;
		out.push({ midi, midiFloat: midi, cents: 0, clarity: 0.95, time: t, frequency, rms: level as number });
	}
	return out;
}

/** A level that starts at `startDb` under 0.5 and falls 60 dB a second. */
const decaying = (startDb: number) => (t: number) => 0.5 * db(startDb - 60 * t);

/** The notes' MIDI numbers, in order. */
const midis = (notes: DetectedNote[]) => notes.map((n) => n.midi);

describe('dropReleaseTailNotes', () => {
	it('drops a note that starts 30 dB under the note before it and only falls, however long the segmenter made it', () => {
		const detected = [note(74, 0, 1), note(55, 1, 1.6)];
		const readings = [...run(74, 0, 1, 0.5), ...run(55, 1, 1.13, decaying(-30))];
		const { kept, dropped } = dropReleaseTailNotes(detected, readings);
		expect(midis(kept)).toEqual([74]);
		expect(midis(dropped)).toEqual([55]);
	});

	it('keeps a soft note: 13 dB under the note before it is the most the corpus holds', () => {
		const detected = [note(74, 0, 1), note(72, 1, 1)];
		const readings = [...run(74, 0, 1, 0.5), ...run(72, 1, 1.13, decaying(-14))];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('puts the line at TAIL_NOTE_DB', () => {
		const over = [...run(74, 0, 1, 0.5), ...run(72, 1, 1.13, decaying(TAIL_NOTE_DB + 1))];
		const under = [...run(74, 0, 1, 0.5), ...run(72, 1, 1.13, decaying(TAIL_NOTE_DB - 1))];
		const detected = [note(74, 0, 1), note(72, 1, 1)];
		expect(dropReleaseTailNotes(detected, over).dropped).toEqual([]);
		expect(midis(dropReleaseTailNotes(detected, under).dropped)).toEqual([72]);
	});

	it('measures against the note before, not the loudest of the take (Sonny Stitt - Indiana)', () => {
		// Each note 12 dB under the last: the third is 24 dB under the first.
		const detected = [note(74, 0, 1), note(67, 1, 1), note(55, 2, 1)];
		const readings = [...run(74, 0, 1, 0.5), ...run(67, 1, 2, 0.5 * db(-12)), ...run(55, 2, 3, 0.5 * db(-24))];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('keeps a very soft note that blooms: a tail only falls', () => {
		/** A level that rises 6 dB over its first 0.1 s, from 30 dB under 0.5, then holds. */
		const bloom = (t: number) => 0.5 * db(-30 + Math.min(t, 0.1) * 60);
		const detected = [note(74, 0, 1), note(72, 1, 1)];
		const readings = [...run(74, 0, 1, 0.5), ...run(72, 1, 1.5, bloom)];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('keeps a very soft note that enters after the tail has gone', () => {
		const start = 1 + TAIL_WINDOW_SECONDS + 0.1;
		const detected = [note(74, 0, 1), note(72, start, 1)];
		const readings = [...run(74, 0, 1, 0.5), ...run(72, start, start + 0.13, decaying(-30))];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('measures the next note against the last note it kept', () => {
		const detected = [note(74, 0, 1), note(55, 1, 0.2), note(72, 1.2, 1)];
		const readings = [...run(74, 0, 1, 0.5), ...run(55, 1, 1.13, decaying(-30)), ...run(72, 1.2, 2.2, 0.4)];
		const { kept, dropped } = dropReleaseTailNotes(detected, readings);
		expect(midis(dropped)).toEqual([55]);
		expect(midis(kept)).toEqual([74, 72]);
	});

	it('reads a note through an octave error in its frames', () => {
		// The frames of a folded or collapsed note may sit an octave off it.
		const detected = [note(74, 0, 1), note(43, 1, 1.6)];
		const readings = [...run(74, 0, 1, 0.5), ...run(55, 1, 1.13, decaying(-30))];
		expect(midis(dropReleaseTailNotes(detected, readings).dropped)).toEqual([43]);
	});

	it('leaves a ghost note to its own level gate', () => {
		const detected = [note(74, 0, 1), note(72, 1, 0.2, { ghost: true, clarity: 0.6 })];
		const readings = [...run(74, 0, 1, 0.5), ...run(72, 1, 1.13, decaying(-30))];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('drops nothing when the readings carry no level (exports before 2026-08)', () => {
		const detected = [note(74, 0, 1), note(55, 1, 1)];
		const readings = [...run(74, 0, 1, undefined), ...run(55, 1, 1.13, undefined)];
		expect(dropReleaseTailNotes(detected, readings).dropped).toEqual([]);
	});

	it('never drops the first note of a take', () => {
		const detected = [note(74, 0, 1)];
		expect(dropReleaseTailNotes(detected, run(74, 0, 0.13, decaying(-50))).kept).toEqual(detected);
	});
});

describe('segmentPerformance', () => {
	it('drops the release-tail note for every instrument and reports it', () => {
		const readings = [...run(74, 0.1, 1.3, 0.5), ...run(55, 1.3, 1.45, decaying(-32))];
		const result = segmentPerformance({ readings, workletOnsets: [], duration: 3 });
		expect(midis(result.detected)).toEqual([74]);
		expect(midis(result.releaseTail)).toEqual([55]);
	});

	// CodeRabbit on release PR #327: the tail rule ran before the range gate,
	// so a note the horn cannot sound stood as "the note before" and a soft
	// played note 20 ms after it was dropped as its tail. The gate then dropped
	// the unplayable note too, and nothing was left to score.
	describe('a soft played note after a loud note below the horn', () => {
		const readings = [...run(43, 0.1, 1.0, 0.5), ...run(74, 1.02, 1.6, 0.5 * db(-28))];
		const window = { readings, workletOnsets: [], duration: 2 };

		it('keeps the played note for a soprano: only a note it can sound is a reference', () => {
			const result = segmentPerformance({ ...window, instrument: INSTRUMENTS['soprano-sax'] });
			expect(midis(result.detected)).toEqual([74]);
			expect(midis(result.unplayable)).toEqual([43]);
			expect(result.releaseTail).toEqual([]);
		});

		it('holds the premise: told nothing about the horn, the low note is the reference', () => {
			const result = segmentPerformance(window);
			expect(midis(result.detected)).toEqual([43]);
			expect(midis(result.releaseTail)).toEqual([74]);
		});

		it('reports a tail note below the horn as unplayable, since that gate now runs first', () => {
			const tail = [...run(74, 0.1, 1.3, 0.5), ...run(43, 1.3, 1.45, decaying(-32))];
			const result = segmentPerformance({ readings: tail, workletOnsets: [], duration: 3, instrument: INSTRUMENTS['soprano-sax'] });
			expect(midis(result.detected)).toEqual([74]);
			expect(midis(result.unplayable)).toEqual([43]);
			expect(result.releaseTail).toEqual([]);
		});
	});
});

describe('the ear-training corpus: where the line sits', () => {
	// Every export that carries per-frame level, segmented from its saved
	// readings as the take's own flow did. The line must stay in the empty
	// gap between the artefacts and the softest step anyone played. The
	// recorder corpus (lick-practice lines) was surveyed once, by hand, on
	// 2026-12-14: its steepest played step is 13.3 dB, and
	// recorder-baseline.test.ts fails if this rule takes a note from it.
	const dir = 'tests/fixtures/recordings';
	const takes = readdirSync(dir).filter((name) => name.endsWith('.json')).sort().flatMap((name) => {
		const json = JSON.parse(readFileSync(join(dir, name), 'utf8'));
		const readings: PitchReading[] | undefined = json.detection?.readings;
		if (!readings?.length || readings[0].rms === undefined) return [];
		const duration: number = json.audio?.duration ?? readings[readings.length - 1].time + 0.1;
		const ctx = json.context ?? {};
		const bleedOnsets: number[] | undefined = ctx.backingBleedOnsets ??
			(ctx.metronomeEnabled && ctx.transportSeconds != null
				? getMetronomeBleedOnsets(ctx.transportSeconds, ctx.tempo, duration)
				: undefined);
		const result = segmentPerformance({
			readings, duration, workletOnsets: json.detection.rawWorkletOnsets ?? [], bleedOnsets,
			weakReadings: json.detection.weakReadings
		});
		const all = [...result.detected, ...result.releaseTail].sort((a, b) => a.onsetTime - b.onsetTime);
		const evidence = tailEvidence(all, readings);
		// Notes the take's own bleed filter removed when it was scored: the band,
		// not a step anyone played. Its onsets are on the live clock, up to an
		// analyser window after these.
		const filtered: { midi: number; onsetTime: number }[] = json.bleedFilterLog?.filteredNotes ?? [];
		/** Whether the take's own bleed filter removed this note as the band's. */
		const isBand = (n: DetectedNote) => filtered.some((f) => f.midi === n.midi && Math.abs(f.onsetTime - n.onsetTime) < 0.15);
		return [{
			name: name.replace('.json', ''),
			steps: all.flatMap((n, i) => evidence[i]
				? [{ note: n, dropped: result.releaseTail.includes(n), band: isBand(n), ...evidence[i]! }]
				: [])
		}];
	});

	it('covers the takes with level data', () => {
		expect(takes.length).toBeGreaterThanOrEqual(47);
		expect(takes.flatMap((t) => t.steps).length).toBeGreaterThanOrEqual(130);
	});

	it('drops exactly three notes, the same artefact three times', () => {
		const dropped = takes.flatMap((t) => t.steps.filter((s) => s.dropped).map((s) => `${t.name} ${s.note.midi}`));
		expect(dropped).toEqual([
			// A G3 on a release tail five months earlier, never noticed: 7 frames.
			'2026-07-08-four-to-five 55',
			// 14 frames of G3 after a D5, folded an octave down by the octave-up rule.
			'2026-12-14-blue-note-step-up 43',
			'2026-12-14-cry-on-the-blue 55'
		]);
	});

	it('one kept step is the band after the horn had stopped, outside the window the rule looks in', () => {
		// 2026-12-19 Sharp 9 Flat 9 Dom: an F#3 of the backing at −45 dBFS, 0.58 s
		// after the horn's last frame, 26.1 dB under the last G#. The app's
		// bleed filter removed it when the take was scored. Past the window,
		// so this rule has nothing to say about it, and it is no step the line
		// below is drawn against. (Until the G#'s release stopped being folded
		// to a G#2, `isLockRelease`, it was measured against that: 14.4 dB.)
		const band = takes.flatMap((t) => t.steps.filter((s) => s.band && !s.dropped).map((s) => ({ name: `${t.name} ${s.note.midi}`, ...s })));
		expect(band.map((s) => s.name)).toEqual(['2026-12-19-sharp-9-flat-9-dom 54']);
		expect(band[0].gapSeconds).toBeGreaterThan(TAIL_WINDOW_SECONDS);
		expect(band[0].relativeDb).toBeCloseTo(-26.1, 1);
	});

	it('leaves at least 6 dB on each side of the line', () => {
		const steps = takes.flatMap((t) => t.steps).filter((s) => !s.band);
		const played = steps.filter((s) => !s.dropped).map((s) => s.relativeDb);
		const gone = steps.filter((s) => s.dropped).map((s) => s.relativeDb);
		expect(gone).toHaveLength(3);
		expect(Math.min(...played)).toBeGreaterThan(TAIL_NOTE_DB + 6);
		expect(Math.max(...gone)).toBeLessThan(TAIL_NOTE_DB - 6);
	});
});
