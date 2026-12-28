import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { audibleSample, stubCdnInstrumentSamples } from './fixtures/audio';

test('the sax sampler swings the written eighths and sustains the tie between the heads', async ({ page, browserName }) => {
	requireRealtimeAudio(page);
	test.setTimeout(150_000);
	const swing = browserName === 'webkit' ? 0.7 : SETTINGS_ONBOARDED.swing;
	await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, swing }, 'tour-state': TOUR_DISMISSED });
	await stubCdnInstrumentSamples(page);
	// Use the real tenor files in Chromium. Supply decodable PCM to the same sampler on Linux WebKit.
	if (browserName === 'webkit') {
		const wav = audibleSample();
		await page.route('**/samples/tenor-sax/*.ogg', route => route.fulfill({ contentType: 'audio/wav', body: wav }));
	}
	await page.goto('/musicality?view=studio');
	await page.getByRole('button', { name: /Synthetic sax solo · Follow the written line/ }).click();
	const sheet = page.getByTestId('listening-score');
	await expect(sheet.locator('text[data-marker-id="listening-cue-17"]')).toHaveText('Hold A');
	await expect(sheet.locator('.abcjs-notehead').first()).toBeVisible();
	const sampleStarts = await page.evaluateHandle(() => {
		const encoded = new WeakSet<ArrayBuffer>();
		const tenor = new WeakSet<AudioBuffer>();
		const starts: number[] = [];
		const read = Response.prototype.arrayBuffer;
		Response.prototype.arrayBuffer = async function () {
			const bytes = await read.call(this);
			if (this.url.includes('/samples/tenor-sax/')) encoded.add(bytes);
			return bytes;
		};
		const decode = BaseAudioContext.prototype.decodeAudioData;
		BaseAudioContext.prototype.decodeAudioData = function (bytes, ...callbacks) {
			const result = decode.call(this, bytes, ...callbacks);
			if (encoded.has(bytes)) void result.then(buffer => tenor.add(buffer), () => {});
			return result;
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.buffer && tenor.has(this.buffer)) starts.push(args[0] ?? this.context.currentTime);
			return start.apply(this, args);
		};
		return starts;
	});
	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-status')).toHaveText('Playing', { timeout: 60_000 });
	const downbeat = Number(await page.getByTestId('listening-position').getAttribute('data-start-audio-time'));
	// Wait for the first offbeat pair after two empty bars, then read the scheduled sample times.
	await expect.poll(() => sheet.getAttribute('data-notation-bar'), { timeout: 55_000 }).toBe('21');
	const starts = await sampleStarts.jsonValue();
	const beats = starts.map(time => (time - downbeat) * 2 - 48);
	const run = Array.from({ length: 16 }, (_, i) => 4 + Math.floor(i / 2) + (i % 2 ? swing : 0));
	const expected = [swing, 2, ...run, 12, 13 + swing, 16, 32 + swing, 33 + swing];
	expect(beats.slice(0, expected.length)).toHaveLength(expected.length);
	expected.forEach((beat, i) => expect(Math.abs(beats[i] - beat), `Attack ${i + 1} at beat ${beats[i]}, expected ${beat}`).toBeLessThan(0.025));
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
