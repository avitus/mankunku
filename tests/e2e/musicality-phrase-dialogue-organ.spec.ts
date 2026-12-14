/**
 * The organ take of the phrase-dialogue check. These takes were one file,
 * musicality-phrase-dialogue.spec.ts, until 2026-12-13. CI hands whole spec
 * files to its nodes and a browser plays a file's takes one after another, so
 * that file kept a node busy for 5 minutes. Add a new file rather than growing
 * one.
 */
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { readFile } from 'node:fs/promises';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';

// The piano take is in musicality-phrase-dialogue.spec.ts.
for(const keyboard of ['organ'] as ('piano'|'organ')[])test(`0.15 full Blues with ${keyboard} sounds all three dialogue gestures and shows their actual live decisions`,async({page})=>{
 requireRealtimeAudio(page);
 test.setTimeout(240_000);
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality?view=studio');
 await expect(page.getByTestId('musicality-release')).toContainText(CURRENT_MUSICALITY_RELEASE.version);
 await page.getByTestId('listening-keyboard').selectOption(keyboard);
 const seed = keyboard === 'piano' ? 338 : 111;
 await page.addInitScript(seed=>{const random=crypto.getRandomValues.bind(crypto);crypto.getRandomValues=((array:ArrayBufferView<ArrayBuffer>)=>{if(array instanceof Uint32Array&&array.length===1){array[0]=seed;return array;}return random(array);}) as typeof crypto.getRandomValues;}, seed);
 await page.reload();
 await page.getByTestId('listening-key').selectOption(keyboard === 'piano' ? 'D' : 'Eb');
 await page.getByTestId('listening-keyboard').selectOption(keyboard);
 await page.getByTestId('listening-style').selectOption('swing');
 await page.getByTestId('listening-tempo').fill('140');
 await page.getByTestId('listening-choruses').selectOption('2');
 await expect(page.getByTestId('listening-keyboard')).toHaveValue(keyboard);
 await expect(page.getByTestId('listening-style')).toHaveValue('swing');
 await expect(page.getByTestId('listening-tempo')).toHaveValue('140');
 await expect(page.getByTestId('listening-choruses')).toHaveValue('2');
 await expect(page.getByTestId('listening-stop')).toHaveCount(0);
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing',{timeout:90_000});
 await expect(page.getByTestId('listening-release-example')).toBeDisabled();
 const observed=await page.evaluate((keyboard)=>new Promise<{labels:string[];peaks:number[]}>(resolve=>{
  const labels=new Set<string>(),peaks=[-60,-60,-60,-60];
  const timer=setInterval(()=>{
   for(const instrument of ['bass','piano','drums']){
    const label=document.querySelector(`[data-testid="musician-${instrument}"] h4`)?.textContent;
    if(label)labels.add(label);
   }
   for(const [i,label] of ['Bass',keyboard==='organ'?'Organ':'Piano','Drums','Backing'].entries()){
    const db=Number(document.querySelector(`[role="meter"][aria-label="${label} audio signal"]`)?.getAttribute('aria-valuenow')??-60);
    if(Number.isFinite(db))peaks[i]=Math.max(peaks[i],db);
   }
   if(!document.querySelector('[data-testid="listening-stop"]')){clearInterval(timer);resolve({labels:[...labels],peaks});}
  },250);
 }),keyboard);

 for(const peak of observed.peaks)expect(peak).toBeGreaterThan(-46);
 // This tap is before the shared output limiter; audio-mixer.spec.ts pins its ceiling.
 await page.locator('details.take-notes > summary').click();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('listening-export').click()]);
 const path=(await download.path())!;
 const take=JSON.parse(await readFile(path,'utf8'));
 await test.info().attach('phrase-dialogue-performed-take',{path,contentType:'application/json'});
 await test.info().attach('phrase-dialogue-live-evidence',{body:JSON.stringify(observed,null,2),contentType:'application/json'});
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete');
 expect(take.playback.musicalityRelease.version).toBe(CURRENT_MUSICALITY_RELEASE.version);
 expect(take.playback.params.performanceEnergySeed).toBe(seed);
 expect(take.playback.provenance.committedBars).toBe(52);
 expect(take.playback.provenance.dispatches.every((d:{status:string})=>d.status==='played')).toBe(true);
 for(const label of ['Carry the bass idea','Fourth-stack color','Snare → kick answer'])expect(observed.labels).toContain(label);
 const generated=take.playback.generated as GeneratedBacking;
 for(const [key,card,label] of [['bassEvents','bass','Carry the bass idea'],['compEvents','piano','Fourth-stack color'],['drumEvents','drums','Snare → kick answer']] as const){
  const event=generated[key].find(e=>e.phraseDialogue);expect(event).toBeTruthy();
  await page.getByTestId('listening-review').fill(String(Math.floor(event!.absBeat/4)));
  await expect(page.getByTestId(`musician-${card}`)).toContainText(label);
 }
 await page.screenshot({path:test.info().outputPath('phrase-dialogue-review.png'),fullPage:true});
});
