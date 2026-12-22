import { buildPerformanceForm } from '$lib/audio/performance-form';
import { expect, it } from 'vitest';
import { createRollingWaltz, advanceRollingWaltz, type WaltzBar, type WaltzCheckpoint } from '$lib/audio/backing-rolling-waltz';
import { createRollingBackingRenderer, type RollingBackingRenderer } from '$lib/audio/backing-rolling-renderer';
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
/**
 * A rolling renderer for the given waltz score over a stub runtime for these
 * tests: the take starts at audio time 1, with a 0.1 s lookahead and a 25 ms
 * update interval, and scheduling, playing and arming do nothing.
 * `clock(time)` sets the audio time the renderer reads.
 */
function harness(score: ReturnType<typeof createRollingWaltz>): { renderer: RollingBackingRenderer<WaltzBar>; clock: (time: number) => void } {
 let now = 0;
 const renderer = createRollingBackingRenderer<WaltzBar>({ ...score, startAudioTime:1 }, {
  audioNow:()=>now, lookAhead:()=>.1, updateInterval:()=>.025, isCurrent:()=>true,
  scheduleOnce:()=>1, clear:()=>{}, play:()=>()=>{}, arm:()=>()=>{}, publishSchedule:()=>{}
 });
 return {renderer, clock:(time:number)=>{now=time;}};
}

it('routes only rolling waltz kicks through the meter trim',()=>{
 const score=createRollingWaltz(phrase,opts);
 const armed:import('$lib/audio/turnaround-bar').BackingHit[]=[];
 const renderer=createRollingBackingRenderer<WaltzBar>({...score,startAudioTime:1},{
  audioNow:()=>0,lookAhead:()=>.1,updateInterval:()=>.025,isCurrent:()=>true,
  scheduleOnce:()=>1,clear:()=>{},play:()=>()=>{},arm:hits=>{armed.push(...hits);return ()=>{};},publishSchedule:()=>{}
 });
 expect(renderer.commit(advanceRollingWaltz(score)).accepted).toBe(true);
 const kicks=armed.filter(hit=>hit.kind==='drum' && hit.drum==='kick');
 expect(kicks.length).toBeGreaterThan(0);
 expect(armed.filter(hit=>'waltzKick' in hit)).toEqual(kicks);
});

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

// S48: one repeated chord isolates the performed form from the written changes.
const repeatedForm = buildPerformanceForm({
 totalBars:48,
 sectionMap:[0,8,16,24,32,40].map((barOffset,i)=>({sourceSection:i%2,barOffset})),
 choruses: ([0,16,32]).map(startBar=>({startBar,endBarExclusive:startBar+16,role:startBar===16?'solo':'head'}))
});
const oneChord: typeof phrase = {...phrase,performanceForm:repeatedForm,
 harmony:[{...first,startOffset:[0,1],duration:[36,1]}]};
