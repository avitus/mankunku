import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedUserLicks } from './fixtures/storage';
import type { Phrase } from '../../src/lib/types/music';

const lick: Phrase = {
	id: 'user-naming', name: 'My custom name', key: 'C', timeSignature: [4, 4],
	notes: [60, 62, 65, 64, 67, 63].map((pitch, i) => ({ pitch, offset: [i, 8], duration: [1, 8] })),
	harmony: [], category: 'user', tags: ['user-entered'], source: 'user-entered',
	difficulty: { level: 1, lengthBars: 1, pitchComplexity: 1, rhythmComplexity: 1 }
};
const match = { kind: 'wjazzd', sourceId: 'test', label: 'Art Pepper — Stardust, bar -1',
	suggestedName: 'Art Pepper - Stardust', attribution: 'Weimar Jazz Database: Art Pepper — Stardust',
	license: 'CC-BY-NC-SA', confidence: 'quote', score: 1 };

test('editor offers optional song names, numbers duplicates and preserves custom edits', async ({ page }, info) => {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page, [lick, { ...lick, id: 'user-existing', name: 'Art Pepper - Stardust' }]);
	let requests = 0;
	await page.route('**/api/lick-match', route => { requests++; return route.fulfill({ json: { matches: [match] } }); });
	await page.goto('/licks/editor?edit=user-naming');
	const title = page.getByRole('textbox', { name: 'Lick name' });
	const suggestion = page.getByRole('button', { name: /Art Pepper - Stardust/ });
	await expect(suggestion).toBeVisible();
	await expect(title).toHaveValue('My custom name');
	await expect(page.getByText('Suggested names', { exact: true })).toBeVisible();
	await expect(page.getByText('Suggestions are not verified attributions.', { exact: true })).toBeVisible();
	await expect(page.getByText('Editing', { exact: true })).toBeVisible();
	for (const width of [1440, 768, 390]) {
		await page.setViewportSize({ width, height: 1000 });
		await expect(suggestion).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		await page.screenshot({ path: info.outputPath(`editor-${width}.png`), fullPage: true });
	}
	await suggestion.click();
	await expect(title).toHaveValue('Art Pepper - Stardust 2');
	await title.fill('A completely personal name');
	await expect(page.getByText('Suggestion — not verified', { exact: true })).toHaveCount(0);
	await page.waitForTimeout(800);
	expect(requests).toBe(1); // Naming alone must not restart lookup.
	await page.getByRole('button', { name: 'Update lick', exact: true }).click();
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:user-licks') ?? '[]')
		.find((row: { id: string }) => row.id === 'user-naming')?.name)).toBe('A completely personal name');
});

for (const unavailable of [false, true]) {
	test(`editor accepts a custom name when lookup ${unavailable ? 'fails' : 'finds nothing'}`, async ({ page }) => {
		await seedOnboardedAnonymous(page);
		await seedUserLicks(page, [lick]);
		await page.route('**/api/lick-match', route => route.fulfill(unavailable
			? { status: 200, body: 'invalid json' }
			: { json: { matches: [] } }));
		await page.goto('/licks/editor?edit=user-naming');
		const title = page.getByRole('textbox', { name: 'Lick name' });
		await expect(page.getByText(unavailable ? 'Song suggestions are unavailable.' : 'No song match found.', { exact: true })).toBeVisible();
		await expect(title).toHaveAttribute('placeholder', 'Art Pepper - Stardust 2');
		await title.fill('   ');
		await page.getByRole('button', { name: 'Update lick', exact: true }).click();
		await expect(title).toBeFocused();
		await title.fill('My own melody');
		await page.getByRole('button', { name: 'Update lick', exact: true }).click();
		await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:user-licks') ?? '[]')[0]?.name)).toBe('My own melody');
	});
}

