import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

for (const action of ['Pause', 'End Session', 'leave', 'deploy'] as const) {
	test(`Daily retains the closed pass on ${action} while its verdict is pending`, async ({ page }: { page: Page }): Promise<void> => {
		requireRealtimeAudio(page);
		await holdBoundary(page, action);
		await seedUserLicks(page);
		await seedStorage(page, {
			'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
			...SEEDED_PROGRESS
		});
		await page.goto('/lick-practice');
		await page.getByRole('button', { name: /start daily practice/i }).click();
		let reloaded = false;
		if (action === 'deploy') {
			await expect(page.locator('.session-music')).toBeVisible();
			page.on('request', request => {
				if (request.isNavigationRequest() && new URL(request.url()).pathname === '/progress') reloaded = true;
			});
			await page.route('**/version.json', route => route.fulfill({ json: { version: 'new-build' } }));
			const checked = page.waitForResponse(response => response.url().endsWith('/version.json'));
			await page.evaluate(() => window.dispatchEvent(new Event('focus')));
			await (await checked).finished();
		}
		if (action === 'Pause') {
			await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible({ timeout: 45000 });
		} else {
			const heading = action === 'End Session' ? /session notes/i : /^Progress$/;
			await expect(page.getByRole('heading', { name: heading })).toBeVisible({ timeout: 45000 });
		}
		if (action === 'deploy') {
			expect(reloaded).toBe(true);
			await page.waitForLoadState('domcontentloaded');
			// Read the new document's store immediately. The previous page
			// cannot finish a delayed recording write after the reload.
			const saved = await page.evaluate(() => new Promise<boolean>((resolve, reject) => {
				const open = indexedDB.open('mankunku-audio:anon');
				open.onerror = (): void => reject(open.error);
				open.onsuccess = (): void => {
					const db = open.result;
					try {
						const read = db.transaction('recordings').objectStore('recordings').getAll();
						read.onerror = (): void => reject(read.error);
						read.onsuccess = (): void => resolve(read.result.length === 1 &&
							read.result[0].metadata?.source === 'lick-practice' && read.result[0].bytes?.byteLength > 0);
					} catch (error) {
						reject(error);
					} finally {
						db.close();
					}
				};
			}));
			expect(saved).toBe(true);
		}
		expect(await page.evaluate(() => sessionStorage.protectedScore)).toBe('true');
		expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
		const attempts = await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:lick-practice-sessions') ?? '[]')
			.map((row: { report: { totalAttempts: number } }) => row.report.totalAttempts));
		expect(attempts).toEqual([1]);
		expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
	});
}
