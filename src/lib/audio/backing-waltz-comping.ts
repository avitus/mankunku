/** S48, S6 P5 and P12–14. Reprise a short upbeat in the written room
 * between melody phrases, then move it against the three-quarter walk. */
import { extractSoundingNotes } from '$lib/music/expression';
import { fractionToFloat } from '$lib/music/intervals';
import type { Phrase } from '$lib/types/music';
import type { BackingInstrument } from '$lib/types/instruments';
import type { CompEvent, GeneratedBacking } from './backing-generation';
import { seedFrom } from './generation-rng';
import { performanceBarContext } from './performance-form';
import { planWaltzSpace, type WaltzSpace } from './backing-waltz-space';

export type WaltzComp = 'late' | 'early';

/**
 * Choose, for each performed bar of a 3/4 form, whether the keyboard plays the
 * 'late' or the 'early' reattack pattern or leaves the bar as generated
 * (`undefined`). A head bar whose space plan gives the turn to the keys plays
 * 'late' in the first chorus and 'early' in later ones. In solo sections, two
 * or three clear bars in a row state one pattern and answer with the other in
 * the last of them. A bar is clear when one chord fills it, it has no written
 * notes and no space plan, the next bar plans no snare reply, and more than
 * two bars remain before the section ends.
 */
export function planWaltzComping(phrase: Phrase, seed: number,
 space: readonly (WaltzSpace | undefined)[] = planWaltzSpace(phrase,seed)): (WaltzComp | undefined)[] {
 const form = phrase.performanceForm;
 const result: (WaltzComp | undefined)[] = Array(form?.totalBars ?? 0).fill(undefined);
 if (!form) return result;
 const blocked = new Set(phrase.soloBreaks?.map(Math.floor));
 const written = new Set(extractSoundingNotes(phrase.notes).map(note=>Math.floor(fractionToFloat(note.offset)*4/3)));
 const clear = new Set<number>();
 for (const segment of phrase.harmony) {
  const start = fractionToFloat(segment.startOffset)*4;
  const end = start + fractionToFloat(segment.duration)*4;
  for (let i=Math.ceil(start/3); i<form.totalBars && (i+1)*3<=end; i++) {
   const ctx = performanceBarContext(form,i);
   if (!ctx || ctx.isSectionFinalBar || blocked.has(i)) continue;
   if (ctx.role==='head' && space[i]?.turn==='keys') {
    // Only speak in the keyboard's existing opening. On the return the
    // short reply moves forward a beat, then settles on three.
    result[i] = ctx.chorusIndex===0 ? 'late' : 'early';
   }
   if (ctx.role==='solo' && ctx.barsInSection-ctx.barInSection>2 && !written.has(i) && !space[i] && space[i+1]?.turn!=='snare') clear.add(i);
  }
 }
 // Allow an unaltered bar between statements. Even a held harmony must
 // leave room for the section setup, and no pickup is borrowed from a snare reply.
 let next: WaltzComp = 'late';
 let first = true;
 for (let i=0;i<form.totalBars;i++) {
  if (!clear.has(i) || !clear.has(i+1)) continue;
  const repeat = clear.has(i+2) && (first || seedFrom('waltz-comp',seed,i)%2===0);
  const answer = i + (repeat ? 2 : 1);
  result.fill(next,i,answer);
  next = next==='early' ? 'late' : 'early';
  result[answer] = next;
  first = false;
  i = answer+1;
 }
 return result;
}

/**
 * Rewrite one bar's comp events to the given pattern, in place. The bar's
 * first chord keeps its attack and voicing and is shortened to end just before
 * a reattack on the swung offbeat, one beat later for 'late' than for 'early';
 * 'early' adds a second reattack two beats after the first chord. Does nothing
 * when the bar has no comp event.
 */
export function applyWaltzComping(events: GeneratedBacking, pattern: WaltzComp,
 clock: {ppq:number; tempo:number; swing:number; instrument:BackingInstrument}): void {
 const chord = events.compEvents[0];
 if (!chord) return;
 const {ppq,tempo,swing,instrument} = clock;
 const seconds = 60/tempo;
 const organ = instrument==='organ';
 const swung = Math.min(ppq-1,Math.round(Math.min(.75,Math.max(.5,swing))*ppq))/ppq;
 const pickup = (pattern==='late' ? 1 : 0) + swung;
 /** A copy of the bar's first chord `offset` beats later, `beats` beats long, with `accent` added to its velocity. */
 const attack = (offset:number, beats:number, accent:number): CompEvent => {
  const absBeat = chord.absBeat+offset;
  return {...chord, notes:[...chord.notes], absBeat, time:Math.round(absBeat*ppq)+'i',
   duration:beats*seconds, velocity:chord.velocity+accent};
 };
 // Preserve the written downbeat and its voicing. Each reattack releases
 // before the next onset, including at the coarsest supported tick grid.
 chord.duration = (pickup-(organ ? .08 : .14))*seconds;
 events.compEvents = [chord, attack(pickup,organ ? .38 : .28,8)];
 if (pattern==='early') events.compEvents.push(attack(2,organ ? .86 : .68,3));
}
