import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { ndjson, stubParseRoute, transcribedSystem } from './fixtures/tune-pdf-import';

/**
 * The PDF import flow by SOURCE: what each kind of chart (embedded notation,
 * an attached OMR transcription, a scan, a legacy-font export) asks of the
 * parse route, and what becomes of a draft the user has not saved.
 *
 * These tests were one file, `tune-pdf-import.spec.ts`, until 2026-12-13. It
 * was split because CI hands whole spec files to nodes and this one kept a
 * node busy almost three minutes. Add a new file rather than growing one.
 */

test.beforeEach(async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await stubParseRoute(page);
});

test('cancelling an unsaved PDF draft returns to the book, not a dead detail page', async ({
	page
}) => {
	await page.goto('/tunes/import/pdf');
	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	await page.waitForURL('**/tunes/editor');
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue('Fly Me to the Moon');

	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.waitForURL('**/tunes');
	await expect(page.getByRole('heading', { name: 'Tunes', exact: true })).toBeVisible();
});

test('embedded notation takes priority over an attached OMR transcription with zero AI calls', async ({
	page
}) => {
	// The .omr.json is a REAL recorded LEGATO v1 transcription of this chart
	// (deterministic; see docs/omr/). Lines it covers never touch the network.
	const seenMeters: Array<[number, number]> = [];
	const posts: string[] = [];
	await stubParseRoute(page, { seenMeters, posts });
	await page.goto('/tunes/import/pdf');

	await page.locator('summary').filter({ hasText: 'Have a transcription?' }).click();
	const omrInput = page.getByLabel('OMR transcription (optional)');
	await expect(omrInput).toBeEnabled();
	await omrInput.setInputFiles('tests/fixtures/leadsheets/omr/lady-bird.omr.json');
	await expect(page.getByText(/Attached OMR transcription: lady-bird\.omr\.json/)).toBeVisible();

	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('Leadsheets/PDF/Lady Bird.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	await page.waitForURL('**/tunes/editor', { timeout: 60_000 });
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue(/Lady Bird/);
	// Every line was covered by the OMR transcription: no request of ANY
	// shape reached the parse route — system-mode or whole-PDF fallback.
	expect(seenMeters).toHaveLength(0);
	expect(posts).toHaveLength(0);
	// The chart content arrived: notation is rendered for review.
	await expect(page.locator('.abcjs-container svg').first()).toBeVisible();
});

test('a non-OMR JSON file is rejected inline and the import is not blocked', async ({ page }) => {
	await page.goto('/tunes/import/pdf');

	await page.locator('summary').filter({ hasText: 'Have a transcription?' }).click();
	const omrInput = page.getByLabel('OMR transcription (optional)');
	await expect(omrInput).toBeEnabled();
	await omrInput.setInputFiles({
		name: 'not-omr.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify({ hello: 'world' }))
	});
	await expect(page.getByText(/Not a usable OMR transcription/)).toBeVisible();

	// The PDF path still works without the attachment.
	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
	await page.waitForURL('**/tunes/editor');
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue('Fly Me to the Moon');
});

test('Black Orpheus scan has 39 measures and requests independent harmony with inherited context', async ({
	page
}) => {
	const music: Array<{ barCount: number; readHarmony: boolean; context: { fifths: number } }> = [];
	await page.route('**/api/tune-parse', async (route) => {
		if (route.request().method() === 'GET')
			return route.fulfill({ json: { configured: true, model: 'test' } });
		const { system } = route.request().postDataJSON();
		expect(system).toBeTruthy();
		if (system.contextOnly)
			return route.fulfill({
				contentType: 'application/x-ndjson',
				body: ndjson({
					type: 'result',
					keySignature: system.first ? { fifths: 2 } : null,
					clef: 'treble',
					timeSignature: null,
					bars: [],
					warnings: []
				})
			});
		music.push(system);
		expect(system.harmonyImages).toHaveLength(system.barCount);
		expect(system.readAccidentals).toBe(true);
		expect(
			system.harmonyImages.every((image: string) => image.startsWith('data:image/png;base64,'))
		).toBe(true);
		return route.fulfill({
			contentType: 'application/x-ndjson',
			body: transcribedSystem(system.barCount)
		});
	});
	await page.goto('/tunes/import/pdf');
	await expect(page.getByLabel('Tune PDF')).toBeEnabled();
	await page
		.getByLabel('Tune PDF')
		.setInputFiles('tests/fixtures/leadsheets/pdf-accuracy/black-orpheus-scan.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
	await page.waitForURL('**/tunes/editor', { timeout: 60_000 });
	expect(music.map((s) => s.barCount)).toEqual([5, 4, 4, 4, 4, 4, 4, 4, 6]);
	expect(music.every((s) => s.readHarmony && s.context.fifths === 2)).toBe(true);
});

test('an exported PDF imports offline and keeps the original measures available for correction', async ({
	page
}) => {
	const posts: string[] = [];
	await page.route('**/api/tune-parse', async (route) => {
		if (route.request().method() === 'GET') return route.fulfill({ json: { configured: false } });
		posts.push(route.request().postData() ?? '');
		return route.fulfill({ status: 503, json: { message: 'No optical reader' } });
	});
	await page.goto('/tunes/import/pdf');
	await expect(page.getByText('The scan reader is unavailable.', { exact: false })).toBeVisible();
	await page.getByLabel('Tune PDF').setInputFiles('Leadsheets/PDF/Lady Bird.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
	await page.waitForURL('**/tunes/editor');
	expect(posts).toEqual([]);
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue(/Lady Bird/);
	// Lazy engraving moves the disclosure after the title is already visible.
	await expect(page.locator('.td-score-well .abcjs-notehead').first()).toBeVisible();
	await page.getByText('Compare with original PDF', { exact: true }).click();
	await expect(page.getByAltText('Original PDF measure 1')).toBeVisible();
	await page.getByLabel('Source measure', { exact: true }).selectOption({ label: '3' });
	await expect(page.getByAltText('Original PDF measure 3')).toBeVisible();
	await page.getByRole('button', { name: 'Update tune', exact: true }).click();
	await page.waitForURL(/\/tunes\/lady-bird$/);
	const saved = await page.evaluate(
		() => JSON.parse(localStorage.getItem('mankunku:user-tunes') ?? '[]')[0]
	);
	expect(
		saved.sections.reduce(
			(n: number, s: { notes: { pitch: number | null }[] }) =>
				n + s.notes.filter((note) => note.pitch !== null).length,
			0
		)
	).toBe(53);
	expect(JSON.stringify(saved)).not.toContain('data:image');
});

for (const [name, measures] of [
	['Donna Lee', 32],
	['Do Nothing Till You Hear From Me', 33]
] as const) {
	test(`legacy-font ${name} imports without an optical reader`, async ({ page }) => {
		const posts: string[] = [];
		await page.route('**/api/tune-parse', async (route) => {
			if (route.request().method() === 'GET') return route.fulfill({ json: { configured: false } });
			posts.push(route.request().postData() ?? '');
			return route.fulfill({ status: 503, json: { message: 'No optical reader' } });
		});
		await page.goto('/tunes/import/pdf');
		await page.getByLabel('Tune PDF').setInputFiles(`Leadsheets/PDF/${name} - Bb.pdf`);
		await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
		await page.waitForURL('**/tunes/editor');
		expect(posts).toEqual([]);
		await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue(
			new RegExp(name.replace('Till', 'Till?'))
		);
		// The title appears before the lazy engraver inserts the tall chart
		// above this disclosure. Wait for the chart before targeting the
		// native details toggle with a pointer.
		await expect(page.locator('.td-score-well .abcjs-notehead').first()).toBeVisible();
		await page.getByText('Compare with original PDF', { exact: true }).click();
		await page
			.getByLabel('Source measure', { exact: true })
			.selectOption({ label: String(measures) });
		await expect(page.getByAltText(`Original PDF measure ${measures}`)).toBeVisible();
	});
}

test('an unsaved PDF draft survives leaving the editor and coming back', async ({ page }) => {
	await page.goto('/tunes/import/pdf');
	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();
	await page.waitForURL('**/tunes/editor');
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue('Fly Me to the Moon');

	// Leave by the app's own link and come back with the browser's Back: a
	// client-side round trip, nothing reloads. The draft has a pre-assigned
	// id and no stored sheet yet; before 2026-10-15 the editor's mount read
	// that as stale edit state and started a fresh tune over it.
	await page.getByRole('link', { name: 'Your tunes', exact: true }).click();
	await page.waitForURL(/\/tunes$/);
	await page.goBack();
	await page.waitForURL('**/tunes/editor');
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue('Fly Me to the Moon');
	await expect(page.getByRole('button', { name: 'Update tune' })).toBeVisible();
});
