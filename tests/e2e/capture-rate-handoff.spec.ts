import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { seedStorage, seedUserLicks } from './fixtures/storage';
import { SUB_FLOOR_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

test('Leaving during a valid speed check preserves the completed answer', async ({ page }: { page: Page }): Promise<void> => {
	requireRealtimeAudio(page);
	await holdBoundary(page, 'leave');
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await expect(page.locator('a[href="/progress"]').first()).toBeAttached();
	await page.getByRole('button', { name: 'Start practice' }).click();
	await expect(page).toHaveURL(/\/progress$/, { timeout: 50000 });
	// Kit writes history before awaiting the route’s navigation callbacks.
	await expect(page.getByRole('heading', { name: 'Progress', exact: true, level: 1 })).toBeVisible();
	expect(await page.evaluate(() => sessionStorage.protectedScore)).toBe('true');
	expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions)).toHaveLength(1);
});

test('A worker error before close discards the active answer', async ({ page }: { page: Page }): Promise<void> => {
	requireRealtimeAudio(page);
	await holdBoundary(page, 'error');
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'Start practice' }).click();
	await expect(page.getByText(/Microphone speed check interrupted/)).toBeVisible({ timeout: 40000 });
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions ?? [])).toEqual([]);
});

test('Daily arms the final recorder while the preceding rehearsal verdict is pending', async ({ page }: { page: Page }): Promise<void> => {
	requireRealtimeAudio(page);
	await holdBoundary(page, 'passes');
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SUB_FLOOR_PROGRESS
	});
	await page.goto('/lick-practice');
	await page.getByRole('button', { name: /start daily practice/i }).click();
	await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible({ timeout: 55000 });
	// Only the third pass records. Its recorder must start before marker 2 returns.
	expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
	expect(await page.evaluate(() => sessionStorage.recorderStarts)).toBe('1');
});
