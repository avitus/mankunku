import { test, expect } from './fixtures/auth';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous } from './fixtures/storage';

const admin = test.extend({
	testUser: async ({}, use) => {
		await use({
			id: '00000000-0000-0000-0000-00000000000a',
			email: 'owner@mankunku.dev',
			isAdmin: true
		});
	}
});

const path = '/admin/standards';
// SvelteKit carries client navigation errors inside an HTTP 200 data envelope.
for (const endpoint of [path, path + '/__data.json']) {
	test('signed-out visitors cannot read ' + endpoint, async ({ page }) => {
		const response = await page.request.get(endpoint);
		if (endpoint === path) expect(response.status()).toBe(404);
		else expect((await response.json()).nodes.at(-1)).toMatchObject({ type: 'error' });
		expect(await response.text()).not.toContain('head-1024');
	});
	test('normal accounts cannot read ' + endpoint, async ({ signedInPage }) => {
		const response = await signedInPage.request.get(endpoint);
		if (endpoint === path) expect(response.status()).toBe(404);
		else expect((await response.json()).nodes.at(-1)).toMatchObject({ type: 'error' });
		expect(await response.text()).not.toContain('head-1024');
	});
}

admin.beforeEach(async ({ signedInPage }) => {
	await seedOnboardedAnonymous(signedInPage);
});

admin('standards are private, searchable and grouped by version', async ({ signedInPage: page }) => {
	await page.goto('/admin');
	await page.getByRole('link', { name: 'Jazz standards' }).click();
	await expect(page.getByRole('heading', { name: 'Jazz standards' })).toBeVisible();
	const response = await page.request.get(path);
	expect(response.headers()['cache-control']).toContain('no-store');
	expect(response.headers()['x-robots-tag']).toContain('noindex');
	const data = await page.request.get(path + '/__data.json');
	expect(data.headers()['cache-control']).toContain('no-store');
	expect(await data.text()).toContain('head-1024');
	const row = page.locator('tbody tr');
	const total = await row.count();
	expect(total).toBeGreaterThanOrEqual(174);
	const search = page.getByLabel('Standard or composer');
	await search.fill('Embraceable');
	await expect(row).toHaveCount(1);
	await search.fill('No such standard');
	await expect(row).toHaveCount(0);
	await page.getByRole('button', { name: 'Reset filters' }).click();
	await expect(row).toHaveCount(total);
	await search.fill('Embraceable');
	await expect(row.locator('.level')).toHaveText(/^L?6$/);
	await row.getByRole('button', { name: /Full phrase/ }).click();
	await expect(row.locator('.level')).toContainText('53');
	await row.getByRole('button', { name: 'Star Embraceable You' }).click();
	await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('1-30');
	await expect(row.locator('.level')).toHaveText(/^L?6$/);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('star');
	await expect(row.locator('.level')).toContainText('53');
	await page.getByRole('button', { name: 'Hide titles' }).click();
	await expect(row).not.toContainText('Embraceable');
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('ranked');
	await expect(page.locator('tbody tr')).toHaveCount(100);
	await page.getByRole('button', { name: 'Sort by Rank', exact: true }).click();
	await expect(page.locator('td.rank').first()).toHaveText('#100');
	for (const width of [1440, 1024, 768, 375, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	}
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('claude');
	await page.getByRole('combobox', { name: 'Feel', exact: true }).selectOption('Latin');
	await expect(page.locator('tbody tr').filter({ hasText: 'Blue Bossa' })).toHaveCount(1);
	await expect(page.locator('tbody tr').filter({ hasText: 'Embraceable You' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('fuller');
	await search.fill('Fly Me to the Moon');
	await expect(row.locator('.versions button')).toHaveCount(3);
	await expect(row.locator('.versions button[aria-pressed=true]')).toContainText('Short phrase 1');
	await row.getByRole('button', { name: /Head/ }).click();
	await expect(row.locator('.versions button').first()).toContainText('same notes, other rhythm');
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Phrase form', exact: true }).selectOption('Extended');
	await expect(page.locator('tbody tr')).toHaveCount(8);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('missing');
	await expect(page.getByRole('button', { name: '▶ Play list' })).toBeDisabled();
});

admin('tenor preview stops without starting practice', async ({ signedInPage: page }) => {
	requireRealtimeAudio(page);
	await page.goto('/admin/standards');
	await page.getByLabel('Standard or composer').fill('All the Things You Are');
	await page.getByLabel('Ride', { exact: true }).check();
	await page.getByRole('button', { name: 'Play All the Things You Are' }).click();
	await expect(page.locator('.sounding')).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(page.locator('.playing')).toHaveCount(0);
	await expect(page).toHaveURL(/\/admin\/standards$/);
});
