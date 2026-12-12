import { describe, expect, it, vi } from 'vitest';

// The graded marks are not released. This file plays normal accompaniment as it will sound once they
// are, to hold the loop's last bar to its rule before that day.
vi.mock('$lib/audio/backing-release', async (original) => {
	const actual = await original<typeof import('$lib/audio/backing-release')>();
	return { ...actual, releasedBackingOptions: (...args: Parameters<typeof actual.releasedBackingOptions>) =>
		({ ...actual.releasedBackingOptions(...args), sectionMarks: 'graded' as const }) };
});

import { loopBodyPhrase } from '$lib/audio/phrase-loop';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { resolveBackingSwing, type GeneratedBacking } from '$lib/audio/backing-generation';
import { preparePhraseArrangement } from '$lib/audio/written-harmony';
import { buildJamForm } from '$lib/tunes/jam-form';
import { RHYTHM_CHANGES } from '$lib/data/tunes';
import type { BackingStyle } from '$lib/types/instruments';
import type { Phrase } from '$lib/types/music';

function scheduled(phrase: Phrase, style: BackingStyle, seed: number, loops: boolean): GeneratedBacking {
	const definition = BACKING_STYLES[style], tempo = style === 'ballad' ? 84 : 160;
	return preparePhraseArrangement(phrase, phrase.harmony, definition, { phraseId: phrase.id, tempo, ppq: 480, beatsPerBar: 4,
		swing: resolveBackingSwing(0.62, definition, tempo), sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm,
		ensemble: {}, ...(loops ? { formLoops: true as const } : {}) }, 'piano', seed, 0.62);
}
const STYLES = Object.keys(BACKING_STYLES) as BackingStyle[];
const body = loopBodyPhrase(buildJamForm(RHYTHM_CHANGES, 0, true, false).phrase, { startBar: 0, endBar: 32 });
const setUp = (take: GeneratedBacking, bar: number) => take.ensembleDevelopment!.drumPhrases[bar].commentary.transform === 'setup' &&
	take.drumEvents.some(event => event.role === 'commentary' && event.absBeat >= bar * 4 + 2 && event.absBeat < bar * 4 + 4);

describe('the last bar of a form the transport plays round and round', () => {
	it('leads back to the top with the largest mark, in every style', () => {
		let tops = 0;
		for (const style of STYLES) for (const seed of [0, 1, 2, 3, 4, 5]) {
			const looped = scheduled(body, style, seed, true), once = scheduled(body, style, seed, false);
			const last = looped.ensembleDevelopment!.drumPhrases[31], lastOnce = once.ensembleDevelopment!.drumPhrases[31];
			expect(lastOnce.sectionMark, `${style} seed ${seed}`).toBeUndefined();
			expect(last.sectionMark, `${style} seed ${seed}`).toBe(setUp(looped, 31) ? undefined : 'top');
			if (last.sectionMark) tops++;
			// Something announces the bar line either way.
			expect(looped.drumEvents.some(event => event.role === 'commentary' && event.absBeat >= 31 * 4 + 2)).toBe(true);
			// Bars 1 to 31 do not know the form loops.
			const before = (take: GeneratedBacking) => JSON.stringify([take.bassEvents, take.compEvents, take.drumEvents].map(stem => stem.filter(event => event.absBeat < 31 * 4)));
			expect(before(looped)).toBe(before(once));
		}
		expect(tops).toBeGreaterThanOrEqual(STYLES.length * 3);
	});

	it('does not mark a looped lick, which is one phrase and has no top to come back to', () => {
		const lick: Phrase = { ...body, id: 'looped-lick', harmony: body.harmony.filter(segment => segment.startOffset[0] / segment.startOffset[1] < 4)
			.map(segment => segment), sectionMap: undefined, performanceForm: undefined,
			notes: [], difficulty: { ...body.difficulty, lengthBars: 4 } };
		for (const style of STYLES) {
			const looped = scheduled(lick, style, 1, true), once = scheduled(lick, style, 1, false);
			expect(JSON.stringify([looped.bassEvents, looped.compEvents, looped.drumEvents])).toBe(JSON.stringify([once.bassEvents, once.compEvents, once.drumEvents]));
			expect(looped.ensembleDevelopment?.drumPhrases.every(bar => !bar.sectionMark) ?? true).toBe(true);
		}
	});
});
