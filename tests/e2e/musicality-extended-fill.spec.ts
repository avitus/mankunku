import { readFile } from 'node:fs/promises';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';

test('plays the full-bar drum fills and lands on the bridge and returning head', async ({ page }, info) => {
 requireRealtimeAudio(page);
 test.setTimeout(310_000);
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption(info.project.name === 'webkit' ? 'organ' : 'piano');
 await page.getByTestId('listening-extended-fill').click();
 for (const [bar, note] of [[51, 'Walk four'], [52, 'Fill in 3'], [53, 'Bridge'], [72, 'Fill in 3']] as const) {
  await expect(page.locator(`text[data-marker-id="listening-cue-${bar}"]`)).toHaveText(note);
 }
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing', { timeout: 90_000 });
 for (const bar of [52, 72]) {
  await expect(page.locator(`[data-testid="musician-drums"][data-bar-index="${bar - 1}"]`))
   .toContainText('Fill in three over walking four', { timeout: 145_000 });
 }
 await expect(page.locator('text[data-marker-id="listening-cue-73"]')).toHaveText('Head back');
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete', { timeout: 210_000 });
 await page.locator('details.take-notes > summary').click();
 const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('listening-export').click()]);
 const take = JSON.parse(await readFile((await download.path())!, 'utf8')).playback;
 expect(take.musicalityRelease).toEqual(CURRENT_MUSICALITY_RELEASE);
 expectEveryBarCommittedWithLead(take, 108);
 await expectAudibleListeningOutput(page, take.generated);
 expect(take.provenance.dispatches.every((group: { status: string }) => group.status === 'played')).toBe(true);
 // A very hot kick can cover all four bass notes even when every dispatch is correct.
 const barPower = await page.evaluate(() =>
  (window as unknown as { __listeningOutput: { barPower: { sum: number; windows: number }[] } }).__listeningOutput.barPower);
 const meanPower = (index: number) => barPower[index].sum / barPower[index].windows;
 const liftDb = 10 * Math.log10(meanPower(51) / meanPower(50));
 expect(liftDb, 'bar 52 full-mix lift over the preceding walking bar').toBeLessThan(11);
 console.log(`Bridge fill level relative to bar 51: ${liftDb.toFixed(1)} dB`);
 const generated: GeneratedBacking = take.generated;
 for (const number of [52, 72]) {
  const firstBeat = (number - 1) * 4;
  const strokes = generated.drumEvents.filter(hit => hit.role === 'commentary' &&
   hit.absBeat >= firstBeat && hit.absBeat < firstBeat + 4);
  expect(strokes.map(hit => hit.drum)).toEqual(['snare', 'kick', 'snare']);
  strokes.forEach((hit, i) => expect(hit.absBeat - firstBeat).toBeCloseTo(i * 4 / 3, 8));
  const bass = generated.bassEvents.find(note => note.absBeat === firstBeat + 4);
  expect(bass).toBeDefined();
  expect(generated.drumEvents.filter(hit => hit.role === 'accent' && hit.time === bass!.time)
   .map(hit => hit.drum).sort()).toEqual(['crash', 'kick']);
 }
});
