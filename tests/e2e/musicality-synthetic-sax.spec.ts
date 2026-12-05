import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { stubCdnInstrumentSamples } from './fixtures/audio';

test('the written solo plays between the heads on the normal Musicality desk', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(100_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/musicality?view=studio');
	await page.getByRole('button', { name: /Load 0.44 synthetic sax solo/ }).click();
	const sheet = page.getByTestId('listening-score');
	await expect(sheet.locator('text[data-marker-id="listening-cue-17"]')).toHaveText('Hold A');
	await expect(sheet.locator('.abcjs-notehead').first()).toBeVisible();
	// Other voices use short samples. The fixture is one dry 24-second reed performance.
	await page.evaluate(() => {
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			const buffer = this.buffer;
			if (buffer?.numberOfChannels === 1 && buffer.duration === 24) {
				const line = buffer.getChannelData(0);
				Object.assign(window, { saxGuide: { start: args[0],
					held: line.subarray(buffer.sampleRate * 9, buffer.sampleRate * 10).some(x => Math.abs(x) > 0.01),
					rest: line.subarray(buffer.sampleRate * 12, buffer.sampleRate * 16).every(x => x === 0) } });
			}
			return start.apply(this, args);
		};
	});
	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-status')).toHaveText('Playing', { timeout: 60_000 });
	const downbeat = Number(await page.getByTestId('listening-position').getAttribute('data-start-audio-time'));
	const sax = await page.evaluate(() => (window as Window & { saxGuide?: {start: number; held: boolean; rest: boolean} }).saxGuide);
	expect(sax?.start).toBeCloseTo(downbeat + 24, 4);
	expect(sax).toMatchObject({ held: true, rest: true });
	await expect.poll(() => sheet.getAttribute('data-notation-bar'), {timeout: 35_000}).toBe('12');
	await page.getByTestId('listening-stop').click();
});

test('opens the synthetic score directly on the compact desk', async ({ page }, info) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/musicality#soloist-example');
	await expect(page.getByTestId('listening-tune')).toHaveValue('scenario-synthetic-sax');
	await expect(page.getByTestId('listening-play')).toBeEnabled();
	await expect(page.getByTestId('musician-drums')).toBeVisible();
	const sheet = page.getByTestId('listening-score');
	await expect(sheet.locator('text[data-marker-id="listening-cue-17"]')).toHaveText('Hold A');
	await expect(sheet.locator('.abcjs-notehead').first()).toBeVisible();
	const collisions = await sheet.evaluate(el => {
		const labels = Array.from(el.querySelectorAll('g.abcjs-part, text.abcjs-part'));
		const ink = Array.from(el.querySelectorAll('text.abcjs-chord, .abcjs-chord text, text[data-marker-id]'));
		return labels.flatMap(part => ink.flatMap(text => {
			const a = part.getBoundingClientRect(), b = text.getBoundingClientRect();
			return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
				? [part.textContent + ' overlaps ' + text.textContent] : [];
		}));
	});
	expect(collisions).toEqual([]);
	await info.attach('Written sax chorus on the listening desk', {
		body: await page.screenshot({ fullPage: true }), contentType: 'image/png'
	});
});
