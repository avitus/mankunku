import type { Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';

test('The landing example explains the same phrase in both practice tabs', async ({ page }: { page: Page }): Promise<void> => {
	await page.goto('/');
	const landing = page.locator('.landing-desk');
	await expect(landing.getByRole('navigation')).toHaveCount(0);
	await expect(landing).not.toContainText('Illustrative preview');
	const preview = landing.getByRole('radiogroup', { name: 'Practice preview' });
	const ear = preview.getByRole('radio', { name: 'Ear Training', exact: true });
	const licks = preview.getByRole('radio', { name: 'Licks and Tricks', exact: true });
	await expect(ear).toHaveAttribute('aria-checked', 'true');
	const staff = landing.getByRole('img', { name: /Fats Navarro.*Wail in D-flat major/ });
	await expect(staff).toBeVisible();
	await expect(landing).toContainText('Example phrase in D♭ major');
	await ear.press('ArrowRight');
	await expect(licks).toHaveAttribute('aria-checked', 'true');
	await expect(landing).toContainText('A lick is a phrase you can repeat. A trick is a pattern you can vary.');
	await expect(staff).toBeVisible();
	await ear.click();
	await expect(landing).not.toContainText('A lick is a phrase');
	await landing.getByRole('link', { name: /See how it works/ }).click();
	await expect(page).toHaveURL(/#two-sides$/);
	await expect(page.locator('#landing-ear-title')).toBeInViewport();
	await expect(page.locator('#two-sides').getByRole('heading', { name: 'Licks and Tricks' })).toBeVisible();
});

test('The tune example introduces suggestions alone and preserves links and sharing details', async ({ page }: { page: Page }): Promise<void> => {
	await page.goto('/');
	const tunes = page.locator('#tunes');
	await expect(tunes).toContainText('Mankunku suggests licks from your library that fit the chord changes.');
	await expect(tunes.getByRole('radio')).toHaveCount(0);
	await expect(tunes).not.toContainText(/Freestyle|[Pp]oints/);
	await expect(tunes.locator('.landing-chords strong')).toHaveText(['Dm7', 'G7', 'Cmaj7', 'Cmaj7']);
	await expect(page.getByRole('link', { name: 'Browse community licks' })).toHaveAttribute('href', '/licks/community');
	const sharing = page.locator('details').filter({ hasText: 'How does community sharing work?' });
	await sharing.locator('summary').click();
	await expect(sharing.locator('p')).toHaveText('Licks and tunes you save while signed in are shared with the community by default.');
	await expect(page.locator('.landing-docs a')).toHaveCount(4);
	await expect(page.locator('.landing-footer a')).toHaveAttribute('href', '/docs/getting-started');
	await expect(page.locator('.landing-footer')).toContainText('Winston “Mankunku” Ngozi');
});

for (const theme of ['light', 'dark']) {
	test(`The ${theme} landing page fits small phones, tablets and desktops`, async ({ page }: { page: Page }, info: TestInfo): Promise<void> => {
		await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, theme }, 'tour-state': TOUR_DISMISSED });
		await page.goto('/');
		await expect.poll((): Promise<boolean> => page.locator('html').evaluate((el: Element): boolean => el.classList.contains('light'))).toBe(theme === 'light');
		const staff = page.locator('.landing-staff');
		await expect(staff).toBeVisible();
		const dimensions = await staff.evaluate(async (el: Element): Promise<number | null> => {
			const source = getComputedStyle(el).maskImage.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1];
			if (!source) return null;
			const img = new Image();
			img.src = source;
			await img.decode();
			return img.naturalWidth;
		});
		expect(dimensions).toBeGreaterThan(0);
		for (const width of [1440, 850, 768, 390, 320]) {
			await page.setViewportSize({ width, height: 900 });
			expect(await page.evaluate((): number => document.documentElement.scrollWidth)).toBe(width);
			if (info.project.name === 'chromium' && [390, 1440].includes(width)) {
				await page.locator('.landing-hero').screenshot({ path: info.outputPath(`hero-${theme}-${width}.png`) });
			}
		}
	});
}
