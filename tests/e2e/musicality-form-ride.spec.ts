import { audibleSample, stubCdnInstrumentSamples } from './fixtures/audio';
import { readFile } from 'node:fs/promises';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';

test('plays the marked key arrival and bridge cymbal changes through the full guide', async ({page}, info) => {
 requireRealtimeAudio(page);
 test.setTimeout(310_000);
 // Use bounded PCM samples for the long organ take on Linux WebKit.
 // Keep the real sampler, drum kit, output measurements and timing checks.
 if (info.project.name === 'webkit' && process.platform === 'linux') {
  await stubCdnInstrumentSamples(page, audibleSample(), audibleSample(1, 110), audibleSample(1, 330));
 }
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption(info.project.name === 'webkit' ? 'organ' : 'piano');
 await page.getByTestId('listening-ride-form').click();
 for(const [bar,note] of [[7,'Hat at Cmaj7'],[17,'Ride at bridge'],[25,'Hat back']] as const){
  await expect(page.locator(`text[data-marker-id="listening-cue-${bar}"]`)).toHaveText(note);
 }
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing',{timeout:90_000});
 // Observe the full take in the page, as in the WebKit playback budget tests.
 await page.waitForFunction(() => !document.querySelector('[data-testid="listening-stop"]'),
  undefined, { polling: 250, timeout: 210_000 });
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete');
 await page.locator('details.take-notes > summary').click();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('listening-export').click()]);
 const take=JSON.parse(await readFile((await download.path())!,'utf8')).playback;
 expect(take.musicalityRelease).toEqual(CURRENT_MUSICALITY_RELEASE);
 expectEveryBarCommittedWithLead(take,108);
 await expectAudibleListeningOutput(page,take.generated);
 expect(take.provenance.dispatches.every((group:{status:string})=>group.status==='played')).toBe(true);
 const generated:GeneratedBacking=take.generated;
 for(let i=0;i<36;i++){
  const voice=i<6 || (i>=16 && i<24) ? 'ride' : 'hihat';
  expect(generated.drumEvents.some(hit=>Math.floor(hit.absBeat/4)===i && hit.role==='timekeeping' && hit.drum===voice)).toBe(true);
 }
});
