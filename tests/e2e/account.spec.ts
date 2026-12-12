import { test, expect } from './fixtures/auth';
import { seedOnboardedAnonymous } from './fixtures/storage';

/**
 * Authenticated account flows on the Settings page.
 *
 * What we DO cover:
 *   - The Account section renders for authed users.
 *   - The delete-confirmation dialog reveal/cancel state machine.
 *   - The DELETE /api/account fetch fires with the right method when
 *     confirmed (intercepted, not actually executed).
 */

test.describe('account section (authed)', () => {
	test.beforeEach(async ({ signedInPage }) => {
		await seedOnboardedAnonymous(signedInPage);
	});

	test('settings page renders the Account section for authed users', async ({
		signedInPage,
		consoleCollector: _consoleCollector
	}) => {
		await signedInPage.goto('/settings');
		await expect(signedInPage.getByText(/account/i).first()).toBeVisible();
		// Display name field appears (label + input)
		await expect(signedInPage.getByPlaceholder(/dexter g\./i)).toBeVisible();
		// Delete Account button is the destructive entry-point
		await expect(signedInPage.getByRole('button', { name: /delete account/i })).toBeVisible();
	});

	test('delete-account confirmation reveals + cancels cleanly', async ({
		signedInPage,
		consoleCollector: _consoleCollector
	}) => {
		await signedInPage.goto('/settings');
		await signedInPage.getByRole('button', { name: /^delete account$/i }).click();

		// Confirm dialog reveals: red copy + Yes/Cancel buttons
		const confirmBtn = signedInPage.getByRole('button', {
			name: /yes, delete my account/i
		});
		const cancelBtn = signedInPage.getByRole('button', { name: /^cancel$/i });
		await expect(confirmBtn).toBeVisible();
		await expect(signedInPage.getByText(/site data in each browser profile/)).toBeVisible();
		await expect(signedInPage.getByText(/Clearing site data erases every player/)).toBeVisible();
		await expect(cancelBtn).toBeVisible();

		// Cancel collapses back to the entry-point state
		await cancelBtn.click();
		await expect(confirmBtn).toHaveCount(0);
		await expect(signedInPage.getByRole('button', { name: /^delete account$/i })).toBeVisible();
	});

	test('an ambiguous deletion error explains how to remove local recordings', async ({ signedInPage }) => {
		await signedInPage.goto('/settings');
		// Stub the response in-page so a deliberate 500 doesn't trigger the network error collector.
		await signedInPage.evaluate(() => {
			const original = window.fetch.bind(window);
			window.fetch = async (input, init) => {
				if (input === '/api/account' && init?.method === 'DELETE') {
					return Response.json({ error: 'Failed to delete account. Please try again.' }, { status: 500 });
				}
				return original(input, init);
			};
		});
		await signedInPage.getByRole('button', { name: /^delete account$/i }).click();
		const message = signedInPage.waitForEvent('dialog').then(async dialog => {
			const text = dialog.message();
			await dialog.dismiss();
			return text;
		});
		await signedInPage.getByRole('button', { name: /yes, delete my account/i }).click();
		expect(await message).toContain('Clearing site data erases every player');
		expect(await message).toContain('clear Mankunku site data in this browser to remove local recordings');
		await expect(signedInPage).toHaveURL(/\/settings$/);
	});

	test('confirming deletion fires DELETE /api/account', async ({
		signedInPage,
		consoleCollector: _consoleCollector
	}) => {
		// Intercept the API call before the user can trigger it. Returning a
		// 200 + empty JSON lets the success path run (which navigates to /auth).
		let deleteFired = false;
		await signedInPage.route('**/api/account', async (route) => {
			if (route.request().method() === 'DELETE') {
				deleteFired = true;
				// Simulate the deletion ending the session. Our synthetic auth is a
				// cookie the harness sets (e2e-test-user); the mocked DELETE never
				// runs the real endpoint, so without this the "deleted" user still
				// looks authenticated and the /auth load guard (which redirects a
				// verified session home) would bounce the follow-up nav to '/'. In
				// production getUser() fails for the just-deleted user, so /auth
				// sees no session and renders the form — clearing the cookie here
				// reproduces that post-deletion state faithfully.
				await signedInPage.context().clearCookies();
				await route.fulfill({
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify({ success: true, deletedUserId: '00000000-0000-0000-0000-000000000001' })
				});
			} else {
				await route.fallback();
			}
		});

		await signedInPage.goto('/settings');
		await signedInPage.getByRole('button', { name: /^delete account$/i }).click();
		await signedInPage.getByRole('button', { name: /yes, delete my account/i }).click();

		// The success path redirects to /auth via window.location.href; with the
		// session cleared above, the /auth guard leaves the browser on the login
		// form rather than bouncing an authenticated user home.
		await expect(signedInPage).toHaveURL(/\/auth$/, { timeout: 5_000 });
		expect(deleteFired).toBe(true);
	});
});
