import { describe, it, expect } from 'vitest';
import type { ChordProgressionType } from '$lib/types/lick-practice';
import type { PitchClass } from '$lib/types/music';
import type { Tune } from '$lib/types/tune';
import { flattenTune, type FlattenOptions } from '$lib/tunes/flatten';
import {
	detectProgressions,
	selectNonOverlapping,
	type DetectedProgression,
	type DetectOptions
} from '$lib/tunes/progression-detector';
import { PROGRESSION_SHAPES } from '$lib/data/progression-shapes';
import { PROGRESSION_TEMPLATES } from '$lib/data/progressions';
import { pitchClassInterval, transposePitchClass } from '$lib/music/transposition';
import { MANKUNKU_BLUES } from '$lib/data/tunes/mankunku-blues';
import { WHEN_THE_SAINTS } from '../../fixtures/tunes/when-the-saints';
import { AMAZING_GRACE } from '../../fixtures/tunes/amazing-grace';
import { NOSTALGIA_CHANGES } from '../../fixtures/tunes/nostalgia-changes';
import { seg, section, sheet, simpleSheet } from '../../helpers/tune-fixtures';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function detect(tune: Tune, options?: DetectOptions, flatten?: FlattenOptions): DetectedProgression[] {
	return detectProgressions(flattenTune(tune, flatten), tune, options);
}

function byType(dets: DetectedProgression[], type: ChordProgressionType): DetectedProgression[] {
	return dets.filter((d) => d.type === type);
}

describe('progression shapes mirror PROGRESSION_TEMPLATES', () => {
	it('covers all twelve progression types exactly once', () => {
		const types = PROGRESSION_SHAPES.map((s) => s.type);
		expect(new Set(types).size).toBe(12);
		expect(types.length).toBe(12);
	});

	it('every slot matches its template segment (offset, root interval, quality membership)', () => {
		for (const shape of PROGRESSION_SHAPES) {
			const template = PROGRESSION_TEMPLATES[shape.type];
			expect(shape.slots.length).toBe(template.harmony.length);
			shape.slots.forEach((slot, k) => {
				const tSeg = template.harmony[k];
				expect(slot.templateOffset[0] * tSeg.startOffset[1]).toBe(
					tSeg.startOffset[0] * slot.templateOffset[1]
				);
				expect(slot.rootOffset).toBe(pitchClassInterval('C', tSeg.chord.root));
				expect(slot.qualities).toContain(tSeg.chord.quality);
			});
			expect(shape.slots[shape.tonicSlot].rootOffset).toBe(0);
		}
	});
});

