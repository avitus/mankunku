import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedStorage, seedOnboardedAnonymous, seedUserLicks, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples, audibleSample } from './fixtures/audio';

/**
 * The microphone meter beside the status lamp (MicMeter.svelte).
 *
 * The mock microphone is an oscillator at full scale, which is exactly the
 * input the meter exists to call out: 2026-12-14, a webcam microphone held at
 * its ceiling for most of a soprano session, and the app said nothing. With
 * `pulsedMicrophone` the same tone peaks 2 dB under full scale and the meter
 * must light without ever calling the limit.
 */
const QUIET_BAND = {
	...SETTINGS_ONBOARDED, metronomeEnabled: false, metronomeVolume: 0,
	backingTrackEnabled: false, backingTrackVolume: 0, tonalityOverride: { key: 'C', scaleType: 'major' }
};

/** Check the rendered lamps on each surface, including the former brass pair. */
async function expectLimitPalette(meter: Locator): Promise<void> {
	const well = meter.getByRole('meter');
	await expect(well).toHaveCSS('background-color', 'rgb(16, 27, 42)');
	await expect.poll(() => well.locator('i').evaluateAll(lamps =>
		lamps.map(lamp => getComputedStyle(lamp).backgroundColor)
	)).toEqual([...Array(11).fill('rgb(77, 219, 195)'), 'rgb(255, 98, 92)']);
	await expect(meter.locator('.lamp')).toHaveCSS('background-color', 'rgb(255, 98, 92)');
}

/** The microphones the page asked for, and how many of them are still open. */
const microphones = (page: Page) => page.evaluate(() => {
	const probe = window as unknown as { __gumCount: number; __mockMicTracks: MediaStreamTrack[] };
	return { asked: probe.__gumCount, open: probe.__mockMicTracks.filter((track) => track.readyState === 'live').length };
});

