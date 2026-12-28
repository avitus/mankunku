import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

/** A newly unlocked scale can start; an invalid legacy level cannot bypass the gates. */
for (const level of [0, 1]) test(`ear-training: Altered at level ${level} respects pool eligibility`, async ({ page }: { page: Page }): Promise<void> => {
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, tonalityOverride: { key: 'C', scaleType: 'altered' } },
		'tour-state': TOUR_DISMISSED,
		progress: {
			scaleProficiency: {
				'melodic-minor': { level: 40 }, // Unlock Altered independently of its own level.
				altered: { level }
			}
		}
	});
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await expect(page.getByText('Altered', { exact: true })).toBeVisible();
	if (level === 0) {
		await expect(page.getByText('No phrases fit this scale at your current level.')).toBeVisible();
		await expect(page.locator('[data-tour="play-button"]')).toBeDisabled();
	} else {
		await expect(page.getByText('No phrases fit this scale at your current level.')).toHaveCount(0);
		await expect(page.locator('[data-tour="play-button"]')).toBeEnabled();
	}
});

test('ear-training: restarting changes the opening lick, including after reload', async ({ page, browserName }: { page: Page; browserName: string }): Promise<void> => {
	test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
		'Headless Linux Firefox needs an audio output device to start practice');
	test.setTimeout(60_000);
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true, tonalityOverride: { key: 'C', scaleType: 'major-pentatonic' } },
		'tour-state': TOUR_DISMISSED
	});
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });

	/** Read what the band was actually scheduled to play, before any scoring or level change. */
	const log = (): Promise<{ phraseId: string }[]> => page.evaluate((): { phraseId: string }[] =>
		JSON.parse(sessionStorage.getItem('backing-track-log') ?? '[]'));
	/**
	 * Start practice, wait for the band's log to gain an entry, pause, and
	 * return the phrase id of the newest entry (the log is newest first).
	 */
	const startAndPause = async (): Promise<string> => {
		const count = (await log()).length;
		await page.getByRole('button', { name: 'Start practice' }).click();
		await expect.poll(async () => (await log()).length, { timeout: 20_000 }).toBeGreaterThan(count);
		const { phraseId } = (await log())[0];
		await page.getByRole('button', { name: 'Pause practice' }).click();
		await expect(page.getByRole('button', { name: 'Start practice' })).toBeEnabled();
		return phraseId;
	};
	const first = await startAndPause();
	const second = await startAndPause();
	expect(second).not.toBe(first);
	await page.reload({ waitUntil: 'networkidle' });
	expect(await startAndPause()).not.toBe(second);
});

/**
 * Regression: clicking the start button twice in quick succession used to
 * start two simultaneous practice sessions because handlePlay() awaits
 * ensureMicCapture() / loadInstrument() before any state flips, leaving a
 * window in which a second click re-enters the handler. The fix is a
 * synchronous `starting` flag set before the first await.
 *
 * This test counts getUserMedia invocations after a synchronous double-click:
 * the first handlePlay always calls it; a second, unguarded handlePlay would
 * call it again because micCapture is still null until the first call's
 * await resolves. Exactly one call proves the guard is in place.
 */
