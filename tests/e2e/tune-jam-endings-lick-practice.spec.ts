/**
 * The lick-practice half of the alternate-ending jam tests: the tune page
 * with Lick Practice switched on, plus the headless tune that has no
 * alternate endings.
 *
 * These tests were part of tune-jam-endings.spec.ts until 2026-12-13. CI
 * hands whole spec files to nodes and that file kept a node busy about three
 * minutes, so it was split in two. A new endings test goes in a new spec
 * file rather than growing this one.
 */
import { setTuneTempo } from './fixtures/tune-setup';
import { MANKUNKU_BLUES } from '../../src/lib/data/tunes/mankunku-blues';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedTunes, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { endings } from './fixtures/tune-jam-endings';

// The tune-desk half (practice = false) is in tune-jam-endings.spec.ts.
for (const practice of [true]) {
	for (const head of [true, false]) {
		test(`${practice ? 'lick practice' : 'tune desk'} resolves endings with ${head ? 'head and outro' : 'solos only'}`, async ({ page, browserName }, info) => {
			test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
				'Linux Firefox has no audio device for Tone.start');
			test.setTimeout(60_000);
			await page.setViewportSize({ width: practice ? 390 : 1440, height: 1000 });
			// Keep the band enabled so loop/coda handoffs also exercise the
			// released arrangement and its rebased performance-form metadata.
			await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true }, 'tour-state': TOUR_DISMISSED });
			await seedStorage(page, { 'tune-practice-choruses': 2 });
			await seedTunes(page, [head || practice ? endings : { ...endings, sections: endings.sections.map(section => ({ ...section, notes: [] })) }]);
			await installAudioMock(page);
			await stubCdnInstrumentSamples(page);
			await page.goto(`/tunes/jam-endings${practice ? '?licks=1' : ''}`);
			if (practice && !head) {

				await page.getByRole('switch', { name: 'Head' }).click();
				await page.getByRole('switch', { name: 'Outro', exact: true }).click();
			}
			const score = page.locator('.abcjs-container');
			if (!practice && !head) {
				const preview = page.getByTestId('tune-chord-chart');
				await expect(preview.getByLabel('A7', { exact: true })).toBeVisible();
				await expect(preview.getByLabel('GΔ7', { exact: true })).toHaveCount(0);
			} else {
				await expect(score).toContainText('A7');
				await expect(score).not.toContainText('GΔ7');
			}

			await setTuneTempo(page, 180);

			await page.getByRole('button', { name: 'Play', exact: true }).click();
			const chart = page.getByTestId('tune-chord-chart');
			await expect(chart).toBeVisible({ timeout: 30_000 });
			await expect(chart.locator('[data-bar="2"] .chord-symbol')).toContainText('A');
			await expect(chart.locator('[data-bar="2"] .chord-symbol')).not.toContainText('G');
			await expect(chart.locator('.tcc-bar')).toHaveCount(3);
			await page.screenshot({ path: info.outputPath('returning.png'), fullPage: true });
			if (head) {
				await expect(page.locator('.td-status, .practice-session').getByText(/Outro/).first()).toBeVisible({ timeout: 20_000 });
				await expect(score).toContainText('GΔ7');
				await expect(score).not.toContainText('A7');
				await expect(chart).toHaveCount(0);
			} else {
				await expect(chart.locator('[data-bar="2"] .chord-symbol')).toContainText('G', { timeout: 15_000 });
				await expect(chart.locator('[data-bar="2"] .chord-symbol')).not.toContainText('A');
				await expect(chart.locator('.tcc-bar')).toHaveCount(4);
				await expect.poll(() => chart.locator('.tcc-bar.active').getAttribute('data-bar'), { timeout: 10_000, intervals: [100] }).toBe('3');
			}
			await page.screenshot({ path: info.outputPath('closing.png'), fullPage: true });
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
			if (practice) await expect(page.getByRole('heading', { name: /^(Take complete|Session review) — / })).toBeVisible({ timeout: 15_000 });
			else await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 15_000 });
		});
	}
}

test('a headless tune without alternate endings keeps cues on the last solo', async ({ page, browserName }) => {
	test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
		'Linux Firefox has no audio device for Tone.start');
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [{ ...endings, sections: [{ ...endings.sections[0], repeatStart: undefined }] }]);
	await seedStorage(page, { 'tune-practice-choruses': 2 });
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/tunes/jam-endings?licks=1');

	await page.getByRole('switch', { name: 'Head' }).click();
	await page.getByRole('switch', { name: 'Outro', exact: true }).click();

	await setTuneTempo(page, 180);

	await page.getByRole('button', { name: 'Play', exact: true }).click();
	const chart = page.getByTestId('tune-chord-chart');
	await expect(chart.locator('.solo-cues [data-marker-id]').first()).toBeVisible({ timeout: 30_000 });
	await expect(page.getByRole('region', { name: 'Solo chord chart, solo 2 of 2' })).toBeVisible({ timeout: 10_000 });
	await expect(chart.locator('.solo-cues [data-marker-id]').first()).toBeVisible();
	await page.getByRole('button', { name: 'Stop', exact: true }).click();
});

// The tune-desk half (practice = false) is in tune-jam-endings.spec.ts.
for (const practice of [true]) {
	test(`${practice ? 'lick practice' : 'tune desk'} fits either blues ending beside bars 9 and 10`, async ({ page, browserName }, info) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Linux Firefox has no audio device for Tone.start');
		test.setTimeout(65_000);
		await page.setViewportSize({ width: 1440, height: 900 });
		await seedOnboardedAnonymous(page);
		await seedStorage(page, { 'tune-practice-choruses': 1 });
		await seedTunes(page, [{ ...MANKUNKU_BLUES, id: 'blues-layout', source: 'user', sections: MANKUNKU_BLUES.sections.slice(1) }]);
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);
		await page.goto(`/tunes/blues-layout${practice ? '?licks=1' : ''}`);
		const systems = page.locator('.abcjs-staff-wrapper');
		await expect(systems).toHaveCount(3);

		await setTuneTempo(page, 240);

		await page.getByRole('button', { name: 'Play', exact: true }).click();
		const chart = page.getByTestId('tune-chord-chart');
		await expect(chart).toBeVisible({ timeout: 30_000 });
		const row = await chart.locator('.tcc-bar').evaluateAll(bars => bars.slice(8, 12).map(bar => {
			const box = bar.getBoundingClientRect();
			return { top: box.top, left: box.left, width: box.width };
		}));
		expect(row).toHaveLength(4);
		expect(Math.max(...row.map(bar => bar.top)) - Math.min(...row.map(bar => bar.top))).toBeLessThan(1);
		for (let i = 1; i < row.length; i++) expect(Math.abs(row[i].left - row[i - 1].left - row[i - 1].width)).toBeLessThan(1);
		await page.screenshot({ path: info.outputPath('blues-third-row.png'), fullPage: true });
		await expect(page.locator('.td-status, .practice-session').getByText(/Outro/).first()).toBeVisible({ timeout: 20_000 });
		await expect(systems).toHaveCount(3);
		await page.screenshot({ path: info.outputPath('blues-outro.png'), fullPage: true });
		await page.getByRole('button', { name: 'Stop', exact: true }).click();
	});
}
