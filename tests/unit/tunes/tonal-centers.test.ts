import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PITCH_CLASSES } from '$lib/types/music';
import { analyzeHarmony } from '$lib/tunes/harmonic-analysis';
import { tuneKeyCenters } from '$lib/tunes/key-centers';
import { INSTRUMENTS } from '$lib/types/instruments';
import { flattenTune } from '$lib/tunes/flatten';
import { transposeTune } from '$lib/tunes/book-loader';
import { harmonicSegmentFromSymbol } from '$lib/tunes/segment-from-symbol';
import { fractionToFloat } from '$lib/music/intervals';
import { sheet, section } from '../../helpers/tune-fixtures';

const autumn = sheet(JSON.parse(readFileSync('tests/fixtures/leadsheets/autumn-in-new-york.json', 'utf8')));
const analyze = (tune = autumn) => analyzeHarmony(flattenTune(tune), tune, { cyclic: false });
/** Half-bar chords allow a brief secondary dominant followed by varied returning harmony. */
function passage(tail: string[], dominant = 'A7') {
	const symbols = ['Dm7', 'Em7', 'Fmaj7', 'G7', 'Cmaj7', 'Em7', dominant, ...tail];
	return sheet({ key: 'F#', sections: [section({ bars: Math.ceil(symbols.length / 2),
		harmony: symbols.map((symbol, i) => harmonicSegmentFromSymbol(symbol, [i, 2], [1, 2])!) })] });
}

/** Half-bar changes with section-local offsets. */
function transitionChart(...sections: string[][]) {
	return sheet({ key: 'B', sections: sections.map(symbols => section({ bars: Math.ceil(symbols.length / 2),
		harmony: symbols.map((symbol, i) => harmonicSegmentFromSymbol(symbol, [i, 2], [1, 2])!) })) });
}

describe('V/V resolving to V7', () => {
	const lead = ['Cmaj7', 'Am7', 'D7', 'D7', 'G7', 'G7'];
	const turn = ['Em7', 'A7', 'Dm7', 'G7'];
	it.each(PITCH_CLASSES)('hears the direct and delayed return to local %s without widening practice', key => {
		for (const delayed of [false, true]) {
			const source = transitionChart([...lead, ...(delayed ? turn : [])], ['Cmaj7']);
			const shifted = transposeTune({ ...source, key: 'C' }, key);
			const tune = { ...shifted, key: 'B' as const };
			const result = analyze(tune);
			expect(result.dominantChains).toMatchObject([{ key, tonicIndex: delayed ? 10 : 6,
				dominant: { segmentIndices: [2, 3], targetDegree: 'V', resolutionIndex: 4 } }]);
			for (const regions of [result.compatibleMajorRegions, result.majorRegions]) {
				expect(regions.filter(r => r.key === key).every(r => !r.segmentIndices.includes(2))).toBe(true);
			}
			if (delayed) {
				expect(result.reservedSegmentIndices).toEqual(expect.arrayContaining([6, 7, 8, 9, 10]));
				expect(result.progressions).toContainEqual(expect.objectContaining({ type: 'iii-VI-ii-V-I', localKey: key }));
			}
			for (const solo of [false, true]) {
				const display = tuneKeyCenters(tune, INSTRUMENTS.concert, { solo });
				expect(display.markers.some(m => m.timeRange?.start === 0 && m.timeRange.end === (delayed ? 5.5 : 3.5))).toBe(true);
			}
		}
	});
	it('keeps original indices and exact split-bar entrances', () => {
		const tune = transitionChart(['D9', 'G7', 'C6', 'C6', 'F7']);
		tune.sections[0].harmony.reverse();
		expect(analyze(tune).dominantChains).toMatchObject([{ key: 'C', tonicIndex: 2,
			dominant: { segmentIndices: [4], targetDegree: 'V', targetKey: 'G', resolutionIndex: 3 } }]);
		expect(tuneKeyCenters(tune, INSTRUMENTS.concert).markers[0].timeRange).toEqual({ start: 0, end: 2 });
	});
	it('requires a sounded major tonic and preserves the bridge’s C9–F7–Fm7 change', () => {
		for (const changes of [
			['C9', 'F7', 'Fm7', 'Bb7', 'Ebmaj7'], ['D7', 'G7'], ['D7', 'G7', 'Cm7'],
			['D7', 'G7', 'C7'], ['D7', 'G7', 'Fmaj7', 'Cmaj7'], ['D7', 'Gm7', 'Cmaj7'],
			['Dm7', 'G7', 'Cmaj7'], ['D7alt', 'G7', 'Cmaj7'], ['D/C', 'G7', 'Cmaj7'],
			['D7', 'G7', ...turn, 'C7'], ['D7', 'G7', ...turn.slice(0, 3), 'Cmaj7'],
			['D7', 'D7', 'D7', 'G7', 'Cmaj7']
		]) expect(analyze(transitionChart(changes)).dominantChains, changes.join(' ')).toEqual([]);
	});
	it('stops at gaps, a break between the dominants, or a cyclic-only return', () => {
		const gap = transitionChart([...lead, 'Cmaj7']);
		gap.sections[0].harmony[5].duration = [1, 4];
		expect(analyze(gap).dominantChains).toEqual([]);
		expect(analyze(transitionChart(lead.slice(0, 4), ['G7', 'Cmaj7'])).dominantChains).toEqual([]);
		const wrap = transitionChart([...lead, ...turn]);
		expect(analyzeHarmony(flattenTune(wrap), wrap).dominantChains).toEqual([]);
	});
});

