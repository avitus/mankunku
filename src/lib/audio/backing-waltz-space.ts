/** S3.3, S26, S40 and S48. Only the written line can be read ahead.
 * An empty solo part tells us nothing about what the player is improvising. */
import { extractSoundingNotes } from '$lib/music/expression';
import { fractionToFloat } from '$lib/music/intervals';
import type { Phrase } from '$lib/types/music';
import type { BackingInstrument } from '$lib/types/instruments';
import type { GeneratedBacking } from './backing-generation';
import { createRng, seedFrom } from './generation-rng';
import { performanceBarContext } from './performance-form';
import { soloKeyPickup } from './backing-waltz-phrasing';

type Turn = 'keys' | 'rim' | 'snare' | 'open';
export interface WaltzSpace {
 readonly turn: Turn;
 /** Withhold optional commentary only. Written attacks and time always survive. */
 readonly silence: { part: 'keys' | 'drums' | 'both'; beats: number;
  reason: 'busy-line' | 'let-ring' | 'avoid-overlap' };
 readonly changes: readonly number[];
}

/**
 * Plan, for each performed bar of a 3/4 form, who answers in the room the
 * written line leaves ('keys', 'rim' or 'snare') or that the bar stays 'open',
 * with the optional commentary to withhold. A bar with three or more written
 * attacks is 'open'. A quieter bar gets a turn only when it holds one chord
 * and no written attack after its downbeat; the seeded choice then follows
 * separate rules for head and solo choruses. Bars not fully covered by
 * harmony, solo breaks and a section's last bar get no plan (`undefined`).
 */
export function planWaltzSpace(phrase: Phrase, seed: number): readonly (WaltzSpace | undefined)[] {
 const form=phrase.performanceForm;
 if (!form) return [];
 const bars=Array.from({length:form.totalBars},()=>({attacks:0,last:-1,changes:[] as number[],covered:0}));
 for (const note of extractSoundingNotes(phrase.notes)) {
  const beat=fractionToFloat(note.offset)*4;
  const index=Math.floor(beat/3);
  if (bars[index]) {
   bars[index].attacks++;
   bars[index].last=Math.max(bars[index].last,beat-index*3);
  }
 }
 for (const segment of phrase.harmony) {
  const start=fractionToFloat(segment.startOffset)*4;
  const end=start+fractionToFloat(segment.duration)*4;
  for (let i=Math.max(0,Math.floor(start/3));i<bars.length && i*3<end;i++) {
   const from=Math.max(i*3,start);
   bars[i].changes.push(from);
   bars[i].covered+=Math.min(end,i*3+3)-from;
  }
 }
 const breaks=new Set(phrase.soloBreaks?.map(Math.floor));
 let lastReply: Turn | undefined;
 let lastOpen=false;
 let lastSnare=-Infinity;
 return bars.map((line,i):WaltzSpace|undefined=>{
  const ctx=performanceBarContext(form,i);
  if (!ctx || line.covered!==3 || breaks.has(i) || ctx.isSectionFinalBar) return;
  const before=bars[i-1];
  let turn:Turn;
  const busy=line.attacks>=3;
  if (busy) turn='open';
  else {
   if (ctx.isSectionFirstBar || breaks.has(i-1) || before.covered!==3 ||
    line.changes.length!==1 || line.last>0 || line.attacks>1) return;
   const rng=createRng(seedFrom('waltz-space',seed,ctx.chorusIndex,ctx.barInChorus));
   if (ctx.role==='solo') {
    // D76. Only answer a real, unbroken keyboard pickup. Allow at most
    // one snare reply per four bars. No assumption of a live soloist gap.
    const prior=performanceBarContext(form,i-1);
    if (!prior || !soloKeyPickup(prior) || before.changes.length!==1 || before.attacks || line.attacks ||
     i-lastSnare<4 || ctx.barsInSection-ctx.barInSection<3) return;
    if (ctx.barInChorus!==1 && !rng.chance(ctx.barInSection===1 ? .45 : .28)) return;
    turn='snare';
    lastSnare=i;
   } else {
    // P50 / D76. A moving head settles into a held note or rest. Give the
    // next opening a different colour, including the choice to leave it open.
    if (before.attacks<2 || before.last<1.5) return;
    turn=rng.weighted<Turn>([
     {value:'keys',weight:lastReply==='keys' ? 1 : 5},
     {value:'rim',weight:lastReply==='rim' ? 1 : 4},
     {value:'open',weight:lastOpen ? 1 : 4}
    ]);
    lastOpen=turn==='open';
    if (!lastOpen) lastReply=turn;
   }
  }
  return {turn,changes:line.changes,silence:{
   part:turn==='open' ? 'both' : turn==='keys' ? 'drums' : 'keys',
   beats:3,reason:busy ? 'busy-line' : turn==='open' ? 'let-ring' : 'avoid-overlap'
  }};
 });
}

/** Shape a new, uncommitted bar after phrase planning, before written gates. */
export function applyWaltzSpace(events:GeneratedBacking, plan:WaltzSpace,
 clock:{ppq:number;tempo:number;swing:number;instrument:BackingInstrument}): void {
 const {ppq,tempo,swing,instrument}=clock;
 const seconds=60/tempo;
 const start=plan.changes[0], end=start+plan.silence.beats;
 const keys=events.compEvents.filter(event=>plan.changes.includes(event.absBeat));
 if (!keys.length) return;
 events.compEvents=keys;
 for (const [i,chord] of keys.entries()) {
  const room=(keys[i+1]?.absBeat??end)-chord.absBeat;
  chord.duration=room*(instrument==='organ' ? .96 : .89)*seconds;
 }
 // A pair of short chords or two drum strokes, never both. Retain the
 // planted chord even when the keyboard yields the rest of the bar.
 if (plan.turn==='open') return;
 const late=Math.min(ppq-1,Math.round(Math.min(.75,Math.max(.5,swing))*ppq))/ppq;
 /** The tick time string for a position in quarter-note beats, rounded to a whole tick. */
 const tick=(beat:number):string=>Math.round(beat*ppq)+'i';
 if (plan.silence.part==='drums') {
  const chord=keys[0];
  chord.duration=1.38*seconds;
  for (const offset of [1+late,2]) {
   const absBeat=start+offset;
   keys.push({...chord,absBeat,time:tick(absBeat),notes:[...chord.notes],
    velocity:chord.velocity+(offset===2 ? 7 : 2),
    duration:(offset===2 ? (instrument==='organ' ? .78 : .56) : (1-late)*.82)*seconds});
  }
 } else {
  const drum=plan.turn==='rim' ? 'crossstick' : 'snare';
  for (const offset of [1,2+late]) {
   const absBeat=start+offset;
   events.drumEvents.push({absBeat,time:tick(absBeat),drum,role:'commentary',velocity:offset===1 ? .42 : .33});
  }
  events.drumEvents.sort((a,b)=>a.absBeat-b.absBeat);
 }
}
