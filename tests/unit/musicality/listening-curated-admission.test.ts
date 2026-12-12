import { listeningScoreBars } from '$lib/musicality/listening-score';
import { describe, expect, it } from 'vitest';
import { RHYTHM_CHANGES } from '$lib/data/tunes';
import { buildListeningTuneSession, assessCuratedListeningTune } from '$lib/musicality/listening-tunes';

describe('curated listening arrangement admission', () => {
	it('admits the complete 128-bar Rhythm Changes head, two solos and head out', () => {
		const session = buildListeningTuneSession({ tuneId: RHYTHM_CHANGES.id, soloChoruses: 2 });
		expect(session.bars).toHaveLength(128);
		expect(session.phrase.performanceForm.choruses.map(pass => pass.role)).toEqual(['head', 'solo', 'solo', 'head']);
		expect(session.bars.at(-1)?.context.isFinalBar).toBe(true);
	});

	it('returns a recoverable reason for excessive or unavailable curated choices', () => {
		for (const soloChoruses of [3, 4]) {
			expect(assessCuratedListeningTune({ tuneId: RHYTHM_CHANGES.id, soloChoruses })).toEqual({
				ok: false,
				reason: 'This arrangement exceeds the 128-bar listening limit; choose fewer solo choruses or a shorter chart'
			});
		}
		expect(assessCuratedListeningTune({ tuneId: RHYTHM_CHANGES.id, soloChoruses: 2 }).ok).toBe(true);
		expect(assessCuratedListeningTune({ tuneId: 'unavailable-chart' })).toEqual({ ok: false, reason: 'Unknown listening tune' });
	});

	it.each([3, 4])('rejects Rhythm Changes with %i solos instead of truncating the full tune', (soloChoruses) => {
		expect(() => buildListeningTuneSession({ tuneId: RHYTHM_CHANGES.id, soloChoruses }))
			.toThrow('128-bar listening limit; choose fewer solo choruses or a shorter chart');
	});
});

describe('production listening scenarios', () => {
 it.each([
  ['scenario-fly-me-to-the-moon', 'C', 32, 2, 'Am7'],
  ['scenario-all-the-things-you-are', 'Ab', 36, 1, 'F-7']
 ] as const)('opens the accompanied form of %s with a playable default', (tuneId, key, bars, solos, first) => {
  const take = buildListeningTuneSession({ tuneId });
  expect(take.tune.key).toBe(key);
  expect(take.chorusBars).toBe(bars);
  expect(take.soloChoruses).toBe(solos);
  expect(take.bars).toHaveLength((solos + 2) * bars);
  expect(take.bars[0].chordSymbols).toEqual([first]);
  expect(take.phrase.performanceForm.choruses.at(-1)?.role).toBe('head');
  expect(take.tune.sections.every(section => section.notes.length && section.harmony.length)).toBe(true);
 });
});

it('prints and locates the synthetic part only in solo choruses and transposes its tied note', () => {
 const take = buildListeningTuneSession({ tuneId: 'scenario-synthetic-sax', key: 'D', soloChoruses: 1 });
 const [head, solo, out] = take.performedScore!.sections;
 expect(take.bars).toHaveLength(36);
 expect([head, solo, out].map(s => s.label)).toEqual(['Head in', 'Solo', 'Head out']);
 expect(head.notes).toHaveLength(0);
 expect(out.notes).toHaveLength(0);
 expect(solo.notes.filter(n => n.pitch === 71 && [4,5].includes(n.offset[0]) && n.offset[1] === 1))
  .toEqual([{ pitch: 71, offset: [4,1], duration: [1,1], tied: true }, { pitch: 71, offset: [5,1], duration: [1,1] }]);
 expect(take.phrase.notes.every(n => { const bar = n.offset[0]/n.offset[1]; return bar >= 12 && bar < 24 && (bar < 18 || bar >= 20); })).toBe(true);
 expect(listeningScoreBars(take)).toEqual(Array.from({length: 36}, (_, i) => i));
});
