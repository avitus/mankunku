import { describe, expect, it } from 'vitest';
import {
	planEnsemble,
	SOLO_SETUP_POLICY,
	type EnsembleBarContext,
	type EnsemblePlan,
	type SoloFeature
} from '$lib/audio/ensemble-plan';
import { SIZED_SETUPS } from '$lib/audio/backing-drum-phrases';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import type { HarmonicSegment } from '$lib/types/music';
import { describeMusicianDecisions } from '$lib/musicality/musician-decisions';

/** Two 32-bar AABA choruses of solo. Section ends fall on every eighth bar. */
function bars(role: 'head' | 'solo' = 'solo', count = 64): EnsembleBarContext[] {
	return Array.from({ length: count }, (_, barIndex) => ({
		barIndex, role, intensity: 0.55,
		isSectionFirstBar: barIndex % 8 === 0, isSectionFinalBar: barIndex % 8 === 7,
		isChorusFirstBar: barIndex % 32 === 0, isChorusFinalBar: barIndex % 32 === 31,
		isFinalBar: barIndex === count - 1
	}));
}

type Heard = Partial<Pick<SoloFeature, 'intensity' | 'noteDensity' | 'restBeats' | 'source'>>;
/** One feature per bar, heard the bar before, as a live listener delivers it. */
function solo(heard: Heard | ((bar: number) => Heard), count = 64): SoloFeature[] {
	return Array.from({ length: count }, (_, barIndex) => ({
		barIndex, observedAtBar: Math.max(0, barIndex - 1), source: 'microphone' as const, confidence: 1,
		noteDensity: 0.5, restBeats: 0, ...(typeof heard === 'function' ? heard(barIndex) : heard)
	}));
}

const SEEDS = Array.from({ length: 120 }, (_, seed) => `solo-setups-${seed}`);
const plans = (features: SoloFeature[] | undefined, role: 'head' | 'solo' = 'solo'): EnsemblePlan[] =>
	SEEDS.map(phraseId => planEnsemble({ phraseId, tempo: 168, bars: bars(role), ...(features ? { soloFeatures: features } : {}) }));
/** Bars that end a section but not the take: the set-ups into a new section or chorus. */
const sectionEnds = (plan: EnsemblePlan) => plan.bars.filter(bar => bar.barIndex % 8 === 7 && bar.barIndex < 63);
const phraseEnds = (plan: EnsemblePlan) => plan.bars.filter(bar => bar.barIndex % 8 === 3);
const share = (all: EnsemblePlan[], pick: (plan: EnsemblePlan) => EnsemblePlan['bars'], test: (bar: EnsemblePlan['bars'][number]) => boolean) => {
	const chosen = all.flatMap(pick);
	return chosen.filter(test).length / chosen.length;
};
const setUp = (bar: EnsemblePlan['bars'][number]) => bar.drums.allowFill;

