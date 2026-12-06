import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { RHYTHM_REPLY } from '$lib/musicality/scenarios/rhythm-reply';
import { placeSnareReply, REPLY_SWING } from '$lib/musicality/snare-reply-trial';
import { advanceRollingBacking, createRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { fractionToFloat } from '$lib/music/intervals';

it('moves the same two snare strokes by exactly one bar under the same written and recorded solo', () => {
	const { phrase, bars, performedScore } = buildListeningTuneSession({ tuneId: RHYTHM_REPLY.id });
	expect(bars).toHaveLength(6);
	expect(phrase.notes).toEqual(performedScore?.sections[0].notes);
	const releases = phrase.notes.map(n => 4 * (fractionToFloat(n.offset) + fractionToFloat(n.duration)));
	expect(Math.max(...releases.filter(beat => beat <= 16))).toBe(9);
	const wav = readFileSync('static/musicality/rhythm-reply/tenor.wav');
	const rate = wav.readUInt32LE(24);
	const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
	expect(pcm.subarray(2 * rate, 4 * rate).some(v => Math.abs(v) > 1000)).toBe(true);
	expect(pcm.subarray(Math.round(4.81 * rate), Math.round(7.9 * rate)).every(v => Math.abs(v) < 150)).toBe(true);
	const ppq = 192;
	const score = createRollingBacking(phrase.harmony, BACKING_STYLES.swing, { phraseId: phrase.id, tempo: 120, ppq,
		beatsPerBar: 4, swing: REPLY_SWING, sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
	}, releasedBackingOptions('piano', 83));
	let checkpoint: RollingBackingCheckpoint | undefined;
	for (const { barIndex } of bars) {
		const bar = advanceRollingBacking(score, checkpoint);
		checkpoint = bar.checkpoint;
		const early = placeSnareReply(bar, 'first-breath', ppq);
		const late = placeSnareReply(bar, 'one-bar-later', ppq);
		if (barIndex !== 2 && barIndex !== 3) {
			expect(early).toBe(bar);
			expect(late).toBe(bar);
			continue;
		}
		for (const played of [early, late]) {
			expect(played.bassEvents).toBe(bar.bassEvents);
			expect(played.compEvents).toBe(bar.compEvents);
			expect(played.drumEvents.filter(hit => hit.drum !== 'snare')).toEqual(bar.drumEvents.filter(hit => hit.drum !== 'snare'));
			const hasReply = barIndex === 2 ? played === early : played === late;
			const strokes = played.drumEvents.filter(hit => hit.drum === 'snare');
			expect(strokes.map(hit => [parseInt(hit.time) - bar.startTick, hit.velocity])).toEqual(
				hasReply ? [[Math.round(1.62 * ppq), 0.46], [3 * ppq, 0.60]] : []);
		}
	}
});
