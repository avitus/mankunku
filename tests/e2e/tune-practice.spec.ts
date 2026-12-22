/**
 * The setup screen and three of the session tests. The other session tests are
 * in `tune-practice-freestyle.spec.ts` and `tune-practice-autumn-leaves.spec.ts`;
 * the helpers all three share are in `fixtures/tune-practice-session.ts`.
 *
 * These tests were one file, `tune-practice.spec.ts`, until 2026-12-13. It was
 * split because CI hands whole spec files to nodes, and that one kept a node
 * busy for about four and a half minutes. Add a new file rather than growing
 * one.
 */

import { openTuneSettings } from './fixtures/tune-setup';
import { test, expect } from './fixtures/test';
import { SAINTS_USER_TUNE, seedOnboardedAnonymous, seedTunes } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import {
	expectChartVisibleInFollowViewport,
	expectToneClockRunning,
	setTempoMax,
	startPracticeSession
} from './fixtures/tune-practice-session';

/**
 * /tunes/[id]?licks=1 — setup screen (no audio) + a session smoke that
 * pins the follow-scroll regression where the chart vanished at the first
 * insertion / head→changes sheet swap.
 */

test.describe('tune practice setup', () => {
	test.beforeEach(async ({ page }) => {
		await seedOnboardedAnonymous(page);
	});

	test('detail page links into practice setup with detected insertion points', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints');
		await page.getByRole('switch', { name: 'Lick Practice' }).click();
		// Links carry the title slug; the minted id still resolves too.
		await expect(page).toHaveURL(/\/tunes\/e2e-when-the-saints\?licks=1$/);

		await expect(page.getByRole('combobox', { name: 'Practice mode' })).toBeVisible();
		// Compatible major vamps now combine into broader major-region windows.
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();

		// The detector's bar ranges render as marker bands inside the chart SVG,
		// each labeled with its progression name.
		await expect(page.locator('svg rect.range-marker').first()).toBeVisible();
		expect(await page.locator('svg rect.range-marker').count()).toBeGreaterThanOrEqual(3);
		await expect(page.locator('svg text.range-marker-label').first()).toBeVisible();
		const labels = await page.locator('svg text.range-marker-label').allTextContents();
		expect(labels.join(' ')).toMatch(/Major|Dominant|Blues/);
	});

	test('choruses range from 1 to 12 and update the planned insertion count', async ({ page }) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints?licks=1');

		const choruses = page.getByRole('spinbutton', { name: /^choruses$/i });
		await expect(choruses).toHaveValue('1');
		await expect(choruses).toHaveAttribute('min', '1');
		await expect(choruses).toHaveAttribute('max', '12');
		await expect(async () => {
			await choruses.fill('12');
			await choruses.press('Tab');
			await expect(choruses).toHaveValue('12', { timeout: 1000 });
		}).toPass();
		await expect(page.getByText(/36 insertion points/i)).toBeVisible();
		await choruses.fill('1');
		await choruses.press('Tab');
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await choruses.press('ArrowUp');
		await expect(page.getByText(/6 insertion points/i)).toBeVisible();
		await expectToneClockRunning(page);
		await page.reload();

		await expect(choruses).toHaveValue('2');
		await expect(page.getByText(/6 insertion points/i)).toBeVisible();
		await expectToneClockRunning(page);
		await page.goto('/tunes/ls-mankunku-blues?licks=1');

		await expect(choruses).toHaveValue('2');
	});

	test('mankunku blues previews its ii-V, turnarounds, and blues bars', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await page.goto('/tunes/ls-mankunku-blues?licks=1');

		// With the default head-first setting, only the SOLO pass of the
		// whole-form repeat is practiceable (the jazz form rule): 2 blues windows,
		// 1 short ii-V-I, 1 long turnaround and 1 short turnaround. Scope to the summary paragraph — the same
		// progression names also render as on-chart marker labels (short ones like
		// "Turnaround" un-truncated), so a bare getByText would match twice.
		const summary = page.locator('p', { hasText: /insertion point/i });
		await expect(summary).toContainText('5 insertion points');
		await expect(summary).toContainText('Short ii-V-I (Maj)');
		await expect(summary).toContainText('Long Turnaround');
		await expect(summary).toContainText('Blues');
		await page.getByRole('switch', { name: /^Head$/i }).click();
		await page.getByRole('switch', { name: 'Outro', exact: true }).click();
		await expect(summary).toContainText('5 insertion points');
		await page.getByRole('spinbutton', { name: /^choruses$/i }).press('ArrowUp');
		await expect(summary).toContainText('10 insertion points');
	});

	test('mode selector and the head toggle', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints?licks=1');

		const head = page.getByRole('switch', { name: /^Head$/i });
		const mode = page.getByLabel('Practice mode');
		await mode.selectOption('freestyle');
		await expect(head).toBeEnabled();
		await expect(page.getByLabel('Chart cues')).toBeHidden();
		await mode.selectOption('points');
		await expect(head).toBeEnabled();
		await expect(page.getByLabel('Target lick')).toBeVisible();
		await expect(page.getByLabel('Chart cues').locator('option')).toHaveText(['Lick names', 'Progressions', 'No cues']);
	});

	test('head switch is disabled on a chords-only chart', async ({
		page,
		consoleCollector: _consoleCollector
	}) => {
		// A user sheet with harmony but no pitched notes: the head cannot play,
		// so the switch reads OFF and unavailable (config.playHead still defaults
		// true — the plan resolves playHead && hasMelody) and the Start caption
		// says why.
		const chordsOnlyTune = {
			id: 'e2e-chords-only',
			title: 'Chords Only',
			composer: 'E2E',
			key: 'C',
			timeSignature: [4, 4],
			style: 'Medium Swing',
			tags: ['e2e'],
			sections: [
				{
					label: 'A',
					bars: 2,
					notes: [
						{ pitch: null, duration: [1, 1], offset: [0, 1] },
						{ pitch: null, duration: [1, 1], offset: [1, 1] }
					],
					harmony: [
						{ chord: { root: 'D', quality: 'min7' }, scaleId: 'major.dorian', startOffset: [0, 1], duration: [1, 2], symbol: 'Dm7' },
						{ chord: { root: 'G', quality: '7' }, scaleId: 'major.mixolydian', startOffset: [1, 2], duration: [1, 2], symbol: 'G7' },
						{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [1, 1], duration: [1, 1], symbol: 'Cmaj7' }
					]
				}
			],
			source: 'user'
		};
		await seedTunes(page, [chordsOnlyTune]);
		await page.goto('/tunes/e2e-chords-only?licks=1');

		const head = page.getByRole('switch', { name: /^Head$/i });
		await expect(head).toBeVisible();
		await expect(head).toBeDisabled();
		await expect(head).toHaveAttribute('aria-checked', 'false');
		// Both the Start caption and the disabled form control explain why.
		await expect(page.getByRole('switch', { name: 'Outro' })).toBeDisabled();
	});

	/**
	 * A refused microphone must stop the session at setup with a reason, and
	 * leave Start usable for a second try — not spin on "Setting up…", and not
	 * play the tune into a session that can never score.
	 */
	test('a refused microphone keeps setup on screen with a banner and Start usable', async ({
		page,
		browserName
	}) => {
		// Mic capture initialises the AudioContext before getUserMedia.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		await page.addInitScript(() => {
			MediaDevices.prototype.getUserMedia = () =>
				Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
		});
		await seedTunes(page, [SAINTS_USER_TUNE]);
		await page.goto('/tunes/e2e-when-the-saints?licks=1');

		const start = page.getByRole('button', { name: /^play$/i });
		await expect(start).toBeEnabled();
		await start.click();

		await expect(page.getByText('Microphone unavailable — check permissions and try again.')).toBeVisible({
			timeout: 20_000
		});
		await expect(start).toBeEnabled();
		await expect(page.getByRole('button', { name: /^stop$/i })).toHaveCount(0);
		await expect(page.locator('[data-testid="chart-scroll-viewport"].following')).toHaveCount(0);
	});
});

