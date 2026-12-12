import { describe, expect, it } from 'vitest';
import {
	planEnsemble,
	soloistDense,
	soloistTouch,
	SOLO_DYNAMICS,
	SOLO_INTENSITY_POLICY,
	type EnsembleBarContext,
	type SoloFeature
} from '$lib/audio/ensemble-plan';
import { createSoloObserver, type SoloObservationFrame } from '$lib/audio/solo-observer';

function bars(count = 16, role: 'head' | 'solo' = 'solo'): EnsembleBarContext[] {
	return Array.from({ length: count }, (_, barIndex) => ({
		barIndex,
		role,
		intensity: 0.55,
		isSectionFirstBar: barIndex % 8 === 0,
		isSectionFinalBar: barIndex % 8 === 7,
		isChorusFirstBar: barIndex === 0,
		isChorusFinalBar: barIndex === count - 1,
		isFinalBar: barIndex === count - 1
	}));
}

/** One playing, non-dense feature per bar; `intensity` omitted when undefined. */
function solo(count: number, intensity?: number | ((bar: number) => number | undefined)): SoloFeature[] {
	return Array.from({ length: count }, (_, barIndex) => {
		const value = typeof intensity === 'function' ? intensity(barIndex) : intensity;
		return {
			barIndex,
			observedAtBar: barIndex,
			source: 'scripted' as const,
			confidence: 1,
			noteDensity: 0.5,
			restBeats: 0,
			...(value !== undefined ? { intensity: value } : {})
		};
	});
}

const input = { phraseId: 'solo-intensity', tempo: 120, bars: bars() };
const energies = (plan: ReturnType<typeof planEnsemble>) => plan.bars.map((bar) => bar.energy);

describe('band energy follows the soloist', () => {
	it('leaves the form in charge when the soloist is heard without an intensity', () => {
		const heard = planEnsemble({ ...input, soloFeatures: solo(16) });
		const neutral = planEnsemble({ ...input, soloFeatures: solo(16, 0.5).map(({ intensity: _unused, ...rest }) => rest) });
		expect(energies(heard)).toEqual(energies(neutral));
		expect(heard.trace.some((entry) => entry.reasons.includes('energy:soloist'))).toBe(false);
	});

	it('rises with a hard-playing soloist, one bounded step per bar', () => {
		const form = energies(planEnsemble({ ...input, soloFeatures: solo(16) }));
		const pushed = planEnsemble({ ...input, soloFeatures: solo(16, 1) });
		const followed = energies(pushed);
		for (let bar = 1; bar < followed.length; bar++) {
			expect(followed[bar] - followed[bar - 1]).toBeLessThanOrEqual(SOLO_INTENSITY_POLICY.risePerBar + 1e-9);
		}
		// By the middle of the passage the band is clearly above where the form alone put it.
		expect(followed[8]).toBeGreaterThan(form[8] + 0.1);
		expect(pushed.trace.every((entry) => entry.reasons.includes('energy:soloist'))).toBe(true);
	});

	it('comes down with a soloist who drops, faster than it rose', () => {
		const form = energies(planEnsemble({ ...input, soloFeatures: solo(16) }));
		const followed = energies(planEnsemble({ ...input, soloFeatures: solo(16, (bar) => (bar < 8 ? 1 : 0)) }));
		for (let bar = 9; bar < followed.length; bar++) {
			expect(followed[bar - 1] - followed[bar]).toBeLessThanOrEqual(SOLO_INTENSITY_POLICY.fallPerBar + 1e-9);
		}
		expect(followed[7]).toBeGreaterThan(form[7]);
		expect(followed[11]).toBeLessThan(form[11]);
		// The fall from the peak is steeper than the climb to it.
		expect(followed[7] - followed[9]).toBeGreaterThan(followed[7] - followed[5]);
	});

	it('stays inside the band\'s own range at both extremes', () => {
		for (const level of [0, 1]) {
			for (const energy of energies(planEnsemble({ ...input, bars: bars(32), soloFeatures: solo(32, level) }))) {
				expect(energy).toBeGreaterThanOrEqual(0.2);
				expect(energy).toBeLessThanOrEqual(0.9);
			}
		}
	});

	it('does not follow during a head', () => {
		const head = { ...input, bars: bars(16, 'head') };
		expect(energies(planEnsemble({ ...head, soloFeatures: solo(16, 1) })))
			.toEqual(energies(planEnsemble({ ...head, soloFeatures: solo(16) })));
	});

	it('ignores an intensity that is out of range or not confidently heard', () => {
		const form = energies(planEnsemble({ ...input, soloFeatures: solo(16) }));
		for (const bad of [Number.NaN, -0.1, 1.1]) {
			expect(energies(planEnsemble({ ...input, soloFeatures: solo(16, bad) }))).toEqual(form);
		}
		const unsure = solo(16, 1).map((feature) => ({ ...feature, confidence: 0.5 }));
		const baseline = solo(16).map((feature) => ({ ...feature, confidence: 0.5 }));
		expect(energies(planEnsemble({ ...input, soloFeatures: unsure })))
			.toEqual(energies(planEnsemble({ ...input, soloFeatures: baseline })));
	});

	it('keeps following a recent intensity for a few bars, then lets it go', () => {
		// One reading at bar 4 that the planner keeps being handed for later bars.
		const reading = (bar: number): SoloFeature => ({
			barIndex: bar, observedAtBar: 4, source: 'scripted', confidence: 1, noteDensity: 0.5, restBeats: 0, intensity: 1
		});
		const features = Array.from({ length: 12 }, (_, offset) => reading(4 + offset));
		const plan = planEnsemble({ ...input, soloFeatures: features });
		const following = plan.trace.map((entry) => entry.reasons.includes('energy:soloist'));
		expect(following.slice(4, 4 + SOLO_INTENSITY_POLICY.maxAgeBars + 1).every(Boolean)).toBe(true);
		expect(following.slice(4 + SOLO_INTENSITY_POLICY.maxAgeBars + 1).some(Boolean)).toBe(false);
	});
});

