import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous, seedUserLicks, seedStorage } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { LEAD_AHEAD_PROGRESS, SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';

/**
 * Seed an onboarded anonymous player whose bebop lick is tagged for practice
 * over the major ii-V-I, with the progress seed for the kind of session, and
 * install the audio mock with its microphone tracks recorded. Then start the
 * session: Deep Practice from the lick's page when `deep`, else Daily Practice
 * from the setup page.
 */
async function start(page: Page, deep: boolean): Promise<void> {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...(deep ? SEEDED_PROGRESS : LEAD_AHEAD_PROGRESS)
	});
	await installAudioMock(page, { trackMicrophoneStreams: true });
	await stubCdnInstrumentSamples(page);
	if (deep) await page.goto('/licks/e2e-user-lick-bebop');
	else await page.goto('/lick-practice');
	await page.getByRole('button', { name: deep ? /^practice this lick$/i : /start daily practice/i }).click();
}

/** The lick-practice session log as saved in localStorage: each entry's id and its report's attempt count. */
function sessions(page: Page): Promise<{ id: string; attempts: number }[]> {
	return page.evaluate(() =>
		JSON.parse(localStorage.getItem('mankunku:lick-practice-sessions') ?? '[]')
			.map((entry: { id: string; report: { totalAttempts: number } }) =>
				({ id: entry.id, attempts: entry.report.totalAttempts })));
}

/**
 * The state of every microphone track the mock has handed the page, in the
 * order they were opened: `live` while the page holds it, `ended` once released.
 */
function tracks(page: Page): Promise<string[]> {
	return page.evaluate(() => (window as unknown as { __mockMicTracks: MediaStreamTrack[] })
		.__mockMicTracks.map(track => track.readyState));
}

test('Daily pauses on the second key, preserves the rehearsal pass and finishes one report', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(100_000);
	await start(page, false);
	const row = page.locator('.row.current[data-key="Bb"]');
	const passTwo = row.locator('.phase-tab[data-pass="2"]');
	await expect(passTwo).toBeVisible({ timeout: 60_000 });
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(page.getByText('Paused', { exact: true })).toBeVisible();
	await expect(page.locator('.chart-wrap.recording')).toHaveCount(0);
	expect(await tracks(page)).toEqual(['ended']);
	const log = await sessions(page);
	expect(log).toEqual([{ id: expect.any(String), attempts: 1 }]);
	const clock = page.locator('span.tabular-nums').filter({ hasText: /left|over/ });
	const frozen = await clock.innerText();
	await page.screenshot({ path: test.info().outputPath('daily-paused.png'), fullPage: true });
	// Span two timer ticks while the mic is released.
	await page.waitForTimeout(2100);
	await expect(clock).toHaveText(frozen);
	// Every pass the play tab shows from here on, in order. Waiting for pass 2
	// to be visible is not enough: a resume that went back to pass 1 reaches
	// pass 2 as well, a few seconds later (CodeRabbit on PR #333).
	await page.evaluate(() => {
		const passes: string[] = [];
		(window as unknown as { __resumedPasses: string[] }).__resumedPasses = passes;
		new MutationObserver(() => {
			const pass = document
				.querySelector('.row.current[data-key="Bb"] .phase-tab[data-kind="play"]')
				?.getAttribute('data-pass');
			if (pass && passes[passes.length - 1] !== pass) passes.push(pass);
		}).observe(document.body, { subtree: true, childList: true, attributes: true });
	});
	await page.getByRole('button', { name: 'Resume', exact: true }).click();
	await expect(row.locator('.phase-tab[data-kind="play-in"]')).toBeVisible();
	await expect(passTwo).toBeVisible();
	expect(await tracks(page)).toEqual(['ended', 'live']);
	await expect(row.locator('.phase-tab[data-pass="3"]')).toBeVisible({ timeout: 15_000 });
	// The unfinished pass is the first one played again, and the one before it is not.
	expect(await page.evaluate(() => (window as unknown as { __resumedPasses: string[] }).__resumedPasses))
		.toEqual(['2', '3']);
	await expect(clock).not.toHaveText(frozen);
	await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible({ timeout: 20_000 });
	expect(await sessions(page)).toEqual([{ id: log[0].id, attempts: 2 }]);
	expect(await tracks(page)).toEqual(['ended', 'ended']);
});

test('Deep retries an interrupted take after mic refusal and can end while paused', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 375, height: 812 });
	await start(page, true);
	const play = page.locator('.row.current .phase-tab[data-kind="play"]');
	await expect(play).toBeVisible({ timeout: 45_000 });
	const pause = page.getByRole('button', { name: 'Pause', exact: true });
	const resume = page.getByRole('button', { name: 'Resume', exact: true });
	await pause.click();
	expect(await sessions(page)).toEqual([]);
	await page.evaluate(() => {
		const original = MediaDevices.prototype.getUserMedia;
		MediaDevices.prototype.getUserMedia = async () => {
			MediaDevices.prototype.getUserMedia = original;
			throw new DOMException('Permission denied', 'NotAllowedError');
		};
	});
	await resume.click();
	await expect(page.getByTestId('mic-error')).toBeVisible();
	await resume.click();
	await expect(play).toBeVisible({ timeout: 10_000 });
	await expect.poll(() => sessions(page), { timeout: 15_000 }).toHaveLength(1);
	await pause.click();
	await expect(resume).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('deep-paused.png'), fullPage: true });
	await page.getByRole('button', { name: 'End Session' }).click();
	await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible();
	const summary = page.locator('.deep-summary');
	await expect(page.getByText('Deep Practice', { exact: true })).toHaveCount(1);
	await expect(summary).toContainText('Saved tempo for Daily Practice ·');
	await expect(summary).not.toContainText(/Deep Practice|ramps from there/);
	const map = page.getByRole('region', { name: 'Scores by lick and key' });
	await expect(map.getByRole('button', { name: /this session.*rolling score/ })).toHaveCount(1);
	for (const width of [375, 320]) {
		await page.setViewportSize({ width, height: 812 });
		await expect.poll((): Promise<boolean> => map.evaluate((el: Element): boolean => el.scrollWidth <= el.clientWidth)).toBe(true);
		await expect.poll((): Promise<boolean> => page.evaluate((): boolean => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath(`deep-notes-${width}.png`), fullPage: true });
	}
	expect(await sessions(page)).toEqual([{ id: expect.any(String), attempts: 1 }]);
	expect(await tracks(page)).toEqual(['ended', 'ended']);
});
