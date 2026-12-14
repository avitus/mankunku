import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { openLiveHornLab, playLiveHornTake } from './fixtures/solo-live-horn';

// One take to a file: the answering band's take is solo-listening-live-horn.spec.ts.
test('a live horn gets the released band when the piano is asked not to answer', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(120_000);
	await openLiveHornLab(page);

	// The same horn with the box cleared: the released band, told nothing about where a phrase ended.
	await page.getByTestId('lab-answering').uncheck();
	await expect(page.getByTestId('lab-answer-lift')).toBeDisabled();
	const released = await playLiveHornTake(page, 'lab-adapt', 12);
	console.log(`horn heard in bars ${released.heardBars.map(bar => bar + 1).join(', ')}`);
	// Every check below is an absence, which a horn that never sounded would pass too.
	expect(released.heardBars.length).toBeGreaterThanOrEqual(4);
	expect(released.definition.soloistKeysVersion).toBeUndefined();
	expect(released.definition.soloistAnswerLift).toBeUndefined();
	expect(released.ends).toEqual([]);
	expect(released.chords.filter(chord => chord.soloistAnswer)).toEqual([]);
	await expect(page.getByTestId('lab-phrase-ends')).toHaveCount(0);
});
