import { describe, it, expect } from 'vitest';
import type { Note } from '$lib/types/music';
import type { FlattenedTune } from '$lib/tunes/flatten';
import type { DetectedProgression } from '$lib/tunes/progression-detector';
import { detectProgressions } from '$lib/tunes/progression-detector';
import type { LickSuggestion } from '$lib/tunes/lick-matcher';
import {
	assignSuggestRotation,
	buildSessionPhrase,
	buildSessionPlan,
	playbackBarForSessionBar,
	normalizeChoruses,
	headBarsForFlat,
	indexResultsByInsertion,
	insertionMarkerCleared,
	soloCueVisible,
	notationBarForPlaybackBar,
	playheadChartBar,
	soloPassPickupBars,
	clearPickupBarHarmony,
	type BuildPlanDeps,
	type InsertionPoint,
	type InsertionResult
} from '$lib/state/tune-practice-plan';
import { flattenTune } from '$lib/tunes/flatten';
import { buildBarInfos } from '$lib/audio/backing-generation';
import { performanceBarContext } from '$lib/audio/performance-form';
import { fractionToFloat } from '$lib/music/intervals';
import { seg, section, sheet } from '../../helpers/tune-fixtures';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Tune } from '$lib/types/tune';
import { NOSTALGIA_CHANGES } from '../../fixtures/tunes/nostalgia-changes';

/** A recorded MuseScore import from the lead-sheet corpus, as the app stores it. */
function corpusTune(slug: string): Tune {
	return JSON.parse(
		readFileSync(
			resolve(`tests/fixtures/leadsheets/pdf-vs-musescore/${slug}.musescore-import.json`),
			'utf8'
		)
	) as Tune;
}

function mkFlat(overrides: Partial<FlattenedTune>): FlattenedTune {
	return {
		notes: [],
		harmony: [],
		totalBars: 8,
		noteSourceIndices: [],
		segmentSourceIndices: [],
		sectionMap: [{ sourceSection: 0, barOffset: 0 }],
		...overrides
	};
}

function mkDet(overrides: Partial<DetectedProgression>): DetectedProgression {
	return {
		type: 'ii-V-I-major',
		slots: [],
		segmentIndices: [0],
		localKey: 'C',
		tuneKeyDegree: { semitones: 0, degree: 1, accidental: null, label: '1' },
		startOffset: [0, 1],
		duration: [2, 1],
		startBar: 0,
		endBarExclusive: 2,
		wrapsAround: false,
		...overrides
	};
}

function mkSuggestion(lickId: string): LickSuggestion {
	return {
		lickId,
		lickName: lickId,
		category: 'ii-V-I-major',
		targetKey: 'C',
		insertionOffset: [0, 1],
		insertionBar: 0,
		templateAlignmentOffset: [0, 1],
		masteryTier: 'unknown',
		matchSources: ['category'],
		substitution: null,
		inPracticeSet: false,
		difficultyLevel: 20,
		lengthBars: 2,
		mode: 'major'
	};
}

function planDeps(overrides: Partial<BuildPlanDeps>): BuildPlanDeps {
	return {
		flat: mkFlat({}),
		notationFlat: mkFlat({}),
		timeSignature: [4, 4],
		ppq: 480,
		detect: () => [],
		match: () => ({ suggestions: [], uncategorized: [] }),
		...overrides
	};
}

