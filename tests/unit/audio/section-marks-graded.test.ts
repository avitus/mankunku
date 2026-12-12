import { describe, expect, it } from 'vitest';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { SECTION_MARKS, SIZED_SETUPS, type SectionMarkSize } from '$lib/audio/backing-drum-phrases';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildPerformanceForm } from '$lib/audio/performance-form';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { describeMusicianDecisions } from '$lib/musicality/musician-decisions';
import type { BackingStyle } from '$lib/types/instruments';
import type { HarmonicSegment, PitchClass } from '$lib/types/music';

/**
 * A 32-bar AABA whose A sections open on the same chords and whose bridge does not, played as
 * three choruses: head, solo, head. The second A is a separate authored section, so the band
 * can only tell that it repeats the first by its chords.
 */
const A: PitchClass[] = ['Bb', 'G', 'C', 'F', 'Bb', 'G', 'C', 'F'], B: PitchClass[] = ['D', 'D', 'G', 'G', 'C', 'C', 'F', 'F'];
const CHORUS = [...A, ...A, ...B, ...A];
const harmony: HarmonicSegment[] = Array.from({ length: 96 }, (_, bar) => ({
	chord: { root: CHORUS[bar % 32], quality: '7' }, scaleId: 'major.ionian', startOffset: [bar, 1], duration: [1, 1]
}));
const sectionMap = Array.from({ length: 12 }, (_, i) => ({ sourceSection: i % 4, barOffset: i * 8 }));
const choruses = (['head', 'solo', 'head'] as const).map((role, i) => ({ role, startBar: i * 32, endBarExclusive: (i + 1) * 32 }));
const STYLES = Object.keys(BACKING_STYLES) as BackingStyle[];
const SEEDS = Array.from({ length: 12 }, (_, seed) => seed + 1);

function band(style: BackingStyle, seed: number, marks: true | 'graded' | undefined, extra: { formLoops?: true; map?: typeof sectionMap; bars?: number } = {}) {
	const bars = extra.bars ?? 96;
	return createRollingBacking(harmony.slice(0, bars), BACKING_STYLES[style], {
		phraseId: `graded-marks-${seed}`, tempo: style === 'ballad' ? 84 : 160, ppq: 192, beatsPerBar: 4, swing: BACKING_STYLES[style].defaultSwing,
		sectionMap: (extra.map ?? sectionMap).filter(entry => entry.barOffset < bars),
		performanceForm: buildPerformanceForm({ totalBars: bars, sectionMap: (extra.map ?? sectionMap).filter(entry => entry.barOffset < bars),
			choruses: choruses.filter(pass => pass.startBar < bars) }),
		ensemble: {}
	}, { ...releasedBackingOptions('piano', seed), sectionMarks: marks, ...(extra.formLoops ? { formLoops: true as const } : {}) });
}
function take(definition: ReturnType<typeof band>): RollingBackingBar[] {
	const played: RollingBackingBar[] = [];
	let checkpoint: RollingBackingCheckpoint | undefined;
	for (let i = 0; i < definition.totalBars; i++) {
		const bar = advanceRollingBacking(definition, checkpoint);
		checkpoint = bar.checkpoint;
		played.push(bar);
	}
	return played;
}
/** Zero-based index of a played bar. */
const at = (bar: RollingBackingBar) => Math.round(bar.startTick / (4 * 192));
const trace = (bar: RollingBackingBar) => bar.ensembleDevelopment.drumPhrases[0];
const beatOf = (bar: RollingBackingBar, event: RollingBackingBar['drumEvents'][number]) => event.absBeat - at(bar) * 4;
const snares = (bar: RollingBackingBar) => bar.drumEvents.filter(event => event.role === 'commentary' && event.drum === 'snare')
	.map(event => [Number(beatOf(bar, event).toFixed(4)), Number(event.velocity.toFixed(4))]);
const figure = (style: BackingStyle, size: SectionMarkSize) => SECTION_MARKS[style][size].map(hit => [Number(hit.beatOffset.toFixed(4)), hit.velocity]);
/** The size each section end of the form should carry: A→A, A→B, B→A, then the next chorus. */
const expected = (bar: number): SectionMarkSize | undefined => bar === 95 ? undefined : bar % 32 === 7 ? 'tap' : bar % 32 === 31 ? 'top' : 'turn';
const ends = Array.from({ length: 12 }, (_, i) => i * 8 + 7);

