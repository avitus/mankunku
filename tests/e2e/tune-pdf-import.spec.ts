import { openTuneSettings } from './fixtures/tune-setup';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { ROUTE_RESPONSE, ndjson, stubParseRoute } from './fixtures/tune-pdf-import';

/**
 * The PDF import flow end-to-end on the client: upload → extraction →
 * MANDATORY review in the editor → save → detail page.
 *
 * The API route is stubbed so this runs without a key and deterministically:
 * per-system requests get the NDJSON heartbeat stream the real route speaks,
 * and the whole-PDF fallback gets the committed route-response fixture (the
 * recorded extraction of the real Fly Me to the Moon chart).
 *
 * Two regressions are pinned here:
 *  - the post-extraction handoff used to be WIPED by the editor's stale-state
 *    guard (editingId set without ?edit= looked like leftover state), landing
 *    the user in an empty editor after a 40-second wait;
 *  - one unreadable line used to reject out of `Promise.all` and discard
 *    every line that HAD been transcribed, then restart on the slower
 *    whole-PDF path — minutes of extra wait to arrive at an error.
 */

/**
 * Expand the editor's import-review notes ("N details").
 *
 * Waits for the chart to engrave first. The review box sits directly under
 * the chart, which abcjs draws after the editor mounts, so a click aimed at
 * the summary before then is dispatched to wherever the summary WAS: on CI
 * Firefox (2026-09-27, -30) the engrave landed between Playwright's
 * actionability check and the click, the review stayed closed below the
 * fold, and the video shows the pointer's hover highlight on bar 3's chord
 * slot — the summary's spot in the unengraved layout. `Sheet Music for …` is
 * abcjs's own label on the engraved SVG.
 */
const CHART_SVG = '.abcjs-container svg';

async function openImportReview(page: Page): Promise<void> {
	await expect(page.getByRole('img', { name: /^Sheet Music for/ })).toBeVisible();
	await page
		.getByRole('group')
		.filter({ hasText: /detail/ })
		.getByText(/detail/)
		.first()
		.click();
}

/** Track encoded raster buffers without changing their content or forcing GC. */
async function trackEncodedCanvases(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const encoded: HTMLCanvasElement[] = [];
		(window as unknown as { encodedCanvases: HTMLCanvasElement[] }).encodedCanvases = encoded;
		const original = HTMLCanvasElement.prototype.toDataURL;
		HTMLCanvasElement.prototype.toDataURL = function (...args) {
			if (!encoded.includes(this)) encoded.push(this);
			return original.apply(this, args);
		};
	});
}

async function expectRasterBuffersReleased(page: Page): Promise<void> {
	const sizes = await page.evaluate(() =>
		(window as unknown as { encodedCanvases: HTMLCanvasElement[] }).encodedCanvases
			.map(canvas => canvas.width * canvas.height));
	expect(sizes.length).toBeGreaterThan(1);
	expect(sizes.every(size => size === 0)).toBe(true);
}

test.beforeEach(async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await stubParseRoute(page);
});

test('a part designation sets the source pitch and respects an explicit choice', async ({ page }) => {
	await page.goto('/tunes/import/pdf');
	const pitch = page.getByLabel('Chart written for');
	const file = page.getByLabel('Tune PDF');
	await expect(pitch).toHaveValue('Bb');
	const part = { name: 'Study (E♭).pdf', mimeType: 'application/pdf', buffer: readFileSync('tests/fixtures/leadsheets/blank-page.pdf') };
	await file.setInputFiles(part);
	await expect(pitch).toHaveValue('Eb');
	await page.getByRole('button', { name: 'Remove PDF' }).click();
	await expect(pitch).toHaveValue('Bb');
	await pitch.selectOption('C');
	await file.setInputFiles(part);
	await expect(pitch).toHaveValue('C');
});

