/**
 * /tunes/[id]?licks=1 — the Autumn Leaves head→changes sheet swap, and the
 * key centers through a session. The setup screen is in `tune-practice.spec.ts`;
 * the helpers are in `fixtures/tune-practice-session.ts`.
 *
 * These tests were one file, `tune-practice.spec.ts`, until 2026-12-13. It was
 * split because CI hands whole spec files to nodes, and that one kept a node
 * busy for about four and a half minutes. Add a new file rather than growing
 * one.
 */

import { threeLaneSheet } from '../helpers/tune-fixtures';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedTunes } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import {
	autumnLeavesFixture,
	expectChartVisibleInFollowViewport,
	setTempoMax,
	startPracticeSession,
	systemSignature
} from './fixtures/tune-practice-session';

/**
 * Live session: the chart must remain visible through the head→changes swap
 * and the first insertion window. Regression for the Firefox report where
 * Autumn Leaves' score vanished as soon as the first lick point arrived
 * (stale translateY after re-render + unstable follow viewport height).
 *
 * Serial: both tests own Tone/AudioContext; parallel starts flake.
 */
test.describe.serial('tune practice session follow-scroll', () => {
	test('chart stays visible through first insertion (Autumn Leaves)', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		// Outer clock > sum of inner budgets (45s start + 75s window + 10s end).
		test.setTimeout(150_000);

		const autumnLeaves = {
			...autumnLeavesFixture,
			id: 'e2e-autumn-leaves',
			source: 'user' as const
		};

		await seedOnboardedAnonymous(page);
		await seedTunes(page, [autumnLeaves]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/e2e-autumn-leaves?licks=1');

		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();

		await setTempoMax(page);
		await startPracticeSession(page);

		// The head chart is the lead sheet as the detail page engraves it:
		// pickup + 4 bars, then the [1] line, the [2] line (opening on its own
		// barline since 2026-10-25), and B in fours.
		const headSignature = await systemSignature(page);
		expect(headSignature).toEqual([5, 4, 4, 4, 4, 4, 4]);

		await expect(
			page.getByRole('region', { name: /Solo chord chart, solo/i })
		).toBeVisible({ timeout: 75_000 });

		for (let i = 0; i < 5; i++) {
			await expectChartVisibleInFollowViewport(page);
			await page.waitForTimeout(200);
		}

		// 2026-09-16: the head→changes swap re-engraved a different layout —
		// the melody-free sheet lost its pickup (inferred from the notes just
		// removed) and widened to 6 bars a line, so the second A landed on a
		// lone pickup bar with the [2] bars compressed under a split [1]. The
		// changes sheet must break its systems exactly like the head sheet.
		await expect(page.getByTestId('tune-chord-chart')).toBeVisible();
		await expect(page.locator('.abcjs-container svg')).toHaveCount(0);
		await expect(page.locator('.tcc-bar.active')).toHaveCount(1);

		await page.getByRole('button', { name: /^stop$/i }).click();
		// Which heading the report carries depends on whether an opening had closed before Stop
		// ("Take complete") or none had ("Session review"); either way the report is up.
		await expect(page.getByRole('heading', { name: /take complete|session review/i })).toBeVisible({
			timeout: 10_000
		});
	});
});

for (const [showCenters, style] of [[true, 'Full bar'], [true, 'Top strip'], [false, 'Top strip']] as const)
test(`key centers follow the solo and respect the setup switch: ${style}, ${showCenters}`, async ({ page, browserName }) => {
	test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI, 'Headless Linux Firefox has no audio device');
	await page.setViewportSize({ width: 390, height: 844 });
	await seedOnboardedAnonymous(page);
	const tune = threeLaneSheet();
	for (const note of tune.sections[0].notes) note.pitch = 84;
	await seedTunes(page, [tune]);
	await page.goto('/settings');
	await page.getByRole('radio', { name:style }).check();
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/tunes/three-lane-centers');
	const ledger = page.locator('.abcjs-ledger');
	await expect(page.locator('.abcjs-staff')).toHaveCount(3);
	const regularLedgers = await ledger.count();
	await page.getByRole('switch', { name: 'Lick Practice' }).click();
	await expect(page.locator('.unified-practice')).toBeVisible();
	await expect(ledger).toHaveCount(regularLedgers);
	const toggle = page.getByRole('switch', { name: 'Show key centers', exact: true });
	await expect(toggle).toHaveAttribute('aria-checked', 'true');
	if (!showCenters) await toggle.click();

	await setTempoMax(page);
	await startPracticeSession(page);
	await expect(page.getByText(/Head · (Bar|Pickup)/)).toBeVisible();
	const legend = page.getByRole('list', { name: 'Key center legend', exact: true });
	await expect(legend).toBeHidden();
	await expect(page.locator('.following .abcjs-staff')).toHaveCount(3);
	await expect(ledger).toHaveCount(regularLedgers);
	const headInk = page.locator('.following .key-center-ink');
	if (showCenters) await expect(headInk.first()).toBeVisible();
	else await expect(headInk).toHaveCount(0);
	await expect(headInk.locator('text')).toHaveCount(0);
	const chart = page.getByTestId('tune-chord-chart');
	await expect(chart).toBeVisible({ timeout: 20_000 });
	await expect(chart.locator('.solo-cues').first()).toBeVisible();
	// Playback focus keeps the legend off the page while the solo chart carries the colors.
	await expect(legend).toBeHidden();
	if (showCenters) {
		const centers = chart.locator('.solo-harmony[data-key-center]');
		await expect(centers.first()).toBeVisible();
		await expect(centers.first()).toHaveAttribute('data-treatment', style === 'Full bar' ? 'full-bar' : 'top-strip');
		expect(await chart.locator('[data-bar]').evaluateAll(bars => bars.every(bar =>
			bar.querySelectorAll('[data-key-center]').length <= 1 &&
			!bar.querySelector('.solo-cues [data-key-center]')))).toBe(true);
	} else {
		await expect(legend).toHaveCount(0);
		await expect(chart.locator('[data-key-center]')).toHaveCount(0);
	}
	await page.getByRole('button', { name: /^stop$/i }).click();
});