describe('set-ups into a new section follow the soloist', () => {
	const quiet = plans(solo({ intensity: 0.05 }));
	const middle = plans(solo({ intensity: 0.5 }));
	const hard = plans(solo({ intensity: 0.95 }));
	/** Heard playing, with no intensity measured: the form decides every set-up. */
	const unheard = plans(solo({}));

	it('sets up a new section more often for a soloist playing hard and less often for a quiet one', () => {
		const [low, mid, high] = [quiet, middle, hard].map(all => share(all, sectionEnds, setUp));
		expect(low).toBeLessThan(mid - 0.1);
		expect(high).toBeGreaterThan(mid + 0.1);
		// The chances are bounded: a quiet soloist still gets some set-ups and a hard one not every time.
		expect(low).toBeGreaterThan(0.05);
		expect(high).toBeLessThan(0.95);
	});

	it('does the same, more gently, at a four-bar phrase end inside a section', () => {
		const [low, mid, high] = [quiet, middle, hard].map(all => share(all, phraseEnds, setUp));
		expect(low).toBeLessThan(mid);
		expect(high).toBeGreaterThan(mid);
		expect(high).toBeLessThan(share(hard, sectionEnds, setUp));
	});

	it('plays what the form would when the soloist is in the middle of their range', () => {
		for (const [index, plan] of middle.entries()) {
			expect(plan.bars.map(setUp)).toEqual(unheard[index].bars.map(setUp));
			expect(plan.bars.map(bar => bar.setupFor?.targetBarIndex)).toEqual(unheard[index].bars.map(bar => bar.setupFor?.targetBarIndex));
			expect(plan.bars.filter(setUp).every(bar => bar.drums.fillSize === 'figure')).toBe(true);
		}
	});

	it('sizes the set-up: a pickup when quiet, a half-bar fill only when driving into a section or chorus', () => {
		expect(quiet.flatMap(plan => plan.bars).filter(setUp).every(bar => bar.drums.fillSize === 'pickup')).toBe(true);
		expect(hard.flatMap(sectionEnds).filter(setUp).every(bar => bar.drums.fillSize === 'full')).toBe(true);
		expect(hard.flatMap(phraseEnds).filter(setUp).every(bar => bar.drums.fillSize === 'figure')).toBe(true);
		expect(unheard.flatMap(plan => plan.bars).every(bar => bar.drums.fillSize === undefined)).toBe(true);
		expect(SOLO_SETUP_POLICY.pickupBelow).toBeLessThan(SOLO_SETUP_POLICY.fullFrom);
	});

	it('always marks the arrival after a hard soloist\'s set-up and never after a quiet one\'s', () => {
		const arrivals = (all: EnsemblePlan[]) => all.flatMap(sectionEnds).filter(setUp).map(bar => bar.setupFor !== undefined);
		expect(arrivals(hard).length).toBeGreaterThan(100);
		expect(arrivals(hard).every(Boolean)).toBe(true);
		expect(arrivals(quiet).length).toBeGreaterThan(20);
		expect(arrivals(quiet).some(Boolean)).toBe(false);
		// The form alone marks some and not others.
		expect(new Set(arrivals(unheard)).size).toBe(2);
		for (const plan of hard) for (const bar of plan.bars) {
			if (bar.setupFor) expect(plan.bars[bar.barIndex + 1].coordinatedAccent).toEqual(bar.setupFor);
		}
	});

	it('sets up a section under a busy line only when the soloist is driving', () => {
		const busy = (intensity?: number) => plans(solo({ noteDensity: 0.9, ...(intensity !== undefined ? { intensity } : {}) }));
		expect(share(busy(), sectionEnds, setUp)).toBe(0);
		expect(share(busy(0.5), sectionEnds, setUp)).toBe(0);
		expect(share(busy(0.95), phraseEnds, setUp)).toBe(0);
		expect(share(busy(0.95), sectionEnds, setUp)).toBeGreaterThan(0.5);
	});

	it('sets up a section for a driving soloist even in a phrase the form meant to leave open', () => {
		const open = (plan: EnsemblePlan) => sectionEnds(plan).filter(bar => bar.phraseIntent === 'leave_space' || bar.phraseIntent === 'release')
			.filter(bar => bar.barIndex % 32 !== 31);
		expect(middle.flatMap(open).length).toBeGreaterThan(20);
		expect(share(middle, open, setUp)).toBe(0);
		expect(share(quiet, open, setUp)).toBe(0);
		expect(share(hard, open, setUp)).toBeGreaterThan(0.5);
	});

	it('gives a soloist who has stopped the space instead of a set-up', () => {
		const stopsBeforeSections = (bar: number): Heard => bar % 8 === 7 ? { noteDensity: 0, restBeats: 4, intensity: 0.6 } : { intensity: 0.6 };
		const stopped = plans(solo(stopsBeforeSections));
		expect(share(stopped, sectionEnds, setUp)).toBe(0);
		expect(stopped.some(plan => plan.trace.some(entry => entry.reasons.includes('setup:soloist_stopped')))).toBe(true);
		// A short breath is not a stop.
		const breath = plans(solo(bar => bar % 8 === 7 ? { noteDensity: 0.25, restBeats: 2, intensity: 0.6 } : { intensity: 0.6 }));
		expect(share(breath, sectionEnds, setUp)).toBeGreaterThan(0.2);
		// A scripted cue keeps the form's behaviour.
		const scripted = plans(solo(bar => ({ ...stopsBeforeSections(bar), source: 'scripted' as const, intensity: undefined })));
		expect(share(scripted, sectionEnds, setUp)).toBeGreaterThan(0);
	});

	it('leaves heads to the form', () => {
		const head = plans(solo({ intensity: 0.95 }), 'head');
		const formHead = plans(solo({}), 'head');
		for (const [index, plan] of head.entries()) {
			expect(plan.bars.map(setUp)).toEqual(formHead[index].bars.map(setUp));
			expect(plan.bars.every(bar => bar.drums.fillSize === undefined)).toBe(true);
		}
	});

	it('keeps set-ups at least four bars apart however hard the soloist plays', () => {
		for (const plan of hard) {
			const at = plan.bars.filter(setUp).map(bar => bar.barIndex);
			for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(4);
		}
	});
});

