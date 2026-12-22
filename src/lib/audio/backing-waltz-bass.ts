/** S48, B14–20, B28–29 and B59. Connect the existing three-quarter walks.
 * Only the written harmony and form are available ahead of playback. */
import { fractionToFloat } from '$lib/music/intervals';
import type { HarmonicSegment, Phrase } from '$lib/types/music';
import { bassScalePcs, chordToneIntervalsForBass } from './backing-bass';
import { waltzFeel } from './backing-waltz-phrasing';
import { createRng, seedFrom } from './generation-rng';
import { performanceBarContext } from './performance-form';
import { pitchClassToNumber } from './voicings';

export interface WaltzWalk {
 readonly notes: readonly [number, number, number];
 readonly target: number;
 readonly enclosure: boolean;
}

/**
 * Choose the three quarter notes of one walking bar as MIDI numbers: `root` on
 * beat one, then two notes that lead to `target`, the next bar's bass note.
 * At a turnaround whose root is within three semitones of the target, the last
 * two notes enclose the target from both sides. Otherwise the middle note is
 * a chord or scale tone within seven semitones of the root, the last note sits
 * one or two semitones from the target, and the line with the lowest score
 * wins. The score adds interval sizes, changes of direction, leaps over five
 * semitones, notes outside the chord or scale, and a seeded random term under
 * two.
 */
function connect(segment: HarmonicSegment, root: number, target: number, previous: WaltzWalk | undefined,
 turnaround: boolean, seed: number): WaltzWalk {
 const rng = createRng(seed);
 const scale = bassScalePcs(segment);
 const {third, fifth, seventh} = chordToneIntervalsForBass(segment.chord.quality);
 const tones = [third, fifth, seventh];
 const incoming = previous ? Math.sign(root - previous.notes[2]) : 0;
 // At a close turnaround, surround the next downbeat. Start on the side
 // opposite the root when it is already a semitone from the destination.
 if (turnaround && Math.abs(root - target) <= 3) {
  const side = Math.sign(target - root) || incoming || 1;
  return {notes:[root, target + side, target - side], target, enclosure:true};
 }

 let best = Infinity;
 let line: WaltzWalk | undefined;
 for (let middle = Math.max(28,root-7); middle <= Math.min(55,root+7); middle++) {
  const structural = tones.includes((middle-root+12)%12);
  if (middle === root || (!structural && !scale.includes(middle%12))) continue;
  for (const step of [-2,-1,1,2]) {
   const last = target - step;
   if (last < 28 || last > 55 || last === middle || last === root) continue;
   if (Math.abs(step) === 2 && !scale.includes(last%12)) continue;
   const a = middle-root, b = last-middle;
   const turn = (a*b < 0 ? 1 : 0) + (b*step < 0 ? 1 : 0);
   // Favour a single direction through the barline. Let close candidates
   // vary, but never trade a comfortable interval for a register jump.
   const score = Math.abs(a) + Math.abs(b) + Math.abs(step) + turn*2
    + Math.max(0,Math.abs(a)-5,Math.abs(b)-5)*6
    + (structural ? 0 : 1.5) + (incoming*a < 0 ? 1 : 0)
    + (scale.includes(last%12) ? 0 : 1) + rng.float()*2;
   if (score < best) {
    best = score;
    line = {notes:[root,middle,last], target, enclosure:false};
   }
  }
 }
 // Every supported chord has a third or fifth in range and two chromatic neighbours.
 if (!line) throw new Error('No playable waltz bass connection');
 return line;
}

/**
 * Plan a three-note walk for each performed bar of a 3/4 form, or `undefined`
 * where the bar does not walk. A bar walks when the form's feel asks for it,
 * one chord with no slash bass lasts from its downbeat to its bar line, it is
 * neither the final bar nor a solo break, and the next bar has harmony to
 * arrive on. Each bar's arrival note is chosen by working back from the last
 * bar, with a cost on the distance walked and on arrivals far from MIDI 40.
 */
export function planWaltzBass(phrase: Phrase, seed: number): (WaltzWalk | undefined)[] {
 const form = phrase.performanceForm;
 if (!form) return [];
 const spans = phrase.harmony.map(segment => {
  const start = fractionToFloat(segment.startOffset)*4;
  return {segment, start, end:start+fractionToFloat(segment.duration)*4};
 });
 const breaks = new Set(phrase.soloBreaks?.map(Math.floor));
 const bars = Array.from({length:form.totalBars}, (_,i) => {
  const ctx = performanceBarContext(form,i);
  const span = spans.find(s => s.start <= i*3 && s.end > i*3);
  if (!ctx || !span || breaks.has(i)) return;
  const {chord} = span.segment;
  const root = 36 + pitchClassToNumber(chord.bass ?? chord.root);
  const walk = !ctx.isFinalBar && !chord.bass && span.end >= (i+1)*3 && waltzFeel(ctx,seed).walk;
  return {root,walk,segment:span.segment,turnaround:ctx.isChorusFinalBar && ctx.role==='solo'};
 });
 // A slash chord or split bar can be the destination, but must keep its
 // own part. Never promise an arrival in a rest or across a break.
 /** Whether bar `i` walks and the bar after it has harmony to arrive on. */
 const canWalk = (i:number): boolean | undefined => bars[i]?.walk && !!bars[i+1];
 // Work back from fixed arrivals. A repeated chord may otherwise strand
 // the line an octave away from the next section. All costs concern the
 // written score only, and each new run starts in the reference register.
 const routes = bars.map(() => new Map<number,{cost:number; target:number}>());
 for (let i=bars.length-2; i>=0; i--) {
  const bar = bars[i], next = bars[i+1];
  if (!bar || !next || !canWalk(i)) continue;
  const exits = routes[i+1].size ? routes[i+1] : new Map([[next.root,{cost:0}]]);
  for (const start of [bar.root-12,bar.root,bar.root+12]) {
   if (start < 32 || start > 51) continue;
   let best = Infinity;
   for (const [target,exit] of exits) {
    const distance = Math.abs(start-target);
    const cost = exit.cost + distance + .24*Math.abs(target-40) + 4*Math.max(0,distance-7);
    if (cost < best) {
     best = cost;
     routes[i].set(start,{cost,target});
    }
   }
  }
 }
 const lines: (WaltzWalk | undefined)[] = [];
 for (const [i,bar] of bars.entries()) {
  const previous = lines[i-1];
  const root = previous?.target ?? bar?.root;
  const exit = root === undefined ? undefined : routes[i].get(root);
  lines.push(bar && root !== undefined && exit
   ? connect(bar.segment,root,exit.target,previous,bar.turnaround,seedFrom('waltz-bass',seed,i))
   : undefined);
 }
 return lines;
}