test('a PDF chart lands in the editor for review and saves from there', async ({ page }) => {
	await page.goto('/tunes/import/pdf');

	await expect(page.locator('.pi-pdf-icon')).toBeVisible();
	await expect(page.locator('.pi-how, .pi-footer, .pi-panel-heading, .pi-guidance')).toHaveCount(0);
	await expect(page.locator('.pi-setup-hint')).toHaveText('Match the pitch and time signature printed on the chart. You can change the playing key later.');
	await expect(page.locator('.pi-upload-footer')).toContainText('The editor flags uncertain bars for review.');
	// The source-pitch selector defaults to the seeded tenor's family.
	await expect(page.getByLabel('Chart written for')).toHaveValue('Bb');

	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled(); // config probe resolved + hydrated
	await fileInput.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	// Selecting a chart leaves time to check the printed pitch and meter.
	await expect(page.locator('.pi-file-row').getByText('fly-me-to-the-moon.pdf')).toBeVisible();
	await expect(page).toHaveURL(/\/tunes\/import\/pdf$/);
	await expect(page.getByTestId('import-progress')).toHaveCount(0);
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	// The draft opens in the editor with the extracted content intact.
	await page.waitForURL('**/tunes/editor');
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toHaveValue('Fly Me to the Moon');
	// The chart is printed at written pitch for tenor (D). The Bb default
	// shifts it to concert C on import, and the editor re-displays it at the
	// tenor's written pitch — so the opening chord reads B-7, exactly as
	// printed on the source chart.
	await expect(
		page.locator('.abcjs-container svg text').filter({ hasText: /^B-7$/ }).first()
	).toBeVisible();
	// The pre-assigned id keeps the flow in update mode so the stored PDF
	// stays linked to the sheet the user saves.
	await expect(page.getByRole('button', { name: 'Update tune' })).toBeVisible();

	await page.getByRole('button', { name: 'Update tune' }).click();
	// The per-system pipeline (importViaSystems) assigns its own generated
	// sheet id client-side — the route fixture's id only applies on the
	// single-shot fallback path — so match the id shape, not a fixed value.
	// The saved tune lands on its title slug (the pre-assigned `sheet-…` id stays the PDF key).
	await page.waitForURL(/\/tunes\/(?!editor$|sheet-)[a-z0-9-]+$/);
	await expect(page.getByRole('heading', { name: 'Fly Me to the Moon' })).toBeVisible();
	await expect(page.locator('.abcjs-container svg').first()).toBeVisible();

	// Saved into the book under its pre-assigned `sheet-…` id — the same id the
	// PDF blob was stored under, so the linkage holds. The detail URL is the
	// title slug (2026-09-16), so the linkage is checked against the PDF store
	// itself rather than read off the address bar.
	const stored = await page.evaluate(() => window.localStorage.getItem('mankunku:user-tunes'));
	const sheets = JSON.parse(stored ?? '[]') as Array<{ id: string; title: string }>;
	expect(sheets).toHaveLength(1);
	expect(sheets[0].title).toBe('Fly Me to the Moon');
	expect(sheets[0].id).toMatch(/^sheet-/);
	expect(page.url()).toMatch(/\/tunes\/fly-me-to-the-moon$/);
	// The anonymous bucket's store, opened by its exact name (WebKit's
	// `indexedDB.databases()` lists nothing here); an `upgradeneeded` means the
	// database did not exist, so abort rather than create an empty one.
	const pdfIds = await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase | null>((res, rej) => {
			const req = indexedDB.open('mankunku-tune-pdfs:anon');
			req.onupgradeneeded = () => {
				req.transaction?.abort();
				res(null);
			};
			req.onsuccess = () => res(req.result);
			req.onerror = () => (req.error?.name === 'AbortError' ? res(null) : rej(req.error));
		});
		if (!db) return [] as string[];
		return new Promise<string[]>((res, rej) => {
			const req = db.transaction('pdfs').objectStore('pdfs').getAllKeys();
			req.onsuccess = () => res(req.result.map(String));
			req.onerror = () => rej(req.error);
		});
	});
	expect(pdfIds).toContain(sheets[0].id);
	await openTuneSettings(page);
	await page.getByRole('button', { name: 'Edit tune', exact: true }).click();
	await page.getByText('Original PDF', { exact: true }).click();
	const original = page.getByRole('link', { name: 'Download original PDF' });
	await expect(original).toBeVisible();
	await expect(page.getByText('Compare the draft with the original before saving.')).toBeVisible();
	const bytes = await original.evaluate(async link =>
		[...new Uint8Array(await (await fetch((link as HTMLAnchorElement).href)).arrayBuffer())]
	);
	expect(Buffer.from(bytes).equals(readFileSync('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf'))).toBe(true);
});

