import { describe, expect, it } from 'vitest';
import { SplendidGrandPiano, type SampleLoader, type SmplrPreset } from 'smplr';
import { GENERATED_COMP_RANGE, GENERATED_COMP_NOTES } from '$lib/audio/backing-piano-samples';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { LISTENING_TUNES, assessCuratedListeningTune } from '$lib/musicality/listening-tunes';
import type { PitchClass } from '$lib/types/music';

/**
 * The listening desk loads only the piano files its band can reach
 * (2026-12-13: 108 of the bank's 226 files; the other 118 were 240 MiB of
 * decoded audio no take played, and in WebKit each MiB of samples costs about
 * two at the page's peak). smplr is the real library here, so an upgrade that
 * changes how a key finds its file fails this test, not a listener's ear.
 */

/** The preset smplr hands the loader for these options; nothing is fetched. */
async function presetFor(notesToLoad?: { notes: number[]; fallback: 'nearest' }): Promise<SmplrPreset> {
	let seen: SmplrPreset | undefined;
	const loader: SampleLoader = { load: async (preset) => { seen = preset; return new Map(); } };
	/** A stub audio node that accepts any connection. */
	const node = () => ({ gain: { value: 0 }, pan: { value: 0 }, connect: <T>(to: T) => to, disconnect() {} });
	const context = { currentTime: 0, destination: node(), createGain: node, createStereoPanner: node } as unknown as AudioContext;
	const piano = new SplendidGrandPiano(context, { loader, ...(notesToLoad ? { notesToLoad } : {}) });
	await piano.load;
	if (!seen) throw new Error('The piano never asked its loader for a preset');
	return seen;
}

/** Every sample file a preset names. */
const files = (preset: SmplrPreset) => new Set(preset.groups.flatMap(group => group.regions.map(region => region.sample)));
/** The regions of one layer that cover a key. */
const regionFor = (preset: SmplrPreset, layer: number, key: number) => {
	const matches = preset.groups[layer].regions.filter(region => {
		const [low, high] = region.keyRange ?? [region.key ?? -1, region.key ?? -1];
		return key >= low && key <= high;
	});
	return matches.map(({ sample, pitch, keyRange }) => ({ sample, pitch, keyRange }));
};

describe('the listening desk piano bank', () => {
	it('names every key of the generated register, in order', () => {
		const [low, high] = GENERATED_COMP_RANGE;
		expect(GENERATED_COMP_NOTES).toEqual(Array.from({ length: high - low + 1 }, (_, index) => low + index));
	});

	it('plays every key of the generated register from the file the whole bank gives it', async () => {
		const whole = await presetFor();
		const trimmed = await presetFor({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' });
		// Every velocity layer stays, with its own bounds and filter.
		expect(trimmed.groups.map(({ velRange, lpfCutoffHz }) => ({ velRange, lpfCutoffHz })))
			.toEqual(whole.groups.map(({ velRange, lpfCutoffHz }) => ({ velRange, lpfCutoffHz })));
		expect(trimmed.defaults).toEqual(whole.defaults);
		for (let layer = 0; layer < whole.groups.length; layer++) {
			for (const key of GENERATED_COMP_NOTES) {
				const expected = regionFor(whole, layer, key);
				expect(expected, `layer ${layer} key ${key}`).toHaveLength(1);
				expect(regionFor(trimmed, layer, key), `layer ${layer} key ${key}`).toEqual(expected);
			}
		}
	});

	it('leaves out the files no key of that register reaches', async () => {
		const whole = files(await presetFor());
		const trimmed = files(await presetFor({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' }));
		expect(whole.size).toBe(226);
		expect(trimmed.size).toBe(108);
		expect([...trimmed].every(file => whole.has(file))).toBe(true);
	});
});

describe('the register the listening desk band plays', () => {
	const [low, high] = GENERATED_COMP_RANGE;
	const curated = LISTENING_TUNES.filter(tune => ['Mankunku Blues', 'Rhythm Changes'].includes(tune.title));
	const keys: PitchClass[] = ['C', 'Eb', 'F#', 'A'];

	const styles = ['swing', 'straight', 'bossa-nova', 'ballad'] as const;
	const cases = (['piano', 'organ'] as const).flatMap(instrument => styles.map(styleId => [instrument, styleId] as const));

	it.each(cases)('keeps every %s note of a %s take inside the loaded range', (instrument, styleId) => {
		expect(curated).toHaveLength(2);
		const style = BACKING_STYLES[styleId];
		let notes = 0;
		for (const tune of curated) {
			for (const [index, key] of keys.entries()) {
				const assessed = assessCuratedListeningTune({ tuneId: tune.id, key, soloChoruses: 2 });
				if (!assessed.ok) throw new Error(assessed.reason);
				const { phrase } = assessed.session;
				const score = createRollingBacking(phrase.harmony, style, { phraseId: phrase.id, tempo: 140, ppq: 192, beatsPerBar: 4,
					swing: style.defaultSwing, sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} },
					releasedBackingOptions(instrument, index));
				let checkpoint: RollingBackingCheckpoint | undefined;
				for (let bar = 0; bar < score.totalBars; bar++) {
					const window = advanceRollingBacking(score, checkpoint);
					for (const event of window.compEvents) {
						for (const note of event.notes) {
							notes++;
							if (note < low || note > high) throw new Error(`${tune.title} in ${key}, bar ${bar}: keyboard note ${note} is outside ${low}–${high}`);
						}
					}
					checkpoint = window.checkpoint;
				}
			}
		}
		expect(notes).toBeGreaterThan(1000);
	});
});