describe('buildSessionPlan — window tick math', () => {
	it('offsets every window by the 1-bar count-in and adds a 1-beat lead-out (4/4)', () => {
		const det = mkDet({
			startOffset: [1, 1],
			duration: [2, 1],
			segmentIndices: [0],
			startBar: 1,
			endBarExclusive: 3
		});
		const flat = mkFlat({
			harmony: [seg('D', 'min7', [1, 1], [2, 1])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, detect: () => [det] })
		);
		expect(plan).toHaveLength(1);
		// barTicks = 4 * 480 = 1920; start = 1 whole note = 1920 ticks
		expect(plan[0].openTick).toBe(1920 + 1920);
		// end = 3 whole notes = 5760 ticks; +1 beat (480) lead-out
		expect(plan[0].closeTick).toBe(1920 + 5760 + 480);
		expect(plan[0].playbackBarRange).toEqual({ start: 1, endExclusive: 3 });
	});

	// 2026-10-22: above 150 BPM the drummer counts two bars, so the form —
	// and every window on it — starts a bar later than the one-bar count.
	it('offsets every window by the count-in it is given', () => {
		const det = mkDet({ startOffset: [1, 1], duration: [2, 1], segmentIndices: [0] });
		const flat = mkFlat({ harmony: [seg('D', 'min7', [1, 1], [2, 1])], segmentSourceIndices: [0] });
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, detect: () => [det], countInBars: 2 })
		);
		expect(plan[0].openTick).toBe(2 * 1920 + 1920);
		expect(plan[0].closeTick).toBe(2 * 1920 + 5760 + 480);
	});

	it('computes bar-correct ticks in 3/4', () => {
		const det = mkDet({ startOffset: [3, 4], duration: [3, 2], segmentIndices: [0] });
		const flat = mkFlat({
			totalBars: 8,
			harmony: [seg('D', 'min7', [3, 4], [3, 2])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, timeSignature: [3, 4], detect: () => [det] })
		);
		// barTicks = 3 * 480 = 1440; [3,4] whole notes = bar 1 = 1440 ticks
		expect(plan[0].openTick).toBe(1440 + 1440);
		// end = 2.25 whole notes = 4320 ticks; lead-out one beat
		expect(plan[0].closeTick).toBe(1440 + 4320 + 480);
	});

	it('clamps the lead-out to the next window open', () => {
		const d1 = mkDet({ startOffset: [0, 1], duration: [1, 1], segmentIndices: [0] });
		const d2 = mkDet({ startOffset: [1, 1], duration: [1, 1], segmentIndices: [1] });
		const flat = mkFlat({
			harmony: [seg('D', 'min7', [0, 1], [1, 1]), seg('G', '7', [1, 1], [1, 1])],
			segmentSourceIndices: [0, 1]
		});
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, detect: () => [d1, d2] })
		);
		expect(plan[0].closeTick).toBe(plan[1].openTick);
		expect(plan[0].closeTick).toBe(1920 + 1920);
	});

	it('clamps a wrapped window to the end of the form', () => {
		const det = mkDet({
			startOffset: [6, 1],
			duration: [4, 1], // loop-extended past the 8-bar form
			segmentIndices: [0],
			wrapsAround: true
		});
		const flat = mkFlat({
			totalBars: 8,
			harmony: [seg('D', 'min7', [6, 1], [2, 1])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(planDeps({ flat, notationFlat: flat, detect: () => [det] }));
		// form end = 8 bars * 1920 + count-in bar
		expect(plan[0].closeTick).toBe(1920 + 8 * 1920);
	});

	it('anchors a wrapped minor ii-V-i label to the final bar while preserving its band coverage', () => {
		const tune = sheet({ key: 'G', sections: [section({ bars: 4, harmony: [
			seg('G', 'min7', [0, 1], [1, 1]),
			seg('Ab', 'maj7', [1, 1], [2, 1]),
			seg('A', 'min7b5', [3, 1], [1, 2]),
			seg('D', '7', [7, 2], [1, 2])
		] })] });
		const flat = flattenTune(tune);
		const plan = buildSessionPlan(planDeps({
			flat, notationFlat: flat,
			detect: () => detectProgressions(flat, tune)
		}));
		const cadence = plan.find(ip => ip.progressionType === 'ii-V-I-minor')!;
		expect(cadence.notationSegmentIndices).toEqual([2, 3, 0]);
		expect(cadence.notationLabelBar).toBe(3);
		expect(cadence.notationBarRange).toEqual({ start: 0, endExclusive: 4 });
		expect(cadence.notationTimeRange).toEqual({ start: 0, end: 4 });
	});

	it('groups repeat occurrences under one markerKey and projects notation bars', () => {
		// Playback flat has two passes: segments [0,1] (first pass) and [2,3]
		// (second pass) both mapping to notation segments [0,1].
		const notationFlat = mkFlat({
			harmony: [seg('D', 'min7', [0, 1], [1, 1]), seg('G', '7', [1, 1], [1, 1])],
			segmentSourceIndices: [0, 1],
			totalBars: 2
		});
		const flat = mkFlat({
			harmony: [
				seg('D', 'min7', [0, 1], [1, 1]),
				seg('G', '7', [1, 1], [1, 1]),
				seg('D', 'min7', [2, 1], [1, 1]),
				seg('G', '7', [3, 1], [1, 1])
			],
			segmentSourceIndices: [0, 1, 0, 1],
			totalBars: 4
		});
		const d1 = mkDet({ startOffset: [0, 1], duration: [2, 1], segmentIndices: [0, 1] });
		const d2 = mkDet({ startOffset: [2, 1], duration: [2, 1], segmentIndices: [2, 3] });
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat, detect: () => [d1, d2] })
		);
		expect(plan[0].markerKey).toBe(plan[1].markerKey);
		expect(plan[0].notationSegmentIndices).toEqual([0, 1]);
		expect(plan[1].notationSegmentIndices).toEqual([0, 1]);
		expect(plan[1].notationBarRange).toEqual({ start: 0, endExclusive: 2 });
		expect(plan.map(ip => ip.notationLabelBar)).toEqual([0, 0]);
		expect(plan[0].id).not.toBe(plan[1].id);
	});

	it('attaches ranked suggestions and the uncategorized count from the matcher', () => {
		const det = mkDet({ segmentIndices: [0] });
		const flat = mkFlat({
			harmony: [seg('D', 'min7', [0, 1], [2, 1])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(
			planDeps({
				flat,
				notationFlat: flat,
				detect: () => [det],
				match: () => ({
					suggestions: [mkSuggestion('a'), mkSuggestion('b')],
					uncategorized: [{}, {}, {}]
				})
			})
		);
		expect(plan[0].suggestions.map((s) => s.lickId)).toEqual(['a', 'b']);
		expect(plan[0].uncategorizedCount).toBe(3);
	});
});

describe('buildSessionPlan — head chorus', () => {
	it("shift mode (repeat-free chart): every window moves by the head's length", () => {
		const det = mkDet({ startOffset: [1, 1], duration: [2, 1], segmentIndices: [0] });
		const flat = mkFlat({
			totalBars: 8,
			harmony: [seg('D', 'min7', [1, 1], [2, 1])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, detect: () => [det], head: { bars: 8, mode: 'shift' } })
		);
		// count-in (1920) + head chorus (8 * 1920) + start offset (1920)
		expect(plan[0].openTick).toBe(1920 + 8 * 1920 + 1920);
		expect(plan[0].closeTick).toBe(1920 + 8 * 1920 + 5760 + 480);
	});

	it('shift mode clamps the lead-out to the shifted end of the form', () => {
		const det = mkDet({
			startOffset: [6, 1],
			duration: [4, 1],
			segmentIndices: [0],
			wrapsAround: true
		});
		const flat = mkFlat({
			totalBars: 8,
			harmony: [seg('D', 'min7', [6, 1], [2, 1])],
			segmentSourceIndices: [0]
		});
		const plan = buildSessionPlan(
			planDeps({ flat, notationFlat: flat, detect: () => [det], head: { bars: 8, mode: 'shift' } })
		);
		expect(plan[0].closeTick).toBe(1920 + 8 * 1920 + 8 * 1920);
	});

	it('filter mode (repeat form): head-pass detections drop, solo-pass windows stay unshifted', () => {
		// 8-bar expanded form; the head is pass one (bars 0-4), solos are pass two.
		const headDet = mkDet({ startOffset: [1, 1], duration: [2, 1], segmentIndices: [0] });
		const soloDet = mkDet({
			startOffset: [5, 1],
			duration: [2, 1],
			segmentIndices: [1],
			startBar: 5,
			endBarExclusive: 7
		});
		const flat = mkFlat({
			totalBars: 8,
			harmony: [seg('D', 'min7', [1, 1], [2, 1]), seg('D', 'min7', [5, 1], [2, 1])],
			segmentSourceIndices: [0, 0]
		});
		const plan = buildSessionPlan(
			planDeps({
				flat,
				notationFlat: mkFlat({ harmony: [seg('D', 'min7', [1, 1], [2, 1])], segmentSourceIndices: [0] }),
				detect: () => [headDet, soloDet],
				head: { bars: 4, mode: 'filter' }
			})
		);
		expect(plan).toHaveLength(1);
		// Window ticks are absolute on the expanded timeline: count-in + 5 bars.
		expect(plan[0].openTick).toBe(1920 + 5 * 1920);
		expect(plan[0].closeTick).toBe(1920 + 7 * 1920 + 480);
	});
});

describe('headBarsForFlat', () => {
	// A whole-form repeat (mankunku shape): Intro, A, A-ending1 | A, A-ending2.
	const wholeFormFlat = mkFlat({
		totalBars: 28,
		sectionMap: [
			{ sourceSection: 0, barOffset: 0 },
			{ sourceSection: 1, barOffset: 4 },
			{ sourceSection: 2, barOffset: 14 },
			{ sourceSection: 1, barOffset: 16 },
			{ sourceSection: 3, barOffset: 26 }
		]
	});

	it('splits head/solo at the second body pass of a whole-form repeat', () => {
		expect(headBarsForFlat(wholeFormFlat)).toEqual({ headBars: 16, formRepeats: true });
	});

	it('a repeat-free chart heads through the whole form', () => {
		const flat = mkFlat({
			totalBars: 8,
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 1, barOffset: 4 }
			]
		});
		expect(headBarsForFlat(flat)).toEqual({ headBars: 8, formRepeats: false });
	});

	it('detects a whole-form repeat with a trailing coda (no reliance on markers)', () => {
		// Intro, A, A, Coda — the repeat wraps A only, Coda follows once. The
		// old marker heuristic misread the coda and replayed the head (the
		// head-twice bug); the section-map test handles it.
		const flat = mkFlat({
			totalBars: 22,
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 1, barOffset: 4 },
				{ sourceSection: 1, barOffset: 12 },
				{ sourceSection: 2, barOffset: 20 }
			]
		});
		expect(headBarsForFlat(flat)).toEqual({ headBars: 12, formRepeats: true });
	});

	it('an internal repeat with new material after it is NOT a form outline', () => {
		// `|: A :| B A` -> A A B A. The replayed A(0) reappears AFTER new B(1),
		// so new form material is sandwiched inside — an ordinary play-twice
		// repeat, not a form outline. Head covers the whole form, no split.
		const flat = mkFlat({
			totalBars: 16,
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 0, barOffset: 4 },
				{ sourceSection: 1, barOffset: 8 },
				{ sourceSection: 0, barOffset: 12 }
			]
		});
		expect(headBarsForFlat(flat)).toEqual({ headBars: 16, formRepeats: false });
	});

	it('Autumn Leaves 2026-09-16: `|: A [1 :| [2 | B` is a section repeat, not the form', () => {
		// pickup(1) |: A(5) [1 (3) :| [2 (3) | B(16). Expanded: pickup, A, e1, A, e2, B
		// (offsets 0,1,6,9,14,17; 33 bars). Nothing replayed follows B, so the
		// replay-after-new scan alone called this a whole-form outline and cut the
		// head at bar 9 — the second A's downbeat, where the melody stopped and the
		// chart swapped to the changes sheet. The 19 bars after the repeat are
		// longer than the 9-bar pass they follow: the repeat encloses a section.
		const flat = flattenTune(corpusTune('autumn-leaves'), { expandRepeats: true });
		expect(flat.sectionMap.map((e) => e.barOffset)).toEqual([0, 1, 6, 9, 14, 17]);
		expect(headBarsForFlat(flat)).toEqual({ headBars: 33, formRepeats: false });
	});

	it('Take the A Train with the last A authored as its own section is still internal', () => {
		// |: A(7) [1 :| [2 | B(8) | A(8) — the closing A is a separate authored
		// section, so it never reads as a REPLAY and the replay-after-new scan is
		// blind to it; the tail length is what says the repeat is not the form.
		const flat = flattenTune(corpusTune('take-the-a-train'), { expandRepeats: true });
		expect(headBarsForFlat(flat)).toEqual({ headBars: 32, formRepeats: false });
	});

	it('a tail as long as the pass it follows is a section repeat (tie goes to internal)', () => {
		// |: A(8) :| B(8) → A A B: the 8-bar B after the repeat equals the 8-bar pass.
		const flat = mkFlat({
			totalBars: 24,
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 0, barOffset: 8 },
				{ sourceSection: 1, barOffset: 16 }
			]
		});
		expect(headBarsForFlat(flat)).toEqual({ headBars: 24, formRepeats: false });
	});

	it('a whole-form repeat keeps its outline when a long coda follows the second ending', () => {
		// |: A(32) [1 (2) :| [2 (2) | Coda(8): pass one is 34 bars, the tail 10.
		const flat = mkFlat({
			totalBars: 76,
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 1, barOffset: 32 },
				{ sourceSection: 0, barOffset: 34 },
				{ sourceSection: 2, barOffset: 66 },
				{ sourceSection: 3, barOffset: 68 }
			]
		});
		expect(headBarsForFlat(flat)).toEqual({ headBars: 34, formRepeats: true });
	});
});

