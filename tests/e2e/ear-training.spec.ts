import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect, type ConsoleCollector } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

/** A newly unlocked scale can start; an invalid legacy level cannot bypass the gates. */
for (const level of [0, 1]) test(`ear-training: Altered at level ${level} respects pool eligibility`, async ({ page }) => {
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

test('ear-training: restarting changes the opening lick, including after reload', async ({ page, browserName }) => {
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
	test('rapid double-click on play does not start two sessions', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}: {
		page: Page;
		browserName: string;
		consoleCollector: ConsoleCollector;
	}): Promise<void> => {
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
	test('plays listen-only and asks for the microphone, with no error logged', async ({ page, browserName }) => {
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

	test('stays hidden until a practice run starts, then counts up', async ({
		page,
		consoleCollector: _consoleCollector
	}: {
		page: Page;
		consoleCollector: ConsoleCollector;
	}): Promise<void> => {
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
test.describe('ear-training: saved take', () => {
	test('is rescored in a worker with the band playing and saved with its capture timing', async ({
		page,
		browserName,
		consoleCollector: _consoleCollector
	}: {
		page: Page;
		browserName: string;
		consoleCollector: ConsoleCollector;
	}): Promise<void> => {
		test.skip(
			browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Tone.start() / AudioContext.resume() hangs in headless Linux Firefox without an audio device'
		);
		test.setTimeout(60_000);

		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true, tonalityOverride: { key: 'C', scaleType: 'major' } },
			'tour-state': TOUR_DISMISSED
		});
		await installAudioMock(page, { fixturePath: '2026-09-18-blues-curl-up.wav', pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		const workerUrls: string[] = [];
		page.on('worker', worker => workerUrls.push(worker.url()));
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		await page.locator('[data-tour="play-button"]').click();

		/** The capture timing and the time-to-score record of the first saved ear-training take, or null while there is none. */
		const readTiming = () =>
			page.evaluate(async () => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const req = indexedDB.open('mankunku-audio:anon');
					req.onupgradeneeded = () => {
						if (!req.result.objectStoreNames.contains('recordings')) {
							req.result.createObjectStore('recordings', { keyPath: 'sessionId' });
						}
					};
					req.onsuccess = () => resolve(req.result);
					req.onerror = () => reject(req.error);
				});
				try {
					const rows = await new Promise<
						Array<{ metadata: { source?: string; scoreSource?: string; scaleType?: string; captureTiming?: unknown; scoreTiming?: unknown } | null }>
					>((resolve, reject) => {
						const req = db.transaction('recordings', 'readonly').objectStore('recordings').getAll();
						req.onsuccess = () => resolve(req.result);
						req.onerror = () => reject(req.error);
					});
					const take = rows.find((r) => r.metadata?.source === 'ear-training' && r.metadata.scoreSource === 'replay');
					return take
						? { capture: take.metadata?.captureTiming ?? 'missing', score: take.metadata?.scoreTiming ?? 'missing', scale: take.metadata?.scaleType ?? 'missing' }
						: null;
				} finally {
					db.close();
				}
			});

		await expect.poll(readTiming, { timeout: 45_000 }).not.toBeNull();
		expect(workerUrls).toContainEqual(expect.stringContaining('/take-reader-worker'));
		const saved = (await readTiming())!;
		// The take carries the scale it was played in, the one its session row
		// names: /diagnostics spells its notes by it, and the take outlives the
		// row. (Not the scale the seeded override asks for: a new player has not
		// unlocked that one, and the page plays the one it falls back to.)
		const sessionScale = await page.evaluate((): string | undefined =>
			(JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions ?? [])[0]?.scaleType);
		expect(sessionScale).toBeTruthy();
		expect(saved.scale).toBe(sessionScale);
		const t = saved.capture as {
			version: number;
			arm: {
				transportSeconds: number;
				transportSecondsAtContextTime: number | null;
				lookAhead: number | null;
				liveWindowSeconds: number;
			};
			entrance?: { listenFrom: number; heardAt: number };
			recorder: { startEvent: { contextTime: number } | null } | null;
			liveReadings: Array<[number, number, number]>;
			liveOnsets: number[];
		};
		expect(t).not.toBe('missing');
		expect(t.version).toBe(1);
		expect(typeof t.arm.transportSeconds).toBe('number');
		expect(typeof t.arm.transportSecondsAtContextTime).toBe('number');
		expect(t.arm.lookAhead).toBeGreaterThan(0);
		expect(t.arm.liveWindowSeconds).toBeGreaterThan(0.05);
		expect(t.recorder?.startEvent).not.toBeNull();
		// The mocked mic's tone: the take started on it, so the live
		// detector read it.
		expect(t.liveReadings.length).toBeGreaterThan(0);
		expect(t.liveOnsets.length).toBeGreaterThan(1);
		// The mocked tone sounds from before the window opens, as a call's last
		// note does through speakers. It begins the take only once the call is
		// over (2026-12-22: the call's own tail began a take, and the silence
		// limit ended it before the player came in a bar later). The capture
		// itself runs from the arm instant: the readings start before the take.
		expect(t.entrance).toBeDefined();
		expect(t.entrance!.listenFrom).toBeGreaterThanOrEqual(0);
		expect(t.entrance!.heardAt).toBeGreaterThanOrEqual(t.entrance!.listenFrom);
		expect(t.liveReadings[0][0]).toBeLessThanOrEqual(t.entrance!.heardAt);

		// The take's time to score (score-timing.ts): the replay's score was the
		// one shown, each step it passed is stamped, and this engine's decode
		// of a capture WAV was learned (wav-decode.spec.ts holds which engine
		// gives what). The worker followed the take while it was played and
		// found its streamed samples to be the capture's whole recording
		// (`streamed`), so only the tail was left to read when the take ended.
		// Before 2026-12-21 the score came 1.5 s after the take here. The
		// bound is generous on purpose: it is there to catch a wait put back
		// in the path, not to measure the sandbox.
		const timing = saved.score as {
			shown: string;
			livePass: number;
			recordersStopped: number;
			analysisStarted: number;
			analysisDone: number;
			scoreShown: number;
			liveFrames: number;
			liveSeconds: number;
			browserDecode: string | null;
			streamed: boolean | null;
			worker: { read: number; score: number };
		};
		expect(timing).not.toBe('missing');
		expect(timing.shown).toBe('replay');
		expect(timing.livePass).toBeGreaterThanOrEqual(0);
		expect(timing.analysisDone).toBeGreaterThanOrEqual(timing.analysisStarted);
		expect(timing.scoreShown).toBeGreaterThanOrEqual(timing.analysisDone);
		expect(timing.scoreShown).toBeLessThan(3000);
		expect(timing.streamed).toBe(true);
		expect(timing.worker.read).toBeGreaterThanOrEqual(0);
		expect(timing.liveFrames).toBeGreaterThan(0);
		expect(timing.liveSeconds).toBeGreaterThan(0);
		expect(['exact', 'mapped']).toContain(timing.browserDecode);
		console.log(`[time to score] ${browserName}: ${JSON.stringify(timing)}`);

		// A real take supplies the redesigned score and paused quote; no demo data.
		const quote = page.getByTestId('practice-quote');
		await expect(quote).toHaveText('');
		await expect(page.getByRole('button', { name: 'Pause practice', exact: true })).toBeEnabled();
		await page.getByRole('button', { name: 'Pause practice', exact: true }).click();
		await expect(quote).not.toHaveText('');
		await expect(page.getByRole('region', { name: 'Last take score' })).toBeVisible();
		const scoreBefore = await page.locator('[data-tour="score-display"]').textContent();
		await page.getByRole('button', { name: 'Start practice', exact: true }).click();
		await expect(quote).toHaveText('');
		await expect(page.getByTestId('tuning-faders')).toHaveCount(0);
		// The sharp/flat reminder's line stays in the live panel (its text needs
		// three sharp takes the steady mock tone never supplies); the fader bank
		// above is what waits for a pause. 2026-10-15: the console had carried both
		// into the paused-only region, and an 18-take-long cue went unseen.
		await expect(page.getByTestId('tuning-cue')).toHaveCount(1);
		await expect(page.locator('[data-tour="score-display"]')).toHaveText(scoreBefore ?? '');

	});
});


test('ear-training: console fits phone and tablet in both themes', async ({ page }) => {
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

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
	test(`ear-training: a scale level up briefly celebrates in place (motion: ${reducedMotion})`, async ({ page, browserName }) => {
		test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
			'Headless Linux Firefox needs an audio output device to start practice');
		test.setTimeout(60_000);
		await page.emulateMedia({ reducedMotion });
		if (reducedMotion === 'reduce') await page.setViewportSize({ width: 320, height: 900 });
		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, tonalityOverride: { key: 'C', scaleType: 'major-pentatonic' } },
			'tour-state': TOUR_DISMISSED,
			// Nine perfect scores guarantee advancement on the next scored take.
			progress: { scaleProficiency: { 'major-pentatonic': {
				level: 4, recentScores: Array(9).fill(1), attemptsAtLevel: 9, attemptsSinceChange: 9, totalAttempts: 9
			} } }
		});
		await installAudioMock(page, { fixturePath: '2026-09-18-blues-curl-up.wav', pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		const button = page.locator('[data-tour="play-button"]');
		const cue = page.getByTestId('tuning-cue');
		const label = page.locator('#ear-response [role="status"]').filter({ hasText: 'Level up' });
		const sparks = page.locator('#ear-response canvas');
		await expect(sparks).toHaveCount(0);
		await button.click();
		await expect(button).toHaveAccessibleName('Pause practice');
		// The session timer adds its own row on phones once the first second elapses.
		await expect(page.getByRole('timer')).toBeVisible();
		const before = await cue.boundingBox();
		await expect(label).toContainText('Major Pentatonic · Level 5', { timeout: 40_000 });
		if (reducedMotion === 'reduce') {
			await expect(sparks).toHaveCount(0);
		} else {
			await expect(sparks).toBeVisible();
			await expect.poll(() => sparks.evaluate((canvas: HTMLCanvasElement) =>
				canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0)
			)).toBe(true);
		}
		await expect(button).toHaveAccessibleName('Pause practice');
		expect(await cue.boundingBox()).toEqual(before);
		await expect(label).toHaveCount(0, { timeout: 4000 });
		await expect(sparks).toHaveCount(0);
		expect(await cue.boundingBox()).toEqual(before);
	});
}
