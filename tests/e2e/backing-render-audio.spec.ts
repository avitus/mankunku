import { test, expect } from './fixtures/test';
import { audibleSample, stubCdnInstrumentSamples } from './fixtures/audio';
import { seedOnboardedAnonymous } from './fixtures/storage';

/**
 * End-to-end audio verification of the listening lab's offline renders:
 * the bounce and the golden-JSON reference render must produce a WAV with
 * actual signal, not a silent file. Decodes the produced blob in-page and
 * measures peak amplitude. External instrument samples use a deterministic audible WAV; the real
 * browser rendering graph must produce sound throughout the form.
 */

declare global {
	interface Window {
		__wavBlobs: Blob[];
	}
}

test.beforeEach(async ({ page }) => {
	test.setTimeout(300_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page, audibleSample());
	await page.addInitScript(() => {
		const original = URL.createObjectURL.bind(URL);
		window.__wavBlobs = [];
		URL.createObjectURL = ((blob: Blob) => {
			if (blob.type === 'audio/wav') window.__wavBlobs.push(blob);
			return original(blob);
		}) as typeof URL.createObjectURL;
	});
	await page.goto('/diagnostics/backing-mixer');
});

test('coordinated bounce and golden-JSON render produce non-silent WAVs', async ({ page }) => {
	await expect(page.getByTestId('lab-orchestration')).toHaveCount(0);

	/**
	 * Peak + coverage profile of the requested WAV. Coverage is the
	 * fraction of half-second buckets (up to `musicSeconds`) whose RMS
	 * clears a floor — a render that dies after the first lookahead window
	 * has a high peak but near-zero coverage, which is exactly the failure
	 * a peak-only check waved through.
	 */
	const profile = async (index: number, musicSeconds: number) => {
		// A failed bounce must never reuse the previous download.
		await expect.poll(() => page.evaluate(() => window.__wavBlobs.length), { timeout: 240_000 }).toBe(index + 1);
		return page.evaluate(async ({ index, musicSecs }) => {
			const buf = await window.__wavBlobs[index].arrayBuffer();
			const ctx = new AudioContext();
			try {
				const audio = await ctx.decodeAudioData(buf);
				const data = audio.getChannelData(0);
				const bucketLen = Math.floor(audio.sampleRate / 2);
				if (audio.duration < musicSecs) throw new Error(`Truncated WAV: ${audio.duration}s, expected at least ${musicSecs}s`);
				const buckets = Math.floor(musicSecs * 2);
				let peak = 0;
				let covered = 0;
				for (let b = 0; b < buckets; b++) {
					let sum = 0;
					for (let i = b * bucketLen; i < (b + 1) * bucketLen; i++) {
						const v = Math.abs(data[i]);
						peak = Math.max(peak, v);
						sum += v * v;
					}
					if (Math.sqrt(sum / bucketLen) > 0.004) covered++;
				}
				return { peak, coverage: covered / buckets };
			} finally {
				await ctx.close();
			}
		}, { index, musicSecs: musicSeconds });
	};

	// ── Path 1: normal bounce of the current engine (4-bar loop) ──
	await page.getByTestId('lab-bounce').click();
	await expect(page.getByTestId('lab-bounce')).toHaveText(/Bounce to WAV/, { timeout: 240_000 });
	const bounceError = page.locator('text=/Error|failed/i');
	expect(await bounceError.count(), 'bounce reported an error').toBe(0);
	const bounce = await profile(0, 6.8);
	console.log(`bounce: peak=${bounce.peak.toFixed(3)} coverage=${bounce.coverage.toFixed(2)}`);

	// ── Path 2: reference render from a committed golden events JSON ──
	await page.locator('input[aria-label="Render WAV from events JSON"]').setInputFiles(
		'tests/fixtures/backing/golden-lab-blues-f-160.json'
	);
	const golden = await profile(1, 18);
	console.log(`golden-JSON: peak=${golden.peak.toFixed(3)} coverage=${golden.coverage.toFixed(2)}`);

	// ── Stem isolation: which instruments actually render? ──
	await page.getByTestId('mix-bass').fill('0');
	await page.getByTestId('mix-comp').fill('0');
	await page.getByTestId('lab-bounce').click();
	await expect(page.getByTestId('lab-bounce')).toHaveText(/Bounce to WAV/, { timeout: 240_000 });
	{
		const p = await profile(2, 6.8);
		expect(p.peak, 'drums-only render is silent').toBeGreaterThan(0.01);
		expect(p.coverage, 'drums die before the loop ends').toBeGreaterThan(0.7);
	}

	await page.getByTestId('mix-bass').fill('1');
	await page.getByTestId('mix-drums').fill('0');
	await page.getByTestId('lab-bounce').click();
	await expect(page.getByTestId('lab-bounce')).toHaveText(/Bounce to WAV/, { timeout: 240_000 });
	{
		const p = await profile(3, 6.8);
		expect(p.peak, 'bass-only render is silent').toBeGreaterThan(0.01);
		expect(p.coverage, 'bass dies before the loop ends').toBeGreaterThan(0.7);
	}

	expect(bounce.peak, 'bounce WAV is silent').toBeGreaterThan(0.05);
	expect(golden.peak, 'golden-JSON WAV is silent').toBeGreaterThan(0.05);
	// The whole point: sound must span the music, not just the first
	// lookahead window. Swing comping has legitimate rest bars, so demand
	// most — not all — buckets carry energy.
	expect(bounce.coverage, 'bounce dies early — audio must span the full loop').toBeGreaterThan(0.7);
	expect(golden.coverage, 'golden render dies early — audio must span the form').toBeGreaterThan(0.7);
});

