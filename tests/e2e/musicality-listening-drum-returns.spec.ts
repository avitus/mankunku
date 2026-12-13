/**
 * The takes in which the drum phrase returns after its reply. These takes were
 * in musicality-listening-returns.spec.ts until 2026-12-13. CI hands whole spec
 * files to its nodes and a browser plays a file's takes one after another, so
 * that file kept a node busy for 5 minutes. Add a new file rather than growing
 * one.
 */
import { test, expect } from './fixtures/test';
import { seedTunes } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { WHEN_THE_SAINTS } from '../fixtures/tunes/when-the-saints';
import { setup, exportTake, causalProvenance, assertNoMicrophone, soundingBar, assertDecisionClock } from './fixtures/musicality-listening';

// The returning-head and Bossa chord-target takes are in musicality-listening-returns.spec.ts.
for (const style of ['swing', 'straight'] as const) {
	test(`${style} keeps the piano out while the actual drum phrase returns after its reply`, async ({ page }) => {
		test.setTimeout(55_000);
		await seedTunes(page, [WHEN_THE_SAINTS]);
		// The bar after this reply already has a silent piano part.
		await setup(page, 14);
		await page.getByTestId('listening-tune').selectOption('ls-when-the-saints');
		await page.getByTestId('listening-key').selectOption('G');
		await page.getByTestId('listening-style').selectOption(style);
		await page.getByTestId('listening-tempo').fill('140');
		requireRealtimeAudio(page);
		await page.getByTestId('listening-play').click();
		await expect.poll(() => soundingBar(page), { timeout: 45_000 }).toBe(18);
		const piano = page.getByTestId('musician-piano');
		await expect(piano).toContainText('No new chord attack');
		await expect(piano).toContainText('Comping decision: ensemble silence');
		await expect(piano).not.toContainText('Leave a breath while the drum phrase returns');
		await assertDecisionClock(page, undefined, 140);
		const take = await exportTake(page);
		causalProvenance(take.playback);
		const generated = take.playback.generated!;
		const recovery = generated.ensembleDevelopment!.pianoRecoveries!.find(entry => entry.barIndex === 18)!;
		expect(recovery).toMatchObject({
			barIndex: 18, action: 'none', reason: 'already_silent', originalMaxAttacks: 0, effectiveMaxAttacks: 0,
			source: { barIndex: 17 }, returningDrums: { motifId: 'drum-motif:16:16', sourceBar: 16 }, acceptedAttacks: []
		});
		const answer = generated.ensembleDevelopment!.pianoAnswers!.find(entry => entry.barIndex === 17)!;
		expect(answer.source.barIndex).toBe(16);
		expect(answer.source.hits.map(hit => hit.absBeat)).toEqual([64.5, 66.5]);
		for (const hit of answer.source.hits) expect(generated.drumEvents).toContainEqual(hit);
		expect(recovery.source.attack).toEqual(answer.attack);
		expect(generated.compEvents).toContainEqual(recovery.source.attack);
		expect(recovery.source.attack.absBeat).toBe(69.5);
		expect(generated.compEvents.filter(event => Math.floor(event.absBeat / 4) === 18)).toEqual([]);
		expect(recovery.returningDrums!.hits.map(hit => [hit.absBeat, hit.drum])).toEqual([[73.5, 'snare'], [75.5, 'snare']]);
		for (const hit of recovery.returningDrums!.hits) expect(generated.drumEvents).toContainEqual(hit);
		await page.getByTestId('listening-stop').click();
		await assertNoMicrophone(page);
	});
}
