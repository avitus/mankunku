import { readFile } from 'node:fs/promises';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import type { RollingBackingDispatch } from '../../src/lib/audio/backing-rolling-renderer';

test('marks ascending and descending bass outlines in the full Ballad arrangement', async ({ page }, info) => {
 requireRealtimeAudio(page);
 test.setTimeout(280_000);
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption(info.project.name === 'webkit' ? 'organ' : 'piano');
 await page.getByTestId('listening-ballad-outline').click();
 await expect(page.getByTestId('listening-style')).toHaveValue('ballad');
 const label = (bar: number) => page.locator(`text[data-marker-id="listening-cue-${bar}"]`);
 await expect(page.getByTestId('listening-cue').filter({ visible: true })).toContainText('Bar 10');
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing', {timeout: 90_000});
 for (const bar of [10, 19, 94]) {
  await expect(page.locator(`[data-testid="musician-bass"][data-bar-index="${bar - 1}"]`))
   .toContainText(bar === 19 ? 'Descend through the chord' : 'Climb through the chord', {timeout: 180_000});
  await expect(label(bar)).toHaveText(bar === 19 ? 'G–D–B ↓' : 'G–B–D ↑');
  if (bar === 10) {
   await expect(label(19)).toHaveText('G–D–B ↓');
   await page.getByTestId('listening-score').screenshot({path: info.outputPath('marked-score.png')});
  }
 }
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete', {timeout: 80_000});
 await page.locator('details.take-notes > summary').click();
 const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('listening-export').click()]);
 const path = (await download.path())!;
 const take = JSON.parse(await readFile(path, 'utf8')).playback;
 expect(take.musicalityRelease).toEqual(CURRENT_MUSICALITY_RELEASE);
 expectEveryBarCommittedWithLead(take, 96);
 await expectAudibleListeningOutput(page, take.generated);
 expect(take.provenance.dispatches.every((d: RollingBackingDispatch) => d.status === 'played')).toBe(true);
 const generated: GeneratedBacking = take.generated;
 const outlines = generated.bassEvents.filter(note => note.balladOutline);
 expect(outlines.map(note => Math.floor(note.absBeat / 4) + 1)).toEqual([10, 19, 94]);
 for (const note of outlines) {
  const start = note.absBeat - 3;
  const throughLanding = generated.bassEvents.filter(e => e.absBeat >= start && e.absBeat <= start + 4);
  expect(throughLanding.map(e => e.absBeat - start)).toEqual([0, 2, 3, 4]);
  expect(throughLanding.map(e => e.midi)).toEqual(start === 18 * 4 ? [43, 38, 35, 36] : [43, 47, 50, 48]);
 }
 await info.attach('ballad-outline-take', { path, contentType: 'application/json' });
});