const expressive = {...opts, phrasing:true};
it.each([96,144])('S48 makes the same harmony breathe, walk and return in three at %i BPM',tempo=>{
 const score=createRollingWaltz(oneChord,{...expressive,tempo});
 const opening=score.render(0), solo=score.render(16), back=score.render(32);
 /** The beat within its 3/4 bar of each bass note in a rendered bar. */
 const rhythm=(bar:typeof opening)=>bar.bassEvents.map(e=>e.absBeat%3);
 expect(rhythm(opening)).toEqual([0,2]);
 expect(opening.bassEvents[0].duration).toBeGreaterThan(1.6*60/tempo);
 expect(rhythm(solo)).toEqual([0,1,2]);
 expect(new Set(solo.bassEvents.map(e=>e.midi)).size).toBe(3);
 expect(rhythm(back)).toEqual(rhythm(opening));
 expect(opening.compEvents).toHaveLength(1);
 expect(opening.compEvents[0].duration).toBeGreaterThan(2.4*60/tempo);
 expect(solo.compEvents[1].absBeat%3).toBeCloseTo(1+opts.swing);
 expect(back.compEvents).toHaveLength(1);
 expect(back.drumEvents.some(e=>e.drum==='crash')).toBe(true);
 expect(opening.drumEvents.some(e=>e.drum==='crash')).toBe(false);
 expect(score.render(7).drumEvents.filter(e=>e.role==='commentary')).toHaveLength(2);
 expect(score.render(3).drumEvents.some(e=>e.role==='commentary')).toBe(false);
 expect(score.render(47).drumEvents.every(e=>e.role==='timekeeping')).toBe(true);
 const {renderer}=harness(score);
 let cp: WaltzCheckpoint|undefined;
 for(let i=0;i<48;i++) {
  const window:WaltzBar=advanceRollingWaltz(score,cp);
  expect(window.drumEvents.filter(e=>e.drum==='ride').map(e=>e.absBeat%3)).toEqual(expect.arrayContaining([0,1,2]));
  expect(renderer.commit(window)).toMatchObject({accepted:true});
  cp=JSON.parse(JSON.stringify(window.checkpoint));
  if(i<47) expect(advanceRollingWaltz(score,cp).compEvents).toEqual(score.render(i+1).compEvents);
 }
});
it('keeps S48 out of basic replays and protects eighth-note changes, slash bass and solo breaks',()=>{
 const source={...phrase, writtenHarmonyOnly:true, soloBreaks:[5]};
 const basic=createRollingWaltz(source,opts), shaped=createRollingWaltz(source,expressive);
 expect(()=>advanceRollingWaltz(shaped,advanceRollingWaltz(basic).checkpoint)).toThrow();
 expect(shaped.render(2).bassEvents.find(e=>e.absBeat===7.5)?.midi).toBe(40);
 expect(shaped.render(2).compEvents.some(e=>e.absBeat===7.5)).toBe(true);
 for(const key of ['bassEvents','compEvents','drumEvents'] as const){
  expect(shaped.render(5)[key]).toEqual([]);
  expect(shaped.render(6)[key][0].absBeat).toBe(18);
 }
});
it('follows an irregular section, varies the solo replies and leaves a gap before the next attack',()=>{
 const performanceForm=buildPerformanceForm({totalBars:48,choruses:repeatedForm.choruses,
  sectionMap:[0,6,16,32].map((barOffset,sourceSection)=>({barOffset,sourceSection}))});
 const score=createRollingWaltz({...oneChord,performanceForm},{...expressive,instrument:'organ'});
 expect(score.render(5).drumEvents.some(e=>e.role==='commentary')).toBe(true);
 expect(score.render(7).drumEvents.some(e=>e.role==='commentary')).toBe(false);
 const offsets=new Set<number>();
 for(let i=16;i<32;i++){
  const chords=score.render(i).compEvents;
  if(chords.length===2) {
   offsets.add(parseInt(chords[1].time)%576);
   expect(chords[0].duration*opts.tempo/60).toBeLessThan(chords[1].absBeat-i*3);
  }
 }
 expect(offsets.size).toBeGreaterThan(1);
});

// S48 density control. An active written line settles every other bar.
// The same written notes and harmony return after the open chorus.
const spaceTrial={...opts,phrasing:'dialogue' as const};
const moving:typeof phrase={...oneChord,notes:[]};
for(const pass of [0,32]) for(let bar=pass;bar<pass+16;bar++){
 for (const beat of bar%2 ? [0] : [0,1,2]) moving.notes.push({
  pitch:64+beat, offset:[bar*3+beat,4], duration:[bar%2?3:1,4]
 });
}

it.each(['piano','organ'] as const)('S3.3/S26 shares openings between %s and drums without losing bass, harmony or pulse',instrument=>{
 const basic=createRollingWaltz(moving,{...expressive,instrument});
 const score=createRollingWaltz(moving,{...spaceTrial,instrument});
 const {renderer}=harness(score);
 let cp:WaltzCheckpoint|undefined;
 const turns=new Set<string>();
 for(let i=0;i<48;i++){
  const window:WaltzBar=advanceRollingWaltz(score,cp);
  const reference=basic.render(i);
  expect(window.bassEvents).toEqual(reference.bassEvents);
  expect(window.drumEvents.filter(e=>e.role==='timekeeping')).toEqual(reference.drumEvents.filter(e=>e.role==='timekeeping'));
  const keys=window.compEvents, drum=window.drumEvents.filter(e=>e.role==='commentary');
  expect(keys[0].absBeat).toBe(i*3);
  if(i%8===7) expect(score.render(i)).toEqual(reference);
  else if(i<16 || i>=32) {
   if(i%2===0){
    expect(keys).toHaveLength(1);
    expect(drum).toHaveLength(0);
   } else {
    if(drum.length) expect(keys).toHaveLength(1);
    turns.add(drum.length?'drums':keys.length===3?'keys':'space');
   }
  }
  expect(renderer.commit(window).accepted).toBe(true);
  cp=JSON.parse(JSON.stringify(window.checkpoint));
  if(i<47) expect(advanceRollingWaltz(score,cp).drumEvents).toEqual(score.render(i+1).drumEvents);
 }
 expect(turns).toEqual(new Set(['keys','drums','space']));
 expect(()=>advanceRollingWaltz(score,advanceRollingWaltz(basic).checkpoint)).toThrow();
});