test.describe('microphone meter', () => {
	test.beforeEach(({ browserName }) => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
	});

	test('ear training: a microphone at full scale turns the meter red and says what to do', async ({ page }) => {
		test.setTimeout(90_000);
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page, audibleSample());
		await page.goto('/ear-training', { waitUntil: 'networkidle' });

		const meter = page.getByTestId('mic-meter');
		const caption = page.getByTestId('mic-limit-caption');
		await expect(meter).toBeVisible();
		await expect(meter).toHaveAttribute('data-limit', 'false');
		await expect(meter).toHaveAttribute('data-lit', '0');
		await expect(caption).toBeEmpty();

		await page.locator('[data-tour="play-button"]').click();
		await expect(meter).toHaveAttribute('data-limit', 'true', { timeout: 60_000 });
		await expectLimitPalette(meter);
		await expect(caption).toContainText('Mic at its limit');
		await expect(meter.getByRole('meter')).toHaveAttribute('aria-valuetext', 'Microphone at its limit');
	});

	test('ear training: a microphone with room above it lights the meter and never calls the limit', async ({ page }) => {
		test.setTimeout(90_000);
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page, audibleSample());
		await page.goto('/ear-training', { waitUntil: 'networkidle' });

		const meter = page.getByTestId('mic-meter');
		await page.locator('[data-tour="play-button"]').click();
		// The attacks peak 2 dB under full scale: eleven lamps, never the twelfth.
		await expect.poll(async () => Number(await meter.getAttribute('data-lit')), { timeout: 60_000 }).toBeGreaterThanOrEqual(8);
		const seen = new Set<string>();
		for (let i = 0; i < 40; i++) {
			seen.add((await meter.getAttribute('data-lit')) ?? '');
			await page.waitForTimeout(50);
		}
		expect([...seen]).not.toContain('12');
		await expect(meter).toHaveAttribute('data-limit', 'false');
		await expect(page.getByTestId('mic-limit-caption')).toBeEmpty();
	});

	test('daily practice: the meter sits in the lick header and reports the same limit', async ({ page }) => {
		test.setTimeout(120_000);
		await seedOnboardedAnonymous(page);
		await seedUserLicks(page);
		await seedStorage(page, { 'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] } });
		await installAudioMock(page);
		await stubCdnInstrumentSamples(page);
		await page.goto('/lick-practice');
		await page.getByRole('button', { name: /start daily practice/i }).click();
		await expect(page).toHaveURL(/\/lick-practice\/session$/);

		const meter = page.getByTestId('mic-meter');
		await expect(meter).toBeVisible({ timeout: 30_000 });
		// In the header, to the right of the lick's name.
		const title = await page.getByRole('heading', { level: 2 }).first().boundingBox();
		const box = await meter.boundingBox();
		expect(box!.x).toBeGreaterThan(title!.x + title!.width);
		await expect(meter).toHaveAttribute('data-limit', 'true', { timeout: 90_000 });
		await expectLimitPalette(meter);
		await expect(page.getByTestId('mic-limit-caption')).toContainText('Mic at its limit');
	});
	test('settings: the microphone check shows the level and says a full-scale microphone is at its limit', async ({ page }) => {
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page);
		await page.goto('/settings');

		const check = page.getByTestId('mic-level-check');
		const meter = check.getByTestId('mic-meter');
		const status = check.getByTestId('mic-check-status');
		await expect(meter).toHaveAttribute('data-lit', '0');
		await expect(status).toHaveText('Play your loudest notes.');

		await check.getByRole('button', { name: 'Check level of microphone' }).click();
		await expect(meter).toHaveAttribute('data-limit', 'true', { timeout: 30_000 });
		await expectLimitPalette(meter);
		await expect(status).toHaveCSS('color', 'rgb(255, 156, 150)');
		await page.getByRole('radio', { name: 'Light', exact: true }).click();
		await expectLimitPalette(meter);
		await expect(status).toHaveCSS('color', 'rgb(173, 37, 46)');
		await expect(status).toHaveText('Too loud. Step back.');
		await check.getByRole('button', { name: 'Stop microphone check' }).click();
		await expect(status).toHaveText('Too loud. Step back or lower the gain.');
		// The microphone is released and the meter falls quiet; the verdict stays.
		await expect(meter).toHaveAttribute('data-lit', '0');
		await expect(check.getByRole('button', { name: 'Check level of microphone' })).toBeVisible();
	});

	test('settings: a microphone with room above it passes the check', async ({ page }) => {
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { pulsedMicrophone: true });
		await page.goto('/settings');

		const check = page.getByTestId('mic-level-check');
		const meter = check.getByTestId('mic-meter');
		await check.getByRole('button', { name: 'Check level of microphone' }).click();
		await expect.poll(async () => Number(await meter.getAttribute('data-lit')), { timeout: 30_000 }).toBeGreaterThanOrEqual(8);
		// A real stretch of playing before a pass: a quiet room passes anything.
		await page.waitForTimeout(12_000);
		await check.getByRole('button', { name: 'Stop microphone check' }).click();
		await expect(check.getByTestId('mic-check-status')).toHaveText('Good level.');
		await expect(meter).toHaveAttribute('data-limit', 'false');
	});

	test('settings: the speaker sound check and the microphone check never hold the microphone together', async ({ page }) => {
		await seedStorage(page, { settings: { ...QUIET_BAND, backingTrackEnabled: true, backingTrackVolume: 0.25 }, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { trackMicrophoneStreams: true });
		await page.goto('/settings');

		const check = page.getByTestId('mic-level-check');
		await check.getByRole('button', { name: 'Check level of microphone' }).click();
		/** State of the first microphone track the page opened. */
		const firstTrack = () => page.evaluate(() =>
			(window as unknown as { __mockMicTracks: MediaStreamTrack[] }).__mockMicTracks[0]?.readyState);
		// The button turns to Stop before the microphone opens: wait for a live one.
		await expect.poll(firstTrack, { timeout: 30_000 }).toBe('live');
		await expect(check.getByRole('button', { name: 'Stop microphone check' })).toBeVisible();
		await page.getByRole('button', { name: 'Calibrate speakers' }).click();
		await expect.poll(firstTrack).toBe('ended');
		// The speaker check opens its own microphone, after the first is let go.
		/** Microphones opened so far, and the most held at once. */
		const microphonesHeld = () => page.evaluate(() => {
			const probe = window as unknown as { __mockMicTracks: MediaStreamTrack[]; __mockMicPeakLive: number };
			return { opened: probe.__mockMicTracks.length, peak: probe.__mockMicPeakLive };
		});
		await expect.poll(microphonesHeld, { timeout: 30_000 }).toEqual({ opened: 2, peak: 1 });
		await expect(check.getByRole('button', { name: 'Check level of microphone' })).toBeVisible();
		await expect(check.getByTestId('mic-check-status')).toHaveText('Play your loudest notes.');
	});

	test('settings: a check stopped before the microphone opens never asks for it', async ({ page }) => {
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { countGetUserMediaCalls: true, trackMicrophoneStreams: true });
		await page.goto('/settings');

		const check = page.getByTestId('mic-level-check');
		const button = check.getByRole('button', { name: 'Check level of microphone' });
		await expect(button).toBeVisible();
		// Start and stop in one task: the check is still loading its code.
		await button.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
		// The next check opens the one microphone of the page.
		await button.click();
		await expect(check.getByTestId('mic-check-status')).not.toHaveText('Allow microphone access.', { timeout: 30_000 });
		await expect(check.getByRole('button', { name: 'Stop microphone check' })).toBeVisible();
		expect(await microphones(page)).toEqual({ asked: 1, open: 1 });
	});

	test('settings: the microphone is released when the meter cannot start', async ({ page }) => {
		await seedStorage(page, { settings: QUIET_BAND, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { countGetUserMediaCalls: true, trackMicrophoneStreams: true });
		await page.goto('/settings');

		const check = page.getByTestId('mic-level-check');
		const button = check.getByRole('button', { name: 'Check level of microphone' });
		await expect(button).toBeVisible();
		await page.evaluate(() => {
			// Refuse the level watch its first frame, after the microphone is open.
			const schedule = window.requestAnimationFrame.bind(window);
			window.requestAnimationFrame = (frame) => {
				if (String(frame).includes('getFloatTimeDomainData')) throw new Error('no level watch');
				return schedule(frame);
			};
		});
		await button.click();
		await expect(check.getByTestId('mic-check-status')).toHaveText('Microphone unavailable. Allow access and try again.', { timeout: 30_000 });
		expect(await microphones(page)).toEqual({ asked: 1, open: 0 });
	});
});
