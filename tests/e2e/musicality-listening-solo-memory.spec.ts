import { test, expect } from './fixtures/test';
import { seedTunes } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { WHEN_THE_SAINTS } from '../fixtures/tunes/when-the-saints';
import { setup, exportTake, assertCommittedPrefix, assertNoMicrophone, sourceStarts, assertDecisionClock, recordBars, barShown } from './fixtures/musicality-listening';

for (const style of ['swing', 'straight']) {
	test(`${style} displaces the played piano cell within its solo phrase and preserves its review evidence`, async ({ page }) => {
		test.setTimeout(95_000);
		await seedTunes(page, [WHEN_THE_SAINTS]);
		await setup(page, 1);
		await page.getByTestId('listening-tune').selectOption('ls-when-the-saints');
		await page.getByTestId('listening-key').selectOption('C');
		await page.getByTestId('listening-style').selectOption(style);
		await page.getByTestId('listening-tempo').fill('120');
		await recordBars(page);
		requireRealtimeAudio(page);
		await page.getByTestId('listening-play').click();
		await barShown(page, 24, 65_000);
		const source = await exportTake(page);
		const sourceEvents = source.playback.generated!.compEvents.filter(event => Math.floor(event.absBeat / 4) === 24);
		// Common tones can split one chord onset across two separately gated voices.
		expect([...new Set(sourceEvents.map(event => event.absBeat))]).toEqual([97.5, 98.5]);
		const statement = source.playback.generated!.ensembleDevelopment!.pianoMotifs!.find(motif => motif.barIndex === 24)!;
		expect(statement).toMatchObject({ transform: 'statement', sourceFigureId: 'offbeat-hold' });
		expect(statement.motifId).toBeTruthy();
		await barShown(page, 26, 14_000, { piano: ['Shift the comping idea'] });
		const piano = page.getByTestId('musician-piano');
		await assertDecisionClock(page, 120);
		const displaced = await exportTake(page);
		assertCommittedPrefix(source.playback, displaced.playback);
		const generated = displaced.playback.generated!;
		const trace = generated.ensembleDevelopment!.pianoMotifs!.find(motif => motif.barIndex === 26)!;
		expect(trace).toMatchObject({ motifId: statement.motifId, sourceFigureId: statement.sourceFigureId, transform: 'displace', displacementBeats: -0.5 });
		expect(generated.compEvents.filter(event => Math.floor(event.absBeat / 4) === 26).map(event => event.absBeat)).toEqual([105, 106]);
		await page.getByTestId('listening-stop').click();
		const stopped = await exportTake(page);
		const starts = await sourceStarts(page);
		const review = page.getByRole('slider', { name: 'Review scheduled notes without audio', exact: true });
		await review.fill('24');
		await expect(piano).toContainText('Development: statement');
		await review.fill('26');
		await expect(piano).toContainText('Shift the comping idea');
		const reviewed = await exportTake(page);
		expect(reviewed.playback).toEqual(stopped.playback);
		expect(reviewed.review?.barIndex).toBe(26);
		expect(await sourceStarts(page)).toBe(starts);
		await assertNoMicrophone(page);
	});
}

// The Blues bass-approach takes are in musicality-listening-bass-approach.spec.ts.
