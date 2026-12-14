import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { tuneKeyCenters, soloBarCenters, keyCenterBarSpan, keyCenterLabelStartsRow } from '$lib/tunes/key-centers';
import { INSTRUMENTS } from '$lib/types/instruments';
import { PITCH_CLASSES } from '$lib/types/music';
import { transposeTune } from '$lib/tunes/book-loader';
import { analyzeHarmony } from '$lib/tunes/harmonic-analysis';
import { flattenTune } from '$lib/tunes/flatten';
import { harmonicSegmentFromSymbol } from '$lib/tunes/segment-from-symbol';
import { section, sheet, seg, threeLaneSheet } from '../../helpers/tune-fixtures';
import { NOSTALGIA_CHANGES } from '../../fixtures/tunes/nostalgia-changes';
import { RHYTHM_CHANGES } from '$lib/data/tunes';
const autumn = sheet(JSON.parse(readFileSync('tests/fixtures/leadsheets/autumn-in-new-york.json', 'utf8')));

describe('relative major and minor centers', () => {
	const leaves = sheet(JSON.parse(readFileSync('tests/fixtures/leadsheets/pdf-vs-musescore/autumn-leaves.musescore-import.json', 'utf8')));
	it('follows the minor cadences across both endings and the closing descent in Autumn Leaves', () => {
		const display = tuneKeyCenters(leaves, INSTRUMENTS['tenor-sax']);
		expect(display.markers.map(m => [m.keyCenter!.label, m.timeRange!.start, m.timeRange!.end])).toEqual([
			['A major', 1, 5], ['F# minor', 5, 16], ['A major', 16, 20], ['F# minor', 20, 22],
			['E major', 22, 23], ['D major', 23, 24], ['F# minor', 24, 28]
		]);
		expect(display.readings.find(r => r.label === 'A major' && r.start === 5))
			.toMatchObject({ contextKey: 'E', visits: [1, 2] });
		expect(display.readings.find(r => r.label === 'E minor' && r.start === 22)).toMatchObject({ contextKey: 'C' });
		expect(display.readings.find(r => r.label === 'F# minor' && r.start === 22)).toMatchObject({ contextKey: 'D' });
		expect(display.legend.map(item => item.label)).not.toContain('E minor');
		const flat = flattenTune(leaves, { expandRepeats: true });
		const analysis = analyzeHarmony(flat, leaves, { cyclic: false });
		const passing = analysis.cornerstones.find(c => c.kind === 'minor-arrival' && c.localKey === 'D');
		expect(passing).toBeDefined();
		expect(analysis.reservedSegmentIndices).toEqual(expect.arrayContaining(passing!.segmentIndices));
	});
	it('requires a connected descent even when the same minor cadence returns', () => {
		for (const interruption of ['gap', 'unknown', 'different dominant']) {
			const tune = structuredClone(leaves);
			const changes = tune.sections.at(-1)!.harmony;
			const link = changes.findIndex(c => c.startOffset[0] / c.startOffset[1] === 11.75);
			if (interruption === 'gap') changes[link - 1].duration = [1, 2];
			if (interruption === 'unknown') changes[link].symbol = '???';
			if (interruption === 'different dominant') changes[link] = harmonicSegmentFromSymbol('Db7', [47, 4], [1, 4])!;
			const display = tuneKeyCenters(tune, INSTRUMENTS['tenor-sax']);
			expect(display.markers.some(m => m.keyCenter?.label === 'E minor' && m.timeRange?.start === 22)).toBe(true);
		}
	});
	it('recognizes both short ii–Vs without requiring another home cadence', () => {
		const tune = structuredClone(leaves);
		const part = tune.sections.at(-1)!;
		part.harmony = part.harmony.filter(c => c.startOffset[0] / c.startOffset[1] < 12);
		part.bars = 12;
		const display = tuneKeyCenters(tune, INSTRUMENTS['tenor-sax']);
		expect(display.markers.slice(-2).map(m => [m.keyCenter!.label, m.timeRange])).toEqual([
			['E major', { start: 22, end: 23 }], ['D major', { start: 23, end: 24 }]
		]);
	});
});