test('a new editor draft requires a name rather than saving a generated fallback', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/licks/editor');
	const quarter = page.getByRole('button', { name: 'Quarter Note' });
	await expect(async () => {
		await quarter.click();
		await expect(quarter).toHaveAttribute('aria-pressed', 'true', { timeout: 250 });
	}).toPass({ timeout: 10_000 });
	await expect(page.getByText('Choose a duration, then enter a note below.')).toBeVisible();
	await page.setViewportSize({width: 390, height: 844});
	const input = page.getByRole('textbox', {name: 'Lick name'});
	await expect(input).toHaveAttribute('placeholder', 'Art Pepper - Stardust 2');
	const undo = await page.getByRole('button', { name: 'Undo', exact: true }).boundingBox();
	const field = await input.boundingBox();
	expect(field!.y).toBeGreaterThanOrEqual(undo!.y + undo!.height);
	await page.screenshot({ path: test.info().outputPath('editor-draft-phone.png'), fullPage: true });
	await expect(page.getByText('No song match found.')).toHaveCount(0);
	await expect(page.getByRole('combobox', { name: 'Written key', exact: true })).toBeVisible();
	await page.keyboard.press('c');
	await expect(page.getByText('No song match found.')).toHaveCount(0);
	const title = page.getByRole('textbox', { name: 'Lick name' });
	await expect(title).toHaveValue('');
	await page.getByRole('button', { name: 'Save lick', exact: true }).click();
	await expect(title).toBeFocused();
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:user-licks') ?? '[]'))).toHaveLength(0);
	await title.fill('My melody');
	await page.getByRole('button', { name: 'Save lick', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
	await expect(page.getByRole('status').filter({ hasText: 'Lick saved to My Licks.' })).toHaveClass(/sr-only/);
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:user-licks') ?? '[]')[0]?.name)).toBe('My melody');
});


test('choosing the current song title while editing does not add a number', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page, [{ ...lick, name: 'Art Pepper - Stardust' }]);
	await page.route('**/api/lick-match', route => route.fulfill({ json: { matches: [match] } }));
	await page.goto('/licks/editor?edit=user-naming');
	await page.getByRole('button', { name: /Art Pepper - Stardust/ }).click();
	await expect(page.getByRole('textbox', { name: 'Lick name' })).toHaveValue('Art Pepper - Stardust');
});

test('Full phrases explain the available action once at each bar limit', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/licks/editor');
	const whole = page.getByRole('button', { name: 'Whole Note', exact: true });
	await expect(async () => {
		await whole.click();
		await expect(whole).toHaveAttribute('aria-pressed', 'true', { timeout: 250 });
	}).toPass({ timeout: 10_000 });
	await page.keyboard.press('c');
	await page.keyboard.press('d');
	const message = page.getByText(/^The phrase is full\./);
	await expect(message).toHaveText('The phrase is full. Add a bar or select a note and choose Remove time.');
	await page.getByRole('button', { name: '4 bars', exact: true }).click();
	await expect(message).toHaveCount(0);
	await page.keyboard.press('e');
	await page.keyboard.press('g');
	await expect(message).toHaveText('The phrase is full. Select a note or rest and choose Remove time.');
	await expect(page.getByText('A–G for notes · 0 for a rest')).toBeVisible();
	await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
});

for (const addToPractice of [false, true]) {
	test('Duplicate opens the existing lick with practice membership ' + addToPractice, async ({ page }) => {
		await seedOnboardedAnonymous(page);
		const existing = { ...lick, notes: [60, 62, 65, 64].map((pitch, i) => ({
			pitch, offset: [i, 4] as [number, number], duration: [1, 4] as [number, number]
		})) };
		await seedUserLicks(page, [existing]);
		await page.goto('/licks/editor');
		const quarter = page.getByRole('button', { name: 'Quarter Note' });
		await expect(async () => {
			await quarter.click();
			await expect(quarter).toHaveAttribute('aria-pressed', 'true', { timeout: 250 });
		}).toPass({ timeout: 10_000 });
		for (const key of ['c', 'd', 'f', 'e']) await page.keyboard.press(key);
		await expect(page.getByText('This matches My custom name. No new copy will be saved.')).toBeVisible();
		const settings = page.getByRole('complementary', { name: 'Phrase settings' });
		if (addToPractice) {
			await settings.getByRole('button', { name: 'Add to practice set', exact: true }).click();
			await expect(settings.getByRole('button', { name: 'Remove from practice set', exact: true })).toBeVisible();
		}
		await page.getByRole('button', { name: addToPractice ? 'Add to practice set' : 'Open existing lick', exact: true }).click();
		await expect(page).toHaveURL(/\/licks\/user-naming$/);
		await expect(page.getByRole('button', { name: addToPractice ? 'Remove from practice set' : 'Add to practice set', exact: true })).toBeVisible();
		expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:user-licks') ?? '[]'))).toHaveLength(1);
	});
}
