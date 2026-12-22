/** Jazz-waltz Phase 3, S48. Read the performed form before shaping a fresh bar.
 * Only the written chart is inspected ahead. Nothing carries into a committed bar. */
import { CHORD_DEFINITIONS } from '$lib/music/chords';
import { fractionToFloat } from '$lib/music/intervals';
import type { HarmonicSegment } from '$lib/types/music';
import type { BackingInstrument } from '$lib/types/instruments';
import type { GeneratedBacking } from './backing-generation';
import { performanceBarContext, type PerformanceBarContext, type PerformanceForm } from './performance-form';
import { seedFrom } from './generation-rng';
import { pitchClassToNumber } from './voicings';

// Pick nearby chord tones for the journey to the next written bass. Prefer
// stepwise movement and avoid playing the destination twice at the seam.
/**
 * Pick the bass notes for beats two and three of a bar that starts on `root`
 * and leads to `target` (MIDI numbers). Candidates are the chord's intervals
 * of 2 to 10 semitones, above the root or an octave lower, between MIDI 30
 * and 52. When `walk` is false the middle note stays on the root. Returns the
 * pair with the lowest total interval cost, where a last note equal to the
 * target costs six more.
 */
function bassPath(root: number, intervals: number[], target: number, walk: boolean): { middle: number; last: number } {
 const tones = intervals.filter(i => i >= 2 && i <= 10).flatMap(i => [root+i,root+i-12])
  .filter(n => n >= 30 && n <= 52);
 /** The distance between two notes in semitones, with each semitone past five counted three times. */
 const cost = (a:number,b:number): number => Math.abs(a-b) + Math.max(0,Math.abs(a-b)-5)*2;
 let best = Infinity, middle = root, last = root;
 for (const a of walk ? tones : [root]) for (const b of tones) {
  if ((a-b)%12 === 0) continue;
  const score = cost(root,a)+cost(a,b)+1.5*cost(b,target)+(b===target ? 6 : 0);
  if (score < best) { best=score; middle=a; last=b; }
 }
 return { middle, last };
}

/** Optional second keyboard attack in an unsplit solo bar, outside cadences. */
export function soloKeyPickup(ctx: PerformanceBarContext): boolean {
 return ctx.isSectionFirstBar || !ctx.phrase4.isFinalBar;
}

/** One bar's phrasing decisions, as `waltzFeel` returns them: a section setup, the phrase's seeded shape and swell, and whether the bass walks. */
export interface WaltzFeel { setup: boolean; shape: number; swell: number; walk: boolean }

/** Both bass versions must open into three quarters at exactly the same places. */
export function waltzFeel(ctx: PerformanceBarContext, seed: number): WaltzFeel {
  const {phrase4,phrase8,isSectionFinalBar,isChorusFinalBar,isFinalBar}=ctx;
  const solo=ctx.role==='solo';
  const setup=isSectionFinalBar && !isFinalBar && (ctx.barsInSection>=4 || isChorusFinalBar);
  // A phrase swells into its second half. The peak and width vary by phrase.
  const shape=seedFrom('waltz',seed,ctx.sectionIndex,phrase8.index);
  const peak=.55+(shape%4)*.08;
  const swell=Math.max(0,1-Math.abs(phrase8.position-peak)/peak);
  return {setup,shape,swell,walk:solo || setup || (phrase4.isFinalBar && swell>.5)};
}

/**
 * Return a function that reshapes one freshly generated basic 3/4 bar in place
 * from its position in the performed form. Velocities move with the bar's
 * energy. Where one chord without a slash bass fills the bar, the bass leads
 * to the next written bass note with three walking quarters or a held note and
 * one approach, and holds a single note in the final bar. Where one chord
 * fills the bar, the keyboard's second attack moves to a swung offbeat or a
 * later quarter, or is dropped. The drums gain a setup figure in the last bar
 * of a chorus or of a section of four bars or more, and a crash where a later
 * head chorus begins.
 */
