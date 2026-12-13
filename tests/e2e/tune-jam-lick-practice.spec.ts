/**
 * The lick-practice half of the tune jam tests: the same head, solos and
 * outro flow as tune-jam.spec.ts, run from the tune page with Lick Practice
 * switched on.
 *
 * These tests were part of tune-jam.spec.ts until 2026-12-13. CI hands whole
 * spec files to nodes and that file kept a node busy about three minutes, so
 * it was split in two. A new jam test goes in a new spec file rather than
 * growing this one.
 */
import { setTuneTempo } from './fixtures/tune-setup';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedTunes } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { anticipationTune, jamTune } from './fixtures/tune-jam';

test.beforeEach(async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [jamTune, { ...jamTune, id: 'e2e-long-jam', sections: [{ ...jamTune.sections[0], bars: 12,
		harmony: [{ ...jamTune.sections[0].harmony[0], duration: [12, 1] }] }] }, anticipationTune]);
	await seedStorage(page, { 'tune-practice-choruses': 2 });
});

// The tune-desk half (practice = false) is in tune-jam.spec.ts.
for (const practice of [true]) {
	test(`${practice ? 'lick practice' : 'tune desk'} keeps later solo bars visible on a phone`, async ({ page, browserName }) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Linux Firefox has no audio device for Tone.start');
		test.setTimeout(60_000);
		await page.setViewportSize({ width: 390, height: 800 });
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);
		await page.goto(`/tunes/e2e-long-jam${practice ? '?licks=1' : ''}`);


		await setTuneTempo(page, 240);

		await page.getByRole('button', { name: 'Play', exact: true }).click();
		const chart = page.getByTestId('tune-chord-chart');
		await expect(chart).toBeVisible({ timeout: 30_000 });
		await expect.poll(() => chart.locator('.tcc-bar.active').getAttribute('data-bar'), { timeout: 15_000, intervals: [50] }).toBe('4');
		const offsets = await chart.evaluate(async element => {
			const samples: number[] = [];
			const end = performance.now() + 300;
			while (performance.now() < end) {
				samples.push(Number(element.getAttribute('data-follow-offset')));
				await new Promise(requestAnimationFrame);
			}
			return samples;
		});
		expect(new Set(offsets.map(offset => Math.round(offset))).size).toBeGreaterThan(2);
		expect(offsets.at(-1)!).toBeLessThan(offsets[0] - 5);
		await expect.poll(() => chart.locator('.tcc-bar.active').getAttribute('data-bar'), { timeout: 15_000, intervals: [100] }).toBe('8');
		await expect.poll(() => chart.evaluate(element => {
			const active = element.querySelector('.tcc-bar.active')!.getBoundingClientRect();
			const viewport = element.getBoundingClientRect();
			return getComputedStyle(element).overflowY === 'hidden' && element.scrollTop === 0 && Number(element.getAttribute('data-follow-offset')) < 0 && active.top >= viewport.top && active.bottom <= viewport.bottom;
		})).toBe(true);
		// The top is readable before the downbeat; the active chord still
		// belongs to the final bar of the sounding chorus.
		await expect.poll(() => chart.evaluate(element => ({
			offset: Number(element.getAttribute('data-follow-offset')),
			active: element.querySelector('.tcc-bar.active')?.getAttribute('data-bar')
		})), { timeout: 8_000, intervals: [25] }).toEqual({ offset: 0, active: '11' });
		const secondChorus = practice ? page.getByRole('region', { name: 'Solo chord chart, solo 2 of 2' }) : page.locator('.td-status').getByText(/Solo 2 of 2/);
		await expect(secondChorus).toBeVisible({ timeout: 12_000 });
		await expect.poll(async () => Number(await chart.getAttribute('data-follow-offset'))).toBe(0);
		await page.getByRole('button', { name: 'Stop', exact: true }).click();
	});
	for (const width of [1440, 390]) {
		test(`${practice ? 'lick practice' : 'tune desk'} plays head, two solos and outro at ${width}px`, async ({ page, browserName }, info) => {
			test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
				'Linux Firefox has no audio device for Tone.start');
			test.setTimeout(60_000);
			await page.setViewportSize({ width, height: 1000 });
			await installAudioMock(page);
			await stubCdnInstrumentSamples(page);
			await page.goto(`/tunes/e2e-jam${practice ? '?licks=1' : ''}`);
			await expect(page.locator('.abcjs-container svg')).toBeVisible();
			await page.getByRole('button', { name: 'Play', exact: true }).click();
			await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible({ timeout: 30_000 });
			await expect(page.getByTestId('tune-chord-chart')).toBeVisible({ timeout: 20_000 });
			// Chords must arrive during the head's early return, before solo audio starts.
			await expect(page.getByText(practice ? /Head — melody once/ : /Head · Bar/).first()).toBeVisible();
			await expect(page.locator('.abcjs-container svg')).toHaveCount(0);
			await expect(page.locator('.tcc-bar.active')).toHaveCount(1);
			await expect(page.locator('.tcc-bar .chord-symbol').first()).toContainText('D');
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
			if (practice) {
				const solo = page.getByRole('region', { name: 'Solo chord chart, solo 1 of 2' });
				await expect(solo).toBeVisible();
				await expect(solo.locator('.solo-cues').first()).toHaveCSS('padding-bottom', '8px');
				await expect(solo.locator('.solo-cues p').first()).toHaveCSS('font-size', width === 1440 ? '14px' : '11px');
				await expect(page.locator('.practice-session')).not.toContainText(/Solo \d+ of|Your turn|Comping — insertion|\b\d+:\d{2}\b/i);
			}
			await page.screenshot({ path: info.outputPath(`solo-${width}.png`), fullPage: true });
			await expect(page.locator('.td-status, .practice-session').getByText(/Outro/).first()).toBeVisible({ timeout: 20_000 });
			await expect(page.getByTestId('tune-chord-chart')).toHaveCount(0);
			await expect(page.locator('.abcjs-container svg')).toBeVisible();
			await expect(page.locator('svg text.range-marker-label')).toHaveCount(0);
			await page.screenshot({ path: info.outputPath(`outro-${width}.png`), fullPage: true });
			if (practice) {
				const report = page.getByTestId('tune-practice-report');
				await expect(report.getByRole('heading', { name: 'Take complete' })).toBeVisible({ timeout: 10_000 });
				await report.getByRole('button', { name: 'Back to tune' }).click();
			} else await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 10_000 });
			await expect(page.getByRole('region', { name: 'Session setup' })).toBeVisible();
			await expect(page.locator('nav')).toBeVisible();
		});
	}
}
