/** Jazz waltz S35, S44–48. One performed bar at a time, with optional phrase development. */
import { planWaltzVoicing } from './backing-waltz-voicing';
import { applyWaltzComping, planWaltzComping } from './backing-waltz-comping';
import { planWaltzBass } from './backing-waltz-bass';
import { planWaltzSpace, applyWaltzSpace } from './backing-waltz-space';
import { prepareWaltzPhrasing } from './backing-waltz-phrasing';
import type { Phrase } from '$lib/types/music';
import type { BackingInstrument } from '$lib/types/instruments';
import { fractionToFloat } from '$lib/music/intervals';
import { quarterBeatsPerBar } from '$lib/tunes/meter';
import { BACKING_STYLES } from './backing-styles';
import { MAX_ADAPTIVE_BARS, MAX_ADAPTIVE_LOOPS } from './backing-performance-limits';
import { prepareBasicMeterBars } from './backing-meter';
import { continuousPlanningHarmony, fitBackingToWrittenHarmony, playWrittenFine } from './written-harmony';
import { seedFrom } from './generation-rng';
import type { GeneratedBacking } from './backing-generation';
import type { RollingBackingBar, RollingBackingCheckpoint } from './backing-rolling';

export interface WaltzCheckpoint extends Pick<RollingBackingCheckpoint, 'version' | 'sessionId' | 'fingerprint' | 'nextBar' | 'checkpointId'> {
 readonly meter: '3/4';
 readonly committedThroughTick: number;
}
export interface WaltzBar extends Pick<RollingBackingBar, 'version' | 'sessionId' | 'fromBar' | 'toBarExclusive' |
 'startTick' | 'earliestTick' | 'committedThroughTick' | 'previousCheckpointId' | 'bassEvents' | 'compEvents' |
 'drumEvents' | 'sourceBarIndex' | 'loopIndex'> {
 readonly checkpoint: WaltzCheckpoint;
}

/** The frozen definition of one rolling jazz-waltz take, as `createRollingWaltz` returns it. */
export interface WaltzDefinition {
 readonly sessionId: string;
 readonly fingerprint: string;
 readonly style: 'swing';
 readonly meter: '3/4';
 readonly beatsPerBar: number;
 readonly tempo: number;
 readonly ppq: number;
 readonly totalBars: number;
 readonly sourceBars: number;
 /** Generate one bar of the source form, with tick times counted from the start of the form. */
 readonly render: (bar: number) => GeneratedBacking;
}

/**
 * Build the definition of one rolling jazz-waltz take from a 3/4 phrase that
 * carries a performance form. Checks the form, the clock and the harmony
 * (chords in order, on a half-beat grid), plans the basic trio and the layers
 * the `phrasing` option selects, and returns a frozen definition whose
 * `render(bar)` generates one bar of the source form.
 */