/**
 * Live session: the chart must remain visible through the head→changes swap
 * and the first insertion window. Regression for the Firefox report where
 * Autumn Leaves' score vanished as soon as the first lick point arrived
 * (stale translateY after re-render + unstable follow viewport height).
 *
 * Serial: both tests own Tone/AudioContext; parallel starts flake.
 */
test.describe.serial('tune practice session follow-scroll', () => {
	test('finishes three practice choruses with the head played once', async ({ page, browserName }) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() hangs in headless Linux Firefox without an audio device');
		test.setTimeout(90_000);
		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);
		const practiced = {
			id: 'e2e-three-choruses', title: 'Three Choruses', composer: 'E2E', key: 'C',
			timeSignature: [4, 4], style: 'Medium Swing', tags: ['e2e'], source: 'user',
			sections: [{ label: 'A', bars: 2,
				notes: [{ pitch: 60, duration: [1, 4], offset: [0, 1] }],
				harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian',
					startOffset: [0, 1], duration: [2, 1], symbol: 'Cmaj7' }]
			}]
		};
		await seedTunes(page, [{ ...practiced, id: 'a-three-choruses' }, practiced]);
		await page.goto('/tunes/e2e-three-choruses?licks=1');

		await setTempoMax(page);
		await openTuneSettings(page);
		await page.getByLabel('Written key', { exact: true }).selectOption('E');
		const choruses = page.getByRole('spinbutton', { name: /^choruses$/i });
		await choruses.press('ArrowUp');
		await choruses.press('ArrowUp');
		await expect(choruses).toHaveValue('3');
		await expect(page.getByText(/3 insertion points/i)).toBeVisible();
		await startPracticeSession(page);
		// After count-in (1s), head (2s), and the first chorus (2s), the
		// chart must still follow the second practice chorus, not finish early.
		await expect(page.getByRole('region', { name: 'Solo chord chart, solo 2 of 3' })).toBeVisible({ timeout: 20_000 });
		await expectChartVisibleInFollowViewport(page);
		await expect(page.locator('.tcc-bar.active').first()).toBeVisible();
		// Nothing was scored in this session: the report is headed as a review, not as a take.
		await expect(page.getByRole('heading', { name: /session review/i })).toBeVisible({ timeout: 20_000 });
		await expect(page.getByText('No matching licks in this take.', { exact: true })).toBeVisible();
		const report = page.getByTestId('tune-practice-report');
		await expect(report.getByRole('button', { name: 'Back to tune' })).toBeVisible();
		await expect(report.locator('[data-report-chorus]')).toHaveCount(3);
		await expect(report.locator('[data-report-status="unavailable"]')).toHaveCount(3);
		await expect(report.locator('[data-report-status="open"]')).toHaveCount(0);
		await page.screenshot({ path: test.info().outputPath('chorus-report-desktop.png'), fullPage: true });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(report).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		await page.screenshot({ path: test.info().outputPath('chorus-report-mobile.png'), fullPage: true });
	});

	test('chart stays visible through first insertion (Mankunku Blues, head on)', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		// Same Tone.start() hang as ear-training on headless Linux Firefox CI.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		// Outer clock > sum of inner budgets (45s start + 75s window + 10s end).
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/ls-mankunku-blues?licks=1');

		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();

		// Keep head-first ON (default) — the chart swap is the regression trigger.
		await setTempoMax(page);
		await startPracticeSession(page);

		// Wait until the sounding solo, after the head→changes chart swap.
		await expect(
			page.getByRole('region', { name: /Solo chord chart, solo/i })
		).toBeVisible({ timeout: 75_000 });

		// Poll a few frames: a one-frame flash is acceptable; sustained hide is not.
		for (let i = 0; i < 5; i++) {
			await expectChartVisibleInFollowViewport(page);
			await page.waitForTimeout(200);
		}

		await page.getByRole('button', { name: /^stop$/i }).click();
		// Which heading the report carries depends on whether an opening had closed before Stop
		// ("Take complete") or none had ("Session review"); either way the report is up.
		await expect(page.getByRole('heading', { name: /take complete|session review/i })).toBeVisible({
			timeout: 10_000
		});
	});

	test('a session runs with the backing switched off', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		// The override exists so a tune can be taken unaccompanied, and no other
		// test ever starts a session in that state: with no band there is no
		// backing schedule for the window's bleed evidence to read, and the
		// automatic console guard fails the test if that path throws.
		test.setTimeout(150_000);

		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);

		await page.goto('/tunes/ls-mankunku-blues?licks=1');

		await expect(page.getByRole('button', { name: /^play$/i })).toBeVisible();

		const backing = page.getByRole('switch', { name: /backing track/i });
		// Exercise both backing states, then take the tune with only the metronome.
		await expect(backing).toHaveAttribute('aria-checked', 'false');
		await backing.click();
		await expect(backing).toHaveAttribute('aria-checked', 'true');
		await backing.click();
		await expect(backing).toHaveAttribute('aria-checked', 'false');
		await openTuneSettings(page);
		await expect(page.getByRole('switch', { name: 'Melody', exact: true })).toHaveAttribute('aria-checked', 'false');
		await page.keyboard.press('Escape');
		await page.getByRole('switch', { name: 'Metronome', exact: true }).click();
		await expect(page.getByRole('switch', { name: 'Metronome', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Escape');

		await setTempoMax(page);
		await startPracticeSession(page);

		// Reaching a scored window is the point: it is where the missing
		// schedule would be read.
		await expect(
			page.getByRole('region', { name: /Solo chord chart, solo/i })
		).toBeVisible({ timeout: 75_000 });

		await page.getByRole('button', { name: /^stop$/i }).click();
		// Which heading the report carries depends on whether an opening had closed before Stop
		// ("Take complete") or none had ("Session review"); either way the report is up.
		await expect(page.getByRole('heading', { name: /take complete|session review/i })).toBeVisible({
			timeout: 10_000
		});
	});
});
