import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED } from './fixtures/storage';

const navSteps = [
	{ key: 'licks', title: 'My Licks' },
	{ key: 'tunes', title: 'Your Tunes' },
	{ key: 'progress', title: 'Progress' },
	{ key: 'ear-training', title: 'Start Ear Training' }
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

test('Escape ends a tour that points into the open mobile menu, and the menu stays open', async ({ page }) => {
	// CodeRabbit on PR #333: the menu's own Escape handler took the key press
	// before driver.js saw it, so the menu closed under the step that was
	// pointing at one of its links and the tour stayed up.
	await page.setViewportSize({ width: 390, height: 844 });
	await seedStorage(page, {
		settings: SETTINGS_ONBOARDED,
		'tour-state': { completed: [], dismissed: [] }
	});
	await page.goto('/');
	const toggle = page.getByRole('button', { name: 'Toggle menu' });
	await toggle.click();
	await page.getByRole('button', { name: /start tour/i }).click();
	const next = page.locator('.driver-popover-next-btn');
	for (let i = 0; i < 4; i++) await next.click();
	await expect(page.locator('[data-tour="nav-licks"]').and(page.locator('.driver-active-element'))).toBeVisible();

	await page.keyboard.press('Escape');
	await expect(page.locator('.driver-popover')).toHaveCount(0);
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');

	// With no tour on screen the key is the menu's again.
	await page.keyboard.press('Escape');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('the songbook tour explains community attribution, returns and Lick Practice', async ({ page }) => {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': { completed: [], dismissed: ['welcome'] } });
	await page.goto('/tunes');
	await page.getByRole('button', { name: /How your songbook works/ }).click();
	const next = page.locator('.driver-popover-next-btn');
	const copy = page.locator('.driver-popover-description');
	await expect(copy).toHaveText('A tune can include melody, chords and repeats.');
	await next.click();
	await next.click();
	await expect(page.locator('.driver-popover-title')).toHaveText('Add a community tune');
	await expect(copy).toContainText('with their name on it');
	await expect(copy).toContainText('Return to community removes your copy.');
	for (let i = 0; i < 3; i++) await next.click();
	await expect(copy).toHaveText('Turn on Lick Practice to find places to play licks from your book. Replay tours in Settings → Help & data → Guided tours.');
	await next.click();
});
