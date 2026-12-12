import { DRUM_BUFFERS } from '../../src/lib/audio/sample-maps';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

/**
 * Proves that real browser engines can decode the samples we ship.
 *
 * The unit test `tests/unit/audio/sample-formats.test.ts` checks the codec
 * identifier in the container, which is fast and exhaustive but is still a
 * proxy. This runs the actual `decodeAudioData` these files go through at
 * runtime, on Chromium, Firefox and WebKit.
 *
 * WebKit is the one that matters: three drum samples shipped as Ogg FLAC,
 * which it cannot decode, so the kit failed to load for every Safari user and
 * the drums were simply silent. The failure was invisible because smplr drops
 * a sample whose buffer fails (`if (buffer) preloaded.set(...)`) and then
 * refetches it from `baseUrl("") + name + ".ogg"` — so the only outward sign
 * was a puzzling `/kick.ogg` 404.
 */

/** One representative per instrument directory, plus every drum. */
const SAMPLES = [
	...Object.values(DRUM_BUFFERS),
	'/samples/tenor-sax/f_60.ogg',
	'/samples/alto-sax/f_60.ogg',
	'/samples/soprano-sax/f_60.ogg'
];

test('decodeAudioData accepts every mapped drum and a representative sample from each sax', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/');
	const failures = await page.evaluate(async (urls) => {
		const decoder = new OfflineAudioContext(1, 1, 44100);
		const errors: string[] = [];
		for (const url of urls) {
			try {
				const response = await fetch(url);
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const decoded = await decoder.decodeAudioData(await response.arrayBuffer());
				if (decoded.length === 0) throw new Error('Empty audio buffer');
			} catch (error) {
				errors.push(`${url}: ${error}`);
			}
		}
		return errors;
	}, SAMPLES);
	expect(failures, 'samples this engine cannot decode').toEqual([]);
});
