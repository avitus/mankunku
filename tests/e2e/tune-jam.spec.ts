import { setTuneTempo } from './fixtures/tune-setup';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedTunes } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

const jamTune = {
	id: 'e2e-jam', title: 'Jam Form', key: 'C', timeSignature: [4, 4], tags: [], source: 'user',
	sections: [{ label: 'A', bars: 2,
		notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }, { pitch: 64, offset: [1, 1], duration: [1, 1] }],
		harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [0, 1], duration: [2, 1] }]
	}]
};

/** Chords only; bar 1 changes on beat 3 and again on the and of 4. */
const chord = (root: string, quality: string, startOffset: number[], duration: number[]) =>
	({ chord: { root, quality }, scaleId: 'major.mixolydian', startOffset, duration });
const anticipationTune = { id: 'e2e-anticipation', title: 'Anticipated Chord', key: 'F', timeSignature: [4, 4],
	tags: [], source: 'user', sections: [{ label: 'A', bars: 2, notes: [], harmony: [
		chord('Bb', 'min7', [0, 1], [1, 2]), chord('Eb', '7', [1, 2], [3, 8]), chord('F', 'maj6', [7, 8], [9, 8])
	] }] };

test.beforeEach(async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [jamTune, { ...jamTune, id: 'e2e-long-jam', sections: [{ ...jamTune.sections[0], bars: 12,
		harmony: [{ ...jamTune.sections[0].harmony[0], duration: [12, 1] }] }] }, anticipationTune]);
	await seedStorage(page, { 'tune-practice-choruses': 2 });
});

// 2026-12-12, Nostalgia in Times Square: bar 11 of the solo chart (two beats,
// a beat and a half, then a chord anticipated on the and of four) drew five
// beat dots over four beats, because each chord rounded its own length.
test('a bar whose chords change off the beat draws one dot per beat', async ({ page }) => {
	await page.goto('/tunes/e2e-anticipation');
	const bars = page.getByTestId('tune-chord-chart').locator('.tcc-bar');
	await expect(bars).toHaveCount(2);
	const dots = (bar: number) => bars.nth(bar).locator('.chord-cell').evaluateAll(cells =>
		cells.map(cell => cell.querySelectorAll('.beat-dots > div').length));
	expect(await dots(0)).toEqual([2, 2, 0]);
	expect(await dots(1)).toEqual([4]);
	// The dotless chord sits on the same line as its neighbours.
	const tops = await bars.first().locator('.chord-symbol').evaluateAll(symbols =>
		symbols.map(symbol => symbol.getBoundingClientRect().bottom));
	expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
});

test('both tune pages remember the last solo count across navigation and reload', async ({ page }) => {
	await page.goto('/tunes/e2e-jam');

	const count = page.getByRole('spinbutton', { name: 'Choruses' });
	await expect(count).toHaveValue('2');
	await expect(page.getByRole('button', { name: 'Loop', exact: true })).toHaveCount(0);
	await count.fill('3');
	await count.press('Tab');
	await page.getByRole('switch', { name: 'Lick Practice' }).click();

	await expect(page).toHaveURL('/tunes/e2e-jam?licks=1');
	const practiceCount = page.getByRole('spinbutton', { name: 'Choruses' });
	await expect(practiceCount).toBeEnabled();
	await expect(practiceCount).toHaveValue('3');
	await practiceCount.press('ArrowUp');
	await expect(practiceCount).toHaveValue('4');
	await page.getByRole('switch', { name: 'Lick Practice', exact: true }).click();
	await expect(page).toHaveURL(/\/tunes\/e2e-jam$/);
	await expect(count).toHaveValue('4');
	await page.reload();
	await expect(count).toHaveValue('4');
});

for (const practice of [false, true]) {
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
