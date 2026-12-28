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

	test('the library opens Community and the add chooser', async ({ page }, testInfo) => {
		await page.goto('/licks');
		await page.getByRole('link', { name: /browse community/i }).click();
		await expect(page).toHaveURL('/licks/community');
		await page.goBack();
		await page.getByRole('link', { name: /\+ add a lick/i }).click();
		await expect(page).toHaveURL('/licks/add');
		await expect(page.getByText('The Studio', { exact: true })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Add licks', exact: true })).toBeVisible();
		await expect(page.getByText(/^(Note by note|Play it in)$/i)).toHaveCount(0);
		await expect(page.getByRole('link', { name: 'Record', exact: true })).toHaveAccessibleDescription(/Experimental/);
		await expect(page.getByRole('link', { name: 'My Licks', exact: true })).toHaveAttribute('href', '/licks');
		for (const width of [1440, 768, 390, 320]) {
			await page.setViewportSize({ width, height: 900 });
			const editor = await page.getByRole('heading', { name: 'Editor' }).boundingBox();
			const record = await page.getByRole('heading', { name: 'Record' }).boundingBox();
			if (width > 600) expect(Math.abs(editor!.y - record!.y)).toBeLessThan(1);
			else expect(record!.y).toBeGreaterThan(editor!.y + editor!.height);
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
			await page.screenshot({ path: testInfo.outputPath('add-' + width + '.png'), fullPage: true });
		}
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
		await expect(page.getByRole('heading', { name: /my licks/i })).toBeVisible();

		// Each LickCard renders the lick name as a level-3 heading — counting
		// those gives a reliable card count via a semantic locator that survives
		// styling refactors. (Section titles are h2, so this targets only cards.)
		// User licks load asynchronously, so the count is a retrying assertion.
		const cards = page.locator('main').getByRole('heading', { level: 3 });
		await expect(cards).toHaveCount(6);

		const search = page.getByRole('searchbox', { name: 'Search by name or tag' });

		expect(await search.getAttribute('placeholder')).toBeNull();
		await expect(page.getByText(/matching licks/)).toHaveCount(0);
		await expect(page.getByRole('button', { name: /^All licks\s*6$/ })).toBeVisible();

		// A hit narrows the book to the matching card.
		await search.fill('Blues');
		await expect(cards).toHaveCount(1);
		await expect(page.getByText('1 matching lick', { exact: true })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Test Blues Riff' })).toBeVisible();

		// A miss empties it and says so, rather than leaving stale cards up.
		await search.fill('zzz-no-such-lick');
		await expect(cards).toHaveCount(0);
		const empty = page.getByText('No licks match these filters.');
		await expect(empty).toBeVisible();
		await expect(page.getByText('0 matching licks')).toBeVisible();
		await page.getByRole('button', { name: 'Clear filters' }).click();
		await expect(search).toHaveValue('');
		await expect(page.getByText(/matching licks/)).toHaveCount(0);
		await expect(cards).toHaveCount(6);
		await expect(empty).toHaveCount(0);
	});
});

test('empty library offers a single add action that the tour can target', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/licks');
	await expect(page.getByText('The Language', { exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Filters', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'The collection' })).toHaveCount(0);
	const add = page.locator('main a[href="/licks/add"]');
	await expect(add).toHaveCount(1);
	await expect(add).toHaveAccessibleName('Add your first lick');
	await expect(add).toHaveAttribute('data-tour', 'add-lick');
	await expect(page.getByRole('complementary', { name: 'Lick filters' }).locator('a[href="/lick-practice"]')).toHaveCount(1);
});

test('empty sections distinguish membership from a failed search', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page, [SAMPLE_USER_LICKS[0]]);
	await page.goto('/licks');
	const filters = page.getByRole('group', { name: 'Collection filters' });
	await filters.getByRole('button', { name: /^Practice set/ }).click();
	await expect(page.getByText('Your practice set is empty.')).toBeVisible();
	await filters.getByRole('button', { name: /^Needs setup/ }).click();
	await expect(page.getByText('No licks need setup.')).toBeVisible();
	await filters.getByRole('button', { name: /^Other licks/ }).click();
	await page.getByRole('button', { name: 'Add to practice set' }).click();
	await expect(page.getByText('No other licks.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
});

test('saved Weimar credits stay separate from titles in both views and details', async ({ page }, testInfo) => {
	await seedOnboardedAnonymous(page);
	const title = 'Artist — Tune';
	const credit = 'Weimar Jazz Database · WJD 1-96';
	const excerpt = {
		...(SAMPLE_USER_LICKS[0] as object),
		id: 'saved-excerpt',
		name: title + ' · WJD 1-96',
		tags: ['wjazzd:1-96:192', 'turnaround'],
		source: 'Weimar Jazz Database (Jazzomat), solo 1, excerpt 1-96; ODbL 1.0 / DbCL 1.0'
	};
	await seedUserLicks(page, [excerpt]);
	await page.goto('/licks');
	const entry = page.locator('.library-entry');
	for (const width of [1200, 768, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		for (const view of ['Compact', 'Cards']) {
			await page.getByRole('button', { name: view, exact: true }).click();
			await expect(entry.getByRole('heading')).toHaveText(title);
			await expect(entry.getByText(credit, { exact: true })).toBeVisible();
			const reference = entry.getByText('· WJD 1-96', { exact: true });
			expect(await reference.evaluate(el => el.getClientRects().length)).toBe(1);
			await expect(entry).not.toContainText('wjazzd:');
			await expect(entry).toContainText('turnaround');
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
			if (width === 390) await page.screenshot({ path: testInfo.outputPath('weimar-' + view + '.png'), fullPage: true });
		}
	}
	await entry.getByRole('heading').click();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
	await expect(page.getByText(credit, { exact: true })).toBeVisible();
	await page.getByText('Phrase details', { exact: true }).click();
	await expect(page.getByText(excerpt.source)).toBeVisible();
	await expect(page.getByText('#turnaround')).toBeVisible();
	await expect(page.locator('main')).not.toContainText('wjazzd:');
});