describe('detectProgressions — synthetic harmony', () => {
	it('detects the short ii-V-I in simpleSheet and nothing else', () => {
		const dets = detect(simpleSheet());
		expect(dets).toHaveLength(1);
		const d = dets[0];
		expect(d.type).toBe('ii-V-I-major');
		expect(d.localKey).toBe('C');
		expect(d.tuneKeyDegree.label).toBe('1');
		expect(d.segmentIndices).toEqual([0, 1, 2]);
		expect(d.startOffset).toEqual([0, 1]);
		expect(d.duration).toEqual([2, 1]);
		expect(d.startBar).toBe(0);
		expect(d.endBarExclusive).toBe(2);
		expect(d.wrapsAround).toBe(false);
	});

	it('is transposition-invariant across keys', () => {
		for (const key of ['Eb', 'A', 'F#'] as PitchClass[]) {
			const ii = transposePitchClass(key, 2);
			const V = transposePitchClass(key, 7);
			const tune = sheet({
				key,
				sections: [
					section({
						bars: 2,
						harmony: [
							seg(ii, 'min7', [0, 1], [1, 2]),
							seg(V, '7', [1, 2], [1, 2]),
							seg(key, 'maj7', [1, 1], [1, 1])
						]
					})
				]
			});
			const dets = byType(detect(tune), 'ii-V-I-major');
			expect(dets).toHaveLength(1);
			expect(dets[0].localKey).toBe(key);
			expect(dets[0].tuneKeyDegree.label).toBe('1');
			expect(dets[0].startBar).toBe(0);
			expect(dets[0].endBarExclusive).toBe(2);
		}
	});

	it('detects a long major ii-V-I in a secondary key with the right degree label', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 4,
					harmony: [
						seg('C', 'min7', [0, 1], [1, 1]),
						seg('F', '7', [1, 1], [1, 1]),
						seg('Bb', 'maj7', [2, 1], [2, 1])
					]
				})
			]
		});
		const longs = byType(detect(tune), 'ii-V-I-major-long');
		expect(longs).toHaveLength(1);
		expect(longs[0].localKey).toBe('Bb');
		expect(longs[0].tuneKeyDegree.label).toBe('b7');
		expect(longs[0].segmentIndices).toEqual([0, 1, 2]);
		expect(longs[0].startBar).toBe(0);
		expect(longs[0].endBarExclusive).toBe(4);
		expect(byType(detect(tune), 'ii-V-I-major')).toHaveLength(0);
	});

	it('detects the short minor ii-V-i (m7b5 → alt dominant → minor tonic)', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('D', 'min7b5', [0, 1], [1, 2]),
						seg('G', '7alt', [1, 2], [1, 2]),
						seg('C', 'min7', [1, 1], [1, 1])
					]
				})
			]
		});
		const dets = byType(detect(tune), 'ii-V-I-minor');
		expect(dets).toHaveLength(1);
		expect(dets[0].localKey).toBe('C');
		expect(dets[0].segmentIndices).toEqual([0, 1, 2]);
		expect(byType(detect(tune), 'ii-V-I-major')).toHaveLength(0);
	});

	it('detects the long minor ii-V-i with a 7b9 dominant in G minor', () => {
		const tune = sheet({
			key: 'G',
			sections: [
				section({
					bars: 4,
					harmony: [
						seg('A', 'min7b5', [0, 1], [1, 1]),
						seg('D', '7b9', [1, 1], [1, 1]),
						seg('G', 'min7', [2, 1], [2, 1])
					]
				})
			]
		});
		const dets = byType(detect(tune), 'ii-V-I-minor-long');
		expect(dets).toHaveLength(1);
		expect(dets[0].localKey).toBe('G');
		expect(dets[0].tuneKeyDegree.label).toBe('1');
		expect(dets[0].segmentIndices).toEqual([0, 1, 2]);
	});

	it('detects the extended iii-VI-ii-V-I turnaround and favors it over the embedded ii-V-I', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 4,
					harmony: [
						seg('E', 'min7', [0, 1], [1, 2]), // iii
						seg('A', '7', [1, 2], [1, 2]), // VI7 (secondary dominant, not a diatonic vi)
						seg('D', 'min7', [1, 1], [1, 2]), // ii
						seg('G', '7', [3, 2], [1, 2]), // V7
						seg('C', 'maj7', [2, 1], [2, 1]) // I
					]
				})
			]
		});
		const dets = byType(detect(tune), 'iii-VI-ii-V-I');
		expect(dets).toHaveLength(1);
		expect(dets[0].localKey).toBe('C');
		expect(dets[0].tuneKeyDegree.label).toBe('1');
		expect(dets[0].segmentIndices).toEqual([0, 1, 2, 3, 4]);
		expect(dets[0].startBar).toBe(0);
		expect(dets[0].endBarExclusive).toBe(4);
		// The embedded Dm7-G7-Cmaj7 ii-V-I is detected too — and since 2026-09-17
		// so is the opening Em7-A7 as an unresolved ii-V in D (it lands on Dm7,
		// not a major tonic) — but the longer, more specific shape wins the
		// non-overlap selection over both.
		expect(
			byType(detect(tune), 'ii-V-I-major').map((d) => [d.localKey, d.segmentIndices])
		).toEqual([
			['D', [0, 1]],
			['C', [2, 3, 4]]
		]);
		const survivors = selectNonOverlapping(detect(tune));
		expect(survivors.map((d) => d.type)).toEqual(['iii-VI-ii-V-I']);
	});

	it('measures slot durations in bars of the tune meter (3/4 long ii-V-I)', () => {
		const tune = sheet({
			key: 'C',
			timeSignature: [3, 4],
			sections: [
				section({
					bars: 4,
					harmony: [
						seg('D', 'min7', [0, 1], [3, 4]),
						seg('G', '7', [3, 4], [3, 4]),
						seg('C', 'maj7', [3, 2], [3, 2])
					]
				})
			]
		});
		const longs = byType(detect(tune), 'ii-V-I-major-long');
		expect(longs).toHaveLength(1);
		expect(longs[0].startBar).toBe(0);
		expect(longs[0].endBarExclusive).toBe(4);
		expect(byType(detect(tune), 'ii-V-I-major')).toHaveLength(0);
	});

	it('never matches a window across a harmony gap', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 3,
					harmony: [
						seg('D', 'min7', [0, 1], [1, 2]),
						seg('G', '7', [1, 2], [1, 2]),
						// bar 1 is silent — the tonic only arrives in bar 2
						seg('C', 'maj7', [2, 1], [1, 1])
					]
				})
			]
		});
		// The ii-V still stands on its own (unresolved, 2026-09-17); the window
		// never reaches across the silent bar to the tonic.
		const dets = byType(detect(tune), 'ii-V-I-major');
		expect(dets.map((d) => [d.segmentIndices, d.duration])).toEqual([[[0, 1], [1, 1]]]);
	});

	it('scans an unsorted harmony array and reports original indices', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('C', 'maj7', [1, 1], [1, 1]),
						seg('D', 'min7', [0, 1], [1, 2]),
						seg('G', '7', [1, 2], [1, 2])
					]
				})
			]
		});
		const dets = byType(detect(tune), 'ii-V-I-major');
		expect(dets).toHaveLength(1);
		expect(dets[0].segmentIndices).toEqual([1, 2, 0]);
	});

	it('restricts the scan to the requested shape types', () => {
		// Mankunku Blues carries every shape the detector knows; asking for
		// vamps and short cadences only must drop the turnarounds, the long
		// ii-V-I and the blues bars without touching what remains.
		const all = detect(MANKUNKU_BLUES);
		const some = detect(MANKUNKU_BLUES, { types: ['ii-V-I-major', 'major-vamp'] });
		expect(some.length).toBeGreaterThan(0);
		expect(new Set(some.map((d) => d.type))).toEqual(new Set(['ii-V-I-major']));
		expect(some).toEqual(all.filter((d) => d.type === 'ii-V-I-major'));
		expect(detect(MANKUNKU_BLUES, { types: [] })).toEqual([]);
	});

	it('returns nothing for a tune with no harmony', () => {
		const tune = sheet({ key: 'C', sections: [section({ bars: 4, harmony: [] })] });
		expect(detect(tune)).toEqual([]);
	});

	it('coalesces split same-chord segments into one vamp anchored at the run head', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 3,
					harmony: [
						seg('C', 'maj7', [0, 1], [1, 1]),
						seg('C', 'maj7', [1, 1], [1, 1]),
						seg('C', 'maj7', [2, 1], [1, 1])
					]
				})
			]
		});
		const vamps = byType(detect(tune), 'major-vamp');
		expect(vamps).toHaveLength(1);
		expect(vamps[0].segmentIndices).toEqual([0, 1, 2]);
		expect(vamps[0].startBar).toBe(0);
		expect(vamps[0].endBarExclusive).toBe(3);
	});
});