it('D76 lets the drummer answer a keyboard pickup in an open solo, never across a break',()=>{
 const score=createRollingWaltz(moving,spaceTrial);
 expect(score.render(16).compEvents).toHaveLength(2);
 expect(score.render(17).compEvents).toHaveLength(1);
 expect(score.render(17).drumEvents.filter(e=>e.drum==='snare')).toHaveLength(2);
 const cut=createRollingWaltz({...moving,soloBreaks:[16]},spaceTrial);
 expect(cut.render(16).compEvents).toHaveLength(0);
 expect(cut.render(17).drumEvents.some(e=>e.role==='commentary')).toBe(false);
});

it('keeps every written change under active melody, omits only the optional stab, and stays causal',()=>{
 const source={...phrase,notes:moving.notes};
 const score=createRollingWaltz(source,spaceTrial);
 const split=score.render(2);
 expect(split.compEvents.map(e=>e.absBeat)).toEqual([6,7.5]);
 expect(split.bassEvents.find(e=>e.absBeat===7.5)?.midi).toBe(40);
 expect(split.compEvents[0].duration).toBeLessThan(1.5*60/opts.tempo);
 const shortened=createRollingWaltz({...source,notes:source.notes.slice(0,12)},spaceTrial);
 for (let i=0;i<6;i++) expect(shortened.render(i)).toEqual(score.render(i));
});

it('limits replies to the previous keyboard pickup, leaving room between snare phrases',()=>{
 for (const seed of [0,1,2,3,4,5]){
  const score=createRollingWaltz(moving,{...spaceTrial,seed});
  let previous=-Infinity;
  for (let i=16;i<32;i++) {
   if (i%8===7 || !score.render(i).drumEvents.some(e=>e.role==='commentary')) continue;
   expect(score.render(i-1).compEvents).toHaveLength(2);
   expect(i-previous).toBeGreaterThanOrEqual(4);
   previous=i;
  }
 }
});

it('respects shortened clocks, ties, written gaps and loop seams',()=>{
 const source=structuredClone(moving);
 source.notes[0].tied=true;
 source.notes[1].pitch=source.notes[0].pitch;
 const score=createRollingWaltz(source,{...spaceTrial,ppq:2,swing:.77,loopCount:2});
 let cp:WaltzCheckpoint|undefined;
 for(let i=0;i<96;i++){
  const window:WaltzBar=advanceRollingWaltz(score,cp);
  for (const event of [...window.compEvents,...window.drumEvents])
   expect(parseInt(event.time)).toBeLessThan(window.committedThroughTick);
  cp=window.checkpoint;
 }
 const gap=createRollingWaltz({...source,writtenHarmonyOnly:true,harmony:[
  {...first,startOffset:[0,1],duration:[3,4]},{...first,startOffset:[6,4],duration:[138,4]}]},spaceTrial);
 expect(gap.render(1).compEvents).toHaveLength(0);
 expect(gap.render(1).drumEvents.every(e=>e.role==='timekeeping')).toBe(true);
});

