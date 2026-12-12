import { expect, it } from 'vitest';
import { RHYTHM_CHANGES } from '$lib/data/tunes';
import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';

it.each(['piano', 'organ'] as const)('plays a pair of rim clicks in Straight time with %s (S20/D31–32)', instrument => {
 const { phrase, bars } = buildListeningTuneSession({ tuneId: RHYTHM_CHANGES.id, soloChoruses: 1 });
 const style = BACKING_STYLES.straight;
 const params = { phraseId: phrase.id, tempo: 160, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
  sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
 const options = releasedBackingOptions(instrument, 8);
 const score = createRollingBacking(phrase.harmony, style, params, options);
 const ordinary = createRollingBacking(phrase.harmony, style, params, { ...options, rimBackbeat: undefined });
 let prior: RollingBackingCheckpoint | undefined;
 let checkpoint: RollingBackingCheckpoint | undefined;
 const landmarks: number[] = [];
 for (const bar of bars) {
  const played = advanceRollingBacking(score, checkpoint);
  const old = advanceRollingBacking(ordinary, prior);
  prior = old.checkpoint;
  const trace = played.ensembleDevelopment.drumPhrases![0];
  if (trace.commentary.sourceId === 'rim-backbeat') {
   const rim = played.drumEvents.filter(e => e.drum === 'crossstick');
   expect(rim.map(e => e.absBeat % 4)).toEqual([1, 3]);
   expect(trace.commentary.hits.map(hit => hit.drum)).toEqual(['crossstick','crossstick']);
   expect(trace.commentary.hits.length).toBeLessThanOrEqual(played.ensemblePlan.bars[0].drums.maxCommentaryHits);
   expect(advanceRollingBacking(score, checkpoint && JSON.parse(JSON.stringify(checkpoint)))).toEqual(played);
   expect(played.drumEvents.filter(e => e.role === 'timekeeping')).toEqual(old.drumEvents.filter(e => e.role === 'timekeeping'));
   expect(old.drumEvents.filter(e => e.drum === 'crossstick').map(e => e.absBeat % 4)).not.toEqual([1, 3]);
   const busy = advanceRollingBacking(score, checkpoint, [{ source: 'scripted', barIndex: bar.barIndex, observedAtBar: bar.barIndex, confidence: 1, noteDensity: 1, restBeats: 0 }]);
   expect(busy.ensembleDevelopment.drumPhrases![0].commentary.sourceId).not.toBe('rim-backbeat');
   landmarks.push(bar.barNumber);
  }
  checkpoint = played.checkpoint;
 }
 expect(landmarks).toEqual([42, 43, 44, 58]);
 const prepared = prepareReleasedArrangement(phrase.harmony, style, params, instrument, 4, 8);
 for (const number of landmarks) {
  expect(prepared.drumEvents.filter(e => e.drum === 'crossstick' && Math.floor(e.absBeat / 4) + 1 === number)
   .map(e => e.absBeat % 4)).toEqual([1, 3]);
 }
});
