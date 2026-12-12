import { describe, expect, it } from 'vitest';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { SECTION_MARKS } from '$lib/audio/backing-drum-phrases';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { resolveBackingSwing } from '$lib/audio/backing-generation';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { latestListeningGuide, listeningGuides } from '$lib/musicality/listening-cues';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { listeningScoreBars } from '$lib/musicality/listening-score';
import { tuneToAbc } from '$lib/music/tune-notation';
import { suggestBarsPerLine } from '$lib/music/chart-layout';
import { fractionToFloat } from '$lib/music/intervals';
import { SECTION_MARK_GUIDES, isSectionMarkGuide, type SectionMarkGuideId } from '$lib/musicality/section-mark-guides';

const IDS = Object.keys(SECTION_MARK_GUIDES) as SectionMarkGuideId[];
const SIZE = { 'Two taps': 'tap', 'Three taps': 'turn', 'Four taps': 'top' } as const;

/** The take a guide plays: the band under review, or the released band on the same tune, style, tempo and seed. */
function take(id: SectionMarkGuideId, graded: boolean): RollingBackingBar[] {
	const guide = SECTION_MARK_GUIDES[id];
	const { phrase } = buildListeningTuneSession({ tuneId: guide.tuneId, soloChoruses: guide.solos, ...('key' in guide ? { key: guide.key } : {}) });
	const style = BACKING_STYLES[guide.style];
	// The same call the listening player makes.
	const definition = createRollingBacking(phrase.harmony, style, { phraseId: phrase.id, tempo: guide.tempo, ppq: 192, beatsPerBar: 4,
		swing: resolveBackingSwing(0.62, style, guide.tempo), sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} },
	{ ...releasedBackingOptions('piano', guide.seed), ...(graded ? { sectionMarks: 'graded' as const } : {}) });
	const played: RollingBackingBar[] = [];
	let checkpoint: RollingBackingCheckpoint | undefined;
	for (let i = 0; i < definition.totalBars; i++) {
		const bar = advanceRollingBacking(definition, checkpoint);
		checkpoint = bar.checkpoint;
		played.push(bar);
	}
	return played;
}
const trace = (bar: RollingBackingBar) => bar.ensembleDevelopment.drumPhrases[0];
const snareBeats = (bar: RollingBackingBar, index: number) => bar.drumEvents.filter(event => event.role === 'commentary' && event.drum === 'snare')
	.map(event => Number((event.absBeat - index * 4).toFixed(3)));

describe('the section-mark listening guides', () => {
	it('offers one guide per style, and is no longer the guide the desk opens first', () => {
		expect(latestListeningGuide).not.toBe('marks-swing');
		expect(Object.keys(listeningGuides)).toContain('marks-swing');
		expect(IDS.map(id => SECTION_MARK_GUIDES[id].style).sort()).toEqual(Object.keys(BACKING_STYLES).sort());
		expect(isSectionMarkGuide('soloist-setups')).toBe(false);
		for (const id of IDS) expect(isSectionMarkGuide(id)).toBe(true);
	});

	it.each(IDS)('%s cues exactly what the drummer plays at each section end', id => {
		const style = SECTION_MARK_GUIDES[id].style;
		const played = take(id, true), cues = listeningGuides[id];
		const sizes = new Set<string>();
		for (const cue of cues) {
			const bar = played[cue.first - 1], mark = trace(bar).sectionMark;
			expect(cue.last).toBe(cue.first);
			expect(cue.note.length).toBeLessThanOrEqual(15);
			if (cue.note === 'Bigger fill') {
				// The bar already holds a set-up, a bigger fill, so nothing is added.
				expect(mark, `bar ${cue.first}`).toBeUndefined();
				expect(trace(bar).commentary.transform, `bar ${cue.first}`).toBe('setup');
				continue;
			}
			const size = SIZE[cue.note as keyof typeof SIZE];
			expect(mark, `bar ${cue.first}`).toBe(size);
			sizes.add(size);
			// The cue counts the taps: a snare stroke sounds on every eighth or triplet of the figure.
			const beats = snareBeats(bar, cue.first - 1);
			for (const stroke of SECTION_MARKS[style][size]) expect(beats, `bar ${cue.first}`).toContain(Number(stroke.beatOffset.toFixed(3)));
		}
		// No mark goes uncued.
		for (const [index, bar] of played.entries()) {
			if (trace(bar).sectionMark) expect(cues.some(cue => cue.first === index + 1), `bar ${index + 1}`).toBe(true);
		}
		expect(sizes.size).toBeGreaterThanOrEqual(id === 'marks-swing' ? 3 : id === 'marks-straight' ? 1 : 2);
	});

	it('compares each guide with the released band: two taps in Swing, no mark in the other styles', () => {
		for (const id of IDS) {
			const released = take(id, false), graded = take(id, true);
			const marked = graded.flatMap((bar, index) => trace(bar).sectionMark ? [index] : []);
			expect(marked.length).toBeGreaterThanOrEqual(3);
			if (id === 'marks-swing') {
				expect(released.flatMap((bar, index) => trace(bar).sectionMark ? [index] : [])).toEqual(marked);
				for (const index of marked) {
					expect(trace(released[index]).sectionMark).toBe(true);
					expect(snareBeats(released[index], index).filter(beat => beat >= 3)).toEqual([3, 3.5]);
				}
			} else expect(released.every(bar => !trace(bar).sectionMark)).toBe(true);
			// The two bands differ in the marked bars' drums and nowhere else.
			for (const [index, bar] of graded.entries()) {
				const same = JSON.stringify(bar.drumEvents) === JSON.stringify(released[index].drumEvents);
				if (!marked.includes(index)) expect(same, `${id} bar ${index + 1}`).toBe(true);
				expect(JSON.stringify([bar.bassEvents, bar.compEvents])).toBe(JSON.stringify([released[index].bassEvents, released[index].compEvents]));
			}
		}
	});
});

