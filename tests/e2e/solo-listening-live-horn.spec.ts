import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { HORN, openLiveHornLab, playLiveHornTake } from './fixtures/solo-live-horn';

// One take to a file: the released band's take is solo-listening-live-horn-released-band.spec.ts.
test('the piano answers a live horn that ends its phrases early', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(180_000);
	await openLiveHornLab(page);
	await page.getByTestId('lab-answer-lift').selectOption('16');

	// Two times through the blues: twenty-four bars, a phrase end in each.
	await page.getByTestId('lab-adaptive-loops').selectOption('2');
	const answering = await playLiveHornTake(page, 'lab-adapt-loops', 24);
	expect(answering.definition).toMatchObject({ soloistKeysVersion: 1, soloistAnswerLift: 16, totalBars: 24 });
	console.log(`phrase ends heard in bars ${answering.ends.map(end => end.windowBar + 1).join(', ')}; answered in bars ${[...new Set(answering.chords.flatMap(chord => chord.soloistAnswer ? [Math.floor(chord.absBeat / 4) + 1] : []))].join(', ')}`);
	// The band's own notes hide the horn in some bars. Most phrase ends are still heard while their bar sounds.
	expect(answering.ends.length).toBeGreaterThanOrEqual(8);
	for (const end of answering.ends) {
		expect(end.provisional).toBe(true);
		expect(end.feature.barIndex).toBe(end.windowBar + 1);
		expect(end.feature.release!.midi).toBe(HORN);
		// The horn stops about a beat and a fifth into the bar.
		expect(end.feature.release!.beat).toBeGreaterThan(0.6);
		expect(end.feature.release!.beat).toBeLessThan(2.4);
	}
	const answers = answering.chords.filter(chord => chord.soloistAnswer);
	expect(answers.length).toBeGreaterThanOrEqual(1);
	for (const chord of answers) {
		const bar = Math.floor(chord.absBeat / 4);
		expect(chord.absBeat - bar * 4).toBeLessThan(2.5);
		expect(chord.soloistAnswer).toMatchObject({ fromBar: bar - 1, heardMidi: HORN });
		expect(answering.ends.map(end => end.windowBar)).toContain(bar - 1);
	}
	const answeredBars = new Set(answers.map(chord => Math.floor(chord.absBeat / 4)));
	await expect(page.getByTestId('lab-phrase-ends')).toContainText(
		`${answering.ends.length} phrase ends heard in time · ${answeredBars.size} answered`);
	await expect(page.getByTestId('lab-phrase-ends')).toContainText('on your ');
	await expect(page.getByTestId('lab-ensemble-scope')).toContainText('answers the end of a phrase');
});
