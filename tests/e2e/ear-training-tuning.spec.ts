import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

for (const [direction, hz, width, theme] of [
	['sharp', 444, 1200, 'dark'],
	['sharp', 444, 768, 'dark'],
	['flat', 436, 390, 'light']
] as const) {
	test(`Ear Training shows a ${direction} response at ${width}px and fades after retuning`, async ({ page }: { page: Page }): Promise<void> => {
		requireRealtimeAudio(page);
		test.setTimeout(60_000);
		await page.setViewportSize({ width, height: 900 });
		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, theme, backingTrackEnabled: false },
			'tour-state': TOUR_DISMISSED
		});
		// Both tones are about 16 cents from A440. The mic sounds even during the call.
		await installAudioMock(page, { microphoneHz: hz, pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		const transport = page.locator('[data-tour="play-button"]');
		const score = page.locator('[data-tour="score-display"]');
		const indicator = page.getByRole('img', { name: /^Live tuning/ });
		await transport.click();
		await expect(page.locator('[data-phase="listen"]')).toBeVisible({ timeout: 15000 });
		await expect(indicator).toHaveCount(0);
		// On phones the first timer tick adds a row above Call & response.
		await expect(page.getByRole('timer')).toBeVisible();
		const before = await score.boundingBox();
		await expect(indicator).toHaveAccessibleName(new RegExp(direction), { timeout: 20000 });
		await expect(indicator).toHaveCSS('opacity', '1');
		await expect(page.locator('[data-phase="play"]')).toBeVisible();
		expect(await score.boundingBox()).toEqual(before);
		const box = (await indicator.boundingBox())!;
		await expect.poll(async (): Promise<number> => {
			const marker = (await indicator.locator('rect').boundingBox())!;
			const delta = marker.y + marker.height / 2 - (box.y + box.height / 2);
			return direction === 'sharp' ? -delta : delta;
		}).toBeGreaterThan(10);
		expect(box.x + box.width).toBeLessThan(width);
		const button = (await transport.boundingBox())!;
		expect(Math.abs(button.y + button.height / 2 - box.y - box.height / 2)).toBeLessThan(1);
		if (width > 600) {
			const strip = (await page.locator('.status-strip').boundingBox())!;
			const right = before!.x + before!.width;
			expect(Math.abs(strip.x + strip.width - right)).toBeLessThan(1);
			expect(box.x - right).toBeGreaterThan(10);
		} else {
			expect(box.y + box.height).toBeLessThan(before!.y);
		}
		await page.screenshot({ path: test.info().outputPath(`live-${width}.png`), scale: 'css' });
		const rail = page.locator('.live-tuning');
		await page.evaluate((): void => {
			(window as unknown as { __mockMicFrequency: AudioParam }).__mockMicFrequency.value = 440;
		});
		await expect(rail).toHaveAttribute('aria-hidden', 'true', { timeout: 20000 });
		await expect(rail).toHaveCSS('opacity', '0');
		await transport.click();
		await expect(rail).toHaveCount(0);
	});
}
