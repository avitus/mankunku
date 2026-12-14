import type { Page } from '@playwright/test';
import { expect } from './test';
import { seedOnboardedAnonymous } from './storage';
import { stubCdnInstrumentSamples } from './audio';
import type { exportTake } from './musicality-listening';

/**
 * What musicality-soloist-setups.spec.ts and
 * musicality-soloist-setups-released-band.spec.ts share.
 *
 * The guide's two bands were one test until 2026-12-12 and are one file each
 * since 2026-12-13, because in a two-browser run each browser plays a file's
 * tests one after another (two takes, seven minutes on one node). That test
 * played both takes back to back, seven minutes in each browser. Each take is
 * still played whole and judged as before, and the two now run side by side.
 * What needed both takes in one place, the head in being planned the same
 * either way, is pinned without a browser by solo-setups-trial.test.ts
 * ('plays the head in exactly as the released band does').
 */
export type Take = Awaited<ReturnType<typeof exportTake>>;
/** One bar of a take's ensemble plan. */
type PlanBar = NonNullable<NonNullable<Take['playback']['generated']>['ensemblePlan']>['bars'][number];
/** The ensemble plan's drum entry for a one-based performed bar. */
export const drums = (take: Take, bar: number): PlanBar['drums'] => take.playback.generated!.ensemblePlan!.bars[bar - 1].drums;
/** What a one-based performed bar sets up, if anything. */
export const arrival = (take: Take, bar: number): PlanBar['setupFor'] => take.playback.generated!.ensemblePlan!.bars[bar - 1].setupFor;
/** A stroke other than timekeeping in the second half of a bar, which announces the bar line. */
export const announced = (take: Take, bar: number): boolean => take.playback.generated!.drumEvents.some(event => {
	const beat = parseInt(event.time, 10) / take.playback.ppq - (bar - 1) * 4;
	return event.role === 'commentary' && beat >= 1.9 && beat < 4;
});
/** True when a crash lands on beat one of a one-based performed bar. */
export const crashOnOne = (take: Take, bar: number): boolean => take.playback.generated!.drumEvents.some(event =>
	event.drum === 'crash' && Math.abs(parseInt(event.time, 10) / take.playback.ppq / 4 - (bar - 1)) < 0.06);
/** The last bar of each of the form's sections but the final one. */
export const transitions = Array.from({ length: 15 }, (_, i) => i * 8 + 8);

/** Opens the desk on the guide, with the band that follows the sax selected. */
export async function openGuide(page: Page): Promise<void> {
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: 1280, height: 850 });
	await page.goto('/musicality');
	// A later guide is the one the desk opens first. This one loads when its tune is chosen.
	await page.getByTestId('listening-tune').selectOption('scenario-rhythm-listening-band');
	await expect(page.getByTestId('follow-band')).toHaveText('This band follows the sax.');
}