describe('assignSuggestRotation', () => {
	const mkIp = (
		id: string,
		type: InsertionPoint['progressionType'],
		lickIds: string[]
	): InsertionPoint => ({
		id,
		progressionType: type,
		bandName: type,
		detectedType: type,
		localKey: 'C',
		keyCenter: 'C',
		degreeLabel: '1',
		startOffset: [0, 1],
		duration: [2, 1],
		playbackBarRange: { start: 0, endExclusive: 2 },
		notationSegmentIndices: [0],
		notationBarRange: { start: 0, endExclusive: 2 },
		notationLabelBar: 0,
		notationTimeRange: { start: 0, end: 2 },
		markerKey: id,
		suggestions: lickIds.map((lid) => mkSuggestion(lid)),
		uncategorizedCount: 0,
		openTick: 0,
		closeTick: 1
	});

	it('cycles the shared lick pool across same-type points (least-used wins)', () => {
		const pool = ['x', 'y', 'z'];
		const plan = [
			mkIp('a', 'blues', pool),
			mkIp('b', 'ii-V-I-major', ['p', 'q']),
			mkIp('c', 'blues', pool),
			mkIp('d', 'blues', pool),
			mkIp('e', 'blues', pool),
			mkIp('f', 'ii-V-I-major', ['p', 'q'])
		];
		expect(assignSuggestRotation(plan)).toEqual({ a: 0, b: 0, c: 1, d: 2, e: 0, f: 1 });
	});

	it('surfaces a lick even when it is not first in every point (the index-modulo bug)', () => {
		// Two points, same type, same two licks in DIFFERENT rank order. Positional
		// modulo would pick index 0 at both → the practice-set lick never appears.
		const plan = [mkIp('a', 'blues', ['known', 'other']), mkIp('b', 'blues', ['other', 'known'])];
		const picks = assignSuggestRotation(plan);
		// Point a picks 'known' (idx 0); point b then favors the unused 'other'
		// (idx 0 there) — so BOTH distinct licks are surfaced.
		const chosen = [
			plan[0].suggestions[picks['a']].lickId,
			plan[1].suggestions[picks['b']].lickId
		];
		expect(new Set(chosen)).toEqual(new Set(['known', 'other']));
	});

	it('shares usage across progression types and transpositions, avoiding consecutive repeats', () => {
		const plan = [mkIp('a', 'major-vamp', ['line_C']),
			mkIp('b', 'ii-V-I-major-long', ['line_F', 'other']),
			mkIp('c', 'major-region', ['other', 'line_Bb', 'third']),
			mkIp('d', 'major-vamp', ['third', 'line_C'])];
		const picks = assignSuggestRotation(plan);
		expect(plan.map(p => p.suggestions[picks[p.id]].lickId)).toEqual(['line_C', 'other', 'third', 'line_C']);
	});

	it('skips insertion points with no suggestions', () => {
		expect(assignSuggestRotation([mkIp('a', 'blues', [])])).toEqual({});
	});
});

describe('buildSessionPhrase', () => {
	const NOTE: Note = { pitch: 60, duration: [1, 4], offset: [0, 1] };
	const flat = (): FlattenedTune =>
		mkFlat({
			totalBars: 2,
			notes: [NOTE],
			harmony: [seg('C', 'maj7', [0, 1], [1, 1]), seg('G', '7', [1, 1], [1, 1])]
		});
	it('with a head (repeat-free): melody plays once, harmony covers head + practice chorus', () => {
		const built = buildSessionPhrase({ flat: flat(), timeSignature: [4, 4], playHead: true });
		expect(built.notes).toHaveLength(1);
		expect(built.notes[0].offset).toEqual([0, 1]);
		expect(built.harmony).toHaveLength(4);
		expect(built.harmony[2].chord.root).toBe('C');
		expect(built.harmony[2].startOffset).toEqual([2, 1]);
		expect(built.harmony[3].startOffset).toEqual([3, 1]);
		expect(built.phraseBars).toBe(4);
		expect(built.duplicatedForm).toBe(true);
	});

	it('with a head (whole-form repeat): keeps pass-one melody only, no doubling', () => {
		// Two-bar form repeated: sources [0,0], melody in both passes.
		const f = mkFlat({
			totalBars: 4,
			notes: [
				{ pitch: 60, duration: [1, 4], offset: [0, 1] },
				{ pitch: 62, duration: [1, 4], offset: [2, 1] } // second pass
			],
			harmony: [seg('C', 'maj7', [0, 1], [1, 1]), seg('C', 'maj7', [2, 1], [1, 1])],
			sectionMap: [
				{ sourceSection: 0, barOffset: 0 },
				{ sourceSection: 0, barOffset: 2 }
			]
		});
		const built = buildSessionPhrase({ flat: f, timeSignature: [4, 4], playHead: true });
		// Only the first-pass note survives; harmony is untouched (no append).
		expect(built.notes.map((n) => n.pitch)).toEqual([60]);
		expect(built.harmony).toHaveLength(2);
		expect(built.phraseBars).toBe(4);
		expect(built.headBars).toBe(2);
		expect(built.duplicatedForm).toBe(false);
	});

	it('Autumn Leaves 2026-09-16: the head runs the whole expanded form, every note kept', () => {
		// The section repeat used to be read as the form: head cut at bar 9,
		// every note after it dropped (22 of 77 kept), and the take swapped to
		// the changes sheet on the second A. Now the head is the full 33-bar
		// form and the practice chorus is appended.
		const flat = flattenTune(corpusTune('autumn-leaves'), { expandRepeats: true });
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: true });
		expect(built.notes).toHaveLength(flat.notes.length);
		expect(built.headBars).toBe(33);
		expect(built.phraseBars).toBe(66);
		expect(built.duplicatedForm).toBe(true);
	});

	it('without a head: no melody, one chorus of changes', () => {
		const built = buildSessionPhrase({ flat: flat(), timeSignature: [4, 4], playHead: false });
		expect(built.notes).toHaveLength(0);
		expect(built.harmony).toHaveLength(2);
		expect(built.harmony[1].startOffset).toEqual([1, 1]);
		expect(built.phraseBars).toBe(2);
	});

	it('shifts the practice chorus in whole-note units of the meter (3/4)', () => {
		const f = mkFlat({
			totalBars: 2,
			harmony: [seg('C', 'maj7', [0, 1], [3, 2])]
		});
		const built = buildSessionPhrase({ flat: f, timeSignature: [3, 4], playHead: true });
		// 2 bars of 3/4 = [3,2] whole notes.
		expect(built.harmony[1].startOffset).toEqual([3, 2]);
	});
});