test('the declared time signature goes out with every line, including the context pass', async ({
	page
}) => {
	// Header observations carry the declaration too; music recognition does
	// not have to wait for an expensive first melody transcription.
	const seenMeters: Array<[number, number]> = [];
	await stubParseRoute(page, { printedMeter: [3, 4], seenMeters });
	await page.goto('/tunes/import/pdf');

	const fileInput = page.getByLabel('Tune PDF');
	// Enabled == config probe resolved AND hydrated; selecting before that
	// changes the DOM value without reaching the rune behind it.
	await expect(fileInput).toBeEnabled();
	await page.getByLabel('Time signature').selectOption('3/4');
	await fileInput.setInputFiles('tests/fixtures/leadsheets/pdf-accuracy/black-orpheus-scan.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	await page.waitForURL('**/tunes/editor', { timeout: 60_000 });
	expect(seenMeters.length).toBeGreaterThan(1);
	// Every line — including the first — was prompted with the user's meter.
	expect(seenMeters.every(([n, d]) => n === 3 && d === 4)).toBe(true);
});

test('a declared meter that contradicts the print is flagged, not silently applied', async ({
	page
}) => {
	await trackEncodedCanvases(page);
	await stubParseRoute(page, { printedMeter: [3, 4] });
	await page.goto('/tunes/import/pdf');
	// Leave the 4/4 default while the chart reports 3/4.
	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/pdf-accuracy/black-orpheus-scan.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	await page.waitForURL('**/tunes/editor', { timeout: 60_000 });
	await expectRasterBuffersReleased(page);
	await openImportReview(page);
	await expect(page.getByText(/looks like it is in 3\/4/).first()).toBeVisible();
});

test('a line the AI cannot read is left blank instead of sinking the import', async ({ page }) => {
	await trackEncodedCanvases(page);
	await stubParseRoute(page, { failFirstSystem: true });
	await page.goto('/tunes/import/pdf');

	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/pdf-accuracy/black-orpheus-scan.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	// The draft still arrives — the lines that DID transcribe are kept, and
	// the whole-PDF fallback is not used (it would have replaced the title
	// with the fixture's and taken minutes).
	await page.waitForURL('**/tunes/editor', { timeout: 60_000 });
	await expectRasterBuffersReleased(page);
	await expect(page.getByRole('textbox', { name: 'Tune title' })).toBeVisible();

	// The failed line is not silently blank: the review banner names its bars
	// up front, and the detail says why they are empty.
	const banner = page.getByText(/^Review bars \d+(?:, \d+)+\.$/);
	await expect(banner).toBeVisible();
	await openImportReview(page);
	await expect(page.getByText(/could not be transcribed/i).first()).toBeVisible();

	// The flagged bars carry a brass "review" band on the chart (phase 4,
	// 2026-10-16); N jumps to the next one, and typing a note there clears
	// that bar's band while the others stay.
	const flagged = ((await banner.textContent()) ?? '').match(/\d+/g)!.map(Number);
	const markers = page.locator(`${CHART_SVG} rect[data-marker-id^="review-"]`);
	await expect(markers).toHaveCount(flagged.length);
	const target = flagged.find((b) => b > 1) ?? flagged[0];
	await page.keyboard.press('n');
	await page.keyboard.press('3');
	await page.keyboard.press('a');
	await expect(page.locator(`${CHART_SVG} rect[data-marker-id="review-${target}"]`)).toHaveCount(0);
	await expect(markers).toHaveCount(flagged.length - 1);
});

test('the import reports which line it is on, and can be cancelled', async ({ page }) => {
	// Hold every system request open so the progress panel stays on screen.
	await page.route('**/api/tune-parse', async (route) => {
		const request = route.request();
		if (request.method() === 'GET') {
			await route.fulfill({
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({ configured: true, model: 'stub' })
			});
			return;
		}
		// Never fulfilled: the request hangs exactly like a long model call.
		await new Promise(() => {});
	});
	await page.goto('/tunes/import/pdf');
	const fileInput = page.getByLabel('Tune PDF');
	await expect(fileInput).toBeEnabled();
	await fileInput.setInputFiles('tests/fixtures/leadsheets/pdf-accuracy/black-orpheus-scan.pdf');
	await page.getByRole('button', { name: 'Prepare draft', exact: true }).click();

	// Per-line state, not a bare spinner: the old UI showed one counter that
	// only moved when a whole batch of three finished.
	const panel = page.getByTestId('import-progress');
	await expect(panel).toBeVisible();
	await expect(page.getByText('Dense charts can take a few minutes.', { exact: true })).toBeVisible();
	await expect(
		panel.getByText(/(?:Transcribing|Reading key and clef for) \d+ of \d+ lines/)
	).toBeVisible({ timeout: 60_000 });
	await expect(panel.getByText('Line 1')).toBeVisible();
	await expect(panel.getByText(/reading/).first()).toBeVisible();
	await expect(page.getByLabel('Chart written for')).toBeDisabled();
	await expect(page.getByLabel('Time signature')).toBeDisabled();

	await panel.getByRole('button', { name: 'Cancel import' }).click();
	await expect(page.getByText('Import cancelled.')).toBeVisible();
	// The file input is released, so a second attempt is possible.
	await expect(fileInput).toBeEnabled();
	await expect(page.getByText('black-orpheus-scan.pdf', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Prepare draft', exact: true })).toBeEnabled();
	await expect(page.getByLabel('Chart written for')).toBeEnabled();
});

for (const wholePdf of [true, false]) {
	test(`an unreadable staff layout explains the ${wholePdf ? 'whole-page retry' : 'missing whole-page reader'}`, async ({ page }) => {
		const response = Promise.withResolvers<void>();
		let requests = 0;
		await page.route('**/api/tune-parse', async route => {
			if (route.request().method() === 'GET') {
				return route.fulfill({ json: { configured: true, wholePdf } });
			}
			requests++;
			expect(route.request().postDataJSON().pdf).toBeTruthy();
			await response.promise;
			return route.fulfill({ contentType: 'application/x-ndjson', body: ndjson({
				type: 'result', ...JSON.parse(ROUTE_RESPONSE)
			}) });
		});
		await page.goto('/tunes/import/pdf');
		await page.getByLabel('Tune PDF').setInputFiles('tests/fixtures/leadsheets/blank-page.pdf');
		await page.getByRole('button', { name: 'Prepare draft' }).click();
		try {
			await expect(page.getByText(/The staff lines and barlines could not be identified reliably/)).toBeVisible();
			if (wholePdf) await expect(page.getByTestId('import-progress').getByRole('status')).toContainText('Reading the full PDF.');
			else await expect(page.getByText(/A whole-page reader is unavailable/)).toBeVisible();
		} finally {
			response.resolve();
		}
		if (wholePdf) await expect(page).toHaveURL(/\/tunes\/editor$/);
		expect(requests).toBe(Number(wholePdf));
	});
}

test('staged PDFs can be removed and reselected; invalid files do not start recognition', async ({ page }) => {
	await page.goto('/tunes/import/pdf');
	const input = page.getByLabel('Tune PDF');
	const prepare = page.getByRole('button', { name: 'Prepare draft', exact: true });
	await expect(page.getByRole('heading', { name: 'Import a PDF', exact: true })).toBeVisible();
	await expect(input).toBeEnabled();
	await expect(page.getByRole('button', { name: 'Choose a PDF' })).toBeEnabled();
	// Nothing staged: nothing to prepare.
	await expect(prepare).toBeDisabled();
	await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a PDF') });
	await expect(page.getByRole('alert')).toHaveText('Choose a PDF file.');
	await expect(prepare).toBeDisabled();
	await input.setInputFiles({ name: 'large.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
	await expect(page.getByRole('alert')).toContainText('PDF too large');
	await expect(prepare).toBeDisabled();
	await input.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(prepare).toBeEnabled();
	await page.getByRole('button', { name: 'Remove PDF' }).click();
	await expect(prepare).toBeDisabled();
	await expect(page.getByRole('button', { name: 'Choose a PDF' })).toBeVisible();
	await input.setInputFiles('tests/fixtures/leadsheets/fly-me-to-the-moon.pdf');
	await expect(prepare).toBeEnabled();
	await expect(page.locator('.pi-file-row').getByText('fly-me-to-the-moon.pdf')).toBeVisible();
});

test('dropping a chart stages it without bypassing preparation', async ({ page }) => {
	await page.goto('/tunes/import/pdf');
	await expect(page.getByLabel('Tune PDF')).toBeEnabled();
	const transfer = await page.evaluateHandle(() => {
		const data = new DataTransfer();
		data.items.add(new File(['%PDF-1.4'], 'dropped-chart.pdf', { type: 'application/pdf' }));
		return data;
	});
	await page.getByRole('region', { name: 'Drop a PDF chart' }).dispatchEvent('drop', { dataTransfer: transfer });
	await expect(page.getByText('dropped-chart.pdf', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Prepare draft', exact: true })).toBeEnabled();
	await expect(page.getByTestId('import-progress')).toHaveCount(0);
	await transfer.dispose();
});
