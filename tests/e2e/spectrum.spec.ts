import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/test';
import { installAudioMock } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { observeListeningOutput } from './fixtures/listening-output';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { encodeWavMono16 } from '../../src/lib/audio/wav';

/** One sustained synthetic note. Vary the upper harmonics while keeping the same pitch. */
function clip(brilliance: number, hz = 440): ArrayBuffer {
	const pcm = Float32Array.from({ length: 96000 }, (_, i) => {
		const phase = 2 * Math.PI * hz * i / 48000;
		let wave = Math.sin(phase);
		for (let h = 2; h <= 15; h++) wave += Math.sin(phase * h) * brilliance ** (h - 1);
		return 0.14 * wave;
	});
	return encodeWavMono16(pcm, 48000);
}

for (const theme of ['dark', 'light']) {
	test(`compares three imported notes in ${theme} mode and protects an existing take`, async ({ page }, info) => {
		await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, theme }, 'tour-state': TOUR_DISMISSED });
		await installAudioMock(page, { countGetUserMediaCalls: true });
		await page.setViewportSize({ width: 1360, height: 900 });
		await page.goto('/spectrum');
		await page.getByRole('button', { name: 'Any note' }).click();
		await expect(page.getByRole('heading', { name: 'Mouthpiece spectrum' })).toBeVisible();
		await page.screenshot({ path: info.outputPath('empty.png'), fullPage: true });
		/** Use the same file chooser as a player. */
		async function load(id: string, audio: ArrayBuffer): Promise<void> {
			const chooser = page.waitForEvent('filechooser');
			await page.getByRole('button', { name: 'Import ' + id }).click();
			await (await chooser).setFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: Buffer.from(audio) });
		}
		for (const [i, id] of ['A', 'B', 'C'].entries()) {
			await page.getByLabel('Mouthpiece ' + id + ' name').fill(['Studio', 'Classic', 'Jazz'][i]);
			await load(id, clip([0.6, 0.4, 0.75][i]));
			await expect(page.getByRole('button', { name: 'Play ' + id })).toBeVisible();
		}
		await expect(page.getByText(/B → A → C by warmth score/)).toBeAttached();
		const waiting = page.waitForEvent('download');
		await page.getByRole('link', { name: /Save CSV/ }).click();
		const download = await waiting;
		expect(download.suggestedFilename()).toBe('mouthpieces-B4.csv');
		const rows = (await readFile(await download.path(), 'utf8')).split('\r\n');
		expect(rows[0]).toContain('Warmth (0-100)');
		const scores = rows.slice(1).map(row => Number(row.split(',').at(-1)));
		expect(scores[0]).toBeGreaterThan(scores[1]);
		expect(scores[1]).toBeGreaterThan(scores[2]);
		expect(scores.every(score => score >= 0 && score <= 100)).toBe(true);
		expect(rows.slice(1).map(row => row.split(',')[1])).toEqual(['"Classic"', '"Studio"', '"Jazz"']);
		await expect(page.getByText(/B4 · 440 Hz/)).toHaveCount(3);
		await expect(page.getByRole('img', { name: /3 spectra/ }).locator('path')).toHaveCount(3);
		for (const width of [1360, 820, 390, 320]) {
			await page.setViewportSize({ width, height: 900 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
			await page.screenshot({ path: info.outputPath('full-' + width + '.png'), fullPage: true });
		}
		await page.getByRole('button', { name: 'Live tone' }).click();
		await expect(page.getByRole('button', { name: 'Start listening' })).toBeVisible();
		await page.getByRole('button', { name: 'Compare', exact: true }).click();
		await expect(page.getByText(/B → A → C by warmth score/)).toBeVisible();
		await page.getByRole('button', { name: 'Highlight A' }).click();
		await expect(page.getByRole('button', { name: 'Highlight A' })).toHaveAttribute('aria-pressed', 'true');
		await load('B', encodeWavMono16(new Float32Array(96000), 48000));
		await expect(page.getByRole('alert')).toContainText('No steady note');
		await expect(page.getByText(/B → A → C by warmth score/)).toBeAttached();
		await load('B', clip(0.4, 520));
		await expect(page.getByText(/Play the same note/)).toBeVisible();
		await expect(page.getByText(/by warmth score/)).toHaveCount(0);
		await page.getByRole('button', { name: 'Clear B' }).click();
		await expect(page.getByText(/A → C by warmth score/)).toBeAttached();
		expect(await page.evaluate(() => Reflect.get(window, '__gumCount'))).toBe(0);
	});
}

