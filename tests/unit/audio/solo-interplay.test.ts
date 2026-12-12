import { expect, it } from 'vitest';
import { MANKUNKU_BLUES } from '$lib/data/tunes';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import type { SoloFeature } from '$lib/audio/ensemble-plan';

const heard = (bar: number, noteDensity: number, restBeats: number): SoloFeature =>
	({ source: 'scripted', barIndex: bar, observedAtBar: bar, confidence: 1, noteDensity, restBeats });

it('keeps the drummer\'s displaced answer when the soloist is heard, and drops it only under a dense line', () => {
	const { phrase } = buildListeningTuneSession({ tuneId: MANKUNKU_BLUES.id, soloChoruses: 2 });
	const style = BACKING_STYLES.swing;
	const score = createRollingBacking(phrase.harmony, style, {
		phraseId: phrase.id, tempo: 128, ppq: 192, beatsPerBar: 4, swing: style.defaultSwing,
		performanceForm: phrase.performanceForm, sectionMap: phrase.sectionMap, ensemble: {}
	}, releasedBackingOptions('piano', 3));
	let checkpoint: RollingBackingCheckpoint | undefined;
	let answers = 0;
	for (let bar = 0; bar < score.totalBars; bar++) {
		const result = advanceRollingBacking(score, checkpoint);
		const answer = result.drumEvents.filter((event) => event.displacedAnswer);
		if (answer.length) {
			// The same bar, from the same committed past, with the soloist playing an ordinary line.
			const playing = advanceRollingBacking(score, checkpoint, [heard(bar, 0.5, 0)]);
			expect(playing.ensemblePlan.trace[0].soloEvidence).toBe('active');
			expect(playing.drumEvents.filter((event) => event.displacedAnswer).map((event) => event.absBeat))
				.toEqual(answer.map((event) => event.absBeat));
			// A dense line still gets the room.
			const dense = advanceRollingBacking(score, checkpoint, [heard(bar, 1, 0)]);
			expect(dense.drumEvents.some((event) => event.displacedAnswer)).toBe(false);
			expect(dense.drumEvents.some((event) => event.role === 'commentary')).toBe(false);
			// Time and pulse are untouched either way.
			for (const take of [playing, dense]) {
				expect(take.drumEvents.filter((event) => event.role === 'timekeeping').length).toBeGreaterThanOrEqual(4);
				expect(take.bassEvents.length).toBeGreaterThanOrEqual(2);
			}
			answers++;
		}
		checkpoint = result.checkpoint;
	}
	expect(answers).toBeGreaterThan(0);
});
