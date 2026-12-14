/**
 * The Fly Me to the Moon guide's take with the 0.48.0 band, whose piano
 * never answers. The band that answers is in musicality-keys-answer.spec.ts.
 *
 * The two takes were one file, musicality-keys-answer.spec.ts, until
 * 2026-12-13. CI hands whole spec files to nodes and a browser plays a
 * file's tests one after another, so the two takes kept one node busy nine
 * minutes. A new take goes in a new spec file rather than growing this one.
 */
import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { causalProvenance, exportTake } from './fixtures/musicality-listening';
import { answers, chords, openGuide } from './fixtures/musicality-keys-answer';

test('the Fly Me to the Moon guide plays the same tune with the 0.48.0 band, whose piano never answers and stops under the run', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(480_000);
	await openGuide(page);
	await expect(page.getByTestId('follow-band')).toHaveText('This piano answers the sax.');
	await page.getByRole('button', { name: 'Hear the 0.48.0 band' }).click();
	await expect(page.getByTestId('follow-band')).toHaveText('This is the 0.48.0 band. Its piano does not answer the sax.');
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 330_000 });
	const before = await exportTake(page);
	// This band hears the same sax. Its piano does not answer, and it stops under the run.
	expect(causalProvenance(before.playback).soloFollow!.condition).toBe('following');
	expect(answers(before)).toEqual([]);
	for (const bar of [40, 54, 62, 82, 89]) expect(chords(before, bar).length, `bar ${bar}`).toBeGreaterThan(0);
	for (const bar of [77, 78, 79, 80, 81]) expect(chords(before, bar), `bar ${bar}`).toHaveLength(0);
	await expect(page.getByRole('button', { name: 'Hear the piano answer' })).toBeEnabled();
});
