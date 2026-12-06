import { expect, test } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';

test('plays four snare answers, repeats the take and changes only the reply order on request', async ({ page, browserName }) => {
	requireRealtimeAudio(page);
	test.setTimeout(180_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 1280, height: 850 });
	await page.goto('/musicality');
	await page.getByRole('button', { name: 'Load latest guide' }).click();
	await expect(page.getByRole('heading', { name: 'Fly Me to the Moon · Varied snare replies' })).toBeVisible();
	await expect(page.getByTestId('listening-score').locator('.abcjs-notehead').first()).toBeVisible();

	// Observe actual kit sample starts relative to the dry tenor source in Chromium.
	const rendered = await page.evaluateHandle(() => {
		const encoded = new WeakMap<ArrayBuffer, string>();
		const buffers = new WeakMap<AudioBuffer, string>();
		const read = Response.prototype.arrayBuffer;
		Response.prototype.arrayBuffer = async function () {
			const bytes = await read.call(this);
			if (this.url.endsWith('/tenor.wav') || this.url.endsWith('/snare_med.ogg')) encoded.set(bytes, this.url);
			return bytes;
		};
		const decode = BaseAudioContext.prototype.decodeAudioData;
		BaseAudioContext.prototype.decodeAudioData = function (bytes, ...args) {
			const result = decode.call(this, bytes, ...args);
			const url = encoded.get(bytes);
			if (url) void result.then(buffer => buffers.set(buffer, url), () => {});
			return result;
		};
		let downbeat = 0;
		const hits: number[] = [];
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			const url = this.buffer && buffers.get(this.buffer);
			const time = args[0] ?? this.context.currentTime;
			// The rolling engine primes two bars before it schedules the tenor source.
			if (url?.endsWith('/tenor.wav')) downbeat = time;
			if (url?.endsWith('/snare_med.ogg')) hits.push(time);
			return start.apply(this, args);
		};
		return () => hits.map(t => Math.round((t - downbeat) * 100)).filter(t => t >= 0 && t < 1600 && Math.floor(t / 200) % 2 === 1);
	});
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	const results: number[][] = [];
	for (const button of ['Listen', 'Replay', 'Play new variation']) {
		await page.getByRole('button', { name: new RegExp(button) }).click();
		await expect(page.getByTestId('listening-stop')).toBeVisible({ timeout: 40_000 });
		await expect(page.getByRole('button', { name: /Replay/ })).toBeVisible({ timeout: 65_000 });
		results.push(await rendered.evaluate(read => read()));
	}
	if (browserName === 'chromium') {
		expect(results[0]).toEqual([281, 750, 781, 1481, 1550]);
		expect(results[1]).toEqual(results[0]);
		expect(results[2]).toHaveLength(5);
		expect(results[2]).not.toEqual(results[0]);
	}
	await page.getByText('Listening notes & take export').click();
	await page.getByRole('textbox', { name: 'Listening note' }).fill('Keep the changing answers.');
	await page.getByTestId('listening-save-feedback').click();
	const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:musicality-listening-feedback:v1') || '[]'));
	expect(saved[0].settings.snareVariation).toBeGreaterThan(0);
	expect(saved[0].note).toBe('Keep the changing answers.');
});