describe('detectProgressions — cyclic wraparound', () => {
	const wrapTune = () =>
		sheet({
			key: 'C',
			sections: [
				section({
					bars: 4,
					harmony: [
						seg('C', 'maj7', [0, 1], [2, 1]),
						seg('D', 'min7', [2, 1], [1, 1]),
						seg('G', '7', [3, 1], [1, 1])
					]
				})
			]
		});

	it('resolves a trailing ii-V to the top of the form when cyclic', () => {
		const dets = detect(wrapTune());
		const longs = byType(dets, 'ii-V-I-major-long');
		expect(longs).toHaveLength(1);
		const d = longs[0];
		expect(d.wrapsAround).toBe(true);
		expect(d.segmentIndices).toEqual([1, 2, 0]);
		expect(d.localKey).toBe('C');
		expect(d.startOffset).toEqual([2, 1]);
		expect(d.duration).toEqual([4, 1]);
		expect(d.startBar).toBe(2);
		expect(d.endBarExclusive).toBe(6);
		expect(byType(dets, 'major-vamp')).toHaveLength(1);
		expect(dets).toHaveLength(2);
	});

	it('finds only the vamp when cyclic is disabled', () => {
		const dets = detect(wrapTune(), { cyclic: false });
		expect(dets.map((d) => d.type)).toEqual(['major-vamp']);
	});

	it('never wraps a coalescing run across the form boundary', () => {
		const dets = detect(WHEN_THE_SAINTS);
		expect(dets.every((d) => !d.wrapsAround)).toBe(true);
	});
});