// S48, S13 B14–20, B28–29 and B59. The same downbeats with a different
// destination must change the approach, never the length of the walk.
const walking = {...opts, phrasing:'walking' as const};
const previousWaltz = {...opts, phrasing:'dialogue' as const};
const cadence: typeof phrase = {...oneChord, harmony:Array.from({length:48},(_,i)=>({
 ...first, startOffset:[i*3,4], duration:[3,4],
 chord:{root:(['D','G','C','C'] as const)[i%4],quality:(['min7','7','maj7','maj7'] as const)[i%4]},
 scaleId:['major.dorian','major.mixolydian','major.ionian','major.ionian'][i%4]
}))};
it('S48 walks into the actual next root by step and surrounds the returning head',()=>{
 const score=createRollingWaltz(cadence,walking);
 /** The MIDI numbers of the bass notes in rendered bar `i`. */
 const pitches=(i:number)=>score.render(i).bassEvents.map(e=>e.midi);
 for(let i=16;i<32;i++) {
  const line=pitches(i);
  expect(line).toHaveLength(3);
  expect(line[0]%12).toBe([2,7,0,0][i%4]);
  expect([1,2]).toContain(Math.abs(line[2]-pitches(i+1)[0]));
  expect(line.every(n=>Number.isInteger(n)&&n>=28&&n<=55)).toBe(true);
  expect(Math.max(Math.abs(line[0]-line[1]),Math.abs(line[1]-line[2]))).toBeLessThanOrEqual(5);
 }
 const [root]=pitches(32);
 expect((pitches(31)[1]-root)*(pitches(31)[2]-root)).toBeLessThan(0);
 const directions=Array.from({length:16},(_,i)=>[...pitches(16+i),pitches(17+i)[0]]);
 expect(directions.some(line=>line.every((p,i)=>!i||p>line[i-1]))).toBe(true);
 expect(directions.some(line=>line.every((p,i)=>!i||p<line[i-1]))).toBe(true);
});
it('S48 preserves 0.50 pulse and exchanges, and isolates replay across bass versions',()=>{
 const score=createRollingWaltz(cadence,walking), old=createRollingWaltz(cadence,previousWaltz);
 expect(()=>advanceRollingWaltz(score,advanceRollingWaltz(old).checkpoint)).toThrow();
 let cp:WaltzCheckpoint|undefined;
 for(let i=0;i<48;i++){
  const window:WaltzBar=advanceRollingWaltz(score,cp);
  const oldBar=old.render(i);
  expect(window.compEvents).toEqual(oldBar.compEvents);
  expect(window.drumEvents).toEqual(oldBar.drumEvents);
  /** A bass event without its pitch, leaving its time, duration and velocity to compare. */
  const clock=({midi,...event}:WaltzBar['bassEvents'][number])=>event;
  expect(window.bassEvents.map(clock)).toEqual(oldBar.bassEvents.map(clock));
  expect(window.bassEvents).toEqual(createRollingWaltz(cadence,walking).render(i).bassEvents);
  cp=JSON.parse(JSON.stringify(window.checkpoint));
 }
});
it('leaves the line alone before written silence and over splits, inversions and Fine',()=>{
 const source={...cadence,writtenHarmonyOnly:true,soloBreaks:[18,21.5],
  harmony:cadence.harmony.filter((_,i)=>i!==25).map((h,i)=>i===27?{...h,chord:{...h.chord,bass:'E' as const}}:h)};
 const score=createRollingWaltz(source,walking), old=createRollingWaltz(source,previousWaltz);
 for(const i of [17,18,21,24,25,28,47]) expect(score.render(i)).toEqual(old.render(i));
 const split=createRollingWaltz(phrase,walking);
 expect(split.render(2).bassEvents).toEqual(createRollingWaltz(phrase,previousWaltz).render(2).bassEvents);
});

it('B17/B20 lands on the written slash pitch, with half and whole steps elsewhere',()=>{
 const source={...cadence,harmony:cadence.harmony.map((h,i)=>i===23
  ? {...h,chord:{...h.chord,bass:'E' as const}} : h)};
 const score=createRollingWaltz(source,walking);
 /** The MIDI numbers of the bass notes in rendered bar `i`. */
 const notes=(i:number)=>score.render(i).bassEvents.map(e=>e.midi);
 expect(notes(23)).toEqual([40,40,40]);
 expect([1,2]).toContain(Math.abs(notes(22)[2]-40));
 const steps=Array.from({length:6},(_,i)=>Math.abs(notes(16+i)[2]-notes(17+i)[0]));
 expect(new Set(steps)).toEqual(new Set([1,2]));
});