describe('key-center chart evidence', () => {
	it('exposes all three overlapping lanes as stable layout capacity', () => {
		const display = tuneKeyCenters(threeLaneSheet(), INSTRUMENTS.concert);
		expect(display.laneCount).toBe(3);
		expect(display.markers.some(marker => marker.keyCenter?.lane === 2 && marker.endBarExclusive === 5)).toBe(true);
	});
	it('fills a solo bar with its longest reading and breaks equal coverage by primary lane', () => {
		const display = tuneKeyCenters(threeLaneSheet(), INSTRUMENTS.concert);
		const primary = { ...display.markers[0], startBar:0, endBarExclusive:2, timeRange:{start:0, end:1.25} };
		const other = { ...display.markers[1], startBar:0, endBarExclusive:2, timeRange:{start:0, end:2},
			keyCenter:{ ...display.markers[1].keyCenter!, lane:1 } };
		const chosen = soloBarCenters([other, primary], 1);
		expect([...chosen.values()]).toEqual([primary, other]);
	});
	it('labels the first fitting span on desktop, mobile and section rows after a narrow entrance', () => {
		const marker = { id: 'late-center', startBar: 0, endBarExclusive: 7, status: 'upcoming' as const, timeRange: { start: .75, end: 6.25 } };
		expect([0, 1, 2, 3].map(bar => keyCenterLabelStartsRow(marker, bar, 0, 1))).toEqual([false, true, false, false]);
		expect(keyCenterLabelStartsRow(marker, 2, 2, 1)).toBe(true);
		expect(keyCenterLabelStartsRow(marker, 4, 4, 1)).toBe(true);
		expect(keyCenterLabelStartsRow(marker, 5, 5, 1)).toBe(true);
		expect(keyCenterLabelStartsRow(marker, 6, 6, 1)).toBe(false);
	});
	it('finds several local centers in the stored All the Things You Are chart', () => {
		const tune = sheet(JSON.parse(readFileSync('tests/fixtures/leadsheets/pdf-vs-musescore/all-the-things-you-are.musescore-import.json', 'utf8')));
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.legend.length).toBeGreaterThan(3);
		expect(display.readings.some(r => r.key !== tune.key && r.reason.includes('progression center'))).toBe(true);
	});
	it('keeps Autumn in G through bar 6 while retaining its tonicization and cornerstone practice boundaries', () => {
		const before = structuredClone(autumn);
		const display = tuneKeyCenters(autumn, INSTRUMENTS['tenor-sax']);
		const major = display.markers.find(m => m.keyCenter?.label === 'G major' && m.timeRange?.start === 0)!;
		expect(major.timeRange?.end).toBe(6);
		expect(display.markers.some(m => m.keyCenter?.label === 'A minor' && m.timeRange?.start === 3)).toBe(false);
		expect(display.readings.find(r => r.label === 'A minor' && r.start === 3)).toMatchObject({ contextKey: 'F', reason: expect.stringContaining('V/ii') });
		expect(display.markers.some(m => m.keyCenter?.label === 'A minor' && m.timeRange?.start === 6)).toBe(true);
		expect(keyCenterBarSpan(major, 3, 1)).toEqual({ left: 0, width: 100 });
		expect(analyzeHarmony(flattenTune(autumn), autumn, { reservationScope: 'form' }).majorRegions[0].duration).toEqual([3, 1]);
		expect(autumn).toEqual(before);
	});
	it.each(PITCH_CLASSES)('preserves analysis boundaries when transposing the tune to %s', key => {
		const display = tuneKeyCenters(transposeTune(autumn, key), INSTRUMENTS.concert);
		expect(display.markers.some(m => m.keyCenter?.label === `${key} major` && m.timeRange?.start === 0 && m.timeRange.end === 6)).toBe(true);
	});
	it.each([false, true])('splits Autumn’s bar 16 at the E7 entrance (solo=%s)', solo => {
		const display = tuneKeyCenters(autumn, INSTRUMENTS['tenor-sax'], { solo });
		const nearby = display.markers.filter(m => m.timeRange!.start < 16.5 && m.timeRange!.end > 15);
		expect(nearby.map(m => [m.keyCenter!.label, m.timeRange])).toEqual([
			['D major', { start: 13, end: 15.5 }], ['G major', { start: 15.5, end: 19.5 }]
		]);
		expect(display.readings.find(r => r.label === 'G major' && r.start === 15.5)?.reason).toContain('V/ii');
		expect(display.readings.some(r => r.label === 'A minor' && r.start === 15)).toBe(true);
	});
	it('shows a cadenced C center across a shorter F-compatible passage and retains the F reading', () => {
		const symbols = ['C6', 'F6', 'C6', 'G7', 'Cmaj7'];
		const tune = sheet({ key: 'F', sections: [section({ bars: 5,
			harmony: symbols.map((symbol, i) => harmonicSegmentFromSymbol(symbol, [i, 1], [1, 1])!) })] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.markers.map(marker => marker.keyCenter?.label)).toEqual(['C major']);
		expect(display.markers[0].timeRange).toEqual({ start: 0, end: 5 });
		expect(display.readings.find(reading => reading.key === 'F')).toMatchObject({ start: 0, end: 3, contextKey: 'C' });
	});
	it('keeps competing compatible collections instead of forcing the tune signature', () => {
		const tune = sheet({ key: 'D', sections: [section({ bars: 2, harmony: [seg('C', 'maj6', [0, 1], [1, 1]), seg('F', 'maj6', [1, 1], [1, 1])] })] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.legend.map(l => l.label).sort()).toEqual(['C major', 'F major']);
		expect(display.markers.map(m => m.keyCenter?.lane)).toEqual([0, 1]);
		expect(display.readings.every(r => r.reason.includes('other readings'))).toBe(true);
	});
	it('subordinates a brief V/IV collection too, retaining its evidence and repeated visits', () => {
		const symbols = ['Dm7', 'Em7', 'Fmaj7', 'G7', 'Cmaj7', 'Em7', 'C7', 'Fmaj7', 'Em7', 'G7'];
		const tune = sheet({ sections: [section({ bars: 5, repeatStart: true, repeatEnd: true,
			harmony: symbols.map((symbol, i) => harmonicSegmentFromSymbol(symbol, [i, 2], [1, 2])!) })] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.markers.map(m => m.keyCenter?.label)).toEqual(['C major']);
		expect(display.markers[0].timeRange).toEqual({ start: 0, end: 5 });
		expect(display.readings.find(r => r.key === 'F')).toMatchObject({ contextKey: 'C', visits: [1, 2] });
	});
	it('does not invent a key from an isolated chord, unknown symbol, or malformed timeline', () => {
		for (const harmony of [[seg('C', 'maj7', [0, 1], [2, 1])],
			[seg('C', 'maj7', [0, 1], [1, 1], 'unknown'), seg('F', 'maj7', [1, 1], [1, 1])],
			[seg('C', 'maj7', [0, 1], [2, 1]), seg('F', 'maj7', [1, 1], [1, 1])]]) {
			expect(tuneKeyCenters(sheet({ sections: [section({ bars: 2, harmony })] }), INSTRUMENTS.concert).markers).toEqual([]);
		}
	});
	it('projects second-ending cadences without painting the skipped first ending', () => {
		const tune = sheet({ sections: [
			section({ bars: 1, repeatStart: true, harmony: [seg('D', 'min7', [0, 1], [1, 2]), seg('G', '7', [1, 2], [1, 2])] }),
			section({ bars: 1, ending: 1, repeatEnd: true, harmony: [seg('Db', 'maj7', [0, 1], [1, 1])] }),
			section({ bars: 1, ending: 2, harmony: [seg('C', 'maj7', [0, 1], [1, 1])] })
		] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		const c = display.markers.filter(m => m.keyCenter?.label === 'C major');
		expect(c.map(m => m.timeRange)).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
		expect(display.readings.some(r => r.start === 0 && r.repeated && r.visits.includes(2))).toBe(true);
	});
	it('combines duplicate repeat coverage while retaining both visits and competing readings', () => {
		const tune = sheet({ sections: [section({ bars: 2, repeatStart: true, repeatEnd: true,
			harmony: [seg('C', 'maj6', [0, 1], [1, 1]), seg('F', 'maj6', [1, 1], [1, 1])] })] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.markers).toHaveLength(2);
		expect(display.readings).toHaveLength(2);
		expect(display.readings.every(r => r.repeated && r.visits.join(',') === '1,2')).toBe(true);
	});
	it('keeps gaps, partial bars and 3/4 timing exact', () => {
		const tune = sheet({ timeSignature: [3, 4], sections: [section({ bars: 4, harmony: [
			seg('C', 'maj7', [1, 4], [1, 2]), seg('F', 'maj7', [3, 4], [1, 2]),
			seg('C', 'maj7', [2, 1], [1, 2]), seg('F', 'maj7', [5, 2], [1, 2])
		] })] });
		const c = tuneKeyCenters(tune, INSTRUMENTS.concert).markers.filter(m => m.keyCenter?.label === 'C major');
		expect(c.map(m => m.timeRange)).toEqual([{ start: .25, end: 1.25 }, { start: 2, end: 3 }]);
		expect(keyCenterBarSpan(c[0], 1, .75)).toEqual({ left: 0, width: 2 / 3 * 100 });
	});
	it('uses the solo form without painting an omitted section between ii–V and I', () => {
		const tune = sheet({ sections: [
			section({ bars: 1, harmony: [seg('D', 'min7', [0, 1], [1, 2]), seg('G', '7', [1, 2], [1, 2])] }),
			section({ bars: 1, omitFromSolos: true, harmony: [seg('Db', 'maj7', [0, 1], [1, 1])] }),
			section({ bars: 1, harmony: [seg('C', 'maj7', [0, 1], [1, 1])] })
		] });
		// The ii–V already implies C; only the solo form reaches its later tonic.
		expect(tuneKeyCenters(tune, INSTRUMENTS.concert).markers.map(m => m.timeRange)).toEqual([{ start: 0, end: 1 }]);
		expect(tuneKeyCenters(tune, INSTRUMENTS.concert).readings[0].reason).toContain('implied progression center');
		const solo = tuneKeyCenters(tune, INSTRUMENTS.concert, { solo: true });
		expect(solo.markers.map(m => m.timeRange)).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
		expect(solo.legend.map(l => l.label)).toEqual(['C major']);
	});
	it('labels the first full bar after a pickup without treating its silent prefix as harmony', () => {
		const tune = sheet({ sections: [section({ label: '', bars: 1, pickupLength: [1, 4],
			notes: [{ pitch: 60, offset: [3, 4], duration: [1, 4] }], harmony: [] }),
			section({ bars: 2, harmony: [seg('C', 'maj7', [0, 1], [1, 1]), seg('F', 'maj7', [1, 1], [1, 1])] })] });
		const display = tuneKeyCenters(tune, INSTRUMENTS.concert);
		expect(display.markers.every(m => m.timeRange?.start === 1)).toBe(true);
		expect(display.readings[0].rangeLabel).toBe('Bar 1, beat 1 → Bar 2 end');
		expect(tuneKeyCenters(tune, INSTRUMENTS.concert, { solo: true }).markers).toEqual(display.markers);
	});
});


describe('a vamp blues shows its tonic — 2026-12-12', () => {
	it('rails the I7 bVII7 bars as the written blues key on tenor', () => {
		const display = tuneKeyCenters(NOSTALGIA_CHANGES, INSTRUMENTS['tenor-sax']);
		const blues = display.markers.filter(m => m.keyCenter?.label === 'G blues').map(m => m.timeRange);
		expect(blues).toEqual([{ start: 0, end: 4 }, { start: 6, end: 8 }]);
	});
});


describe('a chain of ii-Vs is not a row of minor keys — 2026-12-12', () => {
	// Written E-7 A7 | D-7 G7 | C-7 F7 on tenor: each ii-V lands on a minor
	// chord, and each of those is the ii of the next ii-V, not somewhere the
	// tune arrives. The rail read "D minor", "C minor" where a player reads
	// ii-V in D, in C, in Bb.
	/** The key-center rail as [label, start, end] rows. */
	const rail = (tune: Parameters<typeof tuneKeyCenters>[0], instrument = INSTRUMENTS['tenor-sax']) =>
		tuneKeyCenters(tune, instrument).markers.map(m => [m.keyCenter!.label, m.timeRange!.start, m.timeRange!.end]);

	it('rails each ii-V of the chain as the major key it points to', () => {
		expect(rail(NOSTALGIA_CHANGES)).toEqual([
			['G blues', 0, 4],
			['Ab major', 4, 6],
			['G blues', 6, 8],
			['D major', 8, 9],
			['C major', 9, 10],
			['Bb major', 10, 11]
		]);
	});

	it('keeps the minor reading as evidence, under the ii-V it leads into', () => {
		const display = tuneKeyCenters(NOSTALGIA_CHANGES, INSTRUMENTS['tenor-sax']);
		// Concert: D-7 G7 lands on C-7, the ii of the ii-V into Bb.
		expect(display.readings.find(r => r.label === 'D minor' && r.start === 8)).toMatchObject({
			contextKey: 'Bb',
			reason: expect.stringContaining('ii of the next ii–V')
		});
		expect(display.legend.map(entry => entry.label)).not.toContain('D minor');
	});

	it('leaves a iii-VI-ii-V-I alone: there the ii is tonicized on the way home', () => {
		// D-7 G7 | C-7 F7 | Bb: the next ii-V RESOLVES, so C-7 is the ii of the
		// home key and G7 is V/ii. Rhythm Changes bars 3-4 go on to F-7 Bb7
		// instead, but C-7 F7 still points at Bb, the tune's key. The first
		// forms of this rule turned its "C minor" into "C major".
		const home = sheet({ key: 'Bb', sections: [section({ bars: 4, harmony: [
			seg('D', 'min7', [0, 1], [1, 2]), seg('G', '7', [1, 2], [1, 2]),
			seg('C', 'min7', [1, 1], [1, 2]), seg('F', '7', [3, 2], [1, 2]), seg('Bb', 'maj7', [2, 1], [2, 1])
		] })] });
		const labels = rail(home, INSTRUMENTS.concert).map(([label]) => label);
		expect(labels).toContain('C minor');
		expect(labels).not.toContain('C major');
		const curated = rail(RHYTHM_CHANGES, INSTRUMENTS.concert);
		expect(curated.filter(([label]) => label === 'C minor').map(([, start, end]) => [start, end]))
			.toEqual([[2, 3.5], [6, 7.5], [20, 21.5]]);
		expect(curated.map(([label]) => label)).not.toContain('C major');
	});

	it('still rails a minor chord the tune stays on', () => {
		// D-7 G7 | C-7 held two bars: nothing follows it as a ii-V, so it arrived.
		const held = sheet({ key: 'F', sections: [section({ bars: 3, harmony: [
			seg('D', 'min7', [0, 1], [1, 2]), seg('G', '7', [1, 2], [1, 2]), seg('C', 'min7', [1, 1], [2, 1])
		] })] });
		expect(rail(held, INSTRUMENTS.concert)).toEqual([['C minor', 0, 3]]);
	});
});