describe('applied dominants between major centers', () => {
	const approach = ['Dm7', 'G7', 'Cmaj7', 'Am7', 'D7'];
	const following = ['Gm7', 'Am7', 'Bbmaj7', 'C7', 'Fmaj7'];
	it('splits a single section independently of its signature and keeps the cadence reserved', () => {
		const result = analyze(transitionChart([...approach, ...following]));
		expect(result.majorKeyTransitions).toMatchObject([{ from: 'C', to: 'F',
			dominant: { segmentIndices: [4], resolutionIndex: 5, targetDegree: 'ii' } }]);
		expect(result.reservedSegmentIndices).toEqual(expect.arrayContaining([3, 4, 5]));
		expect(result.majorRegions.every(r => !r.segmentIndices.includes(4))).toBe(true);
	});
	it('keeps the incoming rail continuous when the resolution spans two sections', () => {
		const tune = transitionChart([...approach, 'Gm7'], following);
		const result = analyze(tune);
		expect(result.majorKeyTransitions).toMatchObject([{ from: 'C', to: 'F',
			dominant: { segmentIndices: [4], resolutionIndex: 5, targetDegree: 'ii' } }]);
		expect(result.compatibleMajorRegions.find(r => r.key === 'F' && r.evidence.cadences.length)?.segmentIndices)
			.toEqual([6, 7, 8, 9, 10]);
		expect(result.reservedSegmentIndices).toEqual(expect.arrayContaining([3, 4, 5, 6]));
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.markers.filter(m => m.keyCenter?.label === 'F major').map(m => m.timeRange))
			.toEqual([{ start: 2, end: 5.5 }]);
	});
	it('requires the part of the target before the section break to fit the incoming key', () => {
		const tune = transitionChart([...approach, 'Gm7/Db'], following);
		expect(analyze(tune).majorKeyTransitions).toEqual([]);
	});
	it.each([
		{ key: 'Bb', degree: 'vi', tail: ['Gm7', 'Cm7', 'F7', 'Bbmaj7'] },
		{ key: 'Eb', degree: 'iii', tail: ['Gm7', 'Fm7', 'Bb7', 'Ebmaj7'] }
	])('reads the minor arrival as $degree when the following cadence establishes $key', ({ key, degree, tail }) => {
		expect(analyze(transitionChart([...approach, ...tail])).majorKeyTransitions)
			.toMatchObject([{ from: 'C', to: key, dominant: { targetDegree: degree } }]);
	});
	it.each(PITCH_CLASSES)('recognizes the same transition transposed to %s', key => {
		const tune = transposeTune({ ...transitionChart([...approach, ...following]), key: 'C' }, key);
		expect(analyze(tune).majorKeyTransitions).toMatchObject([{ from: key, dominant: { targetDegree: 'ii' } }]);
	});
	it.each([
		[...approach, 'Gm7', 'Am7b5', 'D7', 'Gm7'],
		[...approach, 'Gm7', 'Gm7', 'Gm7', ...following],
		[...approach, 'Gm7', 'Am7', 'Bbmaj7'],
		['Dm7', 'Em7', 'Cmaj7', 'Am7', 'D7', ...following],
		['Dm7', 'G7', 'Cmaj7', 'Am7b5', 'D7', ...following],
		['Dm7', 'G7', 'Cmaj7', 'Am7', 'D7alt', ...following]
	])('requires evidence on both sides of the dominant (%j)', (...symbols) => {
		expect(analyze(transitionChart(symbols)).majorKeyTransitions).toEqual([]);
	});
});