describe('notationBarForPlaybackBar', () => {
	// A(repeat, 1 bar) | E1(ending 1, 1 bar) | E2(ending 2, 1 bar):
	// playback order A, E1, A, E2 = 4 bars over a 3-bar notation form.
	const endingsSheet = sheet({
		sections: [
			section({ bars: 1, repeatStart: true, harmony: [seg('C', 'maj7', [0, 1], [1, 1])] }),
			section({ bars: 1, ending: 1, repeatEnd: true, harmony: [seg('G', '7', [0, 1], [1, 1])] }),
			section({ bars: 1, ending: 2, harmony: [seg('F', 'maj7', [0, 1], [1, 1])] })
		]
	});
	const flat = flattenTune(endingsSheet, { expandRepeats: true });

	it('maps both passes of a repeated section to the same notation bar', () => {
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, 0)).toBe(0);
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, 1)).toBe(1);
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, 2)).toBe(0);
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, 3)).toBe(2);
	});

	it('returns null outside the form', () => {
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, -1)).toBeNull();
		expect(notationBarForPlaybackBar(flat.sectionMap, endingsSheet.sections, 4)).toBeNull();
	});
});

// 2026-10-25, Andy (Black Orpheus): the practice playhead lit the one-beat
// pickup on beat 1 of its timeline bar. It marks a chart bar only once there
// is music there to mark.
describe('playheadChartBar', () => {
	const pickupSheet = sheet({
		sections: [
			section({ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }] }),
			section({ bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [2, 1] }], harmony: [seg('C', 'maj7', [0, 1], [2, 1])] })
		]
	});
	const flat = flattenTune(pickupSheet, { expandRepeats: true });
	/** The marked chart bar at session bar `bar` of a head + duplicated-chorus session. */
	const at = (bar: number, s = pickupSheet, f = flat) =>
		playheadChartBar({ sessionBar: bar, formBars: f.totalBars, headBars: f.totalBars, practiceStartBar: 0, sectionMap: f.sectionMap, sheet: s });

	it('waits out the count-in and the pickup bar\'s silent beats', () => {
		expect(at(-0.5)).toBeNull();
		expect(at(0.2)).toBeNull();
		expect(at(0.7)).toBeNull();
		expect(at(0.8)).toBe(0); // the pickup, on beat 4
	});

	it('marks every full bar from its downbeat, chorus after chorus', () => {
		expect(at(1)).toBe(1);
		expect(at(2.5)).toBe(2);
		expect(at(4.1)).toBe(1);
	});

	it('marks a full first bar from its downbeat', () => {
		const plain = sheet({ sections: [section({ bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [2, 1] }] })] });
		const plainFlat = flattenTune(plain, { expandRepeats: true });
		expect(at(0.2, plain, plainFlat)).toBe(0);
	});
});

describe('soloCueVisible', () => {
	// 4/4 at ppq 480: 1920 ticks a bar, one bar of count-in. A 32-bar form, so
	// solo 0 is session bars 0-31 and solo 1 opens on bar 32.
	const BAR = 1920;
	/** The session tick a window opening on a zero-based session bar opens at. */
	const opensAt = (bar: number): number => (bar + 1) * BAR;
	const base = { barTicks: BAR, countInTicks: BAR };

	it('shows every window of the sounding solo, and a window that belongs to no solo', () => {
		expect(soloCueVisible({ ...base, soloIndex: 0, activeSoloIndex: 0, openTick: opensAt(19), currentBar: 0 })).toBe(true);
		expect(soloCueVisible({ ...base, soloIndex: undefined, activeSoloIndex: 2, openTick: opensAt(19), currentBar: 70 })).toBe(true);
	});

	it('hides the next solo\'s windows while this one sounds, since the same bars can hold a different window', () => {
		// Solo 1's window at printed bar 22 (session bar 53), seen from solo 0.
		for (const currentBar of [0, 19, 30, 31]) {
			expect(soloCueVisible({ ...base, soloIndex: 1, activeSoloIndex: 0, openTick: opensAt(53), currentBar })).toBe(false);
		}
		expect(soloCueVisible({ ...base, soloIndex: 2, activeSoloIndex: 0, openTick: opensAt(64), currentBar: 31 })).toBe(false);
	});

	it('names a window in the next solo\'s first bar from the bar before, not on its downbeat', () => {
		const firstBar = { ...base, soloIndex: 1, activeSoloIndex: 0, openTick: opensAt(32) };
		expect(soloCueVisible({ ...firstBar, currentBar: 30 })).toBe(false);
		expect(soloCueVisible({ ...firstBar, currentBar: 31 })).toBe(true);
		// A window in the next solo's second bar waits for that solo.
		expect(soloCueVisible({ ...base, soloIndex: 1, activeSoloIndex: 0, openTick: opensAt(33), currentBar: 31 })).toBe(false);
	});

	it('counts the bar before from the count-in it is given: two bars above 150 BPM, one by default', () => {
		// The same first-bar window behind a two-bar count-in opens two bars of ticks later.
		const twoBarCount = { barTicks: BAR, countInTicks: 2 * BAR, soloIndex: 1, activeSoloIndex: 0, openTick: (32 + 2) * BAR };
		expect(soloCueVisible({ ...twoBarCount, currentBar: 30 })).toBe(false);
		expect(soloCueVisible({ ...twoBarCount, currentBar: 31 })).toBe(true);
		// Read with one bar of count-in, those ticks are a window in the second bar.
		expect(soloCueVisible({ ...twoBarCount, countInTicks: BAR, currentBar: 31 })).toBe(false);
		expect(soloCueVisible({ barTicks: BAR, soloIndex: 1, activeSoloIndex: 0, openTick: opensAt(32), currentBar: 31 })).toBe(true);
	});

	it('looks as far ahead as it is asked to, and no further without bar ticks', () => {
		const secondBar = { ...base, soloIndex: 1, activeSoloIndex: 0, openTick: opensAt(33), currentBar: 31 };
		expect(soloCueVisible({ ...secondBar, aheadBars: 2 })).toBe(true);
		expect(soloCueVisible({ ...secondBar, barTicks: 0 })).toBe(false);
	});

	it('never shows a solo that has already been played', () => {
		expect(soloCueVisible({ ...base, soloIndex: 0, activeSoloIndex: 1, openTick: opensAt(0), currentBar: 32 })).toBe(false);
	});
});

describe('insertionMarkerCleared', () => {
	// 4/4 at ppq 480 → 1920 ticks/bar; one-bar count-in shifts real bar 0 to
	// tick 1920. A window closing at tick 3840 lands on real bar 1.
	const BAR = 1920;
	const base = { closeTick: 2 * BAR, barTicks: BAR, clearAfterBars: 1 };

	it('never clears an insertion that has not been played', () => {
		expect(
			insertionMarkerCleared({ ...base, played: false, currentBar: 100 })
		).toBe(false);
	});

	it('keeps a played band until the playhead passes the clear lag', () => {
		// closeBar = floor((3840 - 1920) / 1920) = 1.
		expect(insertionMarkerCleared({ ...base, played: true, currentBar: 1 })).toBe(false);
		expect(insertionMarkerCleared({ ...base, played: true, currentBar: 2 })).toBe(true);
	});

	it('honours a larger clear lag', () => {
		const lag2 = { ...base, clearAfterBars: 2, played: true };
		expect(insertionMarkerCleared({ ...lag2, currentBar: 2 })).toBe(false);
		expect(insertionMarkerCleared({ ...lag2, currentBar: 3 })).toBe(true);
	});

	it('reads the close bar behind a two-bar count-in', () => {
		// closeBar = floor((3 * BAR - 2 * BAR) / BAR) = 1.
		const twoBar = { ...base, closeTick: 3 * BAR, countInTicks: 2 * BAR, played: true };
		expect(insertionMarkerCleared({ ...twoBar, currentBar: 1 })).toBe(false);
		expect(insertionMarkerCleared({ ...twoBar, currentBar: 2 })).toBe(true);
	});

	it('never clears when bar length is unknown (avoids a divide-by-zero flash)', () => {
		expect(
			insertionMarkerCleared({ played: true, closeTick: 0, barTicks: 0, currentBar: 50, clearAfterBars: 1 })
		).toBe(false);
	});
});