describe('only a dense line holds the band back', () => {
	it('marks a dense bar and not an ordinary playing or resting one', () => {
		const feature = (noteDensity: number, restBeats: number): SoloFeature[] => solo(16).map((entry) => ({ ...entry, noteDensity, restBeats }));
		const dense = planEnsemble({ ...input, soloFeatures: feature(0.95, 0) });
		const playing = planEnsemble({ ...input, soloFeatures: feature(0.5, 0) });
		const resting = planEnsemble({ ...input, soloFeatures: feature(0.1, 2) });
		expect(dense.trace.every((entry) => soloistDense(entry))).toBe(true);
		expect(dense.bars.every((bar) => soloistDense(bar))).toBe(true);
		expect(playing.trace.some((entry) => soloistDense(entry))).toBe(false);
		expect(playing.bars.some((bar) => soloistDense(bar))).toBe(false);
		expect(resting.trace.some((entry) => soloistDense(entry))).toBe(false);
		expect(playing.trace.every((entry) => entry.soloEvidence === 'active')).toBe(true);
	});
});

describe('the observer reports intensity against the player\'s own recent bars', () => {
	const barSeconds = 2; // four beats at 120
	const frame = (timeSeconds: number, rms: number, midi: number): SoloObservationFrame => ({
		timeSeconds, availableAtSeconds: timeSeconds, rms, midi, clarity: 0.97,
		inputAvailable: true, backingMidi: [], nearBackingTransient: false
	});

	/** Each entry is one bar: a held note at that level and pitch. */
	function observe(barsPlayed: readonly { rms: number; midi: number }[]) {
		const observer = createSoloObserver({ sessionId: 'intensity', tempo: 120, beatsPerBar: 4, totalBars: barsPlayed.length + 2 });
		const frames = Math.round(barsPlayed.length * barSeconds * 60);
		for (let index = 0; index < frames; index++) {
			const time = index / 60;
			const bar = barsPlayed[Math.min(barsPlayed.length - 1, Math.floor(time / barSeconds))];
			observer.push(frame(time, bar.rms, bar.midi));
		}
		observer.finish(barsPlayed.length * barSeconds);
		return observer.snapshot();
	}

	it('waits until the player\'s range is known, then ranks a louder, higher bar above a softer, lower one', () => {
		const quiet = { rms: 0.05, midi: 60 };
		const loud = { rms: 0.3, midi: 72 };
		const windows = observe([quiet, quiet, quiet, quiet, quiet, quiet, quiet, quiet, loud, quiet]);
		expect(windows).toHaveLength(10);
		const intensity = windows.map((window) => window.feature?.intensity);
		expect(intensity.slice(0, 7).every((value) => value === undefined)).toBe(true);
		// Eight bars at one level and pitch show no range yet, so the eighth reads as the middle.
		expect(intensity[7]).toBeCloseTo(0.5, 1);
		expect(intensity[8]).toBeGreaterThan(0.6);
		expect(intensity[9]).toBeLessThan(0.5);
		for (const value of intensity) if (value !== undefined) { expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThanOrEqual(1); }
	});
});

describe('the soloist leads the band\'s touch as well as its energy', () => {
	it('strikes harder under a hard-playing soloist and softer under a quiet one, and not at all differently without one', () => {
		const plain = planEnsemble({ ...input, soloFeatures: solo(16) });
		expect(plain.bars.every((bar) => bar.soloistLead === undefined && soloistTouch(bar) === 1)).toBe(true);
		const pushed = planEnsemble({ ...input, soloFeatures: solo(16, 1) });
		const eased = planEnsemble({ ...input, soloFeatures: solo(16, 0) });
		expect(soloistTouch(pushed.bars[8])).toBeGreaterThan(1.05);
		expect(soloistTouch(eased.bars[8])).toBeLessThan(0.9);
		for (const bar of [...pushed.bars, ...eased.bars]) {
			expect(soloistTouch(bar)).toBeGreaterThanOrEqual(SOLO_DYNAMICS.softest);
			expect(soloistTouch(bar)).toBeLessThanOrEqual(SOLO_DYNAMICS.hardest);
		}
	});

	it('leaves the form alone when the soloist plays in the middle of their range', () => {
		const form = energies(planEnsemble({ ...input, soloFeatures: solo(16) }));
		const middling = planEnsemble({ ...input, soloFeatures: solo(16, 0.5) });
		energies(middling).forEach((energy, bar) => expect(energy).toBeCloseTo(form[bar], 10));
	});
});
