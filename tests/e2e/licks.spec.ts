import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedUserLicks, SAMPLE_USER_LICKS } from './fixtures/storage';

test.describe('licks', () => {
	test.beforeEach(async ({ page }) => {
		await seedOnboardedAnonymous(page);
		// The library lists only the user's own licks, so seed a personal
		// collection — otherwise the page renders its empty state.
		await seedUserLicks(page, [
			...SAMPLE_USER_LICKS,
			...Array.from({ length: 6 - SAMPLE_USER_LICKS.length }, (_, index) => ({
				...(SAMPLE_USER_LICKS[0] as Record<string, unknown>),
				id: `extra-${index}`,
				name: `Extra phrase ${index}`,
				tags: []
			}))
		]);
	});

	test('the library opens Community and the add chooser', async ({ page }) => {
		await page.goto('/licks');
		await page.getByRole('link', { name: /browse community/i }).click();
		await expect(page).toHaveURL('/licks/community');
		await page.goBack();
		await page.getByRole('link', { name: /\+ add a lick/i }).click();
		await expect(page).toHaveURL('/licks/add');
		await expect(page.getByRole('link', { name: /record/i })).toHaveAttribute(
			'href',
			'/licks/record'
		);
		await expect(page.getByRole('link', { name: /editor/i })).toHaveAttribute(
			'href',
			'/licks/editor'
		);
	});

	test('search filters lick cards', async ({ page }) => {
		await page.goto('/licks');
		await expect(page.getByRole('heading', { name: /your licks/i })).toBeVisible();

		// Each LickCard renders the lick name as a level-3 heading — counting
		// those gives a reliable card count via a semantic locator that survives
		// styling refactors. (Section titles are h2, so this targets only cards.)
		// User licks load asynchronously, so the count is a retrying assertion.
		const cards = page.locator('main').getByRole('heading', { level: 3 });
		await expect(cards).toHaveCount(6);

		const search = page.getByPlaceholder(/find a lick/i);

		// A hit narrows the book to the matching card.
		await search.fill('Blues');
		await expect(cards).toHaveCount(1);
		await expect(page.getByRole('heading', { name: 'Test Blues Riff' })).toBeVisible();

		// A miss empties it and says so, rather than leaving stale cards up.
		await search.fill('zzz-no-such-lick');
		await expect(cards).toHaveCount(0);
		const empty = page.getByText('No licks match your search.');
		await expect(empty).toBeVisible();
		await search.clear();
		await expect(cards).toHaveCount(6);
		await expect(empty).toHaveCount(0);
	});
});
