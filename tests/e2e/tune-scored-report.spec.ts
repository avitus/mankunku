import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedTunes, seedUserLicks } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { jamTune } from './fixtures/tune-jam';
import { setTuneTempo } from './fixtures/tune-setup';
import { renderSyntheticSax } from '../../src/lib/musicality/synthetic-sax';
import { encodeWavMono16 } from '../../src/lib/audio/wav';

test('a microphone take reaches the chorus comparison and keyboard practice queue', async ({ page }, info) => {
	requireRealtimeAudio(page);
	test.setTimeout(85_000);
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [jamTune]);
	const pitches = [60, 64, 67, 64];
	await seedUserLicks(page, [{
		id: 'major-lick', name: 'Major turn', timeSignature: [4, 4], key: 'C',
		notes: pitches.map((pitch, i) => ({ pitch, duration: [1, 4], offset: [i, 4] })),
		harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian',
			startOffset: [0, 1], duration: [1, 1], symbol: 'CΔ7' }],
		difficulty: { level: 20, pitchComplexity: 20, rhythmComplexity: 20, lengthBars: 1 },
		category: 'major-chord', tags: ['practice'], source: 'user-entered'
	}]);
	await seedStorage(page, {
		'lick-practice-progress': { 'major-lick': { C: { passCount: 1, currentTempo: 240, lastPracticedAt: 1 } } },
		'tune-practice-choruses': 2
	});
	// Only the mic signal is synthetic. Let the app detect and score both choruses.
	const sax = renderSyntheticSax(Array.from({ length: 48 }, (_, beat) => ({
		beat, beats: 0.8, midi: pitches[beat % pitches.length]
	})), 24_000);
	await installAudioMock(page, { microphoneWav: encodeWavMono16(sax, 24_000) });
	await stubCdnInstrumentSamples(page);
	await page.goto('/tunes/e2e-jam?licks=1');
	await page.getByRole('combobox', { name: 'Practice mode' }).selectOption({ label: 'Play for points' });
	await setTuneTempo(page, 120);
	for (const name of ['Head', 'Outro']) await page.getByRole('switch', { name, exact: true }).click();
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(page.getByTestId('tune-chord-chart')).toBeVisible({ timeout: 25_000 });
	const report = page.getByTestId('tune-practice-report');
	await expect(report).toBeVisible({ timeout: 45_000 });
	const spots = report.locator('.tr-take[data-accuracy-tier]');
	await expect(spots).toHaveCount(2);
	await expect(report.locator('.tr-footer button')).toHaveCount(0);
	await page.screenshot({ path: info.outputPath('scored-desktop.png') });
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(spots.first()).toBeInViewport();
	await expect(report.getByRole('button', { name: 'Whole tune' })).toBeInViewport();
	await page.screenshot({ path: info.outputPath('scored-mobile.png'), fullPage: true });
	await spots.first().press('Enter');
	const add = report.getByRole('button', { name: /Practice this spot/ });
	const retry = report.locator('.tr-footer').getByRole('button', { name: 'Practice 1 selected spot', exact: true });
	await expect(add).toBeVisible();
	await expect(report.locator('.tr-footer button')).toHaveCount(0);
	await add.press('Enter');
	await expect(retry).toBeVisible();
	await report.getByRole('button', { name: /Added to practice/ }).press('Enter');
	await expect(report.locator('.tr-footer button')).toHaveCount(0);
});