const comping = {...opts,phrasing:'comping' as const};
it.each(['piano','organ'] as const)('S48 P5/P12–14 repeats a jab then moves it against walking time on %s',instrument=>{
 const source={...cadence,notes:moving.notes};
 const score=createRollingWaltz(source,{...comping,instrument});
 const old=createRollingWaltz(source,{...walking,instrument});
 const late=Math.round(opts.ppq*opts.swing);
 const patterns:string[]=[];
 let checkpoint:WaltzCheckpoint|undefined;
 for(let i=0;i<score.totalBars;i++){
  const bar:WaltzBar=advanceRollingWaltz(score,checkpoint);
  const prior=old.render(i);
  if(checkpoint) expect(advanceRollingWaltz(score,JSON.parse(JSON.stringify(checkpoint)))).toEqual(bar);
  checkpoint=bar.checkpoint;
  expect(bar.bassEvents).toEqual(prior.bassEvents);
  expect(bar.drumEvents).toEqual(prior.drumEvents);
  const keys=bar.compEvents;
  expect(keys[0].notes).toEqual(prior.compEvents[0].notes);
  expect(keys[0].absBeat).toEqual(i*3);
  if (JSON.stringify(keys)===JSON.stringify(prior.compEvents)) {patterns.push('-');continue;}
  expect(bar.drumEvents.some(e=>e.role==='commentary')).toBe(false);
  expect(i%8).not.toBe(7);
  const ticks=keys.map(e=>parseInt(e.time)-bar.startTick);
  expect([[0,192+late],[0,late,384]]).toContainEqual(ticks);
  expect(keys[1].duration*opts.tempo/60).toBeLessThan(.45);
  for(const [k,chord] of keys.entries()){
   expect(chord.notes).toEqual(keys[0].notes);
   expect(chord.absBeat+chord.duration*opts.tempo/60).toBeLessThan(keys[k+1]?.absBeat??(i+1)*3);
  }
  patterns.push(keys.length===2?'L':'E');
 }
 expect(patterns.slice(16,32).join('')).toContain('LLE');
 expect(patterns.slice(0,16)).toContain('L');
 expect(patterns.slice(32)).toContain('E');
 expect(()=>advanceRollingWaltz(score,advanceRollingWaltz(old).checkpoint)).toThrow();
});

it('S48 keeps written gaps, split chords, breaks, snare calls and releases intact',()=>{
 const source={...cadence,writtenHarmonyOnly:true,soloBreaks:[18,21.5],
  harmony:cadence.harmony.filter((_,i)=>i!==25)};
 for(const seed of [0,1,2,3]){
  const score=createRollingWaltz(source,{...comping,seed,ppq:2,swing:.8});
  const old=createRollingWaltz(source,{...walking,seed,ppq:2,swing:.8});
  for(const i of [18,21,23,25,31,47]) expect(score.render(i)).toEqual(old.render(i));
  for(let i=16;i<32;i++){
   if(old.render(i).drumEvents.some(e=>e.drum==='snare' && e.role==='commentary')){
    expect(score.render(i-1)).toEqual(old.render(i-1));
    expect(score.render(i)).toEqual(old.render(i));
   }
  }
 }
 expect(createRollingWaltz(phrase,comping).render(2)).toEqual(createRollingWaltz(phrase,walking).render(2));
});

const connected = {...opts,phrasing:'connected' as const};
it.each(['piano','organ'] as const)('S48 connects the %s thirds and sevenths through ii–V–I without moving an attack',instrument=>{
 const score=createRollingWaltz(cadence,{...connected,instrument});
 const prior=createRollingWaltz(cadence,{...comping,instrument});
 let previous: WaltzCheckpoint|undefined;
 let last:number[]=[];
 /** A comp event without its notes, leaving its time, duration and velocity to compare. */
 const rhythm=({notes,...event}:WaltzBar['compEvents'][number])=>event;
 for(let i=0;i<48;i++){
  const bar:WaltzBar=advanceRollingWaltz(score,previous);
  if(previous) expect(advanceRollingWaltz(score,JSON.parse(JSON.stringify(previous)))).toEqual(bar);
  previous=bar.checkpoint;
  const old=prior.render(i);
  expect(bar.bassEvents).toEqual(old.bassEvents);
  expect(bar.drumEvents).toEqual(old.drumEvents);
  expect(bar.compEvents.map(rhythm)).toEqual(old.compEvents.map(rhythm));
  const notes=bar.compEvents[0].notes;
  const pcs=notes.map(n=>n%12);
  expect(pcs).toEqual(expect.arrayContaining([[5,0],[11,5],[4,11],[4,11]][i%4]));
  expect(pcs).not.toContain([2,7,0,0][i%4]);
  expect(new Set(pcs).size).toBe(3);
  expect(notes[0]).toBeGreaterThanOrEqual(52);
  expect(notes[2]).toBeLessThanOrEqual(76);
  for(const attack of bar.compEvents) expect(attack.notes).toEqual(notes);
  if(i%4===1 || i%4===2){
   const common=i%4===1 ? 5 : 11;
   expect(notes.find(n=>n%12===common)).toBe(last.find(n=>n%12===common));
   expect(Math.abs(notes[2]-last[2])).toBeLessThanOrEqual(2);
  }
  last=notes;
 }
 expect(()=>advanceRollingWaltz(score,advanceRollingWaltz(prior).checkpoint)).toThrow();
});
it('P17/P35 voices both sides of split changes, respects altered colors and resets after silence',()=>{
 const source=structuredClone(cadence);
 source.harmony.splice(0,1,
  {...source.harmony[0],duration:[3,8],chord:{root:'C',quality:'7#9'}},
  {...source.harmony[0],startOffset:[3,8],duration:[3,8],chord:{root:'F',quality:'7b9',bass:'A'}});
 const score=createRollingWaltz(source,connected);
 const bar=score.render(0);
 expect(bar.compEvents.map(e=>e.absBeat)).toContain(1.5);
 for(const e of bar.compEvents) expect(e.notes.map(n=>n%12).sort((a,b)=>a-b)).toEqual(e.absBeat<1.5?[3,4,10]:[3,6,9]);
 expect(bar.bassEvents).toEqual(createRollingWaltz(source,comping).render(0).bassEvents);
 const gap={...source,writtenHarmonyOnly:true,soloBreaks:[10,15.5],harmony:source.harmony.filter((_,i)=>i!==6)};
 const shifted=structuredClone(gap);
 shifted.harmony[1].chord.root='Db';
 const a=createRollingWaltz(gap,connected), b=createRollingWaltz(shifted,connected);
 for(const bar of [5,10]) expect(a.render(bar).compEvents).toHaveLength(0);
 for(let i=6;i<48;i++) expect(a.render(i)).toEqual(b.render(i));
 expect(a.render(15).compEvents.every(e=>e.absBeat+e.duration*96/60<=46.5)).toBe(true);
});

