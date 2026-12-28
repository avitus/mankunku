import { readFile } from 'node:fs/promises';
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
	test.setTimeout(115000);
	await page.addInitScript(() => {
		Object.defineProperties(navigator, {
			platform: { value: 'MacIntel' }, maxTouchPoints: { value: 0 },
			userAgent: { value: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15' }
		});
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
			if (document.querySelector<HTMLSelectElement>('select')?.value === 'automatic') {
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
	await expect(page.locator('#control')).toContainText('tracked weak reflections');
	const direct = await page.evaluate(() => typeof MediaRecorder !== 'undefined');
	if (direct) await page.locator('#compare').check();
	else await expect(page.locator('#compare')).toBeDisabled();
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.getByRole('status')).toContainText('Preparing microphone');
	expect(await page.evaluate(() => sessionStorage.getItem('waitMs'))).toBeNull();
	await expect(page.locator('li').first()).toContainText('Clock settled after', { timeout: 49000 });
	await expect(page.locator('li').first()).toContainText(/s · Normal speed observed · \d+\/\d+ matches/);
	expect(await page.evaluate(() => Number(sessionStorage.waitMs))).toBeGreaterThanOrEqual(4190);
	if (direct) await page.locator('#compare').uncheck();
	await page.locator('select').selectOption('dual');
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.locator('li').last()).toContainText('Inconclusive · silent microphone', { timeout: 43000 });
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Save results' }).click();
	const download = await pending;
	const [automatic, silent] = JSON.parse(await readFile(await download.path(), 'utf8'));
	expect(automatic.mode).toBe('automatic');
	expect(automatic.waitMs).toBeGreaterThanOrEqual(4200);
	expect(automatic.acoustic).toBe('Normal speed observed');
	expect(automatic.coverage.matches).toBeGreaterThanOrEqual(96);
	expect(automatic.coverage.grouped).toBeLessThanOrEqual(automatic.coverage.matches);
	expect(automatic.clock.length).toBeGreaterThan(100);
	expect(automatic.levels.some((row: { rms: number }) => row.rms > 0)).toBe(true);
	expect(silent.coverage.matches).toBe(0);
	expect(silent.coverage.grouped).toBe(0);
	expect(silent.levels.some((row: { rms: number; outputRms: number }) => row.rms === 0 && row.outputRms > 0)).toBe(true);
	expect(silent.acoustic).toContain('silent microphone');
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
