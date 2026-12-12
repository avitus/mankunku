import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED } from './fixtures/storage';

const navSteps = [
	{ key: 'licks', title: 'Your Licks' },
	{ key: 'tunes', title: 'Your Tunes' },
	{ key: 'progress', title: 'Progress' },
	{ key: 'ear-training', title: "Let's go." }
];

for (const layout of ['desktop', 'mobile menu open', 'mobile menu closed'] as const) {
	test(`Welcome tour highlights the available navigation links with the ${layout} layout`, async ({ page }) => {
		const mobile = layout !== 'desktop';
		await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 });
		await seedStorage(page, {
			settings: SETTINGS_ONBOARDED,
			'tour-state': { completed: [], dismissed: [] }
		});
		await page.goto('/');
		if (layout === 'mobile menu open') await page.getByRole('button', { name: 'Toggle menu' }).click();
		await page.getByRole('button', { name: /start tour/i }).click();

		const next = page.locator('.driver-popover-next-btn');
		// The first four steps introduce the home page before the tour moves into navigation.
		for (let i = 0; i < 4; i++) await next.click();
		for (const { key, title } of navSteps) {
			await expect(page.locator('.driver-popover-title')).toHaveText(title);
			const navLink = page.locator(`[data-tour="nav-${key}"]`);
			if (layout === 'mobile menu closed') {
				await expect(navLink.and(page.locator('.driver-active-element'))).toHaveCount(0);
			} else {
				const target = navLink.and(page.locator('.driver-active-element'));
				await expect(target).toBeVisible();
				if (mobile) await expect(target).toHaveAttribute('data-tour-mobile', `nav-${key}`);
			}
			await next.click();
		}

		await expect(page.locator('.driver-popover')).toHaveCount(0);
		await page.reload();
		await expect(page.getByRole('button', { name: /start tour/i })).toHaveCount(0);
	});
}
