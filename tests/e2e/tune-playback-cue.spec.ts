import { test, expect } from './fixtures/test';
import { seedStorage, seedTunes, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { audibleSample, installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { observeListeningOutput } from './fixtures/listening-output';
import { jamTune } from './fixtures/tune-jam';

const pickup = {
	...jamTune,
	title: 'An unusually long title that wraps on a narrow music stand',
	sections: [
		{ label: '', bars: 1, notes: [{ pitch: 55, duration: [1, 4], offset: [3, 4] }], harmony: [] },
		...jamTune.sections
	]
};

for (const [width, theme] of [[390, 'light'], [1440, 'dark']] as const) {
	test(`pickup enters after count-in without moving the cue or staff at ${width}px`, async ({ page }, info) => {
		requireRealtimeAudio(page);
		test.setTimeout(90_000);
		await page.setViewportSize({ width, height: 900 });
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, theme, defaultTempo: 100 },
			'tune-melody-enabled': true, 'tune-metronome-enabled': true,
			'tour-state': TOUR_DISMISSED
		});
		await seedTunes(page, [pickup]);
		await installAudioMock(page);
		await observeListeningOutput(page);
		await stubCdnInstrumentSamples(page, audibleSample());
		const positions: number[][] = [];
		// Two takes in one test, against the README's one take to a test, on
		// purpose: the last assertion compares where the cue and the staff sit
		// on the tune desk with where they sit in practice, the cue is on
		// screen only while a take plays, and each take is stopped at bar 1,
		// after about five seconds of audio.
		for (const practice of [false, true]) {
			if (practice) await page.goto('/tunes/e2e-jam?licks=1');
			else await page.goto('/tunes/e2e-jam');
			await page.getByRole('button', { name: 'Play', exact: true }).click();
			const cue = page.locator('.td-status strong');
			await expect(cue).toHaveText('Count-in', { timeout: 20_000 });
			await expect(cue).toHaveCSS('font-size', '14px');
			const staff = page.locator('.td-score-well svg .abcjs-staff-wrapper').first();
			await expect(staff).toBeVisible();
			/** Record the top edge of the cue text and of the first staff, for the comparison at the end of the test. */
			const position = async () => {
				positions.push([(await cue.boundingBox())!.y, (await staff.boundingBox())!.y]);
			};
			await position();
			/** The highest level the listening-output observer has read since the page loaded or the test last zeroed it. */
			const peak = () => page.evaluate(() =>
				(window as unknown as { __listeningOutput: { peak: number } }).__listeningOutput.peak);
			await expect.poll(peak, { timeout: 3500, intervals: [50] }).toBeGreaterThan(0.0001);
			await expect(cue).toHaveText('Count-in');
			await expect.poll(() => cue.textContent(), { timeout: 12000, intervals: [50] }).toContain('Head · Pickup');
			await page.evaluate(() => {
				(window as unknown as { __listeningOutput: { peak: number } }).__listeningOutput.peak = 0;
			});
			await expect(cue).toHaveText('Head · Bar 1');
			expect(await peak()).toBeGreaterThan(0.0001);
			await position();
			await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeInViewport();
			await expect(page.locator('.sd-title h1')).toHaveText(pickup.title);
			expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
			await page.screenshot({ path: info.outputPath(`pickup-${width}-${practice}.png`) });
			await page.getByRole('button', { name: 'Stop', exact: true }).click();
		}
		for (const i of [0, 1]) {
			const values = positions.map(p => p[i]);
			expect(Math.max(...values) - Math.min(...values), JSON.stringify(positions)).toBeLessThanOrEqual(1);
		}
	});
}