describe('governing major centers and brief tonicizations', () => {
	it.each(PITCH_CLASSES)('preserves the opening six bars in %s, independently of the signature', key => {
		const tune = { ...transposeTune(autumn, key), key: 'B' as const };
		const result = analyze(tune);
		const opening = result.contextualMajorRegions.find(r => fractionToFloat(r.startOffset) === 0)!;
		expect(opening).toMatchObject({ key, duration: [6, 1], segmentIndices: Array.from({ length: 12 }, (_, i) => i),
			secondaryDominants: [{ segmentIndices: [7], resolutionIndex: 8, targetDegree: 'ii' }] });
		// Neither strict collection boundaries nor cornerstone reservations are widened.
		expect(result.compatibleMajorRegions.find(r => r.key === key && fractionToFloat(r.startOffset) === 0)?.duration).toEqual([7, 2]);
		expect(result.majorRegions[0].duration).toEqual([3, 1]);
		expect(result.majorRegions.every(r => !r.segmentIndices.includes(7))).toBe(true);
		expect(result.reservedSegmentIndices).toEqual(expect.arrayContaining([6, 7, 8]));
	});
	it('recognizes an applied dominant outside the signature, without requiring a named cadence', () => {
		const result = analyze(passage(['Dm7', 'Fmaj7', 'G7']));
		expect(result.contextualMajorRegions[0]).toMatchObject({ key: 'C', duration: [5, 1],
			secondaryDominants: [{ targetKey: 'D', targetDegree: 'ii' }] });
	});
	it('continues across two separate tonicizations and stops at a sustained change of key', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7', 'E7', 'Am7', 'Dm7', 'G7', 'A7', 'Dmaj7', 'Em7', 'A7', 'Dmaj7']);
		const result = analyze(tune);
		const opening = result.contextualMajorRegions.find(r => r.key === 'C')!;
		expect(opening.secondaryDominants.map(event => event.targetDegree)).toEqual(['ii', 'vi']);
		expect(opening.duration).toEqual([7, 1]);
		expect(result.compatibleMajorRegions.filter(r => r.key === 'C').every(r =>
			![6, 10].some(index => r.segmentIndices.includes(index)))).toBe(true);
		expect(result.compatibleMajorRegions.some(r => r.key === 'D' && r.evidence.cadences.length)).toBe(true);
	});
	it('times the return at the chord entrance, independently of notation splits', () => {
		const held = passage(['Dm7', 'Fmaj7', 'G7']);
		held.sections[0].harmony.at(-1)!.duration = [2, 1];
		held.sections[0].bars = 7;
		const split = passage(['Dm7', 'Fmaj7', 'G7', 'G7', 'G7', 'G7']);
		const a = analyze(held).contextualMajorRegions[0];
		const b = analyze(split).contextualMajorRegions[0];
		expect(a).toMatchObject({ key: 'C', duration: [13, 2] });
		expect(b).toMatchObject({ key: a.key, duration: a.duration });
	});
	it.each([
		['B7', 'Em7', 'iii'], ['C7', 'Fmaj7', 'IV'], ['D7', 'G7', 'V'], ['E7', 'Am7', 'vi']
	])('explains %s resolving to %s as V/%s', (dominant, target, degree) => {
		const tail = target === 'Fmaj7' || target === 'G7' ? [target, 'Em7', 'Fmaj7', 'G7'] : [target, 'Fmaj7', 'G7'];
		expect(analyze(passage(tail, dominant)).contextualMajorRegions.find(r => r.key === 'C')?.secondaryDominants[0].targetDegree).toBe(degree);
	});
	it.each([
		['Em7', 'Fmaj7', 'G7'], // Does not resolve by fifth.
		['Dm7', 'Dm7', 'Dm7'], // Sustained destination, no return.
		['Dm7', 'Gm7', 'A7', 'Dm7'], // Genuine new minor context.
		['Dmaj7', 'Em7', 'A7'], // Genuine new major context.
		['Dm7', 'Abmaj7', 'G7'], // Unexplained chromatic interruption.
		['Dm7'], // Insufficient following evidence.
	])('does not smooth away an unsupported return: %j', (...tail) => {
		expect(analyze(passage(tail)).contextualMajorRegions).toEqual([]);
	});
	it.each(['A7alt', 'A7b9', 'Amaj7', 'A7/Ab'])('does not simplify unsupported chord evidence: %s', dominant => {
		expect(analyze(passage(['Dm7', 'Fmaj7', 'G7'], dominant)).contextualMajorRegions).toEqual([]);
	});
	it('requires established cadence evidence, not merely the song signature', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7']);
		tune.key = 'C';
		tune.sections[0].harmony[3] = harmonicSegmentFromSymbol('Fmaj7', [3, 2], [1, 2])!;
		expect(analyze(tune).contextualMajorRegions).toEqual([]);
	});
	it('does not bridge a gap or a section boundary', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7']);
		tune.sections[0].harmony[6].duration = [1, 4];
		expect(analyze(tune).contextualMajorRegions).toEqual([]);
		const split = passage(['Dm7', 'Fmaj7', 'G7']);
		const tail = split.sections[0].harmony.splice(6);
		split.sections[0].bars = 3;
		split.sections.push(section({ bars: 2, harmony: tail.map((s, i) => ({ ...s, startOffset: [i, 2] })) }));
		expect(analyze(split).contextualMajorRegions).toEqual([]);
	});
	it('does not classify a prolonged dominant as a brief event', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7']);
		tune.sections[0].bars += 1;
		tune.sections[0].harmony[6].duration = [3, 2];
		for (const s of tune.sections[0].harmony.slice(7)) s.startOffset = [s.startOffset[0] + 2, 2];
		expect(analyze(tune).contextualMajorRegions).toEqual([]);
	});
	it('coalesces split dominant notation and preserves original indices', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7']);
		const harmony = tune.sections[0].harmony;
		harmony[6].duration = [1, 4];
		harmony.splice(7, 0, harmonicSegmentFromSymbol('A7', [13, 4], [1, 4])!);
		harmony.reverse();
		expect(analyze(tune).contextualMajorRegions[0].secondaryDominants[0].segmentIndices).toEqual([4, 3]);
	});
	it('uses the declared meter for brevity and return timing', () => {
		const tune = passage(['Dm7', 'Fmaj7', 'G7']);
		tune.timeSignature = [3, 4];
		for (const s of tune.sections[0].harmony) {
			s.startOffset = [s.startOffset[0] * 3, s.startOffset[1] * 4];
			s.duration = [3, 8];
		}
		expect(fractionToFloat(analyze(tune).contextualMajorRegions[0].duration)).toBe(3.75);
	});
});
