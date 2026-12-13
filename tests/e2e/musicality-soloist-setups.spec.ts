import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { causalProvenance, exportTake } from './fixtures/musicality-listening';

/**
 * The guide's two bands are one test each since 2026-12-12; they were one test
 * that played both takes back to back, seven minutes in each browser. Each
 * take is still played whole and judged as before, and the two now run side
 * by side. What needed both takes in one place, the head in being planned the
 * same either way, is pinned without a browser by solo-setups-trial.test.ts
 * ('plays the head in exactly as the released band does').
 */
type Take = Awaited<ReturnType<typeof exportTake>>;
const drums = (take: Take, bar: number) => take.playback.generated!.ensemblePlan!.bars[bar - 1].drums;
const arrival = (take: Take, bar: number) => take.playback.generated!.ensemblePlan!.bars[bar - 1].setupFor;
/** A stroke other than timekeeping in the second half of a bar, which announces the bar line. */
const announced = (take: Take, bar: number) => take.playback.generated!.drumEvents.some(event => {
	const beat = parseInt(event.time, 10) / take.playback.ppq - (bar - 1) * 4;
	return event.role === 'commentary' && beat >= 1.9 && beat < 4;
});
const crashOnOne = (take: Take, bar: number) => take.playback.generated!.drumEvents.some(event =>
	event.drum === 'crash' && Math.abs(parseInt(event.time, 10) / take.playback.ppq / 4 - (bar - 1)) < 0.06);
/** The last bar of each of the form's sections but the final one. */
const transitions = Array.from({ length: 15 }, (_, i) => i * 8 + 8);

/** Opens the desk on the guide, with the band that follows the sax selected. */
async function openGuide(page: Page): Promise<void> {
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: 1280, height: 850 });
	await page.goto('/musicality');
	// A later guide is the one the desk opens first. This one loads when its tune is chosen.
	await page.getByTestId('listening-tune').selectOption('scenario-rhythm-listening-band');
	await expect(page.getByTestId('follow-band')).toHaveText('This band follows the sax.');
}

test('the Rhythm Changes guide plays a whole tune in which the drummer sets up each section as hard as the sax plays into it', async ({ page }) => {
	requireRealtimeAudio(page);
	// One take of 128 bars at 168 BPM, a little over three minutes.
	test.setTimeout(360_000);
	await openGuide(page);
	const guide = page.getByRole('region', { name: 'Soloist-following guide' });
	await expect(guide).toContainText('Follow the drummer into each new section.');
	await expect(page.getByTestId('follow-band')).toHaveText('This band follows the sax.');
	const score = page.getByTestId('listening-score');
	for (const [bar, label] of [[8, 'Two soft taps'], [47, 'Sax drives'], [48, 'Half-bar fill'], [49, 'Crash'], [56, 'Two soft taps'], [64, 'Two soft taps'], [88, 'Fill again'], [120, 'Two soft taps']] as const) {
		await expect(score.locator(`text[data-marker-id="listening-cue-${bar}"]`).first()).toHaveText(label);
	}
	for (const label of ['Head in · A', 'Solo 1 · B', 'Solo 2 · B', 'Head out · A']) await expect(score).toContainText(label);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 260_000 });
	const following = await exportTake(page);
	expect(following.completion).toBe('complete');
	expect(following.session.bars).toHaveLength(128);
	expect(following.session.bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(32) + 'solo'.repeat(64) + 'head'.repeat(32));
	const heard = causalProvenance(following.playback).soloFollow!;
	expect(heard.condition).toBe('following');
	// The band is handed the bars of the solo and nothing from the heads.
	expect(heard.heard.every(window => window.barIndex >= 32 && window.barIndex < 96)).toBe(true);
	expect(heard.heard.filter(window => window.early).length).toBeGreaterThanOrEqual(45);
	// Where the sax drives into a section: a half-bar fill, and a crash on the next downbeat.
	for (const bar of [48, 80, 88]) {
		expect(drums(following, bar)).toMatchObject({ allowFill: true, fillSize: 'full' });
		expect(arrival(following, bar)).toBeDefined();
		expect(crashOnOne(following, bar + 1)).toBe(true);
	}
	// Where it fades: two soft taps and no crash. Where it has stopped or is winding down: only the mark.
	expect(drums(following, 56)).toMatchObject({ allowFill: true, fillSize: 'pickup' });
	expect(arrival(following, 56)).toBeUndefined();
	for (const bar of [64, 96]) {
		expect(drums(following, bar).allowFill).toBe(false);
		expect(crashOnOne(following, bar + 1)).toBe(false);
	}
	// Every one of the fifteen transitions in the form is announced by the drummer.
	expect(transitions.filter(bar => announced(following, bar))).toEqual(transitions);
	await expect(page.getByRole('button', { name: 'Hear the released band' })).toBeEnabled();
});

test('the Rhythm Changes guide plays the same tune with the released band, which reads only the form', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(360_000);
	await openGuide(page);
	await page.getByRole('button', { name: 'Hear the released band' }).click();
	await expect(page.getByTestId('follow-band')).toHaveText('This is the released band. It hears nothing.');
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 260_000 });
	const released = await exportTake(page);
	expect(causalProvenance(released.playback).soloFollow).toEqual({ condition: 'form-only', heard: [] });
	// The released band reads only the form: under both drives into the bridge it plans no fill and no crash.
	for (const bar of [48, 80]) {
		expect(drums(released, bar).allowFill).toBe(false);
		expect(crashOnOne(released, bar + 1)).toBe(false);
	}
	expect(released.playback.generated!.ensemblePlan!.bars.every(bar => bar.drums.fillSize === undefined)).toBe(true);
	// Since 0.48.0 it too marks every transition, with the two soft taps where it has no set-up of its own.
	expect(transitions.filter(bar => announced(released, bar))).toEqual(transitions);
	await expect(page.getByRole('button', { name: 'Hear the band that follows' })).toBeEnabled();
});
