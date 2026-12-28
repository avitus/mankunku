import type { Page } from '@playwright/test';
import { test, expect, setE2EAuthCookie } from './fixtures/auth';
import { broadcastTokenRefresh } from './fixtures/stub-cloud';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';

const successor = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'second@e2e.dev' };

for (const scenario of ['Daily', 'Ear Training', 'Ear Training with a stale account pointer']) {
	const daily = scenario === 'Daily';
	test(`A switch at ${scenario} close retires the old page before another account can receive its take`, async ({
		signedInPage: page, baseURL
	}: { signedInPage: Page; baseURL: string | undefined }): Promise<void> => {
		requireRealtimeAudio(page);
		await holdBoundary(page, 'retire');
		await page.exposeFunction('retirePractice', async (): Promise<void> => {
			if (scenario === 'Ear Training with a stale account pointer') {
				// A sender whose storage write failed can still announce
				// the switch. Only server reconciliation can fix the pointer.
				await page.evaluate((uid: string): void => {
					const channel = new BroadcastChannel('mankunku:auth');
					channel.postMessage({ type: 'user-changed', uid });
					channel.close();
				}, successor.id);
			} else {
				await broadcastTokenRefresh(page, successor);
			}
			await page.waitForFunction(id => localStorage.getItem('mankunku:__active') === JSON.stringify(id), successor.id);
		});
		if (daily) {
			await seedUserLicks(page);
			await seedStorage(page, {
				'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
				...SEEDED_PROGRESS
			});
			await page.goto('/lick-practice', { waitUntil: 'networkidle' });
			await page.getByRole('button', { name: /start daily practice/i }).click();
			await expect(page.locator('.session-music')).toBeVisible();
		} else {
			await page.goto('/ear-training', { waitUntil: 'networkidle' });
			await page.getByRole('button', { name: 'Start practice' }).click();
		}
		// Keep the departing document alive deterministically without relying
		// on a native confirmation dialog. Invalidation reads the new cookie.
		await page.evaluate(id => sessionStorage.setItem('mankunku:reload-target', id), successor.id);
		await setE2EAuthCookie(page, successor, baseURL);
		await expect(page.getByRole('alert')).toContainText('Your account changed', { timeout: 45000 });
		await page.waitForFunction(() => sessionStorage.duringWait != null);
		expect(await page.evaluate(() => sessionStorage.protectedScore)).toBe('true');
		await page.waitForLoadState('networkidle');
		const writes = await page.evaluate(async (id: string) => ({
			rows: ['progress', 'lick-practice-sessions'].map(key => localStorage.getItem('mankunku:u:' + id + ':' + key)),
			audio: (await indexedDB.databases()).some(db => db.name === 'mankunku-audio:' + id)
		}), successor.id);
		expect(writes).toEqual({ rows: [null, null], audio: false });
	});
}