describe('the drummer plays the size the soloist earned', () => {
	const chord = (bar: number, root: 'Bb' | 'F'): HarmonicSegment => ({
		chord: { root, quality: root === 'Bb' ? 'maj7' : '7' }, scaleId: 'major.ionian', startOffset: [bar, 1], duration: [1, 1]
	});
	const harmony = Array.from({ length: 32 }, (_, bar) => chord(bar, bar % 2 ? 'F' : 'Bb'));
	const sectionMap = [0, 8, 16, 24].map((barOffset, sourceSection) => ({ sourceSection, barOffset }));
	function take(seed: number, intensity: number | undefined): RollingBackingBar[] {
		const definition = createRollingBacking(harmony, BACKING_STYLES.swing, {
			phraseId: `drummer-setups-${seed}`, tempo: 168, ppq: 192, beatsPerBar: 4, swing: 0.62, sectionMap, ensemble: {}
		}, releasedBackingOptions('piano', seed));
		const features = solo(intensity === undefined ? {} : { intensity }, 32);
		const played: RollingBackingBar[] = [];
		let checkpoint: RollingBackingCheckpoint | undefined;
		for (let i = 0; i < 32; i++) {
			const bar = advanceRollingBacking(definition, checkpoint, features);
			checkpoint = bar.checkpoint;
			played.push(bar);
		}
		return played;
	}
	const seeds = Array.from({ length: 40 }, (_, seed) => seed + 1);
	const setups = (intensity: number | undefined, size: 'pickup' | 'figure' | 'full' | undefined) =>
		seeds.flatMap(seed => take(seed, intensity)).filter(bar => {
			const drums = bar.ensemblePlan.bars[0].drums;
			return drums.allowFill && drums.fillSize === size;
		});
	const beatOf = (bar: RollingBackingBar, event: RollingBackingBar['drumEvents'][number]) => (parseInt(event.time, 10) - bar.startTick) / 192;
	const commentary = (bar: RollingBackingBar) => bar.drumEvents.filter(event => event.role === 'commentary');

	it('plays two soft strokes into the bar line for a quiet soloist', () => {
		const pickups = setups(0.05, 'pickup');
		expect(pickups.length).toBeGreaterThan(5);
		for (const bar of pickups) {
			const strokes = commentary(bar);
			expect(strokes).toHaveLength(SIZED_SETUPS.pickup.length);
			expect(strokes.every(event => event.drum === 'snare' && beatOf(bar, event) >= 2.9)).toBe(true);
		}
	});

	it('plays a half-bar fill ending on the foot for a soloist driving into a section, with the cymbal in plain quarters', () => {
		const fills = setups(0.95, 'full');
		expect(fills.length).toBeGreaterThan(20);
		for (const bar of fills) {
			const strokes = commentary(bar);
			expect(strokes).toHaveLength(SIZED_SETUPS.full.length);
			expect(strokes.every(event => beatOf(bar, event) >= 2)).toBe(true);
			expect(strokes.at(-1)!.drum).toBe('kick');
			const cymbal = bar.drumEvents.filter(event => event.role === 'timekeeping' && ['ride', 'ride-bell'].includes(event.drum));
			expect(cymbal.length).toBeGreaterThan(0);
			expect(cymbal.every(event => Math.abs(beatOf(bar, event) - Math.round(beatOf(bar, event))) < 0.1)).toBe(true);
		}
		// The quiet pickup is the softer of the two.
		const loudest = (bars: RollingBackingBar[]) => Math.max(...bars.flatMap(bar => commentary(bar).map(event => event.velocity)));
		expect(loudest(setups(0.05, 'pickup'))).toBeLessThan(loudest(fills));
	});

	it('crashes on one after the half-bar fill', () => {
		for (const seed of seeds.slice(0, 12)) {
			const played = take(seed, 0.95);
			for (const bar of played) {
				if (bar.ensemblePlan.bars[0].drums.fillSize !== 'full') continue;
				const next = played[bar.fromBar + 1];
				expect(next.drumEvents.some(event => event.drum === 'crash' && event.role === 'accent' && parseInt(event.time, 10) - next.startTick < 48)).toBe(true);
			}
		}
	});

	it('plays the same notes as before when no intensity is heard', () => {
		// The middle size is the ordinary figure, so a soloist in the middle of their range changes no drum stroke's place.
		const places = (bar: RollingBackingBar) => bar.drumEvents.map(event => `${event.drum}@${event.time}`);
		for (const seed of seeds.slice(0, 12)) {
			const unheard = take(seed, undefined), middle = take(seed, 0.5);
			for (const [index, bar] of unheard.entries()) {
				expect(bar.ensemblePlan.bars[0].drums.fillSize).toBeUndefined();
				expect(places(middle[index])).toEqual(places(bar));
			}
		}
	});
});