export function createRollingWaltz(input: Phrase, options: {
 tempo: number; ppq: number; swing: number; instrument: BackingInstrument; seed: number; loopCount?: number; melodySwing?: number; phrasing?: boolean | 'dialogue' | 'walking' | 'comping' | 'connected';
}): WaltzDefinition {
 const {tempo, ppq, swing, instrument, seed, loopCount = 1, melodySwing = .5} = options;
 const phrase = structuredClone(input);
 const {timeSignature, harmony, performanceForm: form} = phrase;
 if (timeSignature[0] !== 3 || timeSignature[1] !== 4 || !form || !harmony.length ||
  !Number.isInteger(form.totalBars) || form.totalBars < 1 || form.totalBars > 128 ||
  !Number.isInteger(loopCount) || loopCount < 1 || loopCount > MAX_ADAPTIVE_LOOPS ||
  loopCount * form.totalBars > MAX_ADAPTIVE_BARS || !Number.isInteger(ppq) || ppq < 2 || ppq % 2 ||
  !(tempo >= 30 && tempo <= 320 && swing >= 0 && swing < 1 && melodySwing >= 0 && melodySwing < 1) ||
  !Number.isSafeInteger(seed)) throw new Error('Expected a finite 3/4 Swing form and clock');
 const beatsPerBar = quarterBeatsPerBar(timeSignature);
 const sourceBars = form.totalBars, totalBars = sourceBars * loopCount;
 const length = sourceBars * beatsPerBar;
 let end = 0;
 for (const segment of harmony) {
  const start = fractionToFloat(segment.startOffset) * 4, duration = fractionToFloat(segment.duration) * 4;
  if (!Number.isSafeInteger(start * 2) || !Number.isSafeInteger(duration * 2) || duration <= 0 ||
   start < end || (!phrase.writtenHarmonyOnly && start !== end)) throw new Error('Invalid 3/4 harmony');
  end = start + duration;
 }
 if (end > length || (end !== length && !phrase.writtenHarmonyOnly)) throw new Error('Incomplete 3/4 form');
 const params = {phraseId:phrase.id, tempo, ppq, beatsPerBar, swing, performanceForm:form};
 const plan = prepareBasicMeterBars(continuousPlanningHarmony(harmony,length), BACKING_STYLES.swing, params, instrument, 4, seed);
 const shape = options.phrasing ? prepareWaltzPhrasing(form,harmony,options) : undefined;
 const voicings = options.phrasing==='connected' ? planWaltzVoicing(phrase) : undefined;
 const rhythmic = options.phrasing==='comping' || options.phrasing==='connected';
 const walks = options.phrasing==='walking' || rhythmic ? planWaltzBass(phrase,seed) : undefined;
 const space = walks || options.phrasing==='dialogue' ? planWaltzSpace(phrase,seed) : undefined;
 const comping = rhythmic ? planWaltzComping(phrase,seed,space) : undefined;
 const identity = JSON.stringify([timeSignature,params,instrument,seed,loopCount,melodySwing,
  harmony,phrase.notes,phrase.writtenHarmonyOnly,phrase.soloBreaks]);
 const version = voicings ? 'waltz-connected-v1' : comping ? 'waltz-comping-v1' : walks ? 'waltz-walking-v1'
  : space ? 'waltz-dialogue-v1' : shape ? 'waltz-phrased-v1' : 'waltz-v1';
 const fingerprint = [version,identity.length,seedFrom('score-a',identity),seedFrom('score-b',identity)].join(':');
 const sessionId = 'rolling:' + fingerprint;
 /**
  * Generate the bass, comp and drum events of one bar of the source form, with
  * tick times counted from the start of the form. The basic trio bar comes
  * first; the selected phrasing, walking bass, comping or space, and voicing
  * layers then rewrite it; written rests, solo breaks and a written final
  * chord are applied last.
  */
 function render(bar: number): GeneratedBacking {
  let events: GeneratedBacking = {bassEvents:[],compEvents:[],drumEvents:[]};
  plan.append(bar, events);
  shape?.(bar,events);
  const walk = walks?.[bar];
  if (walk) walk.notes.forEach((midi,i) => { events.bassEvents[i].midi = midi; });
  if (comping?.[bar]) applyWaltzComping(events,comping[bar],{ppq,tempo,swing,instrument});
  else if (space?.[bar]) applyWaltzSpace(events,space[bar],{ppq,tempo,swing,instrument});
  if (voicings) for (const attack of events.compEvents) {
   const span=voicings[bar].find(s=>attack.absBeat>=s.start && attack.absBeat<s.end);
   if (span) attack.notes=[...span.notes];
  }
  if (phrase.writtenHarmonyOnly || phrase.soloBreaks?.length)
   events = fitBackingToWrittenHarmony(events,harmony,tempo,ppq,phrase.soloBreaks,beatsPerBar);
  const final = harmony.at(-1)!;
  return bar === sourceBars - 1 && final.writtenFine ? playWrittenFine(events,phrase,final,params,melodySwing) : events;
 }
 return Object.freeze({sessionId, fingerprint, style:'swing' as const, meter:'3/4' as const, beatsPerBar,
  tempo, ppq, totalBars, sourceBars, render});
}

// The basic trio has no carried releases or mutable phrase memory. Its entire
// continuation is the next bar on this exact score, including the loop index.
/**
 * Generate the next bar of a waltz take: bar 0 when there is no checkpoint,
 * else the bar the previous checkpoint names. The bar is rendered at its index
 * in the source form and its events are moved later by the whole loops already
 * played, in beats and ticks. Throws when the checkpoint is not this score's
 * or the take has no bars left.
 */
export function advanceRollingWaltz(score: WaltzDefinition, previous?: WaltzCheckpoint): WaltzBar {
 const {sessionId, fingerprint, meter, beatsPerBar, ppq, sourceBars} = score;
 const bar = previous ? previous.nextBar : 0;
 const ticks = beatsPerBar * ppq;
 /** The id of the checkpoint whose next bar is `next`: the session id, a colon and that bar number. */
 const id = (next: number): string => sessionId + ':' + next;
 if (meter !== '3/4' || beatsPerBar !== 3 || !Number.isSafeInteger(bar) || bar >= score.totalBars ||
  (previous && (previous.version !== 1 || previous.meter !== meter || previous.sessionId !== sessionId ||
   previous.fingerprint !== fingerprint || bar < 1 || previous.committedThroughTick !== bar * ticks ||
   previous.checkpointId !== id(bar)))) throw new Error('Invalid or exhausted waltz checkpoint');
 const sourceBarIndex = bar % sourceBars, loopIndex = Math.floor(bar / sourceBars);
 const events = score.render(sourceBarIndex);
 const shift = (bar - sourceBarIndex) * beatsPerBar;
 const all = [...events.bassEvents,...events.compEvents,...events.drumEvents];
 let earliestTick = all.length ? (bar+1)*ticks : bar*ticks;
 for (const event of all) {
  const tick = parseInt(event.time,10) + shift*ppq;
  if (shift) { event.absBeat += shift; event.time = tick + 'i'; }
  earliestTick = Math.min(earliestTick,tick);
 }
 const committedThroughTick = (bar+1)*ticks;
 return {version:1, sessionId, fromBar:bar, toBarExclusive:bar+1, sourceBarIndex, loopIndex, startTick:bar*ticks,
  earliestTick, committedThroughTick, previousCheckpointId:previous?.checkpointId ?? null,
  checkpoint:Object.freeze({version:1, sessionId, fingerprint, meter, nextBar:bar+1, checkpointId:id(bar+1), committedThroughTick}),
  bassEvents:events.bassEvents, compEvents:events.compEvents, drumEvents:events.drumEvents};
}
