import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { serve } from '../../scripts/safari-mic/serve.mjs';

test.use({
	baseURL: async ({}, use: (value: string) => Promise<void>): Promise<void> => {
		const { server, url } = await serve(0);
		try { await use(url); }
		finally { server.close(); }
	}
});

/** Exercise the actual standalone build, including its worker, without touching
 * any device. Loop the generated noise into a mock mic at a fixed delay. */
async function openDiagnostic(page: Page): Promise<void> {
	requireRealtimeAudio(page);
	test.setTimeout(65000);
	await page.addInitScript(() => {
		Object.defineProperties(navigator, {
			platform: { value: 'MacIntel' }, maxTouchPoints: { value: 0 },
			userAgent: { value: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15' }
		});
		let ctx: AudioContext;
		const gain = AudioContext.prototype.createGain;
		AudioContext.prototype.createGain = function(): GainNode {
			ctx = this;
			return gain.call(this);
		};
		let mic: MediaStreamAudioDestinationNode;
		MediaDevices.prototype.getUserMedia = async (): Promise<MediaStream> => {
			mic = ctx.createMediaStreamDestination();
			sessionStorage.micAt = String(performance.now());
			return mic.stream;
		};
		const attach = AudioContext.prototype.createMediaStreamSource;
		AudioContext.prototype.createMediaStreamSource = function(stream: MediaStream): MediaStreamAudioSourceNode {
			sessionStorage.waitMs = String(performance.now() - Number(sessionStorage.micAt));
			return attach.call(this, stream);
		};
		const source = AudioContext.prototype.createBufferSource;
		AudioContext.prototype.createBufferSource = function(): AudioBufferSourceNode {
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
}

/** Read the one report produced by this independent run. */
async function downloadResult(page: Page): Promise<{
	mode: string; waitMs?: number; acoustic: string; clock: unknown[];
	coverage: { matches: number; grouped: number }; levels: { rms: number; outputRms: number }[];
}> {
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Save results' }).click();
	const download = await pending;
	const results = JSON.parse(await readFile(await download.path(), 'utf8'));
	expect(results).toHaveLength(1);
	return results[0];
}

test('Mac microphone check identifies a normal room return', async ({ page }: { page: Page }): Promise<void> => {
	// The final marker has to make the round trip, even after the audio
	// source's fixed tail has elapsed. Hold only the worker reply.
	await page.addInitScript((): void => {
		const send = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
			if (typeof message === 'number') {
				const deliver = this.onmessage!.bind(this);
				this.onmessage = (event: MessageEvent): void => {
					if (event.data !== message) return deliver(event);
					setTimeout(() => {
						sessionStorage.markerDelivered = 'yes';
						deliver(event);
					}, 150);
				};
			}
			Reflect.apply(send, this, [message, options]);
		};
	});
	await openDiagnostic(page);
	const direct = await page.evaluate(() => typeof MediaRecorder !== 'undefined');
	if (direct) await page.locator('#compare').check();
	else await expect(page.locator('#compare')).toBeDisabled();
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.getByRole('status')).toContainText('Preparing microphone');
	expect(await page.evaluate(() => sessionStorage.getItem('waitMs'))).toBeNull();
	await expect(page.locator('li').first()).toContainText('Clock settled after', { timeout: 49000 });
	await expect(page.locator('li').first()).toContainText(/s · Normal speed observed · \d+\/\d+ matches/);
	expect(await page.evaluate(() => Number(sessionStorage.waitMs))).toBeGreaterThanOrEqual(4190);
	expect(await page.evaluate((): string => sessionStorage.markerDelivered)).toBe('yes');
	const automatic = await downloadResult(page);
	expect(automatic.mode).toBe('automatic');
	expect(automatic.waitMs).toBeGreaterThanOrEqual(4200);
	expect(automatic.acoustic).toBe('Normal speed observed');
	expect(automatic.coverage.matches).toBeGreaterThanOrEqual(96);
	expect(automatic.coverage.grouped).toBeLessThanOrEqual(automatic.coverage.matches);
	expect(automatic.clock.length).toBeGreaterThan(100);
	expect(automatic.levels.some((row: { rms: number }) => row.rms > 0)).toBe(true);
});

test('Mac microphone check distinguishes silence from a normal return', async ({ page }: { page: Page }): Promise<void> => {
	await openDiagnostic(page);
	await page.locator('select').selectOption('dual');
	await page.getByRole('button', { name: 'Start test' }).click();
	await expect(page.locator('li').last()).toContainText('Inconclusive · silent microphone', { timeout: 43000 });
	const silent = await downloadResult(page);
	expect(silent.mode).toBe('dual');
	expect(silent.coverage.matches).toBe(0);
	expect(silent.coverage.grouped).toBe(0);
	expect(silent.levels.some((row: { rms: number; outputRms: number }) => row.rms === 0 && row.outputRms > 0)).toBe(true);
	expect(silent.acoustic).toContain('silent microphone');
});

test('Mac microphone check can stop and restart during route settling', async ({ page }: { page: Page }): Promise<void> => {
	await openDiagnostic(page);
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
	await expect(page.locator('li')).toHaveCount(0);
});

test('Stop releases the test while permission is pending and stops a late grant', async ({ page }: { page: Page }): Promise<void> => {
	await openDiagnostic(page);
	await page.evaluate(() => {
		MediaDevices.prototype.getUserMedia = (): Promise<MediaStream> => new Promise(resolve => {
			sessionStorage.requested = 'yes';
			window.addEventListener('grant', () => {
				const track = { stop: (): void => { sessionStorage.stopped = 'yes'; } };
				resolve({ getTracks: () => [track] } as unknown as MediaStream);
			}, { once: true });
		});
	});
	const start = page.getByRole('button', { name: 'Start test' });
	await start.click();
	await expect.poll(() => page.evaluate(() => sessionStorage.requested)).toBe('yes');
	await page.getByRole('button', { name: 'Stop' }).click();
	await expect(start).toBeEnabled();
	await expect(page.getByRole('status')).toHaveText('Stopped');
	await page.evaluate(() => window.dispatchEvent(new Event('grant')));
	await expect.poll(() => page.evaluate(() => sessionStorage.stopped)).toBe('yes');
	await expect(page.locator('li')).toHaveCount(0);
});
