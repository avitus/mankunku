import { expect, it } from 'vitest';
import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { createRollingBacking, advanceRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';

const guides = [
 { tuneId: 'scenario-fly-me-to-the-moon', seed: 14, bar: 57, offsets: [.5, 2.5], drums: ['snare', 'kick'], ordinary: [.5, 2] },
 { tuneId: 'scenario-all-the-things-you-are', seed: 6, bar: 43, offsets: [0, 1.5], drums: ['snare', 'snare'], ordinary: [1.5, 2.5] }
];

for (const guide of guides) {
 it.each(['piano', 'organ'] as const)(guide.tuneId + ' answers two actual drum strokes over the changes (%s, S3 and S10/P55)', instrument => {
  const { phrase, bars } = buildListeningTuneSession({ tuneId: guide.tuneId, soloChoruses: 1 });
  const style = BACKING_STYLES.swing;
  const params = { phraseId: phrase.id, tempo: 152, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
   sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} };
  const options = releasedBackingOptions(instrument, guide.seed);
  const score = createRollingBacking(phrase.harmony, style, params, options);
  const control = createRollingBacking(phrase.harmony, style, params, { ...options, keyboardDrumEcho: undefined });
  const prepared = prepareReleasedArrangement(phrase.harmony, style, params, instrument, 4, guide.seed);
  let checkpoint: RollingBackingCheckpoint | undefined;
  let previous: RollingBackingCheckpoint | undefined;
  const marked = [];
  for (const bar of bars) {
   const played = advanceRollingBacking(score, checkpoint);
   const ordinary = advanceRollingBacking(control, previous);
   if (bar.barNumber === guide.bar - 1) {
    const call = played.drumEvents.filter(hit => hit.role === 'commentary');
    expect(call.map(hit => hit.drum)).toEqual(guide.drums);
    expect(call.map(hit => hit.absBeat % 4)).toEqual(guide.offsets);
    expect(played.drumEvents).toEqual(ordinary.drumEvents);
   }
   if (played.ensembleDevelopment.pianoMotifs[0].reason === 'drum_echo') {
    const statement = checkpoint!.feedback!.previousDrumStatement!;
    expect(statement.barIndex).toBe(bar.barIndex - 1);
    expect(statement.hits.map(hit => hit.absBeat % 4)).toEqual(guide.offsets);
    expect(played.compEvents.map(hit => hit.absBeat % 4)).toEqual(guide.offsets);
    expect([...new Set(ordinary.compEvents.map(hit => hit.absBeat % 4))]).toEqual(guide.ordinary);
    expect(played.drumEvents.filter(hit => hit.role === 'commentary')).toEqual([]);
    expect(played.bassEvents).toEqual(ordinary.bassEvents);
    expect(prepared.compEvents.filter(hit => Math.floor(hit.absBeat / 4) === bar.barIndex)).toEqual(played.compEvents);
    expect(advanceRollingBacking(score, JSON.parse(JSON.stringify(checkpoint)))).toEqual(played);
    const busy = advanceRollingBacking(score, checkpoint, [{ source: 'scripted', barIndex: bar.barIndex,
     observedAtBar: bar.barIndex, confidence: 1, noteDensity: 1, restBeats: 0 }]);
    expect(busy.ensembleDevelopment.pianoMotifs[0].reason).not.toBe('drum_echo');
    marked.push(bar.barNumber);
   }
   checkpoint = played.checkpoint;
   previous = ordinary.checkpoint;
  }
  expect(marked).toEqual([guide.bar]);
 });
}
