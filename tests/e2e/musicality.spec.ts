import { latestListeningGuide, listeningGuides } from '../../src/lib/musicality/listening-cues';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

test.beforeEach(async ({ page }) => { await seedOnboardedAnonymous(page); });

test('finds audited devices and keeps implementation separate from listening acceptance', async ({ page }) => {
	await page.goto('/musicality');
	await page.getByRole('link', { name: 'Specification', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Musicality', exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('252 of 252 entries');
	await expect(page.getByTestId('musicality-build')).not.toBeEmpty();
	await page.getByLabel('Search the specification').fill('P3');
	await page.getByRole('combobox', { name: 'Instrument', exact: true }).selectOption('piano');
	await page.getByRole('combobox', { name: 'Implementation', exact: true }).selectOption('implemented');
	await expect(page.locator('[data-requirement-id]')).toHaveCount(1);
	await page.locator('#P3 summary').click();
	await expect(page.locator('#P3')).toContainText('and-of-2');
	await expect(page.getByText('Source inspected · Listening review pending', {exact:false})).toHaveCount(1);
	await expect(page.locator('#P3 .validation')).toHaveCount(0);
	await expect(page.locator('#P3 a', { hasText: 'backing-comp-figures.test.ts' })).toHaveAttribute('href', /\/blob\/[a-f0-9]{40}\/tests\/unit\/audio\//);
	await page.getByRole('button', { name: 'Clear filters' }).click();
	await page.getByLabel('Search the specification').fill('no-such-musical-idea');
	await expect(page.getByRole('heading', { name: 'No matching musical ideas.' })).toBeVisible();
	await page.getByRole('button', { name: 'Show all entries' }).click();
	await expect(page.locator('[data-requirement-id]')).toHaveCount(252);
});

test('deep links open the original requirement and the docs directory discovers the ledger', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/musicality#D15');
	await expect(page.locator('#D15')).toHaveAttribute('open', '');
	await expect(page.locator('#D15')).toContainText('hi-hat');
	await expect(page.locator('#D15')).toContainText('Foot hi-hat on 2 and 4');
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await page.locator('#D15 summary').focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('#D15')).not.toHaveAttribute('open', '');
	await page.goto('/docs');
	await page.locator('.docs-directory').getByRole('link', { name: /Rhythm Section Musicality/ }).click();
	await expect(page).toHaveURL(/\/musicality#original-spec$/);
	await expect(page.locator('#original-spec')).toHaveAttribute('open', '');
	await expect(page.locator('#original-spec')).toContainText('The performance sounds like three musicians listening to each other.');
	await page.goto('/docs');
	await page.locator('.docs-directory').getByRole('link', { name: /Musicality Development Log/ }).click();
	await expect(page).toHaveURL(/\/docs\/contributing\/musicality-progress$/);
	await expect(page.getByRole('heading', { name: 'Musicality development progress', exact: true })).toBeVisible();
});

test('native same-document hash changes reveal filtered requirements and the complete source', async ({ page }) => {
	await page.goto('/musicality');
	await page.getByRole('link', { name: 'Specification', exact: true }).click();
	await page.getByLabel('Search the specification').fill('P3');
	await page.getByRole('combobox', { name: 'Instrument', exact: true }).selectOption('piano');
	await expect(page.locator('#D15')).toHaveCount(0);
	// A browser-native fragment navigation does not reload the page or require
	// SvelteKit navigation callbacks to run.
	await page.goto('/musicality#D15');
	await expect(page.locator('#D15')).toHaveAttribute('open', '');
	await expect(page.locator('#D15')).toContainText('Foot hi-hat on 2 and 4');
	await expect(page.getByLabel('Search the specification')).toHaveValue('');
	await expect(page.getByRole('combobox', { name: 'Instrument', exact: true })).toHaveValue('all');
	await page.goto('/musicality#original-spec');
	await expect(page.locator('#original-spec')).toHaveAttribute('open', '');
	await expect(page.locator('#D15')).not.toHaveAttribute('open', '');
	await expect(page.locator('#original-spec')).toContainText('The performance sounds like three musicians listening to each other.');
	await page.goto('/musicality#P3');
	await expect(page.locator('#P3')).toHaveAttribute('open', '');
	await expect(page.locator('#P3 .validation')).toHaveText('Source inspected · Listening review pending');
	await expect(page.locator('#original-spec')).not.toHaveAttribute('open', '');
});

test('compact listening opens the latest marked guide and links to the specification', async ({ page }) => {
 await page.goto('/musicality');
 await expect(page.getByTestId('musicality-release')).toHaveCount(0);
 const load = page.getByRole('button', { name: 'Piano replies to the sax' });
 await expect(load).toBeVisible();
 await expect(page.getByTestId('listening-style')).toHaveCount(0);
 await expect(page.getByTestId('listening-play')).toBeEnabled();
 const bass = page.getByTestId('musician-bass');
 await bass.getByText('How the part works').click();
 await expect(bass).toContainText('quarter notes');
 await load.click();
 await expect(page.getByRole('button', { name: 'Guide loaded' })).toBeDisabled();
 const firstCue = listeningGuides[latestListeningGuide][0];
 await expect(page.locator(`text[data-marker-id="listening-cue-${firstCue.first}"]`)).toHaveText(firstCue.note);
 await expect(page.getByRole('slider', { name: 'Bass volume' })).toBeVisible();
 await page.getByRole('link', { name: 'Specification', exact: true }).click();
 await expect(page.getByLabel('Search the specification')).toBeVisible();
 await page.getByRole('link', { name: 'Detailed listening tools' }).click();
 await expect(page.getByTestId('listening-style')).toBeVisible();
 await page.getByRole('link', { name: 'Back to listening' }).click();
 await expect(load).toBeVisible();
});

test('reviews the same solo bar across mixes and exports a marked response with its source', async ({ page, browserName }) => {
	const width = browserName === 'webkit' ? 390 : browserName === 'firefox' ? 768 : 1280;
	await page.setViewportSize({ width, height: 850 });
	await page.goto('/musicality#soloist-comparison');
	await expect(page.getByRole('heading', { name: 'Listening to the soloist' })).toBeVisible();
	const band = page.getByLabel('Band input');
	await page.getByLabel('Review bar').selectOption('3');
	await expect(page.getByText(/received the cue from bar 2/)).toBeVisible();
	await expect(page.getByText(/7 drum timekeeping strokes · 0 drum commentary strokes/)).toBeVisible();
	await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeCloseTo(6);
	await page.getByRole('button', { name: 'Go to sax cue · bar 2' }).click();
	await page.getByRole('button', { name: 'Go to band decision · bar 4' }).click();
	await page.getByLabel('Listening note').fill('The ride carries the phrase.');
	await page.getByRole('button', { name: 'Mark moment' }).click();
	await band.selectOption('neutral');
	await expect(page.getByText(/7 drum timekeeping strokes · 3 drum commentary strokes/)).toBeVisible();
	await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeCloseTo(6);
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export marks and example evidence' }).click();
	const stream = await (await download).createReadStream();
	const chunks = [];
	for await (const chunk of stream!) chunks.push(chunk);
	const result = JSON.parse(Buffer.concat(chunks).toString());
	expect(result.marks).toEqual([{ version: 'responsive', barIndex: 3, elapsedBeats: 12, note: 'The ride carries the phrase.' }]);
	expect(result.example.receipts).toContainEqual(expect.objectContaining({ source: 2, target: 4 }));
	await band.selectOption('with-schedule');
	await page.getByLabel('Review bar').selectOption('1');
	await expect(page.getByText(/Sax observation · unknown/)).toBeVisible();
	await expect(page.locator('#soloist-comparison').evaluate(el => el.scrollWidth <= el.clientWidth)).resolves.toBe(true);
	// Headless Linux Firefox can seek without an output device, but its playback clock stalls.
	if (browserName !== 'firefox' || process.platform !== 'linux' || !process.env.CI || process.env.MANKUNKU_TEST_AUDIO_SINK === '1') {
		await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.play());
		await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(2.25);
	}
	await page.getByRole('link', { name: /Soloist responsiveness specification/ }).click();
	await expect(page.getByRole('heading', { name: 'Nine starting responses' })).toBeVisible();
});
