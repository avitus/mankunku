import { expect, it } from 'vitest';
import { createRollingWaltz, advanceRollingWaltz, type WaltzBar, type WaltzCheckpoint } from '$lib/audio/backing-rolling-waltz';
import { createRollingBackingRenderer } from '$lib/audio/backing-rolling-renderer';
import { createRollingSession } from '$lib/audio/backing-rolling-session';
import { aggregateRollingBacking } from '$lib/audio/backing-rolling-take';
import { preparePhraseArrangement } from '$lib/audio/written-harmony';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildListeningTuneSessionFromTune } from '$lib/musicality/listening-tunes';
import { AMAZING_GRACE } from '../../fixtures/tunes/amazing-grace';

const tune = structuredClone(AMAZING_GRACE);
const [first, next] = tune.sections[0].harmony;
first.duration = next.startOffset = [15,8];
next.duration = [9,8];
next.chord.bass = 'E';
const {phrase} = buildListeningTuneSessionFromTune(tune, {soloChoruses:1});
const opts = { tempo:96, ppq:192, swing:.62, instrument:'piano' as const, seed:0 };
function harness(score: ReturnType<typeof createRollingWaltz>) {
 let now = 0;
 const renderer = createRollingBackingRenderer<WaltzBar>({ ...score, startAudioTime:1 }, {
  audioNow:()=>now, lookAhead:()=>.1, updateInterval:()=>.025, isCurrent:()=>true,
  scheduleOnce:()=>1, clear:()=>{}, play:()=>()=>{}, arm:()=>()=>{}, publishSchedule:()=>{}
 });
 return {renderer, clock:(time:number)=>{now=time;}};
}

it.each([96, 144])('matches the finite trio through offbeats, holds, breaks and restored checkpoints at %i BPM', tempo => {
 const source = {...phrase, writtenHarmonyOnly:true, soloBreaks:[5, 24.5]};
 const score = createRollingWaltz(source, {...opts, tempo});
 const {renderer} = harness(score);
 let previous: WaltzCheckpoint | undefined;
 for(let i=0;i<score.totalBars;i++){
  const bar = advanceRollingWaltz(score, previous);
  if(previous) expect(advanceRollingWaltz(score, JSON.parse(JSON.stringify(previous)))).toEqual(bar);
  expect(bar.startTick).toBe(i*576);
  expect(renderer.commit(bar)).toMatchObject({accepted:true,committedThroughTick:(i+1)*576});
  previous=bar.checkpoint;
 }
 const result=aggregateRollingBacking(renderer.snapshot());
 expect(result).toEqual(preparePhraseArrangement(source, source.harmony, BACKING_STYLES.swing, {
  phraseId:source.id, tempo, ppq:192, beatsPerBar:3, swing:.62, performanceForm:source.performanceForm
 },'piano',0,.5));
 expect(result.bassEvents.find(e=>e.absBeat===7.5)?.midi).toBe(40);
 for(const events of [result.bassEvents,result.compEvents,result.drumEvents]){
  expect(events.some(e=>e.absBeat>=15 && e.absBeat<18)).toBe(false);
  expect(events.some(e=>e.absBeat===18)).toBe(true);
 }
 expect(()=>advanceRollingWaltz(score,previous)).toThrow();
});

it('uses three quarters for scheduling, keeps the prefix unchanged and rejects mismatched windows',()=>{
 const definition=createRollingWaltz(phrase,opts);
 const {renderer,clock}=harness(definition);
 const session=createRollingSession({definition,renderer,startAudioTime:1,observationSessionId:definition.sessionId,
  generate:advanceRollingWaltz, measureNow:()=>0});
 session.start();
 expect(renderer.snapshot().nextBar).toBe(2);
 const prefix=renderer.snapshot();
 clock(1+6*60/96-.3);
 session.pump();
 expect(renderer.snapshot().nextBar).toBe(3);
 expect(prefix.windows).toEqual(renderer.snapshot().windows.slice(0,2));
 const cp=prefix.windows[1].checkpoint;
 for(const wrong of [{meter:'6/8'},{nextBar:3},{committedThroughTick:1536},{fingerprint:'other'}])
  expect(()=>advanceRollingWaltz(definition,{...cp,...wrong} as WaltzCheckpoint)).toThrow();
 expect(()=>createRollingWaltz({...phrase,timeSignature:[6,8]},opts)).toThrow();
 expect(()=>advanceRollingWaltz(createRollingWaltz(phrase,{...opts,tempo:100}),cp)).toThrow();
 const stale=structuredClone({...prefix,schedule:null});
 stale.generated.bassEvents[0].absBeat=6;
 expect(()=>aggregateRollingBacking(stale)).toThrow();
});

it('repeats a finite form on absolute ticks and restarts its source at the loop seam',()=>{
 const score=createRollingWaltz(phrase,{...opts,loopCount:2});
 let bar=advanceRollingWaltz(score);
 const first=bar;
 for(let i=1;i<=score.sourceBars;i++) bar=advanceRollingWaltz(score,bar.checkpoint);
 expect(bar.loopIndex).toBe(1);
 expect(bar.sourceBarIndex).toBe(0);
 expect(bar.bassEvents[0]).toMatchObject({midi:first.bassEvents[0].midi,absBeat:score.sourceBars*3,time:`${score.sourceBars*576}i`});
});

it('rejects a partial final measure and a 4/4-sized release or window before publishing it',()=>{
 const partial=structuredClone(phrase);
 partial.harmony.at(-1)!.duration=[1,8];
 expect(()=>createRollingWaltz(partial,opts)).toThrow();
 const score=createRollingWaltz(phrase,opts);
 const {renderer}=harness(score);
 const first=advanceRollingWaltz(score);
 for(const invalid of [
  {...first,committedThroughTick:768},
  {...first,checkpoint:{...first.checkpoint,committedThroughTick:768}},
  {...first,compEvents:[{...first.compEvents[0],duration:4*60/opts.tempo}]},
  {...first,bassEvents:[{...first.bassEvents[0],absBeat:3}]}
 ]){
  expect(renderer.commit(invalid)).toMatchObject({accepted:false,reason:'invalid_window'});
  expect(renderer.snapshot().nextBar).toBe(0);
 }
 expect(renderer.commit(first).accepted).toBe(true);
});

it('ends written silence on the correct beat and handles repeated sections',()=>{
 const chart=structuredClone(tune);
 chart.sections[0].repeatStart = chart.sections[0].repeatEnd = true;
 const repeated=buildListeningTuneSessionFromTune(chart,{soloChoruses:1}).phrase;
 const withRest={...repeated,writtenHarmonyOnly:true,harmony:repeated.harmony.slice(1)};
 const score=createRollingWaltz(withRest,opts);
 const a=advanceRollingWaltz(score);
 const b=advanceRollingWaltz(score,a.checkpoint);
 const c=advanceRollingWaltz(score,b.checkpoint);
 // A whole-form repeat supplies the returning pass, not an additional head.
 expect(score.totalBars).toBe(51);
 expect(repeated.performanceForm.choruses.map(c=>c.startBar)).toEqual([0,17,34]);
 let returning=c;
 for(let bar=3;bar<=34;bar++) returning=advanceRollingWaltz(score,returning.checkpoint);
 expect(returning.bassEvents[0].absBeat).toBe(102);
 expect(a.bassEvents).toEqual([]);
 expect(b.compEvents).toEqual([]);
 expect(c.bassEvents[0].absBeat).toBe(7.5);
 expect(c.compEvents[0].absBeat).toBe(7.5);
});
