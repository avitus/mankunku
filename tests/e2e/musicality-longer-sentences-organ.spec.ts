/**
 * The organ take of the longer-sentences check. These takes were one file,
 * musicality-longer-sentences.spec.ts, until 2026-12-13. CI hands whole spec
 * files to its nodes and a browser plays a file's takes one after another, so
 * that file kept a node busy for 5 minutes. Add a new file rather than growing
 * one.
 */
import { observeListeningOutput, expectAudibleListeningOutput } from './fixtures/listening-output';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { readFile } from 'node:fs/promises';
import { expectEveryBarCommittedWithLead } from './fixtures/rolling-lead';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';

// The piano take is in musicality-longer-sentences.spec.ts.
for(const keyboard of ['organ'] as ('piano'|'organ')[])test(`0.17 full Blues develops longer sentences with ${keyboard}`,async({page})=>{
 requireRealtimeAudio(page);test.setTimeout(240_000);
 await observeListeningOutput(page);
 await seedOnboardedAnonymous(page);await page.goto('/musicality?view=studio');
 await expect(page.getByTestId('musicality-release')).toContainText(CURRENT_MUSICALITY_RELEASE.version);
 await page.getByTestId('listening-keyboard').selectOption(keyboard);
 // Pin the 0.17 audition recipe independently of the current release example.
 await page.getByTestId('listening-tune').selectOption('ls-mankunku-blues');
 await page.getByTestId('listening-key').selectOption('F');
 await page.evaluate(()=>{const random=crypto.getRandomValues.bind(crypto);crypto.getRandomValues=((array:ArrayBufferView<ArrayBuffer>)=>{if(array instanceof Uint32Array&&array.length===1){array[0]=3;return array;}return random(array);}) as typeof crypto.getRandomValues;});
 await page.getByTestId('listening-new-arc').click();
 await expect(page.getByTestId('listening-keyboard')).toHaveValue(keyboard);
 await page.getByTestId('listening-play').click();
 await expect(page.getByTestId('listening-status')).toHaveText('Playing',{timeout:90_000});
 const observed=await page.evaluate((keyboard)=>new Promise<{sentences:string[];peaks:number[]}>(resolve=>{
  const sentences=new Set<string>(),peaks=[-60,-60,-60,-60];
  const timer=setInterval(()=>{
   const phrase = document.querySelector('[data-testid="phrase-context"]')?.textContent?.match(/Bar ([1-8]) of 8/);
   if(phrase) sentences.add(phrase[1]);
   for(const [i,label] of ['Bass',keyboard==='organ'?'Organ':'Piano','Drums','Backing'].entries()) {
    const db=Number(document.querySelector(`[role="meter"][aria-label="${label} audio signal"]`)?.getAttribute('aria-valuenow')??-60);
    if(Number.isFinite(db))peaks[i]=Math.max(peaks[i],db);
   }
   if(!document.querySelector('[data-testid="listening-stop"]')){clearInterval(timer);resolve({sentences:[...sentences],peaks});}
  },100);
 }),keyboard);
 await page.locator('details.take-notes > summary').click();
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByTestId('listening-export').click()]);
 const path=(await download.path())!,take=JSON.parse(await readFile(path,'utf8'));
 await test.info().attach('longer-sentences-performed-take',{path,contentType:'application/json'});
 await test.info().attach('longer-sentences-live-evidence',{body:JSON.stringify(observed,null,2),contentType:'application/json'});
 await expect(page.getByTestId('listening-status')).toHaveText('Take complete');
 expect(observed.sentences.sort()).toEqual(['1','2','3','4','5','6','7','8']);
 for(const peak of observed.peaks)expect(peak).toBeGreaterThan(-46);
 expect(take.playback.musicalityRelease.version).toBe(CURRENT_MUSICALITY_RELEASE.version);
 expect(take.playback.params.performanceEnergySeed).toBe(3);
 expect(take.playback.provenance.committedBars).toBe(52);
 expect(take.playback.provenance.dispatches.every((d:{status:string})=>d.status==='played')).toBe(true);
 expect(take.playback.provenance.renderTimings).toHaveLength(52);
 expectEveryBarCommittedWithLead(take.playback, 52);
 const generated=take.playback.generated as GeneratedBacking;
 await expectAudibleListeningOutput(page, generated);
 for(const start of [16,28]) {
  const traces=generated.ensembleDevelopment!.pianoMotifs;
  const source=traces.find(t=>t.barIndex>=start&&t.barIndex<=start+2&&t.transform==='statement')!;
  expect(source).toBeTruthy();
  const ending = traces.find(t => t.barIndex === start + 7);
  if (start === 16) {
   // Later releases keep the written chord entrance. The first sentence answers
   // one bar earlier, then its common tones ring into the new harmony.
   expect(traces.find(t => t.barIndex === start + 6)).toMatchObject({ motifId: source.motifId, transform: 'answer' });
   expect(ending).toMatchObject({ sentenceSourceBar: source.barIndex, reason: 'common_tone_entry', transform: 'fallback' });
   const entry = ending!.commonToneEntry!;
   expect(entry.heldNotes.length).toBeGreaterThan(0);
   expect(generated.compEvents).toContainEqual(expect.objectContaining({ time: entry.time, notes: entry.notes }));
  } else {
   expect(ending).toMatchObject({ motifId: source.motifId, transform: 'shorten' });
  }
  expect(generated.ensembleDevelopment!.drumPhrases.find(t=>t.barIndex===start+3)).toMatchObject({phraseLength:8,ride:{phase:'variation'}});
  expect(generated.ensembleDevelopment!.drumPhrases.find(t=>t.barIndex===start+7)).toMatchObject({phraseLength:8,ride:{phase:'release'}});
  for(let bar=start+1;bar<start+8;bar++)expect(generated.compEvents.some(e=>Math.floor(e.absBeat/4)===bar)).toBe(true);
 }
 await page.getByTestId('listening-review').fill('20');
 await expect(page.getByTestId('phrase-context')).toContainText(/Bar [1-8] of 8/);
 for(const musician of ['bass','piano','drums']) {
  await expect(page.getByTestId(`musician-${musician}`)).not.toContainText('undefined');
 }
 await page.getByTestId('listening-review').fill('21');
 const notes = generated.bassEvents.filter(event => Math.floor(event.absBeat / 4) === 21)
   .map(({midi}) => ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'][midi % 12] + (Math.floor(midi / 12) - 1));
 expect(notes.length).toBeGreaterThan(0);
 await expect(page.getByTestId('musician-bass')).toContainText('Notes: ' + notes.join(' · '));
 await expect(page.getByTestId('musician-piano')).toContainText('Voice the new chord around held tones');
 await page.screenshot({path:test.info().outputPath('longer-sentences-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await expect(page.getByTestId('listening-release-example')).toBeVisible();
 await page.screenshot({path:test.info().outputPath('longer-sentences-mobile.png'),fullPage:true});
});
