/**
 * A note below the horn's lowest fingering is not the player.
 *
 * 2026-12-14, soprano, ear training in G minor pentatonic with the backing on.
 * Two takes with every played note right were saved with a charged extra
 * under the horn, starting the moment the sax let go of its last note, 0.03 s
 * and 0.33 s before the written line ended (the second is traced in
 * release-tail.test.ts).
 * Blue Note Step-Up saved 0.496 with a concert G2 (MIDI 43), Cry on the Blue
 * 0.704 with a concert G3 (MIDI 55). A soprano's lowest note is concert Ab3
 * (MIDI 56). The pitch detector listens from 80 Hz for every instrument, and
 * until this rule nothing compared a detected note with the instrument.
 *
 * The same shape cost 19 of 408 soprano takes before that day (22 charged
 * extras under MIDI 56, 16% of the account's charged extras), and across
 * those takes and 1606 tenor takes no note under the horn's floor was ever
 * credited to a written note.
 */
import { describe, it, expect } from 'vitest';
import { dropUnplayableNotes } from '$lib/audio/playable-range';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { runScorePipeline } from '$lib/scoring/score-pipeline';
import { INSTRUMENTS } from '$lib/types/instruments';
import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from '$lib/audio/pitch-frame';
import type { Phrase } from '$lib/types/music';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const note = (midi: number, onsetTime: number, duration: number, clarity = 0.95, cents = 0): DetectedNote =>
	({ midi, cents, onsetTime, duration, clarity });

describe('dropUnplayableNotes', () => {
	const soprano = INSTRUMENTS['soprano-sax'];
	const tenor = INSTRUMENTS['tenor-sax'];
	const alto = INSTRUMENTS['alto-sax'];

	it('drops a note under the soprano\'s lowest note and keeps the lowest note itself', () => {
		const detected = [note(72, 0, 0.6), note(43, 0.6, 1.3), note(55, 2, 1.6), note(56, 4, 0.5)];
		const { kept, dropped } = dropUnplayableNotes(detected, soprano);
		expect(kept.map((n) => n.midi)).toEqual([72, 56]);
		expect(dropped.map((n) => n.midi)).toEqual([43, 55]);
	});

	it('uses each saxophone\'s own floor', () => {
		// Concert G2 is under the tenor (Ab2) and the alto (Db3); concert Ab2
		// is the tenor's lowest note and still under the alto.
		expect(dropUnplayableNotes([note(43, 0, 1), note(44, 1, 1)], tenor).kept.map((n) => n.midi)).toEqual([44]);
		expect(dropUnplayableNotes([note(44, 0, 1), note(49, 1, 1)], alto).kept.map((n) => n.midi)).toEqual([49]);
	});

	it('never drops a high note: the top of a saxophone is the player\'s, not the horn\'s', () => {
		const altissimo = note(soprano.concertRangeHigh + 5, 0, 1);
		expect(dropUnplayableNotes([altissimo], soprano).kept).toEqual([altissimo]);
	});

	it('leaves every instrument without a mechanical floor alone', () => {
		// A trumpet has pedal tones, a trombone too, a flute may have a B
		// foot, a guitar a dropped string, and a voice has no floor at all.
		const low = [note(40, 0, 1)];
		for (const id of ['concert', 'trumpet', 'trombone', 'flute', 'guitar', 'bass', 'piano', 'vibraphone', 'violin', 'voice'] as const) {
			expect(dropUnplayableNotes(low, INSTRUMENTS[id]).kept, id).toEqual(low);
		}
	});

	it('marks exactly the three saxophones', () => {
		const marked = Object.entries(INSTRUMENTS).filter(([, c]) => c.mechanicalFloor).map(([id]) => id).sort();
		expect(marked).toEqual(['alto-sax', 'soprano-sax', 'tenor-sax']);
	});
});

/** A steady run of confident frames on one pitch, 60 a second. */
function run(midi: number, from: number, to: number, clarity: number): PitchReading[] {
	const frequency = 440 * 2 ** ((midi - 69) / 12);
	const out: PitchReading[] = [];
	for (let t = from; t < to - 1e-9; t += 1 / 60) {
		out.push({ midi, midiFloat: midi, cents: 0, clarity, time: t, frequency, rms: 0.1 });
	}
	return out;
}

describe('segmentPerformance with the player\'s instrument', () => {
	// The sax holds a D5 and lets go; the detector then reads the bass.
	const readings = [...run(74, 0.1, 1.3, 0.97), ...run(43, 1.3, 2.6, 0.88)];
	const window = { readings, workletOnsets: [], duration: 2.7 };

	it('hears the bass as a note when it is told nothing about the horn', () => {
		expect(segmentPerformance(window).detected.map((n) => n.midi)).toEqual([74, 43]);
	});

	it('drops the bass for a soprano and reports what it dropped', () => {
		const result = segmentPerformance({ ...window, instrument: INSTRUMENTS['soprano-sax'] });
		expect(result.detected.map((n) => n.midi)).toEqual([74]);
		expect(result.unplayable.map((n) => n.midi)).toEqual([43]);
	});

	it('keeps it for a trombone, which can play there', () => {
		const result = segmentPerformance({ ...window, instrument: INSTRUMENTS.trombone });
		expect(result.detected.map((n) => n.midi)).toEqual([74, 43]);
		expect(result.unplayable).toEqual([]);
	});
});

