import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';

it.each(['piano', 'organ'] as const)('plays three even ride notes over four walking beats (%s, S18/D10)', instrument => {
 const { phrase, bars } = buildListeningTuneSession({ tuneId: 'scenario-fly-me-to-the-moon', soloChoruses: 1 });
 const style = BACKING_STYLES.straight;
 const seed = 9;
 const params = { phraseId: phrase.id, tempo: 144, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
  sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
 const options = releasedBackingOptions(instrument, seed);
 const score = createRollingBacking(phrase.harmony, style, params, options);
 const control = createRollingBacking(phrase.harmony, style, params, { ...options, threeOverFour: undefined });
 const prepared = prepareReleasedArrangement(phrase.harmony, style, params, instrument, 4, seed);
 for (const name of ['swing', 'ballad', 'bossa-nova'] as const) {
  expect(createRollingBacking(phrase.harmony, BACKING_STYLES[name], params, options)).toEqual(
   createRollingBacking(phrase.harmony, BACKING_STYLES[name], params, { ...options, threeOverFour: undefined }));
 }
 let checkpoint: RollingBackingCheckpoint | undefined;
 let previous: RollingBackingCheckpoint | undefined;
 const marked = [];
 for (const bar of bars) {
  const played = advanceRollingBacking(score, checkpoint);
  const ordinary = advanceRollingBacking(control, previous);
  const cymbal = played.drumEvents.filter(hit => hit.drum === 'ride');
  if (played.ensembleDevelopment.drumPhrases[0].ride.mode === 'three-over-four') {
   expect(bar.context.role).toBe('solo');
   expect(cymbal).toHaveLength(3);
   const ticks = cymbal.map(hit => parseInt(hit.time, 10));
   for (const [i, tick] of ticks.entries()) {
    expect(Math.abs(tick - ticks[0] - i * 256)).toBeLessThanOrEqual(3);
   }
   cymbal.forEach((hit, i) => expect(hit.absBeat - bar.barIndex * 4).toBeCloseTo(i * 4 / 3, 9));
   expect(played.bassEvents.filter(note => Number.isInteger(note.absBeat)).map(note => note.absBeat % 4)).toEqual([0, 1, 2, 3]);
   expect(ordinary.drumEvents.filter(hit => hit.drum === 'ride').length).toBeGreaterThanOrEqual(4);
   expect(played.drumEvents.filter(hit => hit.drum !== 'ride')).toEqual(ordinary.drumEvents.filter(hit => hit.drum !== 'ride'));
   expect(prepared.drumEvents.filter(hit => Math.floor(hit.absBeat / 4) === bar.barIndex)).toEqual(played.drumEvents);
   expect(advanceRollingBacking(score, JSON.parse(JSON.stringify(checkpoint)))).toEqual(played);
   const busy = advanceRollingBacking(score, checkpoint, [{ source: 'scripted', barIndex: bar.barIndex,
    observedAtBar: bar.barIndex, confidence: 1, noteDensity: 1, restBeats: 0 }]);
   expect(busy.ensembleDevelopment.drumPhrases[0].ride.mode).not.toBe('three-over-four');
   marked.push(bar.barNumber);
  } else {
   expect(played.drumEvents).toEqual(ordinary.drumEvents);
  }
  expect(played.compEvents).toEqual(ordinary.compEvents);
  expect(played.bassEvents).toEqual(ordinary.bassEvents);
  checkpoint = played.checkpoint; previous = ordinary.checkpoint;
 }
 expect(marked).toEqual([50, 51, 58, 59]);
});