describe('every transition in the form is marked', () => {
	const chord = (bar: number, root: 'Bb' | 'F'): HarmonicSegment => ({
		chord: { root, quality: root === 'Bb' ? 'maj7' : '7' }, scaleId: 'major.ionian', startOffset: [bar, 1], duration: [1, 1]
	});
	const harmony = Array.from({ length: 32 }, (_, bar) => chord(bar, bar % 2 ? 'F' : 'Bb'));
	const aaba = [0, 8, 16, 24];
	function band(seed: number, marks: boolean, starts: readonly number[] = aaba, style: keyof typeof BACKING_STYLES = 'swing') {
		return createRollingBacking(harmony, BACKING_STYLES[style], {
			phraseId: `section-marks-${seed}`, tempo: 168, ppq: 192, beatsPerBar: 4, swing: 0.62,
			sectionMap: starts.map((barOffset, sourceSection) => ({ sourceSection, barOffset })), ensemble: {}
		}, { ...releasedBackingOptions('piano', seed), sectionMarks: marks ? true as const : undefined });
	}
	function take(definition: ReturnType<typeof band>, features?: SoloFeature[]): RollingBackingBar[] {
		const played: RollingBackingBar[] = [];
		let checkpoint: RollingBackingCheckpoint | undefined;
		for (let i = 0; i < 32; i++) {
			const bar = features ? advanceRollingBacking(definition, checkpoint, features) : advanceRollingBacking(definition, checkpoint);
			checkpoint = bar.checkpoint;
			played.push(bar);
		}
		return played;
	}
	const seeds = Array.from({ length: 24 }, (_, seed) => seed + 1);
	const beatOf = (bar: RollingBackingBar, event: RollingBackingBar['drumEvents'][number]) => (parseInt(event.time, 10) - bar.startTick) / 192;
	/** The strokes that announce the next bar line: anything but timekeeping in the second half of the bar. */
	const intoBarLine = (bar: RollingBackingBar) => bar.drumEvents.filter(event => event.role === 'commentary' && beatOf(bar, event) >= 1.9);
	const places = (bar: RollingBackingBar) => bar.drumEvents.map(event => `${event.drum}@${event.time}`);
	const pitched = (bar: RollingBackingBar) => JSON.stringify([bar.bassEvents, bar.compEvents, bar.ensemblePlan]);

	it('plays a set-up, or at least two soft strokes, in the last bar of every section that leads into another', () => {
		let plain = 0;
		for (const seed of seeds) {
			const marked = take(band(seed, true)), unmarked = take(band(seed, false));
			for (const last of [7, 15, 23]) {
				expect(intoBarLine(marked[last]).length, `seed ${seed} bar ${last + 1}`).toBeGreaterThanOrEqual(1);
				if (intoBarLine(unmarked[last]).length === 0) {
					plain++;
					const strokes = intoBarLine(marked[last]);
					expect(strokes.map(event => event.drum)).toEqual(['snare', 'snare']);
					expect(strokes.map(event => event.velocity)).toEqual(SIZED_SETUPS.pickup.map(hit => hit.velocity));
					expect(strokes.every(event => beatOf(marked[last], event) >= 2.9)).toBe(true);
					expect(marked[last].ensembleDevelopment.drumPhrases[0].sectionMark).toBe(true);
				}
			}
		}
		// Without the marks a good share of these bar lines pass with no announcement at all.
		expect(plain).toBeGreaterThan(seeds.length * 3 * 0.25);
	});

	it('marks a section under a soloist who has stopped, where no set-up is given', () => {
		for (const seed of seeds.slice(0, 8)) {
			const stopped = solo({ noteDensity: 0, restBeats: 4 }, 32);
			const marked = take(band(seed, true), stopped);
			for (const last of [7, 15, 23]) {
				expect(marked[last].ensemblePlan.bars[0].drums.allowFill).toBe(false);
				expect(intoBarLine(marked[last]).length).toBeGreaterThanOrEqual(1);
			}
		}
	});

	it('adds nothing else: the bass, the piano, the plan and every other drum stroke are the same band', () => {
		for (const seed of seeds) {
			const marked = take(band(seed, true)), unmarked = take(band(seed, false));
			for (const [index, bar] of unmarked.entries()) {
				expect(pitched(marked[index])).toBe(pitched(bar));
				const added = places(marked[index]).filter(place => !places(bar).includes(place));
				expect(places(bar).every(place => places(marked[index]).includes(place))).toBe(true);
				// The last bar of the tune leads nowhere, and bars inside a section are not transitions.
				if (![7, 15, 23].includes(index)) expect(added).toEqual([]);
				else expect(added.length).toBeLessThanOrEqual(SIZED_SETUPS.pickup.length);
			}
		}
	});

	it('leaves a seam into a two-bar ending alone, because that is how a chart writes an ending', () => {
		// A six-bar A with a two-bar ending, then B and the last A.
		const seamed = [0, 6, 8, 16, 24];
		for (const seed of seeds.slice(0, 8)) {
			const marked = take(band(seed, true, seamed)), unmarked = take(band(seed, false, seamed));
			expect(places(marked[5])).toEqual(places(unmarked[5]));
			expect(intoBarLine(marked[7]).length).toBeGreaterThanOrEqual(1);
		}
	});

	it('names the mark on the drummer\'s card, and only in a bar that holds it', () => {
		const card = (bar: RollingBackingBar, barIndex: number) => describeMusicianDecisions(
			{ ...bar, bassEvents: [...bar.bassEvents], compEvents: [...bar.compEvents], drumEvents: [...bar.drumEvents] },
			{ barIndex, ppq: 192, beatsPerBar: 4, style: 'swing', orchestration: 'coordinated' })[2];
		let named = 0;
		for (const seed of seeds) {
			for (const [index, bar] of take(band(seed, true)).entries()) {
				const marked = !!bar.ensembleDevelopment.drumPhrases[0].sectionMark;
				expect(card(bar, index).action === 'Short fill into the next section', `seed ${seed} bar ${index + 1}`).toBe(marked);
				if (marked) { named++; expect(card(bar, index).evidence).toContain('S24 · D67'); }
			}
		}
		expect(named).toBeGreaterThan(seeds.length);
	});

	it('is part of the released band, can be left out, and is a Swing rule', () => {
		const released = createRollingBacking(harmony, BACKING_STYLES.swing, { phraseId: 'released', tempo: 168, ppq: 192, beatsPerBar: 4, swing: 0.62,
			sectionMap: aaba.map((barOffset, sourceSection) => ({ sourceSection, barOffset })), ensemble: {} }, releasedBackingOptions('piano', 1));
		expect(released.sectionMarksVersion).toBe(1);
		expect(band(1, false).sectionMarksVersion).toBeUndefined();
		expect(band(1, true).sectionMarksVersion).toBe(1);
		for (const style of ['straight', 'bossa-nova', 'ballad'] as const) {
			expect(band(1, true, aaba, style).sectionMarksVersion).toBeUndefined();
		}
	});
});