describe('detectProgressions — curated tunes', () => {
	it('Mankunku Blues: both ii-V-Is, both turnarounds, blues bars, no vamps', () => {
		const dets = detect(MANKUNKU_BLUES);

		const shorts = byType(dets, 'ii-V-I-major');
		expect(shorts.map((d) => d.segmentIndices)).toEqual([
			[7, 8, 9],
			[17, 18, 19]
		]);
		const [toBb, toF] = shorts;
		expect(toBb.localKey).toBe('Bb');
		expect(toBb.tuneKeyDegree.label).toBe('4');
		expect(toBb.startBar).toBe(7);
		expect(toBb.endBarExclusive).toBe(9);
		expect(toF.localKey).toBe('F');
		expect(toF.tuneKeyDegree.label).toBe('1');
		expect(toF.startBar).toBe(15);
		expect(toF.endBarExclusive).toBe(17);

		const longs = byType(dets, 'ii-V-I-major-long');
		expect(longs.map((d) => d.segmentIndices)).toEqual([[13, 14, 15]]);
		expect(longs[0].localKey).toBe('F');
		expect(longs[0].startBar).toBe(12);
		expect(longs[0].endBarExclusive).toBe(15);

		const [slow, ...moreSlow] = byType(dets, 'turnaround');
		expect(moreSlow).toEqual([]);
		expect(slow.segmentIndices).toEqual([11, 12, 13, 14]);
		expect(slow.startBar).toBe(10);
		expect(slow.endBarExclusive).toBe(14);
		expect(slow.localKey).toBe('F');
		const [fast, ...moreFast] = byType(dets, 'turnaround-short');
		expect(moreFast).toEqual([]);
		expect(fast.segmentIndices).toEqual([15, 16, 17, 18]);
		expect(fast.startBar).toBe(14);
		expect(fast.endBarExclusive).toBe(16);
		expect(fast.localKey).toBe('F');

		const blues = byType(dets, 'blues');
		expect(blues.map((d) => d.segmentIndices)).toEqual([[0], [2], [4], [6], [11], [19]]);
		expect(blues.every((d) => d.localKey === 'F')).toBe(true);

		expect(byType(dets, 'major-vamp')).toHaveLength(0);
		expect(byType(dets, 'minor-vamp')).toHaveLength(0);
		expect(byType(dets, 'dominant-vamp')).toHaveLength(0);
		expect(byType(dets, 'ii-V-I-minor')).toHaveLength(0);
		expect(byType(dets, 'ii-V-I-minor-long')).toHaveLength(0);
		expect(dets).toHaveLength(11);
	});

	it('When the Saints: vamps and one blues bar, zero ii-V', () => {
		const dets = detect(WHEN_THE_SAINTS);

		const majors = byType(dets, 'major-vamp');
		expect(majors.map((d) => [d.segmentIndices, d.localKey, d.startBar, d.endBarExclusive])).toEqual([
			[[0], 'C', 0, 6],
			[[4], 'F', 10, 12],
			[[5], 'C', 12, 14]
		]);

		const doms = byType(dets, 'dominant-vamp');
		expect(doms.map((d) => [d.segmentIndices, d.localKey, d.startBar, d.endBarExclusive])).toEqual([
			[[1], 'G', 6, 8]
		]);
		expect(doms[0].tuneKeyDegree.label).toBe('5');

		const blues = byType(dets, 'blues');
		expect(blues.map((d) => [d.segmentIndices, d.localKey, d.startBar])).toEqual([[[3], 'C', 9]]);

		expect(dets).toHaveLength(5);
	});

	it('Amazing Grace (3/4): meter-relative vamps, rejects the vi-V-I', () => {
		const dets = detect(AMAZING_GRACE);

		const majors = byType(dets, 'major-vamp');
		expect(majors.map((d) => [d.segmentIndices, d.startBar, d.endBarExclusive])).toEqual([
			[[0], 0, 3],
			[[6], 9, 11],
			[[11], 15, 17]
		]);

		const doms = byType(dets, 'dominant-vamp');
		expect(doms.map((d) => [d.segmentIndices, d.localKey, d.startBar, d.endBarExclusive])).toEqual([
			[[5], 'C', 7, 9]
		]);

		const blues = byType(dets, 'blues');
		expect(blues.map((d) => [d.segmentIndices, d.localKey, d.startBar, d.endBarExclusive])).toEqual([
			[[1], 'F', 3, 4]
		]);

		expect(byType(dets, 'ii-V-I-major')).toHaveLength(0);
		expect(byType(dets, 'ii-V-I-major-long')).toHaveLength(0);
		expect(dets).toHaveLength(5);
	});

	it('expandRepeats surfaces the second-pass ii-V occurrences', () => {
		const dets = detect(MANKUNKU_BLUES, undefined, { expandRepeats: true });
		const bbShorts = byType(dets, 'ii-V-I-major').filter((d) => d.localKey === 'Bb');
		expect(bbShorts.map((d) => d.startBar)).toEqual([7, 19]);
	});
});

