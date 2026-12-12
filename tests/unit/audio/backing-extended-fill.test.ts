import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';

it.each(['piano', 'organ'] as const)('sets up two marked entrances over walking four (%s, D67–70)', instrument => {
 const { phrase, bars } = buildListeningTuneSession({ tuneId: 'scenario-all-the-things-you-are', soloChoruses: 1 });
 const style = BACKING_STYLES.straight;
 const params = { phraseId: phrase.id, tempo: 144, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
  sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
 const options = releasedBackingOptions(instrument, 11);
 const score = createRollingBacking(phrase.harmony, style, params, options);
 const control = createRollingBacking(phrase.harmony, style, params, { ...options, extendedSectionFill: undefined });
 for (const name of ['swing', 'bossa-nova', 'ballad'] as const) {
  expect(createRollingBacking(phrase.harmony, BACKING_STYLES[name], params, options).fingerprint).toBe(
   createRollingBacking(phrase.harmony, BACKING_STYLES[name], params, { ...options, extendedSectionFill: undefined }).fingerprint);
 }
 let previous: RollingBackingCheckpoint | undefined;
 let baseline: RollingBackingCheckpoint | undefined;
 const marked: number[] = [];
 for (const { barIndex, barNumber } of bars) {
  const played = advanceRollingBacking(score, previous);
  const ordinary = advanceRollingBacking(control, baseline);
  const decision = played.ensembleDevelopment.drumPhrases[0].commentary;
  const start = barIndex * 4;
  if (decision.sourceId === 'extended-three-fill') {
   expect(ordinary.ensembleDevelopment.drumPhrases[0].commentary.sourceId).not.toBe(decision.sourceId);
   const accents = played.drumEvents.filter(hit => hit.role === 'commentary');
   expect(accents.map(hit => hit.drum)).toEqual(['snare', 'kick', 'snare']);
   accents.forEach((hit, i) => {
    expect(hit.absBeat).toBeCloseTo(start + i * 4 / 3, 9);
    expect(Math.abs(parseInt(hit.time) - (start + i * 4 / 3) * params.ppq)).toBeLessThan(8);
   });
   for (const beat of [0, 1, 2, 3]) {
    expect(played.bassEvents.some(note => note.absBeat === start + beat)).toBe(true);
    expect(played.drumEvents.some(hit => hit.role === 'timekeeping' && ['ride', 'hihat'].includes(hit.drum) &&
     hit.absBeat === start + beat)).toBe(true);
   }
   expect(played.drumEvents.filter(hit => hit.drum === 'hihat-pedal').map(hit => hit.absBeat - start)).toEqual([1, 3]);
   expect(played.ensemblePlan.bars[0].setupFor?.targetBarIndex).toBe(barIndex + 1);
   expect(advanceRollingBacking(score, JSON.parse(JSON.stringify(previous)))).toEqual(played);
   const busy = advanceRollingBacking(score, previous, [{ source: 'scripted', barIndex,
    observedAtBar: barIndex, confidence: 1, noteDensity: 1, restBeats: 0 }]);
   expect(busy.ensembleDevelopment.drumPhrases[0].commentary.sourceId).not.toBe(decision.sourceId);
   marked.push(barNumber);
  }
  if (marked.includes(barNumber - 1)) {
   const landing = played.bassEvents.find(note => note.absBeat === start);
   expect(landing).toBeDefined();
   expect(played.drumEvents.filter(hit => hit.role === 'accent' && hit.time === landing!.time)
    .map(hit => hit.drum).sort()).toEqual(['crash', 'kick']);
  }
  expect(played.bassEvents).toEqual(ordinary.bassEvents);
  expect(played.compEvents).toEqual(ordinary.compEvents);
  previous = played.checkpoint;
  baseline = ordinary.checkpoint;
 }
 expect(marked).toEqual([52, 72]);
});