describe('indexResultsByInsertion', () => {
	const mk = (id: string, name: string): InsertionResult => ({
		insertionId: id,
		lickName: name,
		score: null,
		grade: null,
		basePoints: 0,
		connectionBonus: 0
	});

	it('maps results by insertionId, gap-safe when a window was skipped', () => {
		// Plan ip-0, ip-1, ip-2; ip-1's window was skipped so only ip-0 and ip-2
		// recorded a result. A positional read (results[2]) would be undefined and
		// results[1] would wrongly return ip-2's result — the desync this prevents.
		const byId = indexResultsByInsertion([mk('ip-0', 'A'), mk('ip-2', 'C')]);
		expect(byId.get('ip-0')?.lickName).toBe('A');
		expect(byId.get('ip-1')).toBeUndefined();
		expect(byId.get('ip-2')?.lickName).toBe('C');
	});

	it('keeps the latest result when an id repeats (a re-annotated repeat pass)', () => {
		const byId = indexResultsByInsertion([mk('ip-0', 'first'), mk('ip-0', 'second')]);
		expect(byId.get('ip-0')?.lickName).toBe('second');
	});
});


// 2026-10-25, Andy: a repeat-free practice session appended the WHOLE form,
// pickup bar included, so the band dropped out for a bar after the head and
// before every further chorus. A band plays a pickup once, on the way in; a
// practice chorus runs bar 1 to the end, like the desk's form loop.
describe('practice choruses skip a pickup bar', () => {
	// Black Orpheus's shape: a one-beat pickup with no chord, then the form.
	const pickupSheet = sheet({
		sections: [
			section({ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }] }),
			section({ bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [2, 1] }], harmony: [seg('C', 'maj7', [0, 1], [2, 1])] })
		]
	});
	const flat = flattenTune(pickupSheet, { expandRepeats: true });

	it('reads one pickup bar off the front of a repeat-free form, none without a pickup', () => {
		expect(soloPassPickupBars(pickupSheet, flat)).toBe(1);
		const plain = sheet({ sections: [section({ bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [2, 1] }] })] });
		expect(soloPassPickupBars(plain, flattenTune(plain, { expandRepeats: true }))).toBe(0);
	});

	it('reads the solo pass of a whole-form repeat: a pickup inside the repeat, not one before it', () => {
		const inside = sheet({
			sections: [
				section({ bars: 3, repeatStart: true, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }] }),
				section({ label: '', bars: 1, ending: 1, repeatEnd: true }),
				section({ label: '', bars: 1, ending: 2 })
			]
		});
		const insideFlat = flattenTune(inside, { expandRepeats: true });
		expect(headBarsForFlat(insideFlat)).toEqual({ headBars: 4, formRepeats: true });
		expect(soloPassPickupBars(inside, insideFlat)).toBe(1);
		const before = sheet({
			sections: [
				section({ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }] }),
				section({ bars: 2, repeatStart: true }),
				section({ label: '', bars: 1, ending: 1, repeatEnd: true }),
				section({ label: '', bars: 1, ending: 2 })
			]
		});
		const beforeFlat = flattenTune(before, { expandRepeats: true });
		expect(headBarsForFlat(beforeFlat).formRepeats).toBe(true);
		expect(soloPassPickupBars(before, beforeFlat)).toBe(0);
	});

	// When the Saints writes its C6 from the pickup bar. The band sits a pickup
	// out — on the desk it never plays that bar — so the chord sounds from bar
	// 1, under no count, and the vamp window it opens is kept, a bar shorter.
	it('moves a chord written over the opening pickup bar to bar 1', () => {
		const saints = sheet({
			sections: [section({ bars: 4, pickupLength: [3, 4], notes: [{ pitch: 60, offset: [1, 4], duration: [1, 4] }],
				harmony: [seg('C', 'maj6', [0, 1], [3, 1]), seg('G', '7', [3, 1], [1, 1])] })]
		});
		const saintsFlat = flattenTune(saints, { expandRepeats: true });
		const cleared = clearPickupBarHarmony(saints, saintsFlat);
		expect(cleared.harmony.map((h) => [h.chord.root, h.startOffset, h.duration])).toEqual([
			['C', [1, 1], [2, 1]],
			['G', [3, 1], [1, 1]]
		]);
		expect(cleared.segmentSourceIndices).toEqual(saintsFlat.segmentSourceIndices);
		expect(saintsFlat.harmony[0].startOffset).toEqual([0, 1]); // the input is untouched
	});

	it('drops a chord that sounds only in the pickup bar, with its provenance', () => {
		const withPickupChord = sheet({
			sections: [
				section({ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }],
					harmony: [seg('G', '7', [3, 4], [1, 4])] }),
				section({ bars: 2, harmony: [seg('C', 'maj7', [0, 1], [2, 1])] })
			]
		});
		const f = flattenTune(withPickupChord, { expandRepeats: true });
		const cleared = clearPickupBarHarmony(withPickupChord, f);
		expect(cleared.harmony.map((h) => h.chord.root)).toEqual(['C']);
		expect(cleared.segmentSourceIndices).toEqual([f.segmentSourceIndices[1]]);
	});

	it('leaves a chart without an opening pickup, and a mid-form pickup, as it is', () => {
		expect(clearPickupBarHarmony(pickupSheet, flat)).toBe(flat); // no chord in its pickup bar
		const midForm = sheet({
			sections: [
				section({ bars: 2, harmony: [seg('C', 'maj7', [0, 1], [2, 1])] }),
				section({ label: 'B', bars: 2, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }],
					harmony: [seg('F', 'maj7', [0, 1], [2, 1])] })
			]
		});
		const midFlat = flattenTune(midForm, { expandRepeats: true });
		expect(clearPickupBarHarmony(midForm, midFlat)).toBe(midFlat);
	});

	it('appends choruses of bar 1 to the end after a head that keeps its pickup', () => {
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: true, choruses: 2, pickupBars: 1 });
		expect(built.headBars).toBe(3);
		expect(built.phraseBars).toBe(3 + 2 + 2);
		expect(built.notes.map((n) => n.offset)).toEqual([[3, 4], [1, 1]]);
		expect(built.harmony.map((h) => h.startOffset)).toEqual([[1, 1], [3, 1], [5, 1]]);
	});

	it('opens a head-less session on bar 1: the pickup bar is the head\'s alone', () => {
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: false, choruses: 2, pickupBars: 1 });
		expect(built.phraseBars).toBe(4);
		expect(built.harmony.map((h) => h.startOffset)).toEqual([[0, 1], [2, 1]]);
	});

	it('drops a replayed pickup bar from a whole-form repeat\'s solo pass', () => {
		// |: pickup-bar · A A :| — the second pass opens on the pickup bar again.
		const repeated = mkFlat({ totalBars: 6,
			harmony: [seg('C', 'maj7', [1, 1], [2, 1]), seg('C', 'maj7', [4, 1], [2, 1])],
			segmentSourceIndices: [0, 0],
			sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 0, barOffset: 3 }] });
		const built = buildSessionPhrase({ flat: repeated, timeSignature: [4, 4], playHead: true, choruses: 2, pickupBars: 1 });
		expect(built.headBars).toBe(3);
		expect(built.phraseBars).toBe(3 + 2 + 2);
		expect(built.harmony.map((h) => h.startOffset)).toEqual([[1, 1], [3, 1], [5, 1]]);
		const plan = buildSessionPlan(planDeps({ flat: repeated, notationFlat: repeated, choruses: 2, pickupBars: 1,
			head: { bars: 3, mode: 'filter' },
			detect: () => [mkDet({ startOffset: [4, 1], startBar: 4, endBarExclusive: 6, segmentIndices: [1] })] }));
		expect(plan.map((ip) => ip.openTick)).toEqual([4 * 1920, 6 * 1920]);
		expect(plan.at(-1)?.closeTick).toBe(8 * 1920);
	});

	// CodeRabbit on #288: the session phrase carried the flatten's section map,
	// one pass of the chart. The band reads it for section-final bars, chorus
	// starts and intensity, so with the pickup skipped every later section sat
	// a bar late, and the extra choruses had no sections at all.
	it('maps the sections of the timeline it plays: each solo pass from bar 1, every chorus', () => {
		/** A map entry: `section` starts at session bar `bar`. */
		const at = (section: number, bar: number) => ({ sourceSection: section, barOffset: bar });
		// Pickup bar · A (2 bars): the head keeps the pickup, each chorus is A alone.
		expect(buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: true, choruses: 2, pickupBars: 1 }).sectionMap)
			.toEqual([at(0, 0), at(1, 1), at(1, 3), at(1, 5)]);
		expect(buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: false, choruses: 2, pickupBars: 1 }).sectionMap)
			.toEqual([at(1, 0), at(1, 2)]);

		// |: pickup-led A (3 bars) [1] :| [2]: the solo pass drops the replayed pickup bar.
		const inside = sheet({
			sections: [
				section({ bars: 3, repeatStart: true, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }],
					harmony: [seg('C', 'maj7', [1, 1], [2, 1])] }),
				section({ label: '', bars: 1, ending: 1, repeatEnd: true, harmony: [seg('G', '7', [0, 1], [1, 1])] }),
				section({ label: '', bars: 1, ending: 2, harmony: [seg('C', 'maj7', [0, 1], [1, 1])] })
			]
		});
		const insideFlat = flattenTune(inside, { expandRepeats: true });
		expect(insideFlat.sectionMap).toEqual([at(0, 0), at(1, 3), at(0, 4), at(2, 7)]);
		const built = buildSessionPhrase({ flat: insideFlat, timeSignature: [4, 4], playHead: true, choruses: 2, pickupBars: 1 });
		expect(built.phraseBars).toBe(10);
		expect(built.sectionMap).toEqual([at(0, 0), at(1, 3), at(0, 4), at(2, 6), at(0, 7), at(2, 9)]);
		// What the band reads off it: every chorus starts on its bar 1, and the
		// [2] that closes each solo pass is its own section, not a bar late.
		const bars = buildBarInfos(built.phraseBars, built.sectionMap);
		expect(bars.flatMap((b, i) => (b.isChorusFirstBar ? [i] : []))).toEqual([0, 4, 7]);
		expect(bars.flatMap((b, i) => (b.isSectionFinalBar ? [i] : []))).toEqual([2, 3, 5, 6, 8, 9]);
	});

	it('places the windows of every chorus from bar 1, with the head or without it', () => {
		/** One detection over bars 1–2 of the form. */
		const det = () => [mkDet({ startOffset: [1, 1], startBar: 1, endBarExclusive: 3 })];
		// Head: count-in, the 3-bar head, then the chorus's bar 1 at once.
		const withHead = buildSessionPlan(planDeps({ flat, notationFlat: flat, choruses: 2, pickupBars: 1,
			head: { bars: 3, mode: 'shift' }, detect: det }));
		expect(withHead.map((ip) => ip.openTick)).toEqual([4 * 1920, 6 * 1920]);
		expect(withHead.at(-1)?.closeTick).toBe(8 * 1920);
		// No head: the count-in, then bar 1.
		const noHead = buildSessionPlan(planDeps({ flat, notationFlat: flat, choruses: 2, pickupBars: 1, detect: det }));
		expect(noHead.map((ip) => ip.openTick)).toEqual([1920, 3 * 1920]);
		expect(noHead.at(-1)?.closeTick).toBe(5 * 1920);
		// A progression inside the pickup bar is heard with the head, never practiced.
		const inPickup = buildSessionPlan(planDeps({ flat, notationFlat: flat, pickupBars: 1,
			head: { bars: 3, mode: 'shift' }, detect: () => [mkDet({ startOffset: [1, 2], duration: [1, 2] })] }));
		expect(inPickup).toEqual([]);
	});
});

