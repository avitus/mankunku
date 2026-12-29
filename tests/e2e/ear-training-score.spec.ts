import type { Page } from '@playwright/test';
import type { TakeReply } from '../../src/lib/audio/take-reader-core';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
	test(`Ear Training marks two identical scores once each (motion: ${reducedMotion})`, async ({ page }: { page: Page }): Promise<void> => {
		requireRealtimeAudio(page);
		test.setTimeout(60_000);
		await page.emulateMedia({ reducedMotion });
		const theme = reducedMotion === 'reduce' ? 'light' : 'dark';
		if (theme === 'light') await page.setViewportSize({ width: 390, height: 844 });
		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, defaultTempo: 160, theme },
			'tour-state': TOUR_DISMISSED
		});
		await installAudioMock(page, { fixturePath: '2026-09-18-blues-curl-up.wav', pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		// Keep the real take and replay lifecycle. Pin just the displayed result
		// so microphone timing cannot make the second take look different.
		await page.addInitScript((): void => {
			window.Worker = class extends Worker {
				constructor(url: string | URL, options?: WorkerOptions) {
					super(url, options);
					if (!String(url).includes('take-reader-worker')) return;
					this.addEventListener('message', ({ data }: MessageEvent<TakeReply>): void => {
						if (!('result' in data)) return;
						const score = data.result.outcome.score;
						if (score) Object.assign(score, { overall: .89, pitchAccuracy: .95, rhythmAccuracy: .80, grade: 'great' });
					});
				}
			};
		});
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		const score = page.locator('[data-tour="score-display"]');
		const frame = score.locator('.score-pulse');
		await expect(frame).toHaveCount(0);
		// Count completed cues across the automatic phase changes, including
		// the number of takes scored when each cue finished.
		const updates = await score.evaluateHandle((panel: HTMLElement) => {
			const seen: { take: number; values: string[] }[] = [];
			panel.addEventListener('animationend', (event: AnimationEvent): void => {
				if (!(event.target instanceof HTMLElement) || !event.target.matches('.score-pulse')) return;
				const progress = JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}');
				seen.push({ take: progress.sessions?.length, values: Array.from(panel.querySelectorAll('dd'), el => el.innerText) });
			});
			return seen;
		});
		const transport = page.locator('[data-tour="play-button"]');
		await transport.click();
		await expect(score).toHaveAccessibleName('Last take score', { timeout: 30_000 });
		await expect(frame).toHaveCSS('animation-duration', reducedMotion === 'reduce' ? '0.62s' : '0.46s');
		await expect(frame).toHaveCSS('animation-timing-function', reducedMotion === 'reduce' ? /step-end|steps\(1.*\)/ : 'ease-out');
		await expect(frame).not.toHaveCSS('box-shadow', 'none');
		await expect.poll(() => updates.evaluate(seen => seen.length), { timeout: 25_000 }).toBe(2);
		await transport.click();
		await expect(transport).toHaveAccessibleName('Start practice');
		await expect(frame).toHaveCSS('opacity', '0');
		expect(await updates.jsonValue()).toEqual([
			{ take: 1, values: ['89%', '95%', '80%'] },
			{ take: 2, values: ['89%', '95%', '80%'] }
		]);
	});
}