export function prepareWaltzPhrasing(form: PerformanceForm, harmony: HarmonicSegment[],
 options: { tempo:number; ppq:number; swing:number; instrument:BackingInstrument; seed:number }): (bar:number, events:GeneratedBacking) => void {
 const {tempo,ppq,swing,instrument,seed}=options;
 const spans=harmony.map(h=>({chord:h.chord,start:fractionToFloat(h.startOffset)*4,
  end:(fractionToFloat(h.startOffset)+fractionToFloat(h.duration))*4}));
 const seconds=60/tempo;
 return (bar:number, events:GeneratedBacking) => {
  const ctx=performanceBarContext(form,bar);
  if (!ctx) throw new Error('Missing performed waltz section');
  const {phrase4,isSectionFirstBar,isChorusFirstBar,isChorusFinalBar,isFinalBar}=ctx;
  const solo=ctx.role==='solo';
  const returning=!solo && ctx.chorusIndex>0;
  const {setup,shape,swell,walk}=waltzFeel(ctx,seed);
  const energy=(solo?5:returning?1:-3)+Math.round(swell*(6+shape%5))-(isFinalBar?6:0);
  const start=3*bar, stop=start+3;
  const chord=spans.find(s=>s.start<=start && s.end>=stop)?.chord;
  const next=spans.find(s=>s.start<=stop && s.end>stop)?.chord;
  const {bassEvents:bass,compEvents:keys,drumEvents:kit}=events;
  for (const note of bass) note.velocity+=energy;
  for (const chord of keys) chord.velocity+=energy;
  // Leave the basic trio's exact changes and written inversions intact.
  if (chord && !chord.bass && bass.length===3) {
   const target=next ? 36+pitchClassToNumber(next.bass??next.root) : bass[0].midi;
   const path=bassPath(bass[0].midi,CHORD_DEFINITIONS[chord.quality].intervals,target,walk);
   bass[2].midi=path.last;
   if (isFinalBar) {
    bass.length=1;
    bass[0].duration=2.85*seconds;
   } else if (walk) {
    bass[1].midi=path.middle;
   } else {
    bass.splice(1,1);
    bass[0].duration=1.85*seconds;
   }
  }
  if (chord && keys.length===2) {
   // Answer on a swung offbeat, or leave the end of the bar to the drums.
   const answer=!setup && !isFinalBar && (solo ? soloKeyPickup(ctx)
    : !isSectionFirstBar && (phrase4.barIndex===1 || (swell>.65 && shape%2===0)));
   if (answer) {
    // Echo the offbeat on the next phrase, sometimes moving it to a quarter.
    const variation=(shape+phrase4.index+phrase4.barIndex)%3;
    const offset=isSectionFirstBar || variation===0 ? 1+swing : variation;
    keys[0].duration=(offset-.12)*seconds;
    keys[1].absBeat=start+offset;
    keys[1].time=Math.round(keys[1].absBeat*ppq)+'i';
    keys[1].duration=(instrument==='organ' ? .93 : .68)*seconds;
    keys[1].velocity+=4;
   } else {
    keys.length=1;
    keys[0].duration=(setup ? 1.9 : instrument==='organ' ? 2.94 : 2.7)*seconds;
   }
  }
  for (const hit of kit) {
   hit.velocity*=1+energy/55;
   if (isSectionFirstBar && hit.absBeat===start) hit.velocity*=1.15;
  }
  /** Add a drum stroke `offset` beats into the bar. A crash is filed as an accent, a snare or cross-stick as commentary. */
  const add=(offset:number,drum:'snare'|'crossstick'|'crash',velocity:number):void=>{
   const absBeat=start+offset;
   kit.push({absBeat,time:Math.round(absBeat*ppq)+'i',drum,velocity,role:drum==='crash'?'accent':'commentary'});
  };
  if (setup) {
   const voice=solo || isChorusFinalBar ? 'snare' : 'crossstick';
   const strength=isChorusFinalBar ? .48 : .34+swell*.1;
   add(2,voice,strength);
   if (swing>0 && Math.round(swing*ppq)>0 && Math.round(swing*ppq)<ppq)
    add(2+swing,voice,strength*.78);
  }
  if (isChorusFirstBar && returning && !isFinalBar) add(0,'crash',.38);
  kit.sort((a,b)=>a.absBeat-b.absBeat);
 };
}
