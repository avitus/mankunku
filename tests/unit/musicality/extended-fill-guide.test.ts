import { expect, it } from 'vitest';
import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { describeMusicianDecisions } from '$lib/musicality/musician-decisions';

it('describes the fill only when its strokes and underlying time reach the score', () => {
 const { phrase } = buildListeningTuneSession({ tuneId: 'scenario-all-the-things-you-are', soloChoruses: 1 });
 const style = BACKING_STYLES.straight;
 const barIndex = 51;
 const context = { barIndex, beatsPerBar: 4, ppq: 192, style: 'straight', orchestration: 'coordinated' } as const;
 const score = prepareReleasedArrangement(phrase.harmony, style, { ...context, phraseId: phrase.id, tempo: 144,
  swing: style.defaultSwing, sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {} }, 'piano', 4, 11);
 const action = (take: typeof score) => describeMusicianDecisions(take, context).find(card => card.instrument === 'drums')!.action;
 const guide = 'Fill in three over walking four';
 expect(action(score)).toBe(guide);
 for (const role of ['timekeeping', 'commentary']) {
  expect(action({ ...score, drumEvents: score.drumEvents.filter(hit =>
   hit.absBeat !== barIndex * 4 || hit.role !== role) })).not.toBe(guide);
 }
 expect(action({ ...score, bassEvents: score.bassEvents.filter(note => note.absBeat !== barIndex * 4 + 1) })).not.toBe(guide);
});