it('covers every chord quality in all keys and keeps long chords stable across bars',async()=>{
 const {CHORD_DEFINITIONS}=await import('$lib/music/chords');
 const {PITCH_CLASSES}=await import('$lib/types/music');
 const {planWaltzVoicing}=await import('$lib/audio/backing-waltz-voicing');
 for(const root of PITCH_CLASSES){
  const harmony=Object.values(CHORD_DEFINITIONS).map(({quality},i)=>({
   ...first,chord:{quality,root},startOffset:[i*6,4] as [number,number],duration:[6,4] as [number,number]
  }));
  const plan=planWaltzVoicing({...oneChord,harmony});
  for(const [i,segment] of harmony.entries()){
   const notes=plan[i*2][0].notes;
   expect(plan[i*2+1][0].notes).toEqual(notes);
   expect(new Set(notes).size).toBe(3);
   expect(notes.every(n=>Number.isInteger(n) && n>=52 && n<=76)).toBe(true);
   const intervals=notes.map(n=>(n-PITCH_CLASSES.indexOf(root))%12);
   const definition=CHORD_DEFINITIONS[segment.chord.quality].intervals;
   if(definition.length>3) {
    expect(intervals).not.toContain(0);
    expect(intervals).toContain(definition.includes(4)?4:definition[1]);
    expect(intervals).toContain(definition.at(-1));
   } else expect(intervals).toEqual(expect.arrayContaining(definition));
  }
 }
});

it('marks actual 0.53 top notes on performed passes without crossing split bars or rests',async()=>{
 const {planWaltzVoicing}=await import('$lib/audio/backing-waltz-voicing');
 const {voicingCues}=await import('$lib/musicality/listening-cues');
 const {performanceBarContext}=await import('$lib/audio/performance-form');
 const source={...cadence,soloBreaks:[2,18.5,35]};
 const bars=Array.from({length:48},(_,i)=>({barNumber:i+1,context:performanceBarContext(repeatedForm,i)!}));
 const cues=voicingCues(bars,planWaltzVoicing(source));
 const score=createRollingWaltz(source,connected);
 expect(cues.filter(c=>c.note==='Top note')).toHaveLength(3);
 /** The last, highest note of the first comp event in a rendered bar. */
 const top=(bar:number)=>score.render(bar).compEvents[0].notes.at(-1)!;
 for(const {first,note} of cues){
  const bar=first-1;
  expect([2,18,35]).not.toContain(bar);
  if(note==='Top note') continue;
  const step=top(bar)-top(bar-1);
  expect(Math.abs(step)).toBeLessThanOrEqual(2);
  expect(note).toBe(step===0?'Same top':step>0?'Step up':'Step down');
 }
});
