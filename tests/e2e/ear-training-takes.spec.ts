import type { Page, Worker } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

type SavedTiming = { capture: unknown; score: unknown; scale: string };
type RecordingRow = {
	metadata: { source?: string; scoreSource?: string; scaleType?: string; captureTiming?: unknown; scoreTiming?: unknown } | null;
};

test.describe('ear-training: saved take', (): void => {
	test('is rescored in a worker with the band playing and saved with its capture timing', async ({ page, browserName }: { page: Page; browserName: string }): Promise<void> => {
		requireRealtimeAudio(page);
		test.setTimeout(60_000);

		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true, tonalityOverride: { key: 'C', scaleType: 'major' } },
			'tour-state': TOUR_DISMISSED
		});
		await installAudioMock(page, { fixturePath: '2026-09-18-blues-curl-up.wav', pulsedMicrophone: true });
		await stubCdnInstrumentSamples(page);
		const workerUrls: string[] = [];
		page.on('worker', (worker: Worker): void => { workerUrls.push(worker.url()); });
		await page.goto('/ear-training', { waitUntil: 'networkidle' });
		await page.locator('[data-tour="play-button"]').click();

		/** The capture timing and the time-to-score record of the first saved ear-training take, or null while there is none. */
		const readTiming = (): Promise<SavedTiming | null> =>
			page.evaluate(async (): Promise<SavedTiming | null> => {
				const db = await new Promise<IDBDatabase>((
					resolve: (db: IDBDatabase) => void, reject: (error: DOMException | null) => void
				): void => {
					const req = indexedDB.open('mankunku-audio:anon');
					req.onupgradeneeded = (): void => {
						if (!req.result.objectStoreNames.contains('recordings')) {
							req.result.createObjectStore('recordings', { keyPath: 'sessionId' });
						}
					};
					req.onsuccess = (): void => resolve(req.result);
					req.onerror = (): void => reject(req.error);
				});
				try {
					const rows = await new Promise<RecordingRow[]>((
						resolve: (rows: RecordingRow[]) => void, reject: (error: DOMException | null) => void
					): void => {
						const req = db.transaction('recordings', 'readonly').objectStore('recordings').getAll();
						req.onsuccess = (): void => resolve(req.result);
						req.onerror = (): void => reject(req.error);
					});
					const take = rows.find((r: RecordingRow): boolean => r.metadata?.source === 'ear-training' && r.metadata.scoreSource === 'replay');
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
		console.log(`[time to score] ${browserName}: ${JSON.stringify(timing)}`);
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

		// A real take supplies the redesigned score and paused quote; no demo data.
		const quote = page.getByTestId('practice-quote');
		await expect(quote).toHaveText('');
		await expect(page.getByRole('button', { name: 'Pause practice', exact: true })).toBeEnabled();
		await page.getByRole('button', { name: 'Pause practice', exact: true }).click();
		await expect(quote.locator('figcaption')).toHaveText(/^— \S/);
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

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
	test(`ear-training: a scale level up briefly celebrates in place (motion: ${reducedMotion})`, async ({ page }: { page: Page }): Promise<void> => {
		requireRealtimeAudio(page);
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
			await expect.poll((): Promise<boolean> => sparks.evaluate((canvas: HTMLCanvasElement): boolean =>
				canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some((value: number): boolean => value > 0)
			)).toBe(true);
		}
		await expect(button).toHaveAccessibleName('Pause practice');
		expect(await cue.boundingBox()).toEqual(before);
		await expect(label).toHaveCount(0, { timeout: 4000 });
		await expect(sparks).toHaveCount(0);
		expect(await cue.boundingBox()).toEqual(before);
	});
}
