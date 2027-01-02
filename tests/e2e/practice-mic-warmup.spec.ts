import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedUserLicks } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

type Probe = Window & { __mockMicTracks: MediaStreamTrack[]; __gumCount: number };

/** Simulate a Mac's permission and observe the real practice graph. No device is used. */
async function setup(page: Page, permission: PermissionState = 'granted') {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SEEDED_PROGRESS
	});
	await installAudioMock(page, { trackMicrophoneStreams: true, countGetUserMediaCalls: true });
	await stubCdnInstrumentSamples(page);
	await page.addInitScript(state => {
		const grant = Object.assign(new EventTarget(), { state });
		Object.defineProperties(navigator, {
			platform: { value: 'MacIntel' }, maxTouchPoints: { value: 0 },
			userAgent: { value: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15' },
			permissions: { value: { query: async () => grant } }
		});
		const attach = AudioContext.prototype.createMediaStreamSource;
		AudioContext.prototype.createMediaStreamSource = function(stream) {
			sessionStorage.attached = String(performance.now());
			sessionStorage.firstTrack = String(stream.getAudioTracks()[0] === (window as unknown as Probe).__mockMicTracks[0]);
			return attach.call(this, stream);
		};
	}, permission);
}

/** Wait through a full stable clock window during setup, not after clicking Start. */
async function waitForSetup(page: Page) {
	await expect.poll(() => page.evaluate(() => (window as unknown as Probe).__mockMicTracks[0]?.readyState)).toBe('live');
	await page.waitForTimeout(4700);
	expect(await page.evaluate(() => sessionStorage.getItem('attached'))).toBeNull();
}

/** A second full stabilization delay would take at least 4200 ms after Start. */
async function checkHandoff(page: Page) {
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('firstTrack')), { timeout: 12000 }).toBe('true');
	expect(await page.evaluate(() => (window as unknown as Probe).__gumCount)).toBe(1);
	expect(await page.evaluate(() => Number(sessionStorage.attached) - Number(sessionStorage.clicked))).toBeLessThan(4200);
}

test('Mac Safari prepares Ear Training before Start and only attaches on Start', async ({ page }) => {
	requireRealtimeAudio(page);
	await setup(page);
	await page.goto('/ear-training');
	await waitForSetup(page);
	await page.evaluate(() => { sessionStorage.clicked = String(performance.now()); });
	await page.getByRole('button', { name: 'Start practice' }).click();
	await checkHandoff(page);
	await page.getByRole('button', { name: 'Pause practice' }).click();
});

test('Mac Safari carries one microphone into Daily and releases it on Pause', async ({ page }) => {
	requireRealtimeAudio(page);
	await setup(page);
	await page.goto('/lick-practice');
	await waitForSetup(page);
	await page.evaluate(() => { sessionStorage.clicked = String(performance.now()); });
	await page.getByRole('button', { name: /start daily practice/i }).click();
	await checkHandoff(page);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as Probe).__mockMicTracks[0].readyState)).toBe('ended');
});

test('Mac Safari leaves an ungranted mic alone on both setup pages', async ({ page }) => {
	await setup(page, 'prompt');
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	expect(await page.evaluate(() => (window as unknown as Probe).__gumCount)).toBe(0);
	await page.goto('/lick-practice', { waitUntil: 'networkidle' });
	expect(await page.evaluate(() => (window as unknown as Probe).__gumCount)).toBe(0);
});

test('leaving Lick Practice before Start releases the unclaimed stream', async ({ page }) => {
	requireRealtimeAudio(page);
	await setup(page);
	await page.goto('/lick-practice');
	await expect.poll(() => page.evaluate(() => (window as unknown as Probe).__mockMicTracks[0]?.readyState)).toBe('live');
	await page.evaluate(() => {
		const link = document.createElement('a');
		link.href = '/settings';
		document.body.append(link);
		link.click();
	});
	await expect(page).toHaveURL('/settings');
	await expect.poll(() => page.evaluate(() => (window as unknown as Probe).__mockMicTracks[0]?.readyState)).toBe('ended');
});
