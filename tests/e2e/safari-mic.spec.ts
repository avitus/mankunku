import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { serve } from '../../scripts/safari-mic/serve.mjs';

test.use({
	baseURL: async ({}, use) => {
		const { server, url } = await serve(0);
		try { await use(url); }
		finally { server.close(); }
	}
});

/** Exercise the actual standalone build, including its worker, without touching
 * any device. Loop the generated noise into a mock mic at a fixed delay. */
test('Mac microphone check distinguishes an intact return from missing evidence', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(100000);
	await page.addInitScript(() => {
		let ctx: AudioContext;
		const gain = AudioContext.prototype.createGain;
		AudioContext.prototype.createGain = function() {
			ctx = this;
			return gain.call(this);
		};
		let mic: MediaStreamAudioDestinationNode;
		MediaDevices.prototype.getUserMedia = async () => {
			mic = ctx.createMediaStreamDestination();
			sessionStorage.micAt = String(performance.now());
			return mic.stream;
		};
		const attach = AudioContext.prototype.createMediaStreamSource;
		AudioContext.prototype.createMediaStreamSource = function(stream) {
			sessionStorage.waitMs = String(performance.now() - Number(sessionStorage.micAt));
			return attach.call(this, stream);
		};
		const source = AudioContext.prototype.createBufferSource;
		AudioContext.prototype.createBufferSource = function() {
			const sound = source.call(this);
			if (document.querySelector<HTMLSelectElement>('select')?.value === 'prepared') {
				const delay = ctx.createDelay();
				delay.delayTime.value = 0.1;
				sound.connect(delay).connect(mic);
			}
			return sound;
		};
	});
	// This standalone HTML page has no Svelte root layout or hydration.
	await page.mainFrame().goto('/');
	await expect(page.locator('#control')).toContainText('Synthetic check passed');
	const direct = await page.evaluate(() => typeof MediaRecorder !== 'undefined');
	if (direct) await page.locator('#compare').check();
	else await expect(page.locator('#compare')).toBeDisabled();
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.locator('li').first()).toContainText('Normal speed observed', { timeout: 43000 });
	if (direct) await page.locator('#compare').uncheck();
	await page.locator('select').selectOption('dual');
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.locator('li').last()).toContainText('Inconclusive', { timeout: 43000 });
	await expect(page.getByRole('button', { name: 'Save results' })).toBeEnabled();
	await page.locator('select').selectOption('settled');
	await page.evaluate(() => sessionStorage.removeItem('waitMs'));
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.getByRole('status')).toContainText('waiting six seconds');
	expect(await page.evaluate(() => sessionStorage.getItem('waitMs'))).toBeNull();
	await page.getByRole('button', { name: 'Stop' }).click();
	await expect(page.getByRole('status')).toHaveText('Stopped');
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.getByRole('status')).toHaveText('Listening for the reference…', { timeout: 12000 });
	expect(await page.evaluate(() => Number(sessionStorage.waitMs))).toBeGreaterThanOrEqual(5950);
	await page.getByRole('button', { name: 'Stop' }).click();
	await expect(page.locator('li')).toHaveCount(2);
});
