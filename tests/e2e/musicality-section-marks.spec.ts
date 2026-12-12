import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { exportTake } from './fixtures/musicality-listening';

test('the section-fill guides show the graded fills in each style and compare the released band', async ({ page }) => {
	requireRealtimeAudio(page);
	// Two Ballad takes of 52 bars at 92 BPM, about two and a quarter minutes each.
	test.setTimeout(480_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: 1280, height: 850 });
	// A later guide is the one the desk opens first. This one loads from its own link.
	await page.goto('/musicality#guide-marks-swing');
	await expect(page.getByTestId('listening-tune')).toHaveValue('ls-rhythm-changes');
	const guide = page.getByRole('region', { name: 'Section fills guide' });
	await expect(guide).toContainText('Follow the drummer\'s fill at the end of each section.');
	await expect(guide).toContainText('Two soft snare taps on beat four lead into a repeat of the same section');
	await expect(page.getByTestId('marks-band')).toHaveText('This band plays the new fills.');
	await expect(page.getByTestId('marks-swing')).toBeDisabled();
	const score = page.getByTestId('listening-score');
	const cue = (bar: number) => score.locator(`text[data-marker-id="listening-cue-${bar}"]`).first();
	// The score is the whole take, so every marked bar of all three passes is on the page.
	for (const [bar, label] of [[8, 'Two taps'], [16, 'Bigger fill'], [32, 'Four taps'], [48, 'Three taps'], [64, 'Four taps'], [80, 'Three taps']] as const) await expect(cue(bar)).toHaveText(label);
	for (const label of ['Head in · A', 'Solo · B', 'Head out · A']) await expect(score).toContainText(label);

	// Each style has its own guide, on its own tune.
	await page.getByTestId('marks-bossa').click();
	await expect(page.getByTestId('listening-tune')).toHaveValue('scenario-all-the-things-you-are');
	await expect(guide).toContainText('The rim clicks give way and the snare plays the fill');
	await expect(cue(36)).toHaveText('Four taps');
	await expect(cue(96)).toHaveText('Three taps');
	await page.getByTestId('marks-straight').click();
	await expect(page.getByTestId('listening-tune')).toHaveValue('scenario-fly-me-to-the-moon');
	await expect(guide).toContainText('In Straight the fills are the Swing ones played as even eighths');
	await expect(cue(16)).toHaveText('Two taps');
	await page.getByTestId('marks-ballad').click();
	await expect(page.getByTestId('listening-tune')).toHaveValue('ls-mankunku-blues');
	await expect(guide).toContainText('In a Ballad the fill is a soft snare triplet on beat four');
	for (const [bar, label] of [[4, 'Three taps'], [16, 'Four taps'], [28, 'Four taps'], [40, 'Four taps']] as const) await expect(cue(bar)).toHaveText(label);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

	type Take = Awaited<ReturnType<typeof exportTake>>;
	/** The drummer's snare strokes other than timekeeping in the second half of a bar, as beats of the bar. */
	const taps = (take: Take, bar: number) => take.playback.generated!.drumEvents.flatMap(event => {
		const beat = parseInt(event.time, 10) / take.playback.ppq - (bar - 1) * 4;
		return event.role === 'commentary' && event.drum === 'snare' && beat >= 1.9 && beat < 4 ? [Number(beat.toFixed(2))] : [];
	}).sort();
	/** The scheduled strokes carry the drummer's timing feel, a few hundredths of a beat. */
	const expectTaps = (take: Take, bar: number, beats: number[]) => {
		const played = taps(take, bar);
		expect(played, `bar ${bar}`).toHaveLength(beats.length);
		for (const [i, beat] of beats.entries()) expect(Math.abs(played[i] - beat), `bar ${bar} beat ${beat}`).toBeLessThan(0.06);
	};

	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 200_000 });
	const graded = await exportTake(page);
	expect(graded.completion).toBe('complete');
	expect(graded.session.bars).toHaveLength(52);
	// Three triplet taps out of the introduction, four into each new chorus, and nothing on the last bar.
	expectTaps(graded, 4, [3, 3.33, 3.67]);
	for (const bar of [16, 28, 40]) expectTaps(graded, bar, [2.5, 3, 3.33, 3.67]);
	expect(taps(graded, 52)).toEqual([]);

	await page.getByTestId('marks-toggle').click();
	await expect(page.getByTestId('marks-band')).toHaveText('This is the released band.');
	await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 200_000 });
	const released = await exportTake(page);
	expect(released.completion).toBe('complete');
	// The released band plays no mark in a Ballad.
	for (const bar of [4, 16, 28, 40]) expect(taps(released, bar), `bar ${bar}`).toEqual([]);
	await expect(page.getByRole('button', { name: 'Hear the new fills' })).toBeEnabled();
});
