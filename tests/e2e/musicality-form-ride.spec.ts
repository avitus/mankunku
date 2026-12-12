import { audibleSample, stubCdnInstrumentSamples } from './fixtures/audio';
import { readFile } from 'node:fs/promises';
import { BACKING_PANS } from '../../src/lib/audio/backing-mix';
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
 // Tap the dedicated ride bus before the drum sum. The master also contains
 // organ and bass, which can keep a bar audible when the ride is silent.
 expect(Object.values(BACKING_PANS).filter(pan => pan === BACKING_PANS.ride)).toHaveLength(1);
 await page.addInitScript(ridePan => {
  const peaks: number[] = [];
  Object.assign(window, { __ridePeaks: peaks });
  const connect = StereoPannerNode.prototype.connect;
  const observed = new WeakSet<StereoPannerNode>();
  Object.defineProperty(StereoPannerNode.prototype, 'connect', {
   configurable: true, writable: true,
   value(this: StereoPannerNode, ...args: unknown[]) {
    const result = Reflect.apply(connect, this, args);
    if (this.context instanceof AudioContext && this.pan.value === Math.fround(ridePan) && !observed.has(this)) {
     observed.add(this);
     const meter = this.context.createAnalyser();
     Reflect.apply(connect, this, [meter]);
     const samples = new Float32Array(meter.fftSize);
     const timer = setInterval(() => {
      const position = document.querySelector('[data-testid="listening-position"]');
      const status = position?.querySelector('[data-testid="listening-status"]')?.textContent;
      if (status === 'Take complete' || this.context.state === 'closed') clearInterval(timer);
      const bar = position?.getAttribute('data-bar-index');
      if (!bar || status !== 'Playing') return;
      meter.getFloatTimeDomainData(samples);
      let peak = peaks[Number(bar)] ?? 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      peaks[Number(bar)] = peak;
     }, 50);
    }
    return result;
   }
  });
 }, BACKING_PANS.ride);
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
 const ridePeaks = await page.evaluate(() => (window as unknown as { __ridePeaks: number[] }).__ridePeaks);
 const rideBars = new Set(generated.drumEvents.filter(hit => hit.drum === 'ride').map(hit => Math.floor(hit.absBeat / 4)));
 for (const bar of rideBars) expect(ridePeaks[bar] ?? 0, `Ride output in bar ${bar + 1}`).toBeGreaterThan(0.001);
 for(let i=0;i<36;i++){
  const voice=i<6 || (i>=16 && i<24) ? 'ride' : 'hihat';
  expect(generated.drumEvents.some(hit=>Math.floor(hit.absBeat/4)===i && hit.role==='timekeeping' && hit.drum===voice)).toBe(true);
 }
});