describe('multiple practice choruses', () => {
	it('copies every section occurrence into each actual practice chorus', () => {
		const flat = mkFlat({ totalBars: 16, sectionMap: [
			{ sourceSection: 0, barOffset: 0 }, { sourceSection: 0, barOffset: 4 },
			{ sourceSection: 1, barOffset: 8 }, { sourceSection: 0, barOffset: 12 }
		], harmony: [seg('C', 'maj7', [0, 1], [16, 1])] });
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: true, choruses: 2 });
		expect(built.sectionMap.map((s) => s.barOffset)).toEqual([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44]);
		expect(built.performanceForm.choruses.map((c) => [c.role, c.startBar, c.endBarExclusive])).toEqual([
			['head', 0, 16], ['solo', 16, 32], ['solo', 32, 48]
		]);
		expect(built.performanceForm.sections.map((s) => s.chorusIndex)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
		expect(flat.sectionMap.map((s) => s.barOffset)).toEqual([0, 4, 8, 12]);
	});

	it.each([false, true])('preserves alternate endings and rebases head removal (head=%s)', (playHead) => {
		const flat = mkFlat({ totalBars: 8, sectionMap: [
			{ sourceSection: 0, barOffset: 0 }, { sourceSection: 1, barOffset: 3 },
			{ sourceSection: 0, barOffset: 4 }, { sourceSection: 2, barOffset: 7 }
		], harmony: [seg('C', 'maj7', [0, 1], [8, 1])] });
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead, choruses: 2 });
		expect(built.sectionMap).toEqual(playHead ? [
			{ sourceSection: 0, barOffset: 0 }, { sourceSection: 1, barOffset: 3 },
			{ sourceSection: 0, barOffset: 4 }, { sourceSection: 2, barOffset: 7 },
			{ sourceSection: 0, barOffset: 8 }, { sourceSection: 2, barOffset: 11 }
		] : [
			{ sourceSection: 0, barOffset: 0 }, { sourceSection: 2, barOffset: 3 },
			{ sourceSection: 0, barOffset: 4 }, { sourceSection: 2, barOffset: 7 }
		]);
		expect(built.performanceForm.choruses.map((c) => c.role)).toEqual(playHead ? ['head', 'solo', 'solo'] : ['solo', 'solo']);
	});

	it.each([[3, 4], [6, 8]] as [number, number][])('keeps form bars aligned with harmony in %s/%s', (n, d) => {
		const flat = mkFlat({ totalBars: 2, harmony: [seg('C', 'maj7', [0, 1], [n * 2, d])],
			sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 1, barOffset: 1 }] });
		const built = buildSessionPhrase({ flat, timeSignature: [n, d], playHead: true, choruses: 2 });
		expect(built.sectionMap.map((s) => s.barOffset)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(built.performanceForm.choruses.map((c) => c.startBar)).toEqual([0, 2, 4]);
		expect(built.harmony.map((h) => h.startOffset[0] / h.startOffset[1])).toEqual([0, 2 * n / d, 4 * n / d]);
	});

	it.each([1, 2, 12])('plays the head once and %i practice choruses', (choruses) => {
		const flat = mkFlat({ totalBars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 4] }],
			harmony: [seg('C', 'maj7', [0, 1], [2, 1])] });
		for (const playHead of [false, true]) {
			const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead, choruses });
			expect(built.phraseBars).toBe((choruses + Number(playHead)) * 2);
			expect(built.notes).toHaveLength(Number(playHead));
			expect(built.harmony.at(-1)?.startOffset).toEqual([(choruses - 1 + Number(playHead)) * 2, 1]);
			// One section-map entry per chorus played, each on its own bar 1.
			expect(built.sectionMap.map((e) => e.barOffset)).toEqual(
				Array.from({ length: choruses + Number(playHead) }, (_, i) => i * 2)
			);
		}
	});

	it('repeats the solo pass of a whole-form repeat, preserving scoring alignment and chart markers', () => {
		const flat = mkFlat({ totalBars: 4,
			harmony: [seg('C', 'maj7', [0, 1], [2, 1]), seg('G', '7', [2, 1], [2, 1])],
			segmentSourceIndices: [0, 0],
			sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 0, barOffset: 2 }] });
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: true, choruses: 3 });
		expect(built.phraseBars).toBe(8);
		expect(built.harmony.map((h) => h.chord.root)).toEqual(['C', 'G', 'G', 'G']);
		expect(built.harmony.map((h) => h.startOffset)).toEqual([[0, 1], [2, 1], [4, 1], [6, 1]]);
		const plan = buildSessionPlan(planDeps({ flat, notationFlat: flat, choruses: 3,
			head: { bars: 2, mode: 'filter' },
			detect: () => [mkDet({ startOffset: [2, 1], startBar: 2, endBarExclusive: 4, segmentIndices: [1] })],
			match: () => ({ suggestions: [{ ...mkSuggestion('lick'), insertionOffset: [9, 4], insertionBar: 2 }], uncategorized: [] }) }));
		expect(plan.map((ip) => ip.id)).toEqual(['ip-0', 'ip-1', 'ip-2']);
		expect(plan.map((ip) => ip.openTick)).toEqual([3 * 1920, 5 * 1920, 7 * 1920]);
		expect(plan.map((ip) => ip.closeTick)).toEqual([5 * 1920, 7 * 1920, 9 * 1920]);
		expect(plan.map((ip) => ip.startOffset)).toEqual([[2, 1], [4, 1], [6, 1]]);
		expect(plan.map((ip) => ip.suggestions[0].insertionOffset)).toEqual([[9, 4], [17, 4], [25, 4]]);
		expect(new Set(plan.map((ip) => ip.markerKey)).size).toBe(1);
		// Head off: one chorus is the solo pass, not both expanded passes.
		const noHead = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead: false, choruses: 1 });
		expect(noHead.phraseBars).toBe(2);
		expect(noHead.harmony.map((h) => h.chord.root)).toEqual(['G']);
		expect(noHead.harmony[0].startOffset).toEqual([0, 1]);
		const noHeadPlan = buildSessionPlan(planDeps({ flat, notationFlat: flat, choruses: 3,
			head: { bars: 2, mode: 'skip' },
			detect: () => [mkDet({ startOffset: [0, 1] }), mkDet({ startOffset: [2, 1], startBar: 2, endBarExclusive: 4 })] }));
		expect(noHeadPlan.map((ip) => ip.openTick)).toEqual([1920, 3 * 1920, 5 * 1920]);
		expect(noHeadPlan.map((ip) => ip.startOffset)).toEqual([[0, 1], [2, 1], [4, 1]]);
		expect(noHeadPlan.map((ip) => ip.playbackBarRange.start)).toEqual([0, 2, 4]);
		expect(noHeadPlan.at(-1)?.closeTick).toBe(7 * 1920);
		expect(playbackBarForSessionBar(4.5, 4, 0, 2)).toBe(2.5);
	});

	it('repeats windows and harmony at the same 3/4 boundaries after an appended head', () => {
		const flat = mkFlat({ totalBars: 2, harmony: [seg('C', 'maj7', [0, 1], [3, 2])] });
		const built = buildSessionPhrase({ flat, timeSignature: [3, 4], playHead: true, choruses: 2 });
		const plan = buildSessionPlan(planDeps({ flat, timeSignature: [3, 4], choruses: 2,
			head: { bars: 2, mode: 'shift' }, detect: () => [mkDet({ duration: [3, 2] })] }));
		expect(built.phraseBars).toBe(6);
		expect(built.harmony.map((h) => h.startOffset)).toEqual([[0, 1], [3, 2], [3, 1]]);
		expect(plan.map((ip) => ip.openTick)).toEqual([3 * 1440, 5 * 1440]);
		expect(plan.at(-1)?.closeTick).toBe(7 * 1440);
	});

	it('wraps integer and fractional cursors to the correct practice pass', () => {
		expect(playbackBarForSessionBar(1.5, 4, 4, 0)).toBe(1.5);
		expect(playbackBarForSessionBar(8.5, 4, 4, 0)).toBe(0.5);
		expect(playbackBarForSessionBar(6.5, 4, 2, 2)).toBe(2.5);
		expect(playbackBarForSessionBar(8.5, 4, 0, 0)).toBe(0.5);
	});

	it('bounds chorus counts to whole numbers from 1 to 12', () => {
		expect([undefined, NaN, Infinity, 0, 2.6, 20].map(normalizeChoruses)).toEqual([1, 1, 1, 1, 3, 12]);
	});
});


