import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';

for (const daily of [false, true]) {
	test(`A reset in another tab at ${daily ? 'Daily' : 'Ear Training'} close prevents the old score returning`, async ({
		page
	}: { page: Page }): Promise<void> => {
		requireRealtimeAudio(page);
		await holdBoundary(page, 'retire');
		if (daily) {
			await seedUserLicks(page);
			await seedStorage(page, {
				'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
				...SEEDED_PROGRESS
			});
			await page.goto('/lick-practice');
		} else {
			await page.goto('/ear-training');
		}
		const settings = await page.context().newPage();
		try {
			await settings.goto('/settings');
			const help = settings.getByRole('region', { name: 'Help & data' });
			await help.getByText('Practice history', { exact: true }).click();
			await help.getByRole('button', { name: 'Reset practice history' }).click();
			const confirm = help.getByRole('button', { name: 'Yes, Reset Practice History' });
			await expect(confirm).toBeVisible();
			await page.bringToFront();
			await page.exposeFunction('retirePractice', async (): Promise<void> => {
				await confirm.evaluate((button: HTMLElement): void => button.click());
				await expect(page.getByRole('alert')).toContainText('Your practice history was reset');
			});
			await page.getByRole('button', { name: daily ? /start daily practice/i : 'Start practice' }).click();
			await page.waitForFunction(() => sessionStorage.duringWait != null, undefined, { timeout: 45000 });
			await expect(confirm).toHaveCount(0);
			expect(await page.evaluate(() => sessionStorage.protectedScore)).toBe('true');
			const history = await page.evaluate(() => ({
				answers: JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions,
				passes: JSON.parse(localStorage.getItem('mankunku:lick-practice-sessions') ?? '[]')
			}));
			expect(history).toEqual({ answers: [], passes: [] });
		} finally {
			await settings.close();
		}
	});
}
