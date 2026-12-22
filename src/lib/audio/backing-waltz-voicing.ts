/** S48 Phase 5, S7 P16–18, S8 P31/P35–36. Plan the written changes
 * together so a locally cheap inversion does not strand the next chord. */
import { CHORD_DEFINITIONS } from '$lib/music/chords';
import { fractionToFloat } from '$lib/music/intervals';
import type { HarmonicSegment, Phrase } from '$lib/types/music';
import { performanceBarContext } from './performance-form';
import { pitchClassToNumber } from './voicings';

export interface WaltzVoicing {
 readonly start: number;
 readonly end: number;
 readonly notes: readonly number[];
}

// Keep three voices and give the upright the root. A written alteration
// takes the colour slot before any optional fifth or ninth.
/**
 * Every candidate voicing of a chord as three ascending MIDI notes, the lowest
 * between 52 and 69 and the highest no higher than 76. A chord with a sixth or
 * seventh voices its third, that sixth or seventh and one colour tone; a
 * triad voices its own three tones.
 */
function inversions({root,quality}: HarmonicSegment['chord']): number[][] {
 const intervals=CHORD_DEFINITIONS[quality].intervals;
 const seventh=intervals.find(n=>n>=9);
 const third=intervals.includes(4) ? 4 : intervals[1];
 const colours=quality==='7b9' ? [1] : quality==='7#9' ? [3]
  : intervals.includes(6) ? [6] : intervals.includes(8) ? [8]
  : ['maj7','min7','7'].includes(quality) ? [7,2] : [7];
 const result:number[][]=[];
 const pc=pitchClassToNumber(root);
 for(const colour of seventh ? colours : [0]){
  const degrees=seventh ? [third,seventh,colour] : intervals;
  const pcs=degrees.map(n=>(n+pc)%12);
  for(let low=52;low<=69;low++){
   if(!pcs.includes(low%12)) continue;
   const notes=pcs.map(n=>low+(n-low%12+12)%12).sort((a,b)=>a-b);
   if(notes[2]<=76) result.push(notes);
  }
 }
 return result;
}

interface Path {
 notes:number[];
 cost:number;
 previous?:Path;
}

/**
 * Voice-leading cost of moving from voicing `a` to voicing `b`: the semitones
 * each of the three voices moves, the top voice counted double, plus five per
 * semitone past three, less two for each note of `a` that `b` also holds.
 */
function motion(a:number[],b:number[]):number{
 let cost=0;
 for(let i=0;i<3;i++){
  const step=Math.abs(a[i]-b[i]);
  cost += step*(i===2 ? 2 : 1) + 5*Math.max(0,step-3);
  if(b.includes(a[i])) cost-=2;
 }
 return cost;
}

/** One list per performed bar. Silence ends a line, including a partial
 * solo break. No past audio or improvised melody is consulted. */
export function planWaltzVoicing(phrase:Phrase): WaltzVoicing[][] {
 const form=phrase.performanceForm;
 if(!form || !Number.isInteger(form.totalBars) || form.totalBars<1 || form.totalBars>128) return [];
 const bars:WaltzVoicing[][]=Array.from({length:form.totalBars},()=>[]);
 const stops=new Map<number,number>();
 for(const bar of phrase.soloBreaks??[]){
  const index=Math.floor(bar);
  stops.set(index,Math.min(stops.get(index)??Infinity,bar*3));
 }
 const spans:{start:number;end:number;segment:HarmonicSegment}[]=[];
 for(const segment of phrase.harmony){
  const start=fractionToFloat(segment.startOffset)*4;
  const end=start+fractionToFloat(segment.duration)*4;
  for(let i=Math.max(0,Math.floor(start/3));i<form.totalBars && i*3<end;i++){
   const from=Math.max(start,i*3), to=Math.min(end,i*3+3,stops.get(i)??Infinity);
   if(from<to) spans.push({start:from,end:to,segment});
  }
 }
 let paths:Path[]=[];
 for(const [index,span] of spans.entries()){
  const ctx=performanceBarContext(form,Math.floor(span.start/3));
  if(!ctx) throw new Error('Missing performed waltz section');
  // A modest lift through the solo, then tuck back under the written head.
  const target=ctx.role==='solo' ? 71 : 66;
  const held=spans[index-1]?.segment===span.segment;
  // Candidates are identical and in a stable order within a sustained span.
  paths=inversions(span.segment.chord).map((notes,inversion)=>{
   const register=Math.abs(notes[2]-target)*.85;
   if(held && paths.length) return {notes,previous:paths[inversion],cost:register+paths[inversion].cost};
   let previous:Path|undefined, best=Infinity;
   for(const path of paths){
    const cost=path.cost+motion(path.notes,notes);
    if(cost<best){ best=cost; previous=path; }
   }
   return {notes,previous,cost:register+(previous ? best : 0)};
  });
  if(spans[index+1]?.start===span.end) continue;
  let choice:Path|undefined=paths.reduce((a,b)=>a.cost<=b.cost ? a : b);
  for(let j=index;choice;j--,choice=choice.previous){
   const {start,end}=spans[j];
   bars[Math.floor(start/3)].unshift({start,end,notes:choice.notes});
  }
  paths=[];
 }
 return bars;
}
