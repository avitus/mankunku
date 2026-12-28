import { test, expect } from './fixtures/auth';
import { seedOnboardedAnonymous, seedUserLicks } from './fixtures/storage';

/** The signed-in library reconciles the locally seeded collection into an empty cloud. */
test.describe('licks — authed', () => {
	test.beforeEach(async ({ signedInPage }) => {
		await seedOnboardedAnonymous(signedInPage);
		// Seed a personal collection — locally-saved licks with no owner stamp
		// survive the empty-cloud merge in getUserLicks.
		await seedUserLicks(signedInPage);
	});

	test('library renders local licks and syncs them to the signed-in account', async ({
		signedInPage,
		cloud, testUser
	}) => {
		await signedInPage.goto('/licks');
		await expect(signedInPage.getByRole('heading', { name: /my licks/i })).toBeVisible();
		// The progression filter renders whenever the book has licks, whatever
		// its size, so it marks the loaded collection.
		await expect(signedInPage.getByLabel('Filter by progression')).toBeVisible();

		// Local rendering can succeed even when the browser has no authenticated session.
		const cardHeadings = signedInPage.locator('main').getByRole('heading', { level: 3 });
		await expect(cardHeadings.filter({ hasText: 'Test Bebop Line' })).toBeVisible();
		await expect.poll(() => cloud.rows('user_licks')
			.filter(row => row.user_id === testUser.id).map(row => row.name).sort()
		).toEqual(['Test Bebop Line', 'Test Blues Riff']);

		// With licks present, the "empty" copy must never be the rendered state.
		await expect(signedInPage.getByText('No licks yet.')).toHaveCount(0);

		// A book of five or fewer licks is easy to scan, so it gets no search box
		// (licks.spec.ts seeds six to exercise the search).
		await expect(signedInPage.getByRole('searchbox', { name: 'Search by name or tag' })).toHaveCount(0);
	});

	test('server-rendered HTML shows a loading state, never the empty copy', async ({
		signedInPage
	}) => {
		// Regression guard for the "library is empty for a few seconds on every
		// load" bug. The server has no localStorage, so userLicks/stolenLicks are
		// empty during SSR; before the fix that rendered the literal "Your library
		// is empty." card as the first bytes the user saw (and it stayed until the
		// network-backed client load resolved). The fix gates the empty copy
		// behind a `loaded` flag, so SSR now emits a loading placeholder instead.
		//
		// Asserting against the raw SSR HTML is deterministic — it sidesteps the
		// client hydration timing that makes the flash itself untestable in a
		// harness with no real Supabase backend.
		const res = await signedInPage.request.get('/licks');
		expect(res.ok()).toBeTruthy();
		const html = await res.text();
		expect(html).toContain('Loading your licks');
		expect(html).not.toContain('No licks yet.');
	});
});