test.describe('ear-training: double-start guard', () => {
	test('rapid double-click on play does not start two sessions', async ({ page, browserName }: { page: Page; browserName: string }): Promise<void> => {
		// Headless Linux Firefox in CI hangs in Tone.start() →
		// AudioContext.resume(), which never resolves without a real audio
		// output device (cubeb backend). The click never reaches getUserMedia
		// so the count signal can't be observed. The double-start guard
		// itself is browser-agnostic; coverage on Chromium and WebKit
		// catches any regression. Narrowed to CI Linux only so Firefox
		// still runs on developer machines and non-Linux systems.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);

		await seedOnboardedAnonymous(page);
		// The call counter rides inside the mock's own init script: a second
		// script wrapping the stub would depend on init-script order, which
		// Playwright leaves undefined (see fixtures/audio.ts).
		await installAudioMock(page, { countGetUserMediaCalls: true });
		// Flow test, never asserts audible output: serve the piano/sax samples
		// locally so a CDN CORS hiccup can't fail it (see fixtures/audio.ts).
		await stubCdnInstrumentSamples(page);

		// A populated phrase can render before the transport and microphone modules arrive.
		const manifest = JSON.parse(readFileSync('.svelte-kit/output/client/.vite/manifest.json', 'utf8'));
		const chunk = manifest['src/lib/audio/onset-detector.ts'].file;
		const requested = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		await page.route(`**/${chunk}`, async route => {
			requested.resolve();
			await release.promise;
			await route.continue();
		});
		const playBtn = page.getByRole('button', { name: 'Start practice' });
		try {
			await page.goto('/ear-training', { waitUntil: 'domcontentloaded' });
			await requested.promise;
			await expect(playBtn).toBeDisabled();
		} finally {
			release.resolve();
		}
		await expect(playBtn).toBeEnabled();

		// Dispatch both clicks in the same turn while the control still displays Start.
		await playBtn.evaluate((button: HTMLButtonElement) => {
			button.click();
			button.click();
		});

		await expect
			.poll(
				(): Promise<number> =>
					page.evaluate(
						(): number => (window as unknown as { __gumCount: number }).__gumCount
					),
				{ intervals: [100], timeout: 10_000 }
			)
			.toBeGreaterThanOrEqual(1);
		// Give a second (unguarded) handlePlay time to also reach getUserMedia.
		await page.waitForTimeout(500);

		const gumCount = await page.evaluate(
			(): number => (window as unknown as { __gumCount: number }).__gumCount
		);
		expect(gumCount).toBe(1);
	});
});

/**
 * A refused microphone is the player's choice, not a fault: the phrase still
 * plays (listen-only), the console never reaches the PLAY phase, and the
 * page says why instead of logging an error (the console guard fails on
 * console.error, so this flow had no e2e until the refusal became a warning).
 */
test.describe('ear-training: refused microphone', () => {
	test('plays listen-only and asks for the microphone, with no error logged', async ({ page, browserName }: { page: Page; browserName: string }): Promise<void> => {
		// Mic capture initialises the AudioContext before getUserMedia.
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		await seedOnboardedAnonymous(page);
		await page.addInitScript(() => {
			MediaDevices.prototype.getUserMedia = () =>
				Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
		});
		await stubCdnInstrumentSamples(page);
		await page.goto('/ear-training', { waitUntil: 'networkidle' });

		const playBtn = page.locator('[data-tour="play-button"]');
		const phase = page.locator('[data-tour="status-text"]');
		await expect(playBtn).toBeEnabled();
		await playBtn.click();

		// The phrase plays, then the console settles back to Ready — never Play.
		await expect(phase).toHaveAttribute('data-phase', 'listen', { timeout: 30_000 });
		await expect(phase).not.toHaveAttribute('data-phase', 'listen', { timeout: 30_000 });
		expect(await phase.getAttribute('data-phase')).toBe('ready');
		await expect(page.getByText('Microphone access required')).toBeVisible();
		await expect(playBtn).toBeEnabled();
	});
});

/**
 * The practice-time counter is driven off a `practising` flag that spans the
 * whole run — including the awaiting-input and auto-advance phases, where the
 * engine sits at 'ready'. These tests pin the two ends of that behaviour: it
 * stays hidden until a run actually begins, and once begun it advances.
 */
test.describe('ear-training: practice-time counter', () => {
	const timerSeconds = async (page: Page): Promise<number> => {
		const text = (await page.getByRole('timer').textContent()) ?? '';
		const parts = text.trim().split(':').map(Number);
		return parts.reduce((acc, part) => acc * 60 + part, 0);
	};

	test('stays hidden until a practice run starts, then counts up', async ({ page }: { page: Page }): Promise<void> => {
		await seedOnboardedAnonymous(page);
		await installAudioMock(page);
		// Flow test, never asserts audible output: serve the piano/sax samples
		// locally so a CDN CORS hiccup can't fail it (see fixtures/audio.ts).
		await stubCdnInstrumentSamples(page);

		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		await expect(page.locator('main')).toBeVisible();

		// Nothing has been practised yet, so there is no clock to show.
		await expect(page.getByRole('timer')).toHaveCount(0);

		const playBtn = page.locator('[data-tour="play-button"]');
		await expect(playBtn).toBeEnabled();
		await playBtn.click();

		// `starting` flips synchronously inside handlePlay, so the counter
		// appears without waiting on the audio pipeline.
		await expect(page.getByRole('timer')).toBeVisible({ timeout: 10_000 });

		const first = await timerSeconds(page);
		await expect
			.poll((): Promise<number> => timerSeconds(page), { intervals: [250], timeout: 10_000 })
			.toBeGreaterThan(first);
	});
});