describe('the graded section marks', () => {
	it('is not the released band: the released options still play the two Swing taps and nothing in the other styles', () => {
		expect(band('swing', 1, true).sectionMarksVersion).toBe(1);
		for (const style of STYLES) {
			expect(createRollingBacking(harmony, BACKING_STYLES[style], { phraseId: 'released', tempo: 160, ppq: 192, beatsPerBar: 4, swing: 0.62,
				sectionMap, ensemble: {} }, releasedBackingOptions('piano', 1)).sectionMarksVersion).toBe(style === 'swing' ? 1 : undefined);
			expect(band(style, 1, 'graded').sectionMarksVersion).toBe(2);
			expect(band(style, 1, 'graded').sectionMarksWrap).toBeUndefined();
		}
	});

	it.each(STYLES)('sizes every %s mark by where the section leads: a repeat, a different section, or the next chorus', style => {
		const sizes = new Set<string>();
		for (const seed of SEEDS) {
			const played = take(band(style, seed, 'graded'));
			for (const bar of played) {
				const mark = trace(bar).sectionMark;
				if (!ends.includes(at(bar))) { expect(mark, `seed ${seed} bar ${at(bar) + 1}`).toBeUndefined(); continue; }
				const setUp = trace(bar).commentary.transform === 'setup' && bar.drumEvents.some(event => event.role === 'commentary' && beatOf(bar, event) >= 2);
				// A bar that already holds a set-up keeps it. Every other section end carries the size its boundary earns.
				expect(mark, `seed ${seed} bar ${at(bar) + 1}`).toBe(setUp ? undefined : expected(at(bar)));
				if (!mark || mark === true) continue;
				sizes.add(mark);
				// Every stroke of the mark is one of its figure's, at the figure's strength.
				const strokes = figure(style, mark);
				const played = snares(bar).filter(([beat]) => strokes.some(([at]) => at === beat));
				expect(played.length, `seed ${seed} bar ${at(bar) + 1}`).toBeGreaterThanOrEqual(Math.min(2, strokes.length - 1));
				for (const stroke of strokes) {
					const sounding = bar.drumEvents.filter(event => Math.abs(beatOf(bar, event) - stroke[0]) < 1e-3 && ['snare', 'crossstick'].includes(event.drum));
					// One hand, one stroke: nothing else of the left hand sounds on a marked eighth.
					expect(sounding.length, `seed ${seed} bar ${at(bar) + 1} beat ${stroke[0]}`).toBeLessThanOrEqual(1);
				}
			}
		}
		expect([...sizes].sort()).toEqual(['tap', 'top', 'turn']);
	});

	it('grows from two strokes to three to four, and stays softer than the set-up a driving soloist earns', () => {
		for (const style of STYLES) {
			const { tap, turn, top } = SECTION_MARKS[style];
			expect([tap.length, turn.length, top.length]).toEqual([2, 3, 4]);
			for (const size of [tap, turn, top]) {
				expect(size.every(hit => hit.drum === 'snare' && hit.beatOffset >= 2 && hit.beatOffset < 4)).toBe(true);
				// Each figure rises into the bar line and ends on the last eighth or triplet of the bar.
				expect(size.at(-1)!.velocity).toBe(Math.max(...size.map(hit => hit.velocity)));
				expect(size.at(-1)!.beatOffset).toBeGreaterThanOrEqual(3.5);
				expect(Math.max(...size.map(hit => hit.velocity))).toBeLessThan(Math.max(...SIZED_SETUPS.full.map(hit => hit.velocity)));
			}
		}
		expect(SECTION_MARKS.swing.tap).toBe(SIZED_SETUPS.pickup);
		expect(SECTION_MARKS.ballad.turn.map(hit => Number((hit.beatOffset % 1).toFixed(3)))).toEqual([0, 0.333, 0.667]);
	});

	it('changes nothing but the drummer’s strokes in the marked bars', () => {
		for (const style of STYLES) for (const seed of SEEDS.slice(0, 4)) {
			const graded = take(band(style, seed, 'graded')), plain = take(band(style, seed, undefined));
			for (const [i, bar] of graded.entries()) {
				expect(JSON.stringify([bar.bassEvents, bar.compEvents, bar.ensemblePlan]), `${style} seed ${seed} bar ${i + 1}`)
					.toBe(JSON.stringify([plain[i].bassEvents, plain[i].compEvents, plain[i].ensemblePlan]));
				const mark = trace(bar).sectionMark;
				const key = (event: RollingBackingBar['drumEvents'][number]) => `${event.drum}@${event.time}/${event.velocity}`;
				if (!mark) { expect(bar.drumEvents.map(key)).toEqual(plain[i].drumEvents.map(key)); continue; }
				const added = bar.drumEvents.filter(event => !plain[i].drumEvents.some(other => key(other) === key(event)));
				const removed = plain[i].drumEvents.filter(event => !bar.drumEvents.some(other => key(other) === key(event)));
				expect(added.every(event => event.drum === 'snare' && event.role === 'commentary')).toBe(true);
				// Only Bossa keeps time in the marking hand, so only its rim clicks give way, and only on a marked eighth.
				expect(removed.every(event => style === 'bossa-nova' && event.drum === 'crossstick' &&
					added.some(stroke => Math.abs(stroke.absBeat - event.absBeat) < 1e-3))).toBe(true);
			}
		}
	});

	it('gives way in Bossa: a rim click on a marked eighth is replaced, and the rest of the clave stays', () => {
		let replaced = 0, kept = 0;
		for (const seed of SEEDS) {
			const graded = take(band('bossa-nova', seed, 'graded')), plain = take(band('bossa-nova', seed, undefined));
			for (const [i, bar] of graded.entries()) {
				if (!trace(bar).sectionMark) continue;
				const clicks = (played: RollingBackingBar) => played.drumEvents.filter(event => event.drum === 'crossstick').map(event => beatOf(played, event));
				replaced += clicks(plain[i]).length - clicks(bar).length;
				kept += clicks(bar).length;
				expect(clicks(bar).every(beat => clicks(plain[i]).includes(beat))).toBe(true);
			}
		}
		expect(replaced).toBeGreaterThan(0);
		expect(kept).toBeGreaterThan(0);
	});

	it('treats a first or second ending as part of the section it ends', () => {
		// Each A is six bars and a two-bar ending, as a chart with first and second endings is engraved.
		const map = [0, 6, 8, 14, 16, 24].map((barOffset, sourceSection) => ({ sourceSection, barOffset }));
		for (const seed of SEEDS) {
			const played = take(band('swing', seed, 'graded', { map, bars: 32 }));
			const size = (bar: number) => trace(played[bar]).sectionMark;
			const setUp = (bar: number) => trace(played[bar]).commentary.transform === 'setup';
			// Bars 6 and 14 lead into a two-bar ending, which is not a new section.
			expect([size(5), size(13)]).toEqual([undefined, undefined]);
			// Bar 8 ends the first A and leads into the second: a repeat, although the ending is its own authored section.
			if (!setUp(7)) expect(size(7)).toBe('tap');
			if (!setUp(15)) expect(size(15)).toBe('turn');
			if (!setUp(23)) expect(size(23)).toBe('turn');
		}
	});

	it('marks the last bar as the top of the form only when the form is played round and round', () => {
		let tops = 0;
		for (const style of STYLES) for (const seed of SEEDS) {
			const looped = take(band(style, seed, 'graded', { formLoops: true, bars: 32 }));
			const once = take(band(style, seed, 'graded', { bars: 32 }));
			expect(band(style, seed, 'graded', { formLoops: true, bars: 32 }).sectionMarksWrap).toBe(true);
			expect(trace(once[31]).sectionMark).toBeUndefined();
			const setUp = trace(looped[31]).commentary.transform === 'setup' && looped[31].drumEvents.some(event => event.role === 'commentary' && beatOf(looped[31], event) >= 2);
			expect(trace(looped[31]).sectionMark).toBe(setUp ? undefined : 'top');
			if (!setUp) tops++;
			// The loop changes the last bar alone.
			for (let bar = 0; bar < 31; bar++) expect(looped[bar].drumEvents.map(event => `${event.drum}@${event.time}`)).toEqual(once[bar].drumEvents.map(event => `${event.drum}@${event.time}`));
		}
		expect(tops).toBeGreaterThan(STYLES.length * SEEDS.length / 2);
	});

	it('leaves the released two taps alone when a form loops', () => {
		for (const seed of SEEDS.slice(0, 4)) {
			const looped = band('swing', seed, true, { formLoops: true, bars: 32 }), once = band('swing', seed, true, { bars: 32 });
			expect(looped.sectionMarksWrap).toBeUndefined();
			expect(JSON.stringify(take(looped).map(bar => [bar.bassEvents, bar.compEvents, bar.drumEvents])))
				.toBe(JSON.stringify(take(once).map(bar => [bar.bassEvents, bar.compEvents, bar.drumEvents])));
		}
	});

	it('names each size on the drummer’s card, and only in a bar that holds it', () => {
		const names: Record<SectionMarkSize, string> = { tap: 'Short fill into the repeat', turn: 'Short fill into a new section', top: 'Short fill into the top of the form' };
		const seen = new Set<string>();
		for (const style of STYLES) {
			const definition = band(style, 3, 'graded');
			const played = take(definition);
			const generated = { bassEvents: played.flatMap(bar => bar.bassEvents), compEvents: played.flatMap(bar => bar.compEvents),
				drumEvents: played.flatMap(bar => bar.drumEvents),
				ensemblePlan: { version: 1 as const, bars: played.flatMap(bar => bar.ensemblePlan.bars), trace: played.flatMap(bar => bar.ensemblePlan.trace) },
				ensembleDevelopment: { version: 1 as const, pianoMotifs: [], bassTurnarounds: [], drumPhrases: played.map(trace) } };
			for (const bar of played) {
				const card = describeMusicianDecisions(generated, { barIndex: at(bar), ppq: 192, beatsPerBar: 4, style, orchestration: 'coordinated' })[2];
				const mark = trace(bar).sectionMark;
				if (mark && mark !== true) {
					expect(card.action, `${style} bar ${at(bar) + 1}`).toBe(names[mark]);
					expect(card.detail).toMatch(/^(Two|Three|Four) soft taps before the bar line/);
					seen.add(mark);
				} else expect(Object.values(names)).not.toContain(card.action);
			}
		}
		expect([...seen].sort()).toEqual(['tap', 'top', 'turn']);
	});
});
