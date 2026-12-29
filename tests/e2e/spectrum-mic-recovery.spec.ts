import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { checkSpectrumMic } from './fixtures/spectrum-mic';

test('restores the horn and input but refuses to record from a missing device', async ({ page }) => {
	requireRealtimeAudio(page);
	const { device, channel, live } = await checkSpectrumMic(page);
	await page.getByRole('button', { name: 'Stop check' }).click();
	await page.getByRole('button', { name: 'Tenor' }).click();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Tenor' })).toHaveAttribute('aria-pressed', 'true');
	await expect(device).toHaveValue('ua');
	await expect(channel).toHaveValue('2');
	await page.getByRole('button', { name: 'Show inputs' }).click();
	await expect(device.locator('option')).toHaveCount(3);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').disconnect());
	await expect(page.getByText(/Reconnect your saved/)).toBeVisible();
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByRole('alert')).toContainText('Could not open');
	await expect.poll(live).toBe(0);
});

test('records from the replacement input after a disconnect', async ({ page }) => {
	requireRealtimeAudio(page);
	const { device, live } = await checkSpectrumMic(page);
	await page.getByRole('button', { name: 'Stop check' }).click();
	await page.evaluate(() => Reflect.get(window, 'inputProbe').disconnect());
	await expect(page.getByText(/Reconnect your saved/)).toBeVisible();
	await device.selectOption('builtin');
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByText(/· 550 Hz ·/)).toBeVisible();
	await expect.poll(live).toBe(0);
});

test('reports a disconnect during worklet loading without waiting for a steady note', async ({ page }) => {
	requireRealtimeAudio(page);
	const { live } = await checkSpectrumMic(page);
	await page.evaluate(() => {
		const addModule = AudioWorklet.prototype.addModule;
		AudioWorklet.prototype.addModule = async function (url, options) {
			await addModule.call(this, url, options);
			// The recording owns the newest track. Its ended event precedes listener registration.
			const track: MediaStreamTrack = Reflect.get(window, 'inputProbe').tracks.at(-1);
			track.stop();
			track.dispatchEvent(new Event('ended'));
		};
	});
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByRole('alert')).toContainText('Microphone disconnected', { timeout: 5000 });
	await expect(page.getByRole('button', { name: 'Record A' })).toBeEnabled();
	await expect.poll(live).toBe(0);
});
