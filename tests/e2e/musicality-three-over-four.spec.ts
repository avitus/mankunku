import { readFile } from 'node:fs/promises';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import type { RollingBackingDispatch } from '../../src/lib/audio/backing-rolling-renderer';

test('plays two marked three-over-four ride passages in a complete Straight performance', async ({ page }, info) => {
 requireRealtimeAudio(page);
 test.setTimeout(280_000);
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption(info.project.name === 'webkit' ? 'organ' : 'piano');
 await page.getByTestId('listening-three-over-four').click();
 await expect(page.getByTestId('listening-style')).toHaveValue('straight');
 const label = (bar: number) => page.locator(`text[data-marker-id="listening-cue-${bar}"]`);
 await expect(page.getByTestId('listening-cue').filter({ visible: true })).toContainText('Solo 1 · Bar 18–19');
 // Capture the engraved guide before starting the real-time audio clock.
 await expect(label(50)).toHaveText('Ride in 3');
 await expect(label(52)).toHaveText('Back to 4');
 await page.getByTestId('listening-score').screenshot({path: info.outputPath('marked-score.png')});
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing', {timeout: 90_000});
 for (const bar of [50, 51, 58, 59]) {
  await expect(page.locator(`[data-testid="musician-drums"][data-bar-index="${bar - 1}"]`))
   .toContainText('Play three across four', {timeout: 155_000});
  await expect(label(bar)).toHaveText('Ride in 3');
 }
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete', {timeout: 80_000});
 await page.locator('details.take-notes > summary').click();
 const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('listening-export').click()]);
 const path = (await download.path())!;
 const take = JSON.parse(await readFile(path, 'utf8')).playback;
 expect(take.musicalityRelease).toEqual(CURRENT_MUSICALITY_RELEASE);
 const lead = expectEveryBarCommittedWithLead(take, 96);
 await expectAudibleListeningOutput(page, take.generated);
 expect(take.provenance.dispatches.every((d: RollingBackingDispatch) => d.status === 'played')).toBe(true);
 const generated: GeneratedBacking = take.generated;
 const passages = generated.ensembleDevelopment!.drumPhrases.filter(bar => bar.ride.mode === 'three-over-four');
 expect(passages.map(bar => bar.barIndex + 1)).toEqual([50, 51, 58, 59]);
 for (const { barIndex } of passages) {
  const hits = generated.drumEvents.filter(e => Math.floor(e.absBeat / 4) === barIndex);
  const ride = hits.filter(hit => hit.drum === 'ride');
  expect(ride).toHaveLength(3);
  for (const [i, hit] of ride.entries()) expect(hit.absBeat - barIndex * 4).toBeCloseTo(i * 4 / 3, 9);
  const walking = generated.bassEvents.filter(note => Math.floor(note.absBeat / 4) === barIndex && Number.isInteger(note.absBeat));
  expect(walking.map(note => note.absBeat % 4)).toEqual([0, 1, 2, 3]);
 }
 console.log(`All ${take.provenance.dispatches.length} dispatch groups played. Minimum lead ${Math.round(lead * 1000)} ms.`);
 await info.attach('three-over-four-take', { path, contentType: 'application/json' });
});
