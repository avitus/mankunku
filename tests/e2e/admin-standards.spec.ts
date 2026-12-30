import type { Page } from '@playwright/test';
import { observeListeningOutput } from './fixtures/listening-output';
import { watchCloudTraffic } from './fixtures/stub-cloud';
import { test, expect, expectCloudWritesSettled, type E2ETestUser } from './fixtures/auth';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous, seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';

const admin = test.extend({
	testUser: async ({}: object, use: (user: E2ETestUser) => Promise<void>): Promise<void> => {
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
	test('signed-out visitors cannot read ' + endpoint, async ({ page }: { page: Page }): Promise<void> => {
		expect(await page.context().cookies()).not.toContainEqual(expect.objectContaining({ name: 'e2e-test-user' }));
		const response = await page.request.get(endpoint);
		if (endpoint === path) expect(response.status()).toBe(404);
		else expect((await response.json()).nodes.at(-1)).toMatchObject({ type: 'error' });
		expect(await response.text()).not.toContain('head-1024');
	});
	test('normal accounts cannot read ' + endpoint, async ({ signedInPage }: { signedInPage: Page }): Promise<void> => {
		const response = await signedInPage.request.get(endpoint);
		if (endpoint === path) expect(response.status()).toBe(404);
		else expect((await response.json()).nodes.at(-1)).toMatchObject({ type: 'error' });
		expect(await response.text()).not.toContain('head-1024');
	});
}

admin('standards are private, searchable and grouped by version', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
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
	await expect(row.locator('.level')).toHaveText(/^L?53$/);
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
		expect(await page.evaluate((): number => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	}
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('claude');
	await page.getByRole('combobox', { name: 'Feel', exact: true }).selectOption('Latin');
	await expect(page.locator('tbody tr').filter({ hasText: 'One Note Samba' })).toHaveCount(1);
	await expect(page.locator('tbody tr').filter({ hasText: 'Embraceable You' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('versions');
	await search.fill('Fly Me to the Moon');
	await expect(row.locator('.versions button')).toHaveCount(3);
	await row.getByRole('button', { name: /Short call/ }).click();
	await expect(row.locator('.versions button').last()).toContainText('same notes, other rhythm');
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Phrase form', exact: true }).selectOption('Extended');
	await expect(row.filter({ hasText: 'Embraceable You' })).toHaveCount(1);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('missing');
	await expect(page.getByRole('button', { name: '▶ Play list' })).toBeDisabled();
	await expect(row).toHaveCount(5);
	await expect(row.filter({ hasText: 'Sugar' }).locator('.cut')).toContainText('Stanley Turrentine');
	await expect(row.locator('.notes')).toHaveCount(0);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('openbook');
	await expect(row).toHaveCount(224);
	await search.fill('St. Thomas');
	await expect(row.locator('.notes span')).toHaveCount(14);
	await expect(row.locator('.feel')).toContainText('Latin');
	await expect(row.getByRole('button', { name: 'Play St. Thomas' })).toBeEnabled();
	await row.locator('.cut summary').click();
	await expect(row.locator('.cut')).toContainText('full-bar rest');
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('ljs');
	await expect(row).toHaveCount(89);
	await search.fill('Black Nile');
	await expect(row.getByRole('button', { name: 'Play Black Nile' })).toBeEnabled();
	await expect(row.locator('.title')).toContainText('Wayne Shorter');
	await search.fill('Milestones');
	await expect(row).toHaveCount(1);
	await expect(row.locator('.title')).toContainText('John Lewis');
	await expect(row.locator('.notes')).toHaveCount(0);
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await search.fill('Tea for Two');
	await expect(row.locator('.level')).toHaveText('Over limit');
	await expect(row.locator('.notes span')).toHaveCount(25);
});

admin('tenor preview stops without starting practice', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	requireRealtimeAudio(page);
	// Silence Melody so only the optional Ride can reach the listening output.
	await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, melodyVolume: 0 }, 'tour-state': TOUR_DISMISSED });
	await observeListeningOutput(page);
	await page.goto('/admin/standards');
	await page.getByLabel('Standard or composer').fill('All the Things You Are');
	await page.getByLabel('Ride', { exact: true }).check();
	await page.getByRole('button', { name: 'Play All the Things You Are' }).click();
	await expect(page.locator('.sounding')).toHaveCount(1);
	await expect.poll((): Promise<number> => page.evaluate((): number =>
		Reflect.get(window, '__listeningOutput').peak)).toBeGreaterThan(0.001);
	await page.keyboard.press('Escape');
	await expect(page.locator('.playing')).toHaveCount(0);
	await expect(page).toHaveURL(/\/admin\/standards$/);
});

admin('progressions compare whole musical calls and export the listening drafts', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await page.goto('/admin/standards');
	await page.getByRole('button', { name: /^Progressions/ }).click();
	await page.getByLabel('Standard or composer').fill('Embraceable');
	const row = page.locator('tbody tr');
	await expect(row.locator('.stages button')).toHaveCount(2);
	await expect(row.locator('.level')).toHaveText(/^L?53$/);
	await row.getByRole('button', { name: /Introduction/ }).click();
	await expect(row.locator('.level')).toHaveText(/^L?6$/);
	await expect(row.locator('.cut')).toContainText('Complete');
	await row.getByRole('button', { name: /Complete phrase/ }).click();
	await expect(row.locator('.level')).toHaveText(/^L?53$/);
	await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('1-30');
	await expect(row.locator('.level')).toHaveText(/^L?6$/);
	await row.getByRole('button', { name: /Complete phrase/ }).click();
	await expect(row.locator('.level')).toHaveText(/^L?53$/);
	const event = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export progressions' }).click();
	const file = await event;
	expect(file.suggestedFilename()).toBe('standard-progressions.csv');
	const stream = await file.createReadStream();
	let csv = '';
	for await (const chunk of stream) csv += chunk.toString();
	expect(csv).toContain('head-1024-full-introduction');
	expect(csv).toContain('Complete phrase');
	await page.getByLabel('Standard or composer').fill('');
	for (const width of [1440, 1024, 375, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate((): number => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
	}
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('completion');
	await page.getByLabel('Standard or composer').fill('Embraceable');
	await expect(row.getByRole('button', { name: /Compare with full phrase/ })).toContainText('L53');
});

admin('feel decisions stay with the source when returning to the page', async ({
	signedInPage: page, testUser
}: { signedInPage: Page; testUser: E2ETestUser }): Promise<void> => {
	const traffic = watchCloudTraffic(page);
	await seedOnboardedAnonymous(page);
	await page.goto('/admin/standards');
	await page.getByRole('button', { name: /^Check feel/ }).click();
	await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('openbook');
	await page.getByLabel('Standard or composer').fill('All Blues');
	const row = page.locator('tbody tr');
	await expect(row.locator('.feel')).toContainText('6/4');
	await row.locator('.feel summary').click();
	await expect(row.locator('.feel')).toContainText('Jimmy Cobb');
	await expect(row.locator('.feel a')).toHaveAccessibleName(/Written reference/);
	await page.getByRole('button', { name: 'Hide titles' }).click();
	await expect(row.locator('.feel')).not.toContainText('Jimmy Cobb');
	await expect(row.locator('.feel a')).toHaveCount(0);
	await page.getByRole('button', { name: 'Show titles' }).click();
	await row.getByLabel('Review feel for All Blues').selectOption('revisit');
	await expect(row).toHaveCount(0);
	await traffic.quiet();
	await expectCloudWritesSettled(page, testUser);
	await page.reload();
	await page.getByRole('combobox', { name: 'Collection', exact: true }).selectOption('revisit');
	await expect(row).toContainText('All Blues');
	await page.getByRole('button', { name: 'Reset', exact: true }).click();
	await page.getByLabel('Standard or composer').fill('Giant Steps');
	await expect(row.locator('.scale')).toContainText('Chromatic');
	await page.getByRole('combobox', { name: 'Scale', exact: true }).selectOption('Minor');
	await expect(row).toHaveCount(0);
});

admin('play progression follows each stage and stops at the end', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	requireRealtimeAudio(page);
	await seedOnboardedAnonymous(page);
	await page.goto('/admin/standards');
	await page.getByRole('button', { name: /^Progressions/ }).click();
	await page.getByLabel('Standard or composer').fill('Memories of You');
	await page.getByLabel('Tempo', { exact: true }).selectOption({ label: '192 bpm' });
	await page.getByRole('button', { name: '▶ Play progression' }).click();
	const active = page.locator('.playing .stages button[aria-pressed=true]');
	for (const stage of ['Introduction', 'Development', 'Complete phrase']) {
		await expect(active).toContainText(stage, { timeout: 10000 });
	}
	await expect(page.locator('.playing')).toHaveCount(0, { timeout: 12000 });
});
