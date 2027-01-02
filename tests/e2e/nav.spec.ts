import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

/**
 * Verify the global navigation: every nav link goes where it claims, and
 * the layout's domain accent stays consistent. Catches regressions like a
 * stale href, a renamed route, or a misrouted link in the new mobile menu.
 */

const NAV_LINKS = [
	{ name: /ear training/i, expectPath: '/ear-training' },
	{ name: /lick practice/i, expectPath: '/lick-practice' },
	{ name: /^licks$/i, expectPath: '/licks' },
	{ name: /^tricks$/i, expectPath: '/tricks' },
	{ name: /^tunes$/i, expectPath: '/tunes' },
	{ name: /^progress$/i, expectPath: '/progress' },
	{ name: /^docs$/i, expectPath: '/docs' },
	{ name: /^settings$/i, expectPath: '/settings' },
	{ name: /^home$/i, expectPath: '/' }
];

test.describe('global navigation', () => {
	test.beforeEach(async ({ page }: { page: Page }): Promise<void> => {
		await seedOnboardedAnonymous(page);
	});

	test('every desktop nav link routes to the expected path', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/');
		const nav = page.getByRole('navigation').first();

		const settings = nav.getByRole('link', { name: 'Settings', exact: true });
		await expect(settings).toHaveAttribute('title', 'Settings');
		await expect(settings).toHaveText('');
		await expect(settings.locator('svg[aria-hidden="true"]')).toBeVisible();
		await expect(nav.getByRole('link', { name: 'Docs' })).toHaveText('Docs');

		// Retired links must stay out of the global menu.
		await expect(nav.locator('a[href="/library"], a[href="/licks/community"], a[href="/licks/add"]')).toHaveCount(0);
		for (const link of NAV_LINKS) {
			await nav.getByRole('link', { name: link.name }).first().click();
			await expect(page).toHaveURL((url: URL): boolean => url.pathname === link.expectPath);
			await expect(nav.locator('a[aria-current="page"]:visible')).toHaveAttribute('href', link.expectPath);
			const domain = link.expectPath === '/lick-practice' ? 'lick-practice'
				: ['/ear-training', '/progress'].includes(link.expectPath) ? 'ear-training' : 'neutral';
			await expect(page.locator('[data-domain]').first()).toHaveAttribute('data-domain', domain);
		}
	});

	test('selecting a mobile menu link closes the menu and leaves the destination usable', async ({ page }: { page: Page }): Promise<void> => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/');
		const nav = page.getByRole('navigation').first();
		const toggle = nav.getByRole('button', { name: 'Toggle menu' });
		await toggle.press('Enter');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await expect(nav.getByRole('link', { name: 'Settings' })).toHaveText('Settings');
		await expect(nav.getByRole('link', { name: 'Docs' })).toHaveText('Docs');
		await nav.getByRole('link', { name: 'Home', exact: true }).press('Escape');
		await expect(toggle).toBeFocused();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await toggle.click();
		await nav.getByRole('link', { name: 'Tunes', exact: true }).click();
		await expect(page).toHaveURL('/tunes');
		await expect(nav.getByRole('link', { name: 'Tunes', exact: true })).toHaveCount(0);
		await toggle.click();
		await nav.getByRole('link', { name: 'Home', exact: true }).click();
		await expect(page).toHaveURL('/');
	});

	test('"Sign in" link appears for anonymous users and routes to /auth', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/');
		// Layout shows "Sign in" for anonymous users (the account-name label
		// renders only when there is a user).
		const signIn = page.getByRole('navigation').first().getByRole('link', { name: /^sign in$/i });
		await expect(signIn).toBeVisible();
		await signIn.click();
		await expect(page).toHaveURL(/\/auth$/);
	});
});
