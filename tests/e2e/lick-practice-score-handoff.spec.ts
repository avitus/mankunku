import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

for (const action of ['Pause', 'End Session', 'leave'] as const) {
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
		if (action === 'Pause') {
			await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible({ timeout: 45000 });
		} else {
			const heading = action === 'leave' ? /^Progress$/ : /session notes/i;
			await expect(page.getByRole('heading', { name: heading })).toBeVisible({ timeout: 45000 });
		}
		expect(await page.evaluate(() => sessionStorage.protectedScore)).toBe('true');
		expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
		const attempts = await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:lick-practice-sessions') ?? '[]')
			.map((row: { report: { totalAttempts: number } }) => row.report.totalAttempts));
		expect(attempts).toEqual([1]);
		expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
	});
}
