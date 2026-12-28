import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => { await seedOnboardedAnonymous(page); });

for (const width of [1280, 820, 390]) {
	test(`all four tune entry workspaces fit at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		for (const route of ['add', 'import/ireal', 'import/biab', 'import/musescore']) {
			await page.goto('/tunes/' + route);
			await expect(page.locator('.studio-page-heading h1')).toBeVisible();
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
			if (route === 'add') {
				const primary = page.getByRole('region', { name: 'Create in Editor or import from MuseScore' });
				await expect(primary.getByRole('link', { name: 'Open the editor' })).toBeVisible();
				await expect(primary.getByRole('link', { name: 'Import from MuseScore' })).toBeVisible();
				await expect(primary.getByText('Most reliable import')).toBeVisible();
				await expect(primary.getByText('MSCZ · MSCX')).toBeVisible();
				await expect(primary.getByText('Enter the melody, chords and form by hand.')).toBeVisible();
				await expect(page.locator('.ta-art, .ta-closing, .ta-footer')).toHaveCount(0);
				await expect(page.locator('.ta-action')).toHaveCount(5);
				if (width > 600) {
					const actions = primary.getByRole('link');
					expect((await actions.first().boundingBox())!.y).toBe((await actions.last().boundingBox())!.y);
				}
			} else {
				await expect(page.getByLabel('Chart written for')).toBeEnabled();
				await expect(page.locator('.ti-panel-heading, .ti-footer, .ti-setup h2')).toHaveCount(0);
				await expect(page.locator('.ti-scope h2')).toHaveText('What’s imported');
				await expect(page.locator('.ti-guide, .ti-document')).toHaveCount(0);
				if (route === 'import/ireal') {
					await expect(page.locator('#link-help')).toHaveText('In iReal Pro, choose Share → Copy, then paste the full link here.');
				}
				await expect(page.getByRole('button', { name: /^Read (link|file|score)$/ })).toBeDisabled();
			}
		}
	});
}

test('MuseScore waits for Read score, preserves a manual source choice and engraves the real score', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/tunes/import/musescore');
	await expect(page.getByRole('heading', { name: 'Drop a MuseScore score here.' })).toBeVisible();
	const fileInput = page.getByLabel('MuseScore file');
	await expect(fileInput).toBeEnabled();
	await page.getByLabel('Chart written for').selectOption('Eb');
	await fileInput.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.mscz');
	await expect(page.locator('.ti-file-row')).toContainText('fly-me-to-the-moon.mscz');
	await expect(page.getByRole('button', { name: 'Choose a different file' })).toBeVisible();
	await expect(page.locator('.ti-selected-body')).toHaveText('Choose a different file');
	await expect(page.getByRole('button', { name: 'Add to book' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Read score', exact: true }).click();
	await expect(page.getByLabel('Chart written for')).toHaveValue('Eb');
	await expect(page.locator('.ti-result-heading h2')).toHaveText('1 tune · fly-me-to-the-moon.mscz');
	await expect(page.getByText('Check the selected staff and source pitch before adding the tune.')).toBeVisible();
	const preview = page.getByRole('region', { name: 'Imported score preview' });
	await expect(preview.locator('.abcjs-note').first()).toBeVisible();
	// Color alone names a key center on every sheet; no key letters are engraved (2026-12-12).
	await expect(preview.locator('.key-center-ink').first()).toBeVisible();
	await expect(preview.locator('.key-center-ink text')).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await expect(fileInput).toHaveValue('');
});

test('an invalid iReal link shows one failure, the parser note and a reset action', async ({ page }) => {
	await page.goto('/tunes/import/ireal');
	const link = page.getByRole('textbox', { name: 'Song or playlist link' });
	await link.fill('invalid link');
	await page.getByRole('button', { name: 'Read link' }).click();
	await expect(page.getByText('No tunes found in that link.', { exact: true })).toBeVisible();
	await expect(page.locator('.ti-warning')).toContainText('No irealbook:// or irealb:// URL found');
	await expect(page.getByText('Nothing to add yet.')).toHaveCount(0);
	await page.getByRole('button', { name: 'Start over' }).click();
	await expect(link).toHaveValue('');
});

test('playlist filtering keeps added state attached to the original tune and reset starts a fresh import', async ({ page }) => {
	/** A minimal iReal Pro song record (a four-bar C7 F7 C7 G7 chart) with the given title. */
	const song = (title: string): string => `${title}=Trad=Swing=C=n={*AT44C7 |F7 |C7 |G7 Z`;
	const link = 'irealbook://' + encodeURIComponent(song('First Blues') + '===' + song('Second Blues'));
	await page.goto('/tunes/import/ireal');
	await page.getByRole('textbox', { name: 'Song or playlist link' }).fill(link);
	await page.getByRole('button', { name: 'Read link' }).click();
	await expect(page.locator('.ti-result-heading h2')).toHaveText('2 tunes');
	const search = page.getByRole('searchbox', { name: 'Find a tune in this import' });
	await search.fill('Second');
	await page.getByRole('button', { name: 'Add to book' }).click();
	await search.fill('');
	await expect(page.getByRole('article', { name: 'Second Blues' }).getByRole('link', { name: 'Added — view' })).toBeVisible();
	await expect(page.getByRole('article', { name: 'First Blues' }).getByRole('button', { name: 'Add to book' })).toBeVisible();
	await search.fill('no such song');
	await expect(page.getByText(/No tunes match/)).toBeVisible();
	await page.getByRole('button', { name: 'Clear search' }).click();
	await page.getByRole('button', { name: 'Start over' }).click();
	await page.getByRole('textbox', { name: 'Song or playlist link' }).fill(link);
	await page.getByRole('button', { name: 'Read link' }).click();
	await expect(page.getByRole('button', { name: 'Add to book' })).toHaveCount(2);
});

test('cancelled file reads cannot replace a newer import', async ({ page }) => {
	await page.addInitScript(() => {
		const original = File.prototype.arrayBuffer;
		const state = window as unknown as { slowReadStarted?: boolean; releaseSlowRead?: () => void; slowReadFinished?: boolean };
		File.prototype.arrayBuffer = async function (): Promise<ArrayBuffer> {
			const data = await original.call(this);
			if (this.name === 'slow.sgu') {
				state.slowReadStarted = true;
				await new Promise<void>(resolve => { state.releaseSlowRead = resolve; });
				state.slowReadFinished = true;
			}
			return data;
		};
	});
	await page.goto('/tunes/import/biab');
	const fileInput = page.getByLabel('Band-in-a-Box file');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles({ name: 'slow.sgu', mimeType: 'application/octet-stream', buffer: await readFile('tests/fixtures/leadsheets/fly-me-to-the-moon.sgu') });
	await page.getByRole('button', { name: 'Read file', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (window as unknown as { slowReadStarted?: boolean }).slowReadStarted)).toBe(true);
	await expect(page.getByLabel('Chart written for')).toBeDisabled();
	await expect(page.locator('.ti-reading [role="status"]')).toHaveText('Reading chord changes…');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page.getByText('slow.sgu', { exact: true })).toBeVisible();
	await fileInput.setInputFiles({ name: 'corrupt.sgu', mimeType: 'application/octet-stream', buffer: Buffer.from('not a song') });
	await page.getByRole('button', { name: 'Read file', exact: true }).click();
	await expect(page.getByText('Nothing importable found in that file.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Start over' })).toBeVisible();
	await expect(page.locator('.ti-results-foot')).toHaveCount(0);
	await page.evaluate(() => (window as unknown as { releaseSlowRead: () => void }).releaseSlowRead());
	await expect.poll(() => page.evaluate(() => (window as unknown as { slowReadFinished?: boolean }).slowReadFinished)).toBe(true);
	await expect(page.getByText('Nothing importable found in that file.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Add to book' })).toHaveCount(0);
});

test('an unsupported file leaves the picker usable', async ({ page }) => {
	await page.goto('/tunes/import/musescore');
	const input = page.getByLabel('MuseScore file');
	await expect(input).toBeEnabled();
	await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
	await expect(page.getByRole('alert')).toHaveText('Choose a .mscz or .mscx score.');
	await expect(page.getByRole('button', { name: 'Read score', exact: true })).toBeDisabled();
	await expect(input).toHaveValue('');
});