test('isolated bass and piano both render audible samples throughout a fixed phrase', async ({ page }) => {
	await page.getByRole('combobox', { name: 'Instrument', exact: true }).selectOption('piano');
	await page.getByTestId('mix-drums').fill('0');
	await page.getByTestId('mix-room').fill('0');
	// Fixed events avoid a generator's legitimate rest or device choice hiding
	// a missing sample bank. Both stems use the exact public JSON render path.
	const events = {
		phraseId: 'pitched-readiness', tempo: 120,
		bassEvents: Array.from({ length: 6 }, (_, i) => ({ time: `${i * 384}i`, midi: 43 + i % 3, velocity: 85, duration: 0.8, absBeat: i * 2 })),
		compEvents: Array.from({ length: 6 }, (_, i) => ({ time: `${i * 384}i`, notes: [60, 64, 67], velocity: 80, duration: 0.8 })),
		drumEvents: []
	};
	for (const [index, stem] of ['bass', 'piano'].entries()) {
		await page.getByTestId('mix-bass').fill(stem === 'bass' ? '1' : '0');
		await page.getByTestId('mix-comp').fill(stem === 'piano' ? '1' : '0');
		await page.locator('input[aria-label="Render WAV from events JSON"]').setInputFiles({
			name: `${stem}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(events))
		});
		await expect.poll(() => page.evaluate(() => window.__wavBlobs.length), { timeout: 240_000 }).toBe(index + 1);
		const signal = await page.evaluate(async () => {
			const blobs = window.__wavBlobs;
			const context = new AudioContext();
			try {
				const buffer = await context.decodeAudioData(await blobs[blobs.length - 1].arrayBuffer());
				const samples = buffer.getChannelData(0);
				const peaks = Array.from({ length: 6 }, (_, second) => {
					let peak = 0;
					for (let i = second * buffer.sampleRate; i < (second + 0.8) * buffer.sampleRate; i++) peak = Math.max(peak, Math.abs(samples[i]));
					return peak;
				});
				return { peaks };
			} finally { await context.close(); }
		});
		console.log(`${stem} isolated sample peaks: ${signal.peaks.map((peak) => peak.toFixed(4)).join(', ')}`);
		for (const [note, peak] of signal.peaks.entries()) expect(peak, `${stem} note ${note + 1} is silent`).toBeGreaterThan(0.005);
	}
});
