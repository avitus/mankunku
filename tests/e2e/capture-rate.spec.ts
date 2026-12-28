import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedUserLicks, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

/** Replace one second of observations with a known room return. Keep the real
 * worklet, worker, detectors, transport, recorder and scoring lifecycle. */
async function simulateBacklog(page: Page, duringAnswer: boolean): Promise<void> {
	await installAudioMock(page, { pulsedMicrophone: true });
	await stubCdnInstrumentSamples(page);
	await page.addInitScript((answer: boolean) => {
		// Count completed sample decodes at the first mic source. A mic-first
		// startup sees none, even if its later capture would have been healthy.
		let decoded = 0;
		const decode = AudioContext.prototype.decodeAudioData;
		AudioContext.prototype.decodeAudioData = function(...args) {
			const result = decode.apply(this, args);
			void result.then(() => decoded++, () => {});
			return result;
		};
		const original = AudioContext.prototype.createMediaStreamSource;
		AudioContext.prototype.createMediaStreamSource = function(stream) {
			sessionStorage.decodesAtOpen ??= String(decoded);
			sessionStorage.sources = String(Number(sessionStorage.sources ?? 0) + 1);
			return original.call(this, stream);
		};
		const post = Worker.prototype.postMessage;
		let count = 0;
		let noise: Float32Array;
		Worker.prototype.postMessage = function(message, options) {
			const { output, mic, rate } = message ?? {};
			if (output instanceof Float32Array && mic instanceof Float32Array && rate && count < 6 &&
				document.querySelector(answer ? '[data-phase="play"]' : '.session-music')) {
				if (!count) {
					let seed = 145;
					noise = Float32Array.from({ length: 6 * mic.length }, () => {
						seed = Math.imul(seed, 1664525) + 1013904223 | 0;
						return seed * 1e-10;
					});
				}
				for (let j = 0; j < mic.length; j++) {
					const index = count * mic.length + j;
					output[j] = noise[index];
					mic[j] = noise[Math.floor(index / 0.95 - rate * 0.25)] ?? 0;
				}
				count++;
			}
			Reflect.apply(post, this, [message, options]);
		};
	}, duringAnswer);
}

test('a speed change in the answer drops both scores and Start retries the same lick', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(75_000);
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true, tonalityOverride: { key: 'C', scaleType: 'major' } },
		'tour-state': TOUR_DISMISSED
	});
	await simulateBacklog(page, true);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	const start = page.getByRole('button', { name: 'Start practice' });
	await start.click();
	await expect(page.getByText(/Microphone speed changed/)).toBeVisible({ timeout: 30000 });
	await expect(page.getByLabel('Last take score')).toHaveCount(0);
	/** Both the provisional grade and later replay update this history. */
	const attempts = () => page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions?.length ?? 0);
	expect(await attempts()).toBe(0);
	expect(await page.evaluate(() => Number(sessionStorage.decodesAtOpen))).toBeGreaterThan(10);
	expect(await page.evaluate(() => sessionStorage.sources)).toBe('1');
	/** Compare what was actually scheduled on either side of the interruption. */
	const phrases = (): Promise<string[]> => page.evaluate((): string[] => JSON.parse(sessionStorage.getItem('backing-track-log') ?? '[]').map((row: {phraseId: string}) => row.phraseId));
	const beforeRetry = await phrases();
	const [first] = beforeRetry;
	expect(first).toBeTruthy();
	await start.click();
	// The log prepends each schedule. Compare the first new entry even
	// if another phrase has already been scheduled by the time we read it.
	await expect.poll(async (): Promise<string | undefined> => {
		const log = await phrases();
		return log[log.length - beforeRetry.length - 1];
	}).toBe(first);
	await expect.poll(attempts, { timeout: 35000 }).toBe(1);
});

test('a speed change during Daily startup pauses for a retry without advancing', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(45000);
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SEEDED_PROGRESS
	});
	await simulateBacklog(page, false);
	await page.goto('/lick-practice');
	/** Read the persistent Daily history before and after the fault. */
	const progress = () => page.evaluate(() => localStorage.getItem('mankunku:lick-practice-progress'));
	const initial = await progress();
	await page.getByRole('button', { name: /start daily practice/i }).click();
	await expect(page.getByText(/Microphone speed changed/)).toBeVisible({ timeout: 25000 });
	expect(await page.evaluate(() => Number(sessionStorage.decodesAtOpen))).toBeGreaterThan(10);
	expect(await progress()).toEqual(initial);
	await page.getByRole('button', { name: 'Resume', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect(page.getByText(/Microphone speed changed/)).toHaveCount(0);
});

test('Safari startup can be cancelled before attachment and retried after disconnect', async ({ page }) => {
	requireRealtimeAudio(page);
	await seedOnboardedAnonymous(page);
	await installAudioMock(page, { trackMicrophoneStreams: true });
	await stubCdnInstrumentSamples(page);
	await page.addInitScript(() => {
		Object.defineProperties(navigator, {
			platform: { value: 'MacIntel' }, maxTouchPoints: { value: 0 },
			userAgent: { value: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15' }
		});
		const attach = AudioContext.prototype.createMediaStreamSource;
		AudioContext.prototype.createMediaStreamSource = function(stream) {
			sessionStorage.attached = 'yes';
			return attach.call(this, stream);
		};
	});
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	const start = page.getByRole('button', { name: 'Start practice' });
	const waiting = page.getByText('Preparing microphone…');
	await start.click();
	await expect(waiting).toBeVisible({ timeout: 20000 });
	await page.getByRole('button', { name: 'Pause practice' }).click();
	await expect(start).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { __mockMicTracks: MediaStreamTrack[] }).__mockMicTracks[0].readyState)).toBe('ended');
	await start.click();
	await expect(waiting).toBeVisible();
	await page.evaluate(() => (window as unknown as { __mockMicTracks: MediaStreamTrack[] }).__mockMicTracks.at(-1)!.stop());
	await expect(page.getByText(/Microphone timing didn’t settle/)).toBeVisible();
	expect(await page.evaluate(() => sessionStorage.getItem('attached'))).toBeNull();
	await start.click();
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('attached')), { timeout: 12000 }).toBe('yes');
	await page.getByRole('button', { name: 'Pause practice' }).click();
});
