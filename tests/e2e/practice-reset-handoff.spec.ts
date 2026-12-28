import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';

for (const scenario of ['Ear Training', 'Daily', 'Ear Training with older Settings']) {
	const daily = scenario === 'Daily';
	const legacy = scenario === 'Ear Training with older Settings';
	test(`A reset in another tab at ${scenario} close prevents the old score returning`, async ({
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
			await expect(settings.locator('[data-hydrated="true"]')).toBeAttached();
			const help = settings.getByRole('region', { name: 'Help & data' });
			await help.getByText('Practice history', { exact: true }).click();
			await help.getByRole('button', { name: 'Reset practice history' }).click();
			const confirm = help.getByRole('button', { name: 'Yes, Reset Practice History' });
			await expect(confirm).toBeVisible();
			if (legacy) {
				// Keep the actual Settings reset, minus the one write the
				// release on main does not make.
				await settings.evaluate((): void => {
					const write = Storage.prototype.setItem;
					Storage.prototype.setItem = function (key: string, value: string): void {
						if (key !== 'mankunku:practice-history-reset') write.call(this, key, value);
					};
				});
			}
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
			const marker = await page.evaluate(() => localStorage.getItem('mankunku:practice-history-reset'));
			if (legacy) expect(marker).toBeNull();
			else expect(marker).toBeTruthy();
		} finally {
			await settings.close();
		}
	});
}
