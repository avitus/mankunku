import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { createRollingBacking, advanceRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { rideKeyChanges } from '$lib/audio/backing-ride-form';
import type { HarmonicSegment } from '$lib/types/music';

it('requires a change of established tonic and an actual cadence arrival', () => {
 const chords: HarmonicSegment['chord'][] = [
  {root:'D',quality:'min7'},{root:'G',quality:'7'},{root:'C',quality:'maj7'},{root:'C',quality:'maj7'},
  {root:'D',quality:'min7'},{root:'G',quality:'7'},{root:'C',quality:'maj7'},{root:'C',quality:'maj7'},
  {root:'E',quality:'min7'},{root:'A',quality:'7'},{root:'D',quality:'maj7'},{root:'D',quality:'maj7'},
  {root:'A',quality:'min7'},{root:'D',quality:'7'}
 ];
 const harmony = chords.map((chord,i): HarmonicSegment => ({chord,scaleId:'',startOffset:[i,1],duration:[1,1]}));
 expect([...rideKeyChanges(harmony)]).toEqual([10]);
});

it('keeps time through the opening head and favors actual section changes across takes', () => {
 const {phrase} = buildListeningTuneSession({tuneId:'scenario-fly-me-to-the-moon',soloChoruses:1});
 const style = BACKING_STYLES.straight;
 const params = {phraseId:phrase.id,tempo:144,ppq:192,beatsPerBar:4,swing:style.defaultSwing,
  sectionMap:phrase.sectionMap,performanceForm:phrase.performanceForm,ensemble:{}};
 let sectionSwitches=0, ordinarySwitches=0, ordinaryChances=0;
 for(let seed=0;seed<32;seed++) {
  const score=createRollingBacking(phrase.harmony!,style,params,releasedBackingOptions('piano',seed));
  let previous: RollingBackingCheckpoint|undefined;
  let voice='ride';
  const switches:number[]=[];
  for(let i=0;i<32;i++) {
   const bar=advanceRollingBacking(score,previous);
   const trace=bar.ensembleDevelopment.drumPhrases[0];
   const next=trace.ride.voice!;
   if(i===0)expect(next).toBe('ride');
   const section=i>0 && score.bars[i].isSectionFirstBar;
   const ordinary=i>0 && i===trace.phraseStartBar && !score.bars[i].rideKeyChange && !section;
   if(ordinary)ordinaryChances++;
   if(next!==voice) {
    switches.push(i+1);
    expect(section || score.bars[i].rideKeyChange || ordinary).toBeTruthy();
    if(section)sectionSwitches++;
    if(ordinary)ordinarySwitches++;
    expect(bar.drumEvents.some(e=>e.drum===next && e.role==='timekeeping')).toBe(true);
    expect(advanceRollingBacking(score,JSON.parse(JSON.stringify(previous)))).toEqual(bar);
   }
   previous=bar.checkpoint; voice=next;
  }
  if(seed===9)expect(switches).toEqual([]);
 }
 expect(sectionSwitches/32).toBeGreaterThan(.35);
 expect(ordinarySwitches/ordinaryChances).toBeLessThan(.15);
});


it.each(['piano','organ'] as const)('marks the held C tonic and the subsequent section changes in the full %s guide', instrument => {
 const {phrase}=buildListeningTuneSession({tuneId:'scenario-all-the-things-you-are',key:'Ab',soloChoruses:1});
 const style=BACKING_STYLES.straight;
 const params={phraseId:phrase.id,tempo:144,ppq:192,beatsPerBar:4,swing:style.defaultSwing,
  sectionMap:phrase.sectionMap,performanceForm:phrase.performanceForm,ensemble:{}};
 const score=createRollingBacking(phrase.harmony!,style,params,releasedBackingOptions(instrument,1));
 expect(score.bars[6].rideKeyChange).toBe(true);
 expect(score.bars[6].isSectionFirstBar).toBe(false);
 let checkpoint: RollingBackingCheckpoint|undefined;
 let last='ride';
 const headSwitches=[];
 for(let i=0;i<score.totalBars;i++){
  const bar=advanceRollingBacking(score,checkpoint);
  const voice=bar.ensembleDevelopment.drumPhrases[0].ride.voice;
  if(i<36 && voice!==last){
   headSwitches.push(i+1);
   expect(bar.drumEvents.some(e=>e.role==='timekeeping' && e.drum===voice)).toBe(true);
   expect(advanceRollingBacking(score,JSON.parse(JSON.stringify(checkpoint)))).toEqual(bar);
  }
  last=voice ?? 'ride';checkpoint=bar.checkpoint;
 }
 expect(headSwitches).toEqual([7,17,25]);
});