describe('selectNonOverlapping', () => {
	it('keeps the Mankunku survivor set in chart order', () => {
		const kept = selectNonOverlapping(detect(MANKUNKU_BLUES));
		expect(kept.map((d) => [d.type, d.startBar])).toEqual([
			['blues', 0],
			['blues', 2],
			['blues', 4],
			['blues', 6],
			['ii-V-I-major', 7],
			['turnaround', 10],
			['turnaround-short', 14],
			['blues', 16]
		]);
	});

	it('prefers the more specific progression over a vamp sharing segments', () => {
		const dets = detect(
			sheet({
				key: 'C',
				sections: [
					section({
						bars: 4,
						harmony: [
							seg('C', 'maj7', [0, 1], [2, 1]),
							seg('D', 'min7', [2, 1], [1, 1]),
							seg('G', '7', [3, 1], [1, 1])
						]
					})
				]
			})
		);
		const kept = selectNonOverlapping(dets);
		expect(kept.map((d) => d.type)).toEqual(['ii-V-I-major-long']);
	});

	it('is deterministic under input shuffling', () => {
		const dets = detect(MANKUNKU_BLUES);
		const shuffled = [...dets].reverse();
		const [a, b] = [selectNonOverlapping(dets), selectNonOverlapping(shuffled)];
		expect(b).toEqual(a);
	});

	it('always favors the longer progression when detections overlap', () => {
		// A jazz-practice rule: a longer stretch of harmony beats a shorter,
		// nominally more "specific" one. A 3-bar vamp must survive against an
		// overlapping 1-bar blues detection despite blues's higher shape rank.
		const mk = (over: Partial<DetectedProgression>): DetectedProgression => ({
			type: 'blues',
			slots: [],
			segmentIndices: [0],
			localKey: 'C',
			tuneKeyDegree: { semitones: 0, degree: 1, accidental: null, label: '1' },
			startOffset: [0, 1],
			duration: [1, 1],
			startBar: 0,
			endBarExclusive: 1,
			wrapsAround: false,
			...over
		});
		const shortBlues = mk({ type: 'blues', segmentIndices: [1], startOffset: [1, 1] });
		const longVamp = mk({
			type: 'dominant-vamp',
			segmentIndices: [0, 1, 2],
			duration: [3, 1],
			endBarExclusive: 3
		});
		const kept = selectNonOverlapping([shortBlues, longVamp]);
		expect(kept.map((d) => d.type)).toEqual(['dominant-vamp']);
	});

	it('keeps mid-bar abutted progressions when segment sets are disjoint', () => {
		// Body & Soul turnaround shape: two cadences meet mid-bar and share no
		// harmony segments — both are legitimate sequential practice windows.
		const mk = (over: Partial<DetectedProgression>): DetectedProgression => ({
			type: 'ii-V-I-major',
			slots: [],
			segmentIndices: [0],
			localKey: 'C',
			tuneKeyDegree: { semitones: 0, degree: 1, accidental: null, label: '1' },
			startOffset: [0, 1],
			duration: [1, 1],
			startBar: 0,
			endBarExclusive: 1,
			wrapsAround: false,
			...over
		});
		const longerMinor = mk({
			type: 'ii-V-I-minor',
			segmentIndices: [9, 10, 11],
			startOffset: [5, 1],
			duration: [3, 2],
			startBar: 5,
			endBarExclusive: 7,
			localKey: 'Bb'
		});
		const shorterMajor = mk({
			type: 'ii-V-I-major',
			segmentIndices: [12, 13, 14],
			startOffset: [13, 2],
			duration: [1, 1],
			startBar: 6,
			endBarExclusive: 8,
			localKey: 'Db'
		});
		const kept = selectNonOverlapping([shorterMajor, longerMinor]);
		expect(kept.map((d) => d.type).sort()).toEqual(['ii-V-I-major', 'ii-V-I-minor']);
	});

	it('keeps abutted progressions that only touch at a barline', () => {
		const mk = (over: Partial<DetectedProgression>): DetectedProgression => ({
			type: 'blues',
			slots: [],
			segmentIndices: [0],
			localKey: 'C',
			tuneKeyDegree: { semitones: 0, degree: 1, accidental: null, label: '1' },
			startOffset: [0, 1],
			duration: [1, 1],
			startBar: 0,
			endBarExclusive: 1,
			wrapsAround: false,
			...over
		});
		const first = mk({
			type: 'ii-V-I-major',
			segmentIndices: [0, 1, 2],
			startBar: 0,
			endBarExclusive: 2,
			duration: [2, 1]
		});
		const second = mk({
			type: 'ii-V-I-major',
			segmentIndices: [3, 4, 5],
			startOffset: [2, 1],
			startBar: 2,
			endBarExclusive: 4,
			duration: [2, 1]
		});
		const kept = selectNonOverlapping([first, second]);
		expect(kept.map((d) => d.startBar)).toEqual([0, 2]);
	});
});