describe('the whole-take score a section-mark guide is read from', () => {
	it.each(IDS)('%s writes out every bar of the take in order, so each cue has its own bar on the page', id => {
		const guide = SECTION_MARK_GUIDES[id];
		const options = { tuneId: guide.tuneId, soloChoruses: guide.solos, ...('key' in guide ? { key: guide.key } : {}) };
		const session = buildListeningTuneSession({ ...options, fullScore: true });
		const plain = buildListeningTuneSession(options);
		// The option changes the page, not the music.
		expect(plain.performedScore).toBeUndefined();
		expect(JSON.stringify(session.phrase)).toBe(JSON.stringify(plain.phrase));
		const score = session.performedScore!, total = session.phrase.performanceForm.totalBars;
		expect(score.sections.reduce((bars, section) => bars + section.bars, 0)).toBe(total);
		expect(listeningScoreBars(session)).toEqual(Array.from({ length: total }, (_, bar) => bar));
		expect(score.sections.every(section => !section.repeatStart && !section.repeatEnd && !section.ending)).toBe(true);
		let startBar = 0;
		for (const section of score.sections) {
			// The chords of each written section are the chords the band plays in those bars, cut at its edges.
			let cursor = 0;
			for (const segment of section.harmony) {
				expect(fractionToFloat(segment.startOffset)).toBeCloseTo(cursor, 9);
				const sounding = session.phrase.harmony.find(played => {
					const at = fractionToFloat(played.startOffset);
					return at <= startBar + cursor + 1e-9 && at + fractionToFloat(played.duration) > startBar + cursor + 1e-9;
				})!;
				expect([segment.chord.root, segment.chord.quality]).toEqual([sounding.chord.root, sounding.chord.quality]);
				cursor += fractionToFloat(segment.duration);
			}
			expect(cursor).toBeCloseTo(section.bars, 9);
			for (const note of section.notes) expect(fractionToFloat(note.offset)).toBeLessThan(section.bars);
			startBar += section.bars;
		}
		// The melody is written in the heads and nowhere in the solo.
		expect(score.sections.reduce((notes, section) => notes + section.notes.length, 0)).toBe(session.phrase.notes.length);
		const labels = score.sections.map(section => section.label).filter(Boolean);
		expect(labels[0]).toMatch(/^Head in/);
		expect(labels.some(label => label.startsWith('Solo'))).toBe(true);
		expect(labels.at(-1)).toMatch(/^Head out/);
		for (const cue of listeningGuides[id]) expect(cue.first).toBeLessThanOrEqual(total);
		// Endings are folded into their sections, so every section fills whole lines of four bars.
		expect(score.sections.every(section => section.bars % 4 === 0)).toBe(true);
		expect(suggestBarsPerLine(score)).toBe(4);
		expect(() => tuneToAbc(score)).not.toThrow();
	});
});
