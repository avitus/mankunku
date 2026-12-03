import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { createRollingBacking, advanceRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';

it.each(['piano', 'organ'] as const)('breaks Ballad two with a root, third and fifth (%s, S12/B3 and S13/B15, B27)', instrument => {
 const { phrase, bars } = buildListeningTuneSession({ tuneId: 'scenario-fly-me-to-the-moon', soloChoruses: 1 });
 const style = BACKING_STYLES.ballad;
 const params = { phraseId: phrase.id, tempo: 112, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
  sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
 const options = releasedBackingOptions(instrument, 10);
 const score = createRollingBacking(phrase.harmony, style, params, options);
 const control = createRollingBacking(phrase.harmony, style, params, { ...options, balladOutline: undefined });
 const prepared = prepareReleasedArrangement(phrase.harmony, style, params, instrument, 4, 10);
 let checkpoint: RollingBackingCheckpoint | undefined;
 let previous: RollingBackingCheckpoint | undefined;
 const marked: number[] = [];
 for (const bar of bars) {
  const played = advanceRollingBacking(score, checkpoint);
  const ordinary = advanceRollingBacking(control, previous);
  if (played.bassEvents.some(note => note.balladOutline)) {
   const [root, middle, last] = played.bassEvents;
   expect(played.bassEvents.map(note => note.absBeat % 4)).toEqual([0, 2, 3]);
   expect(bar.context.role).toBe('head');
   expect([[3, 7], [4, 7], [-5, -9], [-5, -8]]).toContainEqual([middle.midi - root.midi, last.midi - root.midi]);
   expect(played.compEvents).toEqual(ordinary.compEvents);
   expect(played.drumEvents).toEqual(ordinary.drumEvents);
   expect(ordinary.bassEvents.map(note => note.absBeat % 4)).toEqual([0, 2]);
   expect(played.checkpoint.bass.previousMidi).toBe(last.midi);
   expect(parseInt(middle.time) + middle.duration * params.tempo * params.ppq / 60).toBeLessThan(parseInt(last.time));
   expect(advanceRollingBacking(score, JSON.parse(JSON.stringify(checkpoint)))).toEqual(played);
   const busy = advanceRollingBacking(score, checkpoint, [{ source: 'scripted', barIndex: bar.barIndex,
    observedAtBar: bar.barIndex, confidence: 1, noteDensity: 1, restBeats: 0 }]);
   expect(busy.bassEvents.some(note => note.balladOutline)).toBe(false);
   expect(prepared.bassEvents.filter(note => Math.floor(note.absBeat / 4) === bar.barIndex).map(note => note.midi))
    .toEqual([root.midi, middle.midi, last.midi]);
   expect([root.midi, middle.midi, last.midi]).toEqual(bar.barNumber === 19 ? [43, 38, 35] : [43, 47, 50]);
   const landing = advanceRollingBacking(score, played.checkpoint).bassEvents[0];
   expect(landing.midi - last.midi).toBe(bar.barNumber === 19 ? 1 : -2);
   marked.push(bar.barNumber);
  }
  previous = ordinary.checkpoint;
  checkpoint = played.checkpoint;
 }
 expect(marked).toEqual([10, 19, 94]);
});

it('leaves the outline out of other styles and varies its placement across Ballad performances', () => {
 const { phrase } = buildListeningTuneSession({ tuneId: 'scenario-fly-me-to-the-moon', soloChoruses: 1 });
 const params = { phraseId: phrase.id, tempo: 112, ppq: 192, beatsPerBar: 4, swing: .5,
  sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
 const options = releasedBackingOptions('piano', 10);
 for (const name of ['straight', 'swing', 'bossa-nova'] as const) {
  const style = BACKING_STYLES[name];
  expect(createRollingBacking(phrase.harmony, style, params, options))
   .toEqual(createRollingBacking(phrase.harmony, style, params, { ...options, balladOutline: undefined }));
 }
 const placements = [0, 2, 3, 10].map(seed => {
  const score = createRollingBacking(phrase.harmony, BACKING_STYLES.ballad, params, releasedBackingOptions('piano', seed));
  let checkpoint: RollingBackingCheckpoint | undefined;
  const marked = [];
  for (let bar = 0; bar < score.totalBars; bar++) {
   const played = advanceRollingBacking(score, checkpoint);
   checkpoint = played.checkpoint;
   if (played.bassEvents.some(note => note.balladOutline)) marked.push(bar);
  }
  return marked.join(',');
 });
 expect(new Set(placements).size).toBeGreaterThan(1);
});
