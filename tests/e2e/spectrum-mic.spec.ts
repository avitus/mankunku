import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { checkSpectrumMic } from './fixtures/spectrum-mic';

test('meters and records the selected interface on channel two', async ({ page }, info) => {
	requireRealtimeAudio(page);
	const { device, channel, live } = await checkSpectrumMic(page);
	for (const width of [1360, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		expect(await channel.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(44);
		await page.screenshot({ path: info.outputPath('inputs-' + width + '.png'), fullPage: true });
	}
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(device).toBeDisabled();
	await expect(page.getByText(/B4 · 440 Hz/)).toBeVisible();
	await expect(page.getByText(/Universal Audio Thunderbolt · Ch 2/)).toBeVisible();
	await expect.poll(live).toBe(0);
	const requests = await page.evaluate(() => Reflect.get(window, 'inputProbe').requests);
	expect(requests.slice(1).map((r: MediaTrackConstraints) => r.deviceId)).toEqual([{ exact: 'ua' }, { exact: 'ua' }]);
});

test('records channel one after switching away from channel two', async ({ page }) => {
	requireRealtimeAudio(page);
	const { channel, live } = await checkSpectrumMic(page);
	await channel.selectOption('1');
	await page.getByRole('button', { name: 'Record B' }).click();
	await expect(page.getByText(/· 330 Hz ·/)).toBeVisible();
	await expect(page.getByText(/Universal Audio Thunderbolt · Ch 1/)).toBeVisible();
	await expect.poll(live).toBe(0);
});

test('cancels a below-range soprano take when switching horns', async ({ page }) => {
	requireRealtimeAudio(page);
	const { live } = await checkSpectrumMic(page);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').playTenor());
	await page.getByRole('button', { name: 'Record C' }).click();
	await expect(page.getByText(/Below soprano range/)).toBeVisible();
	await page.getByRole('button', { name: 'Tenor' }).click();
	await expect.poll(live).toBe(0);
});

test('records a low tenor note and retains it across mode changes', async ({ page }) => {
	requireRealtimeAudio(page);
	const { live } = await checkSpectrumMic(page);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').playTenor());
	await page.getByRole('button', { name: 'Tenor' }).click();
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByText(/G4 · 175 Hz/)).toBeVisible();
	await expect(page.getByText(/Universal Audio Thunderbolt · Ch 2/)).toBeVisible();
	await page.getByRole('button', { name: 'Live tone' }).click();
	await page.getByRole('button', { name: 'Compare', exact: true }).click();
	await expect(page.getByText(/G4 · 175 Hz/)).toBeVisible();
	await expect.poll(live).toBe(0);
});

test('tracks a live tenor reference and releases the mic on stop or mode change', async ({ page }, info) => {
	requireRealtimeAudio(page);
	const { channel, live } = await checkSpectrumMic(page);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').playTenor());
	await page.getByRole('button', { name: 'Tenor' }).click();
	await page.getByRole('button', { name: 'Live tone' }).click();
	await page.getByRole('button', { name: 'Start listening' }).click();
	await expect(channel).toBeDisabled();
	await expect(page.getByText('At reference')).toBeVisible();
	await expect(page.getByText(/G4 · .*dBFS/)).toBeVisible();
	const warmth = page.getByRole('meter', { name: 'Live warmth' });
	await expect(warmth).toHaveAttribute('aria-valuenow', '100');
	await expect(page.getByText('0.5 s average')).toBeVisible();
	const left = page.getByText('100 · Warmer');
	const right = page.getByText('Brighter · 0');
	expect((await left.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
	/** The pointer and reference line share a scale running from 100 on the left to 0 on the right. */
	const offset = () => page.locator('.scale').evaluate(scale =>
		parseFloat(scale.querySelector('b')!.style.left) - parseFloat(scale.querySelector('i')!.style.left)
	);
	await expect.poll(offset).toBeCloseTo(0, 0);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').brighten());
	await expect(page.getByText(/points brighter/)).toBeVisible();
	await expect(warmth).toHaveAttribute('aria-valuenow', /^[5-7]\d$/);
	await expect.poll(offset).toBeGreaterThan(20);
	await page.getByRole('button', { name: 'Set reference' }).click();
	await page.evaluate(() => Reflect.get(window, 'inputProbe').warm());
	await expect(page.getByText(/points warmer/)).toBeVisible();
	await expect.poll(offset).toBeLessThan(-10);
	for (const width of [1360, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: info.outputPath('live-' + width + '.png'), fullPage: true });
	}
	await page.getByRole('button', { name: 'Stop listening' }).click();
	await expect.poll(live).toBe(0);
	await expect(channel).toBeEnabled();
	await page.getByRole('button', { name: 'Start listening' }).click();
	await expect.poll(live).toBe(1);
	await page.getByRole('button', { name: 'Compare', exact: true }).click();
	await expect.poll(live).toBe(0);
});