describe('merged session form follows pickup trimming and resolved closing passes', () => {
	const returning = mkFlat({
		totalBars: 5,
		notes: [{ pitch: 60, offset: [3, 4], duration: [1, 4] }, { pitch: 62, offset: [1, 1], duration: [1, 4] }],
		noteSourceIndices: [0, 1],
		harmony: [seg('C', '7', [0, 1], [1, 1]), seg('D', 'min7', [1, 1], [2, 1]), seg('G', '7', [3, 1], [2, 1])],
		sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 1, barOffset: 1 }]
	});
	function closing(contentBars: number): FlattenedTune {
		return mkFlat({ totalBars: contentBars + 1,
			notes: [{ pitch: 65, offset: [1, 1], duration: [1, 1] }], noteSourceIndices: [4],
			harmony: [seg('C', '7', [0, 1], [1, 1]), seg('F', 'maj7', [1, 1], [contentBars, 1])],
			sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 2, barOffset: 1 }]
		});
	}
	function actualBars(built: ReturnType<typeof buildSessionPhrase>) {
		return Array.from({ length: built.phraseBars }, (_, barIndex) => {
			const sounding = built.harmony.filter(h => fractionToFloat(h.startOffset) <= barIndex &&
				fractionToFloat(h.startOffset) + fractionToFloat(h.duration) > barIndex);
			expect(sounding).toHaveLength(1);
			const context = performanceBarContext(built.performanceForm, barIndex);
			expect(context).not.toBeNull();
			return [context!.role, context!.sourceSection, sounding[0].chord.root];
		});
	}

	it('labels the actual closing melody as a head after pickup-free solos, without an extra pickup', () => {
		const built = buildSessionPhrase({ flat: returning, timeSignature: [4, 4], playHead: true,
			playOutro: true, choruses: 2, pickupBars: 1, closingFlat: closing(2), closingPickupBars: 1 });
		expect(built.phraseBars).toBe(15);
		expect(built.performanceForm.totalBars).toBe(15);
		expect(built.outroStartBar).toBe(13);
		expect(actualBars(built)).toEqual([
			['head', 0, 'C'], ['head', 1, 'D'], ['head', 1, 'D'], ['head', 1, 'G'], ['head', 1, 'G'],
			['solo', 1, 'D'], ['solo', 1, 'D'], ['solo', 1, 'G'], ['solo', 1, 'G'],
			['solo', 1, 'D'], ['solo', 1, 'D'], ['solo', 1, 'G'], ['solo', 1, 'G'],
			['head', 2, 'F'], ['head', 2, 'F']
		]);
		expect(built.notes.map(note => [note.pitch, fractionToFloat(note.offset)])).toEqual([[60, .75], [62, 1], [65, 13]]);
		expect(built.noteSourceIndices).toEqual([0, 1, 4]);
		expect(performanceBarContext(built.performanceForm, 14)?.isFinalBar).toBe(true);
	});

	it.each([2, 6])('keeps a resolved %i-bar final solo a solo and covers its actual changed length', (closingBars) => {
		const built = buildSessionPhrase({ flat: returning, timeSignature: [4, 4], playHead: false,
			playOutro: false, choruses: 2, pickupBars: 1, closingFlat: closing(closingBars), closingPickupBars: 1 });
		expect(built.outroStartBar).toBeNull();
		expect(built.notes).toEqual([]);
		expect(built.phraseBars).toBe(4 + closingBars);
		expect(built.performanceForm.totalBars).toBe(4 + closingBars);
		expect(actualBars(built)).toEqual([
			['solo', 1, 'D'], ['solo', 1, 'D'], ['solo', 1, 'G'], ['solo', 1, 'G'],
			...Array.from({ length: closingBars }, () => ['solo', 2, 'F'])
		]);
		expect(performanceBarContext(built.performanceForm, 4)).toMatchObject({ isChorusFirstBar: true, barsInChorus: closingBars });
		expect(performanceBarContext(built.performanceForm, built.phraseBars - 1)).toMatchObject({ isFinalBar: true, isChorusFinalBar: true });
		expect(performanceBarContext(built.performanceForm, built.phraseBars)).toBeNull();
	});
});


