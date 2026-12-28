/**
 * The Rhythm Changes guide's take with the released band, which reads only
 * the form. The band that follows the sax is in
 * musicality-soloist-setups.spec.ts.
 *
 * The two takes were one file, musicality-soloist-setups.spec.ts, until
 * 2026-12-13. CI hands whole spec files to nodes and a browser plays a
 * file's tests one after another, so the two takes kept one node busy seven
 * minutes. A new take goes in a new spec file rather than growing this one.
 */
import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { causalProvenance, exportTake } from './fixtures/musicality-listening';
import { announced, crashOnOne, drums, openGuide, transitions } from './fixtures/musicality-soloist-setups';

test('the Rhythm Changes guide plays the same tune with the released band, which reads only the form', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(360_000);
	await openGuide(page);
	await page.getByRole('button', { name: 'Hear the released band' }).click();
	await expect(page.getByTestId('follow-band')).toHaveText('The released band follows the chart without responding to the sax.');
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