describe('unresolved ii-V — 2026-09-17, Autumn Leaves bars 22-23', () => {
	// Written F#-7 B7 | E-7 A7 | G#ø7 (concert E-7 A7 | D-7 G7 | F#ø7): neither
	// half-bar ii-V lands on a tonic the short shapes accept, so no window could
	// ever be prompted there. Andy's call: a ii-V without its I is still a short
	// ii-V-I slot — the lick's resolution falls on whatever follows.
	function corpus(slug: string): Tune {
		return JSON.parse(
			readFileSync(
				resolve(`tests/fixtures/leadsheets/pdf-vs-musescore/${slug}.musescore-import.json`),
				'utf8'
			)
		) as Tune;
	}

	it('matches a half-bar ii-V that resolves to the wrong quality as a 1-bar short ii-V-I', () => {
		const tune = sheet({
			key: 'G',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('E', 'min7', [0, 1], [1, 2]),
						seg('A', '7', [1, 2], [1, 2]),
						seg('D', 'min7', [1, 1], [1, 1]) // not a major tonic
					]
				})
			]
		});
		const dets = byType(detect(tune, { cyclic: false }), 'ii-V-I-major');
		expect(dets).toHaveLength(1);
		const d = dets[0];
		expect(d.localKey).toBe('D');
		expect(d.segmentIndices).toEqual([0, 1]);
		expect(d.duration).toEqual([1, 1]);
		expect(d.endBarExclusive).toBe(1);
		expect(d.wrapsAround).toBe(false);
		// No tonic slot: the I role has nowhere to land.
		expect(d.slots.map((s) => s.templateOffset)).toEqual([
			[0, 1],
			[1, 2]
		]);
	});

	it('matches a half-bar ii-V followed by an unrelated chord', () => {
		const tune = sheet({
			key: 'G',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('D', 'min7', [0, 1], [1, 2]),
						seg('G', '7', [1, 2], [1, 2]),
						seg('F#', 'min7b5', [1, 1], [1, 1])
					]
				})
			]
		});
		const dets = byType(detect(tune, { cyclic: false }), 'ii-V-I-major');
		expect(dets.map((d) => [d.localKey, d.segmentIndices])).toEqual([['C', [0, 1]]]);
	});

	it('a resolved ii-V-I still yields exactly one detection at its start', () => {
		const dets = detect(simpleSheet());
		expect(dets).toHaveLength(1);
		expect(dets[0].segmentIndices).toEqual([0, 1, 2]);
		expect(dets[0].duration).toEqual([2, 1]);
	});

	it('the minor cadence accepts an unresolved iiø-V the same way', () => {
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('D', 'min7b5', [0, 1], [1, 2]),
						seg('G', '7b9', [1, 2], [1, 2]),
						seg('Eb', 'maj7', [1, 1], [1, 1])
					]
				})
			]
		});
		const dets = byType(detect(tune, { cyclic: false }), 'ii-V-I-minor');
		expect(dets.map((d) => [d.localKey, d.segmentIndices, d.duration])).toEqual([
			['C', [0, 1], [1, 1]]
		]);
	});

	it('an unresolved ii-V that would wrap to the top of the form does not claim the top', () => {
		// The form ends on Dm7 G7 and opens on Fmaj7: the wrap is tried and the
		// tonic slot fails, so the cadence stays a 1-bar unresolved ii-V.
		const tune = sheet({
			key: 'C',
			sections: [
				section({
					bars: 2,
					harmony: [
						seg('F', 'maj7', [0, 1], [1, 1]),
						seg('D', 'min7', [1, 1], [1, 2]),
						seg('G', '7', [3, 2], [1, 2])
					]
				})
			]
		});
		const dets = byType(detect(tune), 'ii-V-I-major');
		expect(dets.map((d) => [d.segmentIndices, d.duration, d.wrapsAround, d.endBarExclusive])).toEqual([
			[[1, 2], [1, 1], false, 2]
		]);
	});

	it('accepts an uneven one-bar pair in either direction and rejects longer or incomplete pairs', () => {
		/** Major ii–V detections for a D-7 of `ii` quarter notes and then a G7 of `dominant`. */
		const pairs = (ii: number, dominant: number) => {
			const tune = sheet({ sections: [section({ bars: 2, harmony: [
				seg('D', 'min7', [0, 1], [ii, 4]), seg('G', '7', [ii, 4], [dominant, 4])
			] })] });
			return byType(detect(tune, { allowUnevenIiV: true, cyclic: false }), 'ii-V-I-major');
		};
		expect(pairs(1, 3)).toHaveLength(1);
		expect(pairs(3, 1)).toHaveLength(1);
		expect(pairs(3, 2)).toHaveLength(0);
		expect(pairs(4, 1)).toHaveLength(0);
	});

	it('Autumn Leaves keeps the half-bar practice grid and charts both short ii–Vs', () => {
		const tune = corpus('autumn-leaves');
		const dets = detect(tune);
		const shorts = byType(dets, 'ii-V-I-major');
		expect(shorts.map((d) => [d.localKey, d.startBar, d.endBarExclusive, d.slots.length])).toEqual([
			['D', 22, 23, 2]
		]);
		// The ¾-bar D-7 in bar 23 exceeds the short shape's half-bar ii, as before.
		expect(dets.filter((d) => d.startBar === 23)).toHaveLength(0);
		const chart = byType(detect(tune, { allowUnevenIiV: true }), 'ii-V-I-major');
		expect(chart.map(d => [d.localKey, d.startBar, d.endBarExclusive])).toEqual([['D', 22, 23], ['C', 23, 24]]);
		expect(chart[1].slots[1].startOffset).toEqual([95, 4]);
		expect(byType(dets, 'ii-V-I-major-long').map((d) => d.startBar)).toEqual([1, 16]);
		expect(byType(dets, 'ii-V-I-minor-long').map((d) => d.startBar)).toEqual([5, 12, 20, 24]);
	});
});