describe('2026-12-14 soprano takes, as saved', () => {
	const TEMPO = 100;
	const soprano = INSTRUMENTS['soprano-sax'];

	function phrase(id: string, notes: Phrase['notes']): Phrase {
		return {
			id, name: id, timeSignature: [4, 4], key: 'G', notes, harmony: [],
			difficulty: { level: 3, pitchComplexity: 7, rhythmComplexity: 1, lengthBars: 1 },
			category: 'blues', tags: [], source: 'curated'
		} as Phrase;
	}

	/** Score the saved notes on the recording clock: the take's own latency put back. */
	function score(p: Phrase, saved: DetectedNote[], latency: number, gate: boolean) {
		const onClock = saved.map((n) => ({ ...n, onsetTime: n.onsetTime + latency }));
		const detected = gate ? dropUnplayableNotes(onClock, soprano).kept : onClock;
		return runScorePipeline({ detected, phrase: p, tempo: TEMPO, transportSeconds: 0, swing: 0.62 }).chosen;
	}

	// Cry on the Blue in G minor pentatonic: C5 quarter, C5 half, D5 quarter.
	const cry = phrase('bbn-015', [
		{ pitch: 72, duration: [1, 4], offset: [0, 1] },
		{ pitch: 72, duration: [1, 2], offset: [1, 4] },
		{ pitch: 74, duration: [1, 4], offset: [3, 4] }
	]);
	const crySaved = [
		note(72, 0.07, 0.45, 0.97), note(72, 0.6, 0.94, 0.97), note(74, 1.54, 0.53, 0.97),
		note(55, 2.0729, 1.6328, 0.8421, -19)
	];

	// Blue Note Step-Up there: C5 quarter, C5 quarter, D5 half. The two Cs
	// were saved as one note, a separate miss this rule does not touch.
	const stepUp = phrase('bbn-009', [
		{ pitch: 72, duration: [1, 4], offset: [0, 1] },
		{ pitch: 72, duration: [1, 4], offset: [1, 4] },
		{ pitch: 74, duration: [1, 2], offset: [1, 2] }
	]);
	const stepUpSaved = [
		note(72, 0.01, 1.17, 0.97), note(74, 1.19, 1.18, 0.97),
		note(43, 2.3699, 1.3153, 0.8828, 1)
	];

	it('Cry on the Blue: the saved score charged the bass G3', () => {
		const saved = score(cry, crySaved, 0.3438, false);
		expect(saved.notesHit).toBe(3);
		expect(saved.extrasCharged).toBe(1);
		expect(saved.overall).toBeCloseTo(0.704, 1);
	});

	it('Cry on the Blue: three notes right is a clean take once the G3 is gone', () => {
		const gated = score(cry, crySaved, 0.3438, true);
		expect(gated.notesHit).toBe(3);
		expect(gated.extrasCharged).toBe(0);
		expect(gated.noteResults.filter((r) => r.extra)).toEqual([]);
		expect(gated.overall).toBeGreaterThan(0.9);
	});

	it('Blue Note Step-Up: the bass G2 is no longer charged, and the merged repeat still costs a note', () => {
		const saved = score(stepUp, stepUpSaved, 0.3968, false);
		expect(saved.extrasCharged).toBe(1);
		const gated = score(stepUp, stepUpSaved, 0.3968, true);
		expect(gated.extrasCharged).toBe(0);
		expect(gated.notesHit).toBe(2);
		expect(gated.overall).toBeGreaterThan(saved.overall);
		expect(gated.overall).toBeLessThan(0.75);
	});
});

describe('every path that scores a take tells the segmenter the instrument', () => {
	// The gate lives in segmentPerformance and only acts when the caller
	// passes the instrument, so a scoring path that forgets it scores the
	// bass again. Two callers are meant to keep every note: record-a-lick
	// transcribes what it heard, and the diagnostics replay shows the raw
	// segmentation.
	const RAW_ON_PURPOSE = ['src/lib/audio/record-transcription.ts', 'src/lib/diagnostics/recording-export.ts'];

	function sources(dir: string): string[] {
		return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) return sources(path);
			return /\.(ts|svelte)$/.test(entry.name) ? [path] : [];
		});
	}

	/** The argument text of each segmentPerformance({ ... }) call in a file. */
	function calls(source: string): string[] {
		const out: string[] = [];
		for (let at = source.indexOf('segmentPerformance({'); at !== -1; at = source.indexOf('segmentPerformance({', at + 1)) {
			out.push(source.slice(at, source.indexOf('})', at)));
		}
		return out;
	}

	const sites = sources('src')
		.filter((path) => !path.endsWith('segment-performance.ts'))
		.flatMap((path) => calls(readFileSync(path, 'utf8')).map((call) => ({ path, call })));

	it('finds the scoring paths', () => {
		const files = [...new Set(sites.map((s) => s.path))].sort();
		expect(files).toEqual([
			'src/lib/audio/record-transcription.ts',
			'src/lib/components/tune-practice/TunePracticeSession.svelte',
			'src/lib/diagnostics/recording-export.ts',
			'src/routes/ear-training/+page.svelte',
			'src/routes/lick-practice/session/+page.svelte'
		]);
		expect(sites.filter((s) => s.path === 'src/routes/ear-training/+page.svelte')).toHaveLength(2);
	});

	it.each(sites.filter((s) => !RAW_ON_PURPOSE.includes(s.path)))('$path passes the instrument', ({ call }) => {
		expect(call).toMatch(/\binstrument\b/);
	});

	it.each(sites.filter((s) => RAW_ON_PURPOSE.includes(s.path)))('$path keeps every note', ({ call }) => {
		expect(call).not.toMatch(/\binstrument\b/);
	});
});