test('keeps each horn’s written G4 and mouthpiece name separate', async ({ page }) => {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Any note' }).click();
	const name = page.getByLabel('Mouthpiece A name');
	const file = page.getByLabel('Audio file A');
	await name.fill('Studio');
	await file.setInputFiles('static/samples/soprano-sax/f_65.ogg');
	await expect(page.getByText(/G4 · 3\d\d Hz/)).toBeVisible();
	await page.getByRole('button', { name: 'Tenor' }).click();
	await expect(name).toHaveValue('');
	await expect(page.getByRole('button', { name: 'Record A' })).toBeVisible();
	await name.fill('Classic');
	await file.setInputFiles('static/samples/tenor-sax/f_53.ogg');
	await expect(page.getByText(/G4 · 17\d Hz/)).toBeVisible();
	await page.getByRole('button', { name: 'Soprano' }).click();
	await expect(name).toHaveValue('Studio');
	await expect(page.getByText(/G4 · 3\d\d Hz/)).toBeVisible();
});

test('Settings omits the experimental analyzer and the user guide links to it', async ({ page }) => {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.goto('/settings');
	await expect(page.getByText('Microphone level', { exact: true })).toBeVisible();
	await expect(page.locator('a[href="/spectrum"]')).toHaveCount(0);
	await page.goto('/docs/user-guide');
	await expect(page.getByRole('main').getByRole('link', { name: 'Mouthpiece spectrum' })).toHaveAttribute('href', '/spectrum');
});

test('captures a steady note, releases the mic, plays through Master and cancels a retake', async ({ page }) => {
	requireRealtimeAudio(page);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await installAudioMock(page, { microphoneWav: clip(0.6), trackMicrophoneStreams: true });
	await observeListeningOutput(page);
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Any note' }).click();
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByRole('meter')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Play A' })).toBeVisible({ timeout: 12000 });
	/** Track release must be observable even if a replacement is cancelled. */
	const states = () => page.evaluate(() => (Reflect.get(window, '__mockMicTracks') as MediaStreamTrack[]).map(t => t.readyState));
	expect(await states()).toEqual(['ended']);
	await expect(page.getByText(/B4 · 440 Hz/)).toBeVisible();
	/** Measure actual output after the listening Master. */
	const peak = () => page.evaluate(() => Reflect.get(window, '__listeningOutput').peak);
	expect(await peak()).toBe(0);
	await page.getByRole('button', { name: 'Play A' }).click();
	await expect.poll(peak).toBeGreaterThan(0.001);
	await page.getByRole('button', { name: 'Retake A' }).click();
	await expect(page.getByRole('meter')).toBeVisible();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect.poll(states).toEqual(['ended', 'ended']);
	await expect(page.getByRole('button', { name: 'Play A' })).toBeVisible();
});

test('a late permission grant after Cancel releases the mic without recording', async ({ page }) => {
	requireRealtimeAudio(page);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await installAudioMock(page, { trackMicrophoneStreams: true, delayMicrophonePermission: true });
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Any note' }).click();
	await page.getByRole('button', { name: 'Record A' }).click();
	await page.waitForFunction(() => Reflect.get(window, '__mockMicPending'));
	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.evaluate(() => Reflect.get(window, '__releaseMockMic')());
	await expect.poll(() => page.evaluate(() => Reflect.get(window, '__mockMicTracks')[0].readyState)).toBe('ended');
	await expect(page.getByRole('button', { name: 'Record A' })).toBeEnabled();
	await expect(page.getByRole('alert')).toHaveCount(0);
});