describe('tonic blues region — 2026-12-12, a blues whose I7 is a two-chord vamp', () => {
	// Written G7 F7 | G7 F7 … on tenor (concert F7 Eb7): the tonic's blues scale
	// fits both chords, and every blues method says so, but no F7 lasts a bar,
	// so the single-chord `blues` shape left half the form without a window.
	/** A tune whose harmony is `chords`, each lasting `beats` quarter notes. */
	function vamp(key: PitchClass, beats: number, chords: readonly (readonly [PitchClass, '7' | 'min7' | 'maj7'])[]): Tune {
		return sheet({
			key,
			sections: [
				section({
					bars: Math.ceil((chords.length * beats) / 4),
					harmony: chords.map(([root, quality], i) => seg(root, quality, [i * beats, 4], [beats, 4]))
				})
			]
		});
	}
	/** Each blues detection as [segment indices, start bar, end bar]. */
	const summary = (dets: DetectedProgression[]) =>
		byType(dets, 'blues').map((d) => [d.segmentIndices, d.startBar, d.endBarExclusive]);

	it('reads each run of I7 with its bVII7 neighbour as one blues region', () => {
		const blues = byType(detect(NOSTALGIA_CHANGES), 'blues');
		expect(blues.map((d) => [d.segmentIndices, d.startBar, d.endBarExclusive])).toEqual([
			[[0, 1, 2, 3, 4, 5, 6, 7], 0, 4],
			[[12, 13, 14, 15], 6, 8]
		]);
		expect(blues.every((d) => d.localKey === 'F' && !d.wrapsAround)).toBe(true);
		expect(blues[0].duration).toEqual([4, 1]);
		// One slot at the template's only chord, so blues licks land on bar 1.
		expect(blues[0].slots).toEqual([
			{ templateOffset: [0, 1], segmentIndices: [0, 1, 2, 3, 4, 5, 6, 7], startOffset: blues[0].startOffset }
		]);
		expect(blues.map((d) => d.startOffset[0] / d.startOffset[1])).toEqual([0, 6]);
	});

	it('leaves the substituted bars and the ii-V chain to their own shapes', () => {
		const dets = detect(NOSTALGIA_CHANGES);
		const covered = new Set(byType(dets, 'blues').flatMap((d) => d.segmentIndices));
		// Ab-7 Db7 (8-11) and D-7 G7 | C-7 F7 | Bb-7 Eb7 (16-21): the tonic blues
		// scale's fifth is the major third of Ab-7 and the major seventh of Db7.
		for (const index of [8, 9, 10, 11, 16, 17, 18, 19, 20, 21]) expect(covered.has(index)).toBe(false);
		expect(byType(dets, 'ii-V-I-major').map((d) => d.startBar)).toEqual([4, 5, 8, 9, 10]);
	});

	it('needs the neighbour to come back: I7 bVII7 moving on is not a vamp', () => {
		expect(summary(detect(vamp('F', 2, [['F', '7'], ['Eb', '7'], ['D', 'min7'], ['G', '7']])))).toEqual([]);
	});

	it('takes the trailing neighbour once the vamp is established', () => {
		const dets = detect(vamp('F', 2, [['F', '7'], ['Eb', '7'], ['F', '7'], ['Eb', '7'], ['D', 'min7'], ['G', '7']]));
		expect(summary(dets)).toEqual([[[0, 1, 2, 3], 0, 2]]);
	});

	it('stops at a neighbour held longer than a bar: that is a destination', () => {
		const dets = detect(
			sheet({
				key: 'F',
				sections: [
					section({
						bars: 4,
						harmony: [
							seg('F', '7', [0, 1], [1, 2]),
							seg('Eb', '7', [1, 2], [3, 2]),
							seg('F', '7', [2, 1], [1, 2]),
							seg('Eb', '7', [5, 2], [3, 2])
						]
					})
				]
			})
		);
		expect(summary(dets)).toEqual([]);
	});

	it('binds only to the tune key, like the single-chord shape', () => {
		expect(summary(detect(vamp('F', 2, [['C', '7'], ['Bb', '7'], ['C', '7'], ['Bb', '7']])))).toEqual([]);
	});

	it('needs a bar of music: three quarter-note chords are a passing figure', () => {
		expect(summary(detect(vamp('F', 1, [['F', '7'], ['Eb', '7'], ['F', '7'], ['A', 'min7']])))).toEqual([]);
	});

	it('adds the region beside the single-chord detections of a bar-long I7', () => {
		// C7 | Bb7 | C7 | Bb7, one chord a bar: each C7 bar is already a `blues`
		// detection and stays one; the region is the stretch they sit in.
		const dets = detect(vamp('C', 4, [['C', '7'], ['Bb', '7'], ['C', '7'], ['Bb', '7']]));
		expect(summary(dets)).toEqual([
			[[0, 1, 2, 3], 0, 4],
			[[0], 0, 1],
			[[2], 2, 3]
		]);
	});

	it('is one of the `blues` detections the types filter selects', () => {
		expect(summary(detect(NOSTALGIA_CHANGES, { types: ['ii-V-I-major'] }))).toEqual([]);
		expect(summary(detect(NOSTALGIA_CHANGES, { types: ['blues'] }))).toHaveLength(2);
	});
});
