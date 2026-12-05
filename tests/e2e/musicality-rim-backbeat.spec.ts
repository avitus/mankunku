import { readFile } from 'node:fs/promises';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import type { RollingBackingDispatch } from '../../src/lib/audio/backing-rolling-renderer';

test('marks and plays a three-bar rim backbeat and its return during Rhythm Changes', async ({ page }, info) => {
 requireRealtimeAudio(page);
 test.setTimeout(280_000);
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption(info.project.name === 'webkit' ? 'organ' : 'piano');
 await page.getByTestId('listening-rim-backbeat').click();
 await expect(page.getByTestId('listening-style')).toHaveValue('straight');
 const label = (bar: number) => page.locator(`text[data-marker-id="listening-cue-${bar}"]`);
 await expect(page.getByTestId('listening-cue').filter({ visible: true })).toContainText('Solo 1 · Bar 10');
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing', {timeout: 90_000});
 for (const bar of [42, 43, 44, 58]) {
  await expect(page.locator(`[data-testid="musician-drums"][data-bar-index="${bar - 1}"]`))
   .toContainText('Mark two and four on the rim', {timeout: 155_000});
  await expect(label(bar)).toHaveText('Rim 2 & 4');
  if (bar === 42) {
   await expect(label(45)).toHaveText('Pair ends');
   await page.getByTestId('listening-score').screenshot({path: info.outputPath('marked-score.png')});
  }
 }
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete', {timeout: 80_000});
 await page.locator('details.take-notes > summary').click();
 const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('listening-export').click()]);
 const path = (await download.path())!;
 const take = JSON.parse(await readFile(path, 'utf8')).playback;
 expectEveryBarCommittedWithLead(take, 96);
 await expectAudibleListeningOutput(page, take.generated);
 expect(take.provenance.dispatches.every((d: RollingBackingDispatch) => d.status === 'played')).toBe(true);
 const generated: GeneratedBacking = take.generated;
 const passages = generated.ensembleDevelopment!.drumPhrases.filter(bar => bar.commentary.sourceId === 'rim-backbeat');
 expect(passages.map(bar => bar.barIndex + 1)).toEqual([42, 43, 44, 58]);
 for (const { barIndex } of passages) {
  const hits = generated.drumEvents.filter(e => Math.floor(e.absBeat / 4) === barIndex);
  expect(hits.filter(e => e.drum === 'crossstick').map(e => e.absBeat % 4)).toEqual([1, 3]);
  expect(hits.filter(e => e.drum === 'ride').length).toBeGreaterThanOrEqual(4);
 }
 await info.attach('rim-backbeat-take', { path, contentType: 'application/json' });
});
