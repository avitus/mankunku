import { test, expect, expectCloudWritesSettled } from './fixtures/auth';
import { installAudioMock } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { watchCloudTraffic } from './fixtures/stub-cloud';
import { encodeWavMono16 } from '../../src/lib/audio/wav';

const names = ['D4', 'A4', 'D5', 'G5', 'C6'];
const pitches = [60, 67, 72, 77, 82];

/** Concert pitches for the soprano. Zero supplies a silent two-second interval. */
function notes(...sequence: number[]): ArrayBuffer {
	const pcm = new Float32Array(sequence.length * 96000);
	sequence.forEach((midi, index) => {
		if (!midi) return;
		const step = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) / 48000;
		for (let i = 0; i < 94000; i++) pcm[index * 96000 + i] = 0.15 * Math.sin(step * i);
	});
	return encodeWavMono16(pcm, 48000);
}

test('retains named results, rejects a wrong retake and clears only the selected pitch', async ({ page }, info) => {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.goto('/spectrum');
	const name = page.getByLabel('Mouthpiece A name');
	await name.fill('Classic HR');
	/** Import a single take through the selected mouthpiece. */
	const load = (midi: number) => page.getByLabel('Audio file A').setInputFiles({
		name: 'sample.wav', mimeType: 'audio/wav', buffer: Buffer.from(notes(midi))
	});
	for (const [index, pitch] of pitches.entries()) {
		await page.getByRole('button', { name: names[index], exact: true }).click();
		await load(pitch);
		await expect(page.getByRole('button', { name: 'Play A' })).toBeVisible();
		if (index === 0) {
			await expect(page.getByRole('button', { name: 'Resume A' })).toBeVisible();
			await load(72);
			await expect(page.getByRole('alert')).toContainText('Heard D5');
			await expect(page.getByText(/D4 · 262 Hz/)).toBeVisible();
		}
	}
	await expect(page.getByText('Five-note average')).toBeVisible();
	await page.reload();
	await expect(name).toHaveValue('Classic HR');
	await expect(page.getByText('5/5')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Play A' })).toBeVisible();
	const csv = decodeURIComponent((await page.getByRole('link', { name: /Save CSV/ }).getAttribute('href'))!);
	expect(csv.split('\r\n').slice(1).map(line => line.split(',').slice(1, 3))).toEqual(names.map(n => ['"Classic HR"', n]));
	for (const width of [1360, 820, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: info.outputPath('guide-' + width + '.png'), fullPage: true });
	}
	await page.getByRole('button', { name: 'Tenor' }).click();
	await expect(name).toHaveValue('');
	await page.getByRole('button', { name: 'Soprano' }).click();
	await page.getByRole('button', { name: 'Clear A' }).click();
	await page.reload();
	await expect(page.getByText('4/5')).toBeVisible();
	await expect(page.getByText('Five-note average')).toHaveCount(0);
	await page.getByRole('button', { name: 'A4', exact: true }).click();
	await expect(page.getByText(/A4 · 392 Hz/)).toBeVisible();
});

test('gives the player time, corrects the octave and records five notes with one mic request', async ({ page }, info) => {
	requireRealtimeAudio(page);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await installAudioMock(page, { microphoneWav: notes(0, 0, 0, 72, ...pitches), trackMicrophoneStreams: true });
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByText('Play D4 when ready')).toBeVisible();
	await page.waitForTimeout(2300);
	await expect(page.getByText('Play D4 when ready')).toBeVisible();
	await expect(page.getByText(/Very quiet/)).toBeVisible({ timeout: 6000 });
	await expect(page.getByText(/Heard D5 · Play D4/)).toBeVisible();
	await expect(page.getByText('Play A4', { exact: true })).toBeVisible({ timeout: 6000 });
	await page.screenshot({ path: info.outputPath('prompt.png'), fullPage: true });
	await expect(page.getByText('Five-note average')).toBeVisible({ timeout: 15000 });
	await expect(page.getByRole('button', { name: 'D4', exact: true })).toHaveAttribute('aria-pressed', 'true');
	expect(await page.evaluate(() => (Reflect.get(window, '__mockMicTracks') as MediaStreamTrack[]).map(t => t.readyState))).toEqual(['ended']);
});

test('resumes a tenor set, keeps completed notes on cancel and restores them on reload', async ({ page }) => {
	requireRealtimeAudio(page);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await installAudioMock(page, { microphoneWav: notes(55, 0, 0) });
	await page.setViewportSize({ width: 320, height: 640 });
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Tenor' }).click();
	await page.getByLabel('Mouthpiece C name').fill('Tenor 7');
	await page.getByLabel('Audio file C').setInputFiles({
		name: 'tenor.wav', mimeType: 'audio/wav', buffer: Buffer.from(notes(48))
	});
	await page.getByRole('button', { name: 'Resume C' }).click();
	await expect(page.getByText('Play D5', { exact: true })).toBeInViewport({ timeout: 8000 });
	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.reload();
	await expect(page.getByLabel('Mouthpiece C name')).toHaveValue('Tenor 7');
	await expect(page.getByRole('button', { name: 'Resume C' })).toContainText('2/5');
	await expect(page.getByText(/D4 · 131 Hz/)).toBeVisible();
	await page.getByRole('button', { name: 'A4', exact: true }).click();
	await expect(page.getByText(/A4 · 196 Hz/)).toBeVisible();
});

test('signed-in results remain usable when replay storage becomes unavailable', async ({ signedInPage: page, testUser }) => {
	const traffic = watchCloudTraffic(page);
	/** A reload cancels requests in flight: let the sign-in sync and the outbox finish first. */
	const reload = async (): Promise<void> => {
		await traffic.quiet();
		await expectCloudWritesSettled(page, testUser);
		await page.reload();
	};
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	// Install before the first navigation. Block only the requested reload and
	// verify that the browser actually invoked the failing open.
	await page.addInitScript(() => {
		if (sessionStorage.getItem('block-spectrum') !== 'yes') return;
		const open = IDBFactory.prototype.open;
		IDBFactory.prototype.open = function (name, version) {
			if (name.startsWith('mankunku-spectrum-audio:')) {
				sessionStorage.setItem('block-spectrum', 'blocked');
				throw new DOMException('Storage blocked');
			}
			return open.call(this, name, version);
		};
	});
	await page.goto('/spectrum');
	await page.getByLabel('Mouthpiece B name').fill('Studio');
	await page.getByLabel('Audio file B').setInputFiles({
		name: 'studio.wav', mimeType: 'audio/wav', buffer: Buffer.from(notes(60))
	});
	await expect(page.getByRole('button', { name: 'Play B' })).toBeVisible();
	await expect(page.getByText(/Clips saved locally for this account/)).toBeVisible();
	await reload();
	await expect(page.getByRole('button', { name: 'Play B' })).toBeVisible();
	await page.evaluate(() => sessionStorage.setItem('block-spectrum', 'yes'));
	await reload();
	await expect.poll(() => page.evaluate(() => sessionStorage.getItem('block-spectrum'))).toBe('blocked');
	await expect(page.getByText(/Replay available only until you leave/)).toBeVisible();
	await expect(page.getByLabel('Mouthpiece B name')).toHaveValue('Studio');
	await expect(page.getByRole('button', { name: 'Play B' })).toHaveCount(0);
	await expect(page.getByText(/D4 · 262 Hz/)).toBeVisible();
	await expect(page.getByRole('link', { name: /Save CSV/ })).toBeVisible();
});