describe('omitted solo sections retain the actual performed form', () => {
	const flat = mkFlat({ totalBars: 6, omittedSoloSections: [1],
		harmony: [seg('C', 'maj7', [0, 1], [2, 1]), seg('D', 'min7', [2, 1], [2, 1]), seg('G', '7', [4, 1], [2, 1])],
		sectionMap: [{ sourceSection: 0, barOffset: 0 }, { sourceSection: 1, barOffset: 2 }, { sourceSection: 2, barOffset: 4 }]
	});
	it('hands matching the shortened playback timeline, not the original section offsets', () => {
		const seen: FlattenedTune[] = [];
		buildSessionPlan(planDeps({ flat, notationFlat: flat,
			detect: () => [mkDet({})],
			match: (_detection, performed) => {
				seen.push(performed);
				return { suggestions: [], uncategorized: [] };
			}
		}));
		expect(seen).toHaveLength(1);
		expect(seen[0].totalBars).toBe(4);
		expect(seen[0].harmony.map(h => [h.chord.root, fractionToFloat(h.startOffset)])).toEqual([['C', 0], ['G', 2]]);
		expect(flat.harmony.map(h => fractionToFloat(h.startOffset))).toEqual([0, 2, 4]);
	});
	it.each([true, false])('keeps noncontiguous A+C solos aligned with harmony and chart provenance (head=%s)', playHead => {
		const built = buildSessionPhrase({ flat, timeSignature: [4, 4], playHead, playOutro: playHead, choruses: 2 });
		const head = [['head', 0, 'C'], ['head', 0, 'C'], ['head', 1, 'D'], ['head', 1, 'D'], ['head', 2, 'G'], ['head', 2, 'G']];
		const solo = [['solo', 0, 'C'], ['solo', 0, 'C'], ['solo', 2, 'G'], ['solo', 2, 'G']];
		const actual = Array.from({ length: built.phraseBars }, (_, bar) => {
			const context = performanceBarContext(built.performanceForm, bar)!;
			const sounding = built.harmony.filter(h => fractionToFloat(h.startOffset) <= bar && fractionToFloat(h.startOffset) + fractionToFloat(h.duration) > bar);
			expect(sounding).toHaveLength(1);
			return [context.role, context.sourceSection, sounding[0].chord.root];
		});
		expect(actual).toEqual(playHead ? [...head, ...solo, ...solo, ...head] : [...solo, ...solo]);
		expect(built.performanceForm.choruses.map(c => [c.role, c.startBar, c.endBarExclusive])).toEqual(playHead
			? [['head', 0, 6], ['solo', 6, 10], ['solo', 10, 14], ['head', 14, 20]]
			: [['solo', 0, 4], ['solo', 4, 8]]);
		expect(built.sessionBarMap?.slice(built.headBars, built.headBars + 8)).toEqual([0, 1, 4, 5, 0, 1, 4, 5]);
		expect(performanceBarContext(built.performanceForm, built.phraseBars - 1)?.isFinalBar).toBe(true);
	});
	it('maps an outro-only session with distinct solo and closing omissions', () => {
		const closingFlat: FlattenedTune = { ...flat, omittedOutroSections: [0],
			notes: [0, 2, 4].map((offset, i) => ({ pitch: 60 + i, offset: [offset, 1], duration: [1, 4] })),
			noteSourceIndices: [0, 1, 2]
		};
		const built = buildSessionPhrase({ flat, closingFlat, timeSignature: [4, 4],
			playHead: false, playOutro: true, choruses: 2 });
		expect(built.headBars).toBe(0);
		expect(built.outroStartBar).toBe(8);
		expect(built.sessionBarMap).toEqual([0, 1, 4, 5, 0, 1, 4, 5, 2, 3, 4, 5]);
		expect(built.notes.map(note => [note.pitch, fractionToFloat(note.offset)])).toEqual([[61, 8], [62, 10]]);
	});
	it.each([true, false])('creates no phantom solo when all sections are omitted (head=%s)', playHead => {
		const built = buildSessionPhrase({ flat: { ...flat, omittedSoloSections: [0, 1, 2] }, timeSignature: [4, 4], playHead, playOutro: playHead, choruses: 2 });
		expect(built.performanceForm.totalBars).toBe(playHead ? 6 : 0);
		expect(built.performanceForm.choruses.map(c => c.role)).toEqual(playHead ? ['head'] : []);
		expect(built.performanceForm.totalBars).toBe(built.phraseBars);
	});
});


describe('tonic blues region windows — 2026-12-12', () => {
	const flat = flattenTune(NOSTALGIA_CHANGES);
	/** The blues detections of a flattened Nostalgia chart. */
	const detect = (f: FlattenedTune) => detectProgressions(f, NOSTALGIA_CHANGES).filter((d) => d.type === 'blues');
	/** A known lick suggestion in F, aligned to the start of a detection. */
	const lick = (lickId: string, category: LickSuggestion['category'], lengthBars: number, det: DetectedProgression): LickSuggestion => ({
		...mkSuggestion(lickId),
		category,
		lengthBars,
		targetKey: 'F',
		insertionOffset: det.startOffset,
		insertionBar: det.startBar,
		masteryTier: 'known'
	});

	it('opens one window per region for a blues lick, not one per chord', () => {
		const plan = buildSessionPlan(
			planDeps({
				flat,
				notationFlat: flat,
				detect,
				match: (det) => ({ suggestions: [lick('two-bar-blues', 'blues', 2, det)], uncategorized: [] })
			})
		);
		expect(plan.map((ip) => [ip.progressionType, ip.playbackBarRange, ip.suggestions.map((s) => s.lickId)])).toEqual([
			['blues', { start: 0, endExclusive: 4 }, ['two-bar-blues']],
			['blues', { start: 6, endExclusive: 8 }, ['two-bar-blues']]
		]);
	});

	it('keeps a single-chord lick to the chord it was written for', () => {
		// A dominant line's sixth is the major seventh of the bVII7, so the
		// region never lends a Mixolydian lick its neighbour's half bars.
		const plan = buildSessionPlan(
			planDeps({
				flat,
				notationFlat: flat,
				detect,
				match: (det) => ({ suggestions: [lick('one-bar-dominant', 'dominant-chord', 1, det)], uncategorized: [] })
			})
		);
		// The regions still show as bare blues bands; they name no lick.
		expect(plan.map((ip) => [ip.progressionType, ip.suggestions.length])).toEqual([
			['blues', 0],
			['blues', 0]
		]);
	});
});
