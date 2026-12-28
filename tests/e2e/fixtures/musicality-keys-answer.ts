import type { Page } from '@playwright/test';
import { expect } from './test';
import { seedOnboardedAnonymous } from './storage';
import { stubCdnInstrumentSamples } from './audio';
import type { exportTake } from './musicality-listening';

/**
 * What musicality-keys-answer.spec.ts and
 * musicality-keys-answer-released-band.spec.ts share.
 *
 * The guide's two bands were one test until 2026-12-12 and are one file each
 * since 2026-12-13, because in a two-browser run each browser plays a file's
 * tests one after another (two takes, nine minutes on one node). That test
 * played both takes back to back, nine and a half minutes in each browser,
 * the longest test in the suite and the floor under the whole real-time job.
 * Each take is still played whole and judged as before; the two now run side
 * by side. What needed both takes in one place, the head in being planned the
 * same either way, is pinned without a browser by keys-answer-guide.test.ts
 * ('plays what the 0.48.0 band plays until the first answer, and that band
 * never answers').
 */
export type Take = Awaited<ReturnType<typeof exportTake>>;
/** One chord of a take's piano part. */
type Chord = NonNullable<Take['playback']['generated']>['compEvents'][number];
/** The piano's chords in a one-based performed bar. */
export const chords = (take: Take, bar: number): Chord[] => take.playback.generated!.compEvents.filter(event =>
	Math.floor(parseInt(event.time, 10) / take.playback.ppq / 4) === bar - 1);
/** The one-based performed bars in which the piano answers the soloist. */
export const answers = (take: Take): number[] => [...new Set(take.playback.generated!.compEvents.filter(event => event.soloistAnswer)
	.map(event => Math.floor(parseInt(event.time, 10) / take.playback.ppq / 4) + 1))];

/** Opens the desk on the guide, with the band that answers selected. */
export async function openGuide(page: Page): Promise<void> {
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: 1280, height: 850 });
	await page.goto('/musicality');
	await page.getByRole('button', { name: 'Piano replies to the sax' }).click();
	await expect(page.getByTestId('listening-tune')).toHaveValue('scenario-fly-listening-band');
}
