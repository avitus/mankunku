import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { causalProvenance, exportTake } from './fixtures/musicality-listening';

test('the Blues guide plays a whole tune in which the band comes down and lifts with the sax, and compares the released band', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(400_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: 1280, height: 850 });
	await page.goto('/musicality');
	// A later guide is the one the desk opens first. This one loads when its tune is chosen.
	await page.getByTestId('listening-tune').selectOption('scenario-blues-listening-band');
	const guide = page.getByRole('region', { name: 'Soloist-following guide' });
	await expect(guide).toContainText('Follow the piano and bass under the sax solo.');
	await expect(page.getByTestId('follow-band')).toHaveText('This band follows the sax.');
	const score = page.getByTestId('listening-score');
	// Each cue is short enough for the score to print it whole, and the score holds the whole performance.
	for (const [bar, label] of [[25, 'Sax whispers'], [26, 'Band comes down'], [37, 'Sax climbs'], [39, 'Band lifts too']] as const) {
		await expect(score.locator(`text[data-marker-id="listening-cue-${bar}"]`).first()).toHaveText(label);
	}
	for (const label of ['Head in', 'Solo 1', 'Solo 3', 'Head out']) await expect(score).toContainText(label);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

	const energy = (take: Awaited<ReturnType<typeof exportTake>>, from: number, to: number) => {
		const bars = take.playback.generated!.ensemblePlan!.bars.slice(from - 1, to).map(bar => bar.energy);
		return bars.reduce((sum, value) => sum + value, 0) / bars.length;
	};
	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 150_000 });
	const following = await exportTake(page);
	expect(following.completion).toBe('complete');
	expect(following.session.bars).toHaveLength(60);
	expect(following.session.bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(12) + 'solo'.repeat(36) + 'head'.repeat(12));
	const heard = causalProvenance(following.playback).soloFollow!;
	expect(heard.condition).toBe('following');
	// The band is handed the bars of the solo and nothing from the heads.
	expect(heard.heard.every(window => window.barIndex >= 12 && window.barIndex < 48)).toBe(true);
	expect(heard.heard.filter(window => !window.early && window.status === 'active').length).toBeGreaterThanOrEqual(30);
	// It also takes an early reading of most bars while they sound, the first whispered bar among them.
	expect(heard.heard.filter(window => window.early).length).toBeGreaterThanOrEqual(25);
	expect(heard.heard.some(window => window.early && window.barIndex === 24)).toBe(true);

	await page.getByRole('button', { name: 'Hear the released band' }).click();
	await expect(page.getByTestId('follow-band')).toHaveText('The released band follows the chart without responding to the sax.');
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 150_000 });
	const released = await exportTake(page);
	expect(causalProvenance(released.playback).soloFollow).toEqual({ condition: 'form-only', heard: [] });
	// Same heads. Under the whisper the following band is lower; under the climb it is higher.
	expect(energy(following, 1, 12)).toBeCloseTo(energy(released, 1, 12), 10);
	expect(energy(following, 49, 60)).toBeCloseTo(energy(released, 49, 60), 10);
	expect(energy(following, 29, 36)).toBeLessThan(energy(released, 29, 36) - 0.1);
	// The whisper starts in bar 25, and the band is already down in bar 26.
	expect(energy(following, 26, 26)).toBeLessThan(energy(released, 26, 26) - 0.1);
	expect(energy(following, 43, 48)).toBeGreaterThan(energy(released, 43, 48) + 0.06);
	await expect(page.getByRole('button', { name: 'Hear the band that follows' })).toBeEnabled();
});