/**
 * A whole ear-training take, Play to saved recording. The mocked mic plays a
 * pulsed tone, so the listening window opens, the take starts on the tone and
 * ends on the phrase's time bound, and the mocked recorder hands back a
 * fixture WAV that is saved with the take's metadata.
 *
 * Pins that the saved take carries the clock evidence the click-grid
 * investigation reads (capture-timing.ts): the arm instant with the transport
 * read both ways, the recorder's start call and start event, and the live
 * detectors' readings on the audio clock.
 */
test('ear-training: console fits phone and tablet in both themes', async ({ page }: { page: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	for (const width of [390, 768]) {
		await page.setViewportSize({ width, height: 900 });
		for (const light of [false, true]) {
			await page.evaluate((value) => document.documentElement.classList.toggle('light', value), light);
			await expect(page.getByRole('heading', { name: 'Ear training', exact: false })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Start practice', exact: true })).toBeVisible();
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		}
	}
});

test('Ear Training aligns key, scale and clock baselines and leaves room for the transport', async ({ page }: { page: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await installAudioMock(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	const panel = page.getByRole('region', { name: 'Call & response', exact: true });
	await panel.getByRole('button', { name: 'Start practice' }).click();
	await expect(page.getByRole('timer')).toBeVisible();
	await expect(panel.locator('.studio-panel-number')).toHaveCount(0);
	for (const width of [320, 390, 601, 768, 1280]) {
		await page.setViewportSize({ width, height: 900 });
		const baselines = await page.locator('.tonality').evaluate(strip => {
			// An empty inline block sits on the text baseline, including when the scale wraps.
			/** Measure the baseline with a zero-height marker. */
			function baseline(selector: string): number {
				const marker = document.createElement('span');
				marker.style.cssText = 'display:inline-block;vertical-align:baseline;width:0;height:0';
				strip.querySelector(selector)!.prepend(marker);
				const y = marker.getBoundingClientRect().top;
				marker.remove();
				return y;
			}
			const labels = [baseline('.today-key .studio-label'), baseline('.scale .studio-label')];
			const values = [baseline('.today-key strong'), baseline('.scale h2')];
			const time = baseline('.session-time .studio-label');
			const clock = baseline('[role="timer"]');
			if (innerWidth > 600) {
				labels.push(time);
				values.push(clock);
			}
			return {
				labels: Math.max(...labels) - Math.min(...labels),
				values: Math.max(...values) - Math.min(...values),
				clockAligned: innerWidth > 600 || (time > values[0] && Math.abs(clock - time) <= 1)
			};
		});
		expect(baselines.labels, String(width)).toBeLessThanOrEqual(1);
		expect(baselines.values, String(width)).toBeLessThanOrEqual(1);
		expect(baselines.clockAligned, String(width)).toBe(true);
		const geometry = await panel.evaluate(element => {
			const box = (selector: string): DOMRect => element.querySelector(selector)!.getBoundingClientRect();
			const title = box('h2');
			const status = box('.status-strip');
			return {
				titleClear: title.right <= status.left || title.bottom <= status.top,
				space: box('.transport-row').top - status.bottom,
				fits: element.scrollWidth <= element.clientWidth && document.documentElement.scrollWidth <= innerWidth
			};
		});
		expect(geometry.titleClear, String(width)).toBe(true);
		expect(geometry.space, String(width)).toBeGreaterThanOrEqual(24);
		expect(geometry.fits, String(width)).toBe(true);
		if (process.env.STUDIO_SCREENSHOTS) await page.screenshot({ path: test.info().outputPath(`ear-clock-${width}.png`) });
	}
});
