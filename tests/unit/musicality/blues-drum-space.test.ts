import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BLUES_DRUM_SPACE, DRUM_SPACE_RECIPE } from '$lib/musicality/scenarios/blues-drum-space';
import { createDrySoloReader, makeDrumSpace } from '$lib/musicality/drum-space-trial';
import { createRollingBacking, advanceRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';

const { phrase, bars } = buildListeningTuneSession({ tuneId: BLUES_DRUM_SPACE.id });
const { tempo, swing, seed } = DRUM_SPACE_RECIPE;
const score = createRollingBacking(phrase.harmony, BACKING_STYLES.swing, {
	phraseId: phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing,
	sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
}, releasedBackingOptions('piano', seed));
const wav = readFileSync('static/musicality/blues-drum-space/tenor.wav');
const rate = wav.readUInt32LE(24);
const samples = Float32Array.from(new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2), n => n / 32768);

it.each([true, false])('responds only after two dense bars of the recorded tenor (second bar present: %s)', hearBoth => {
	const pcm = samples.slice();
	if (!hearBoth) pcm.fill(0, rate * 4, rate * 6);
	const reader = createDrySoloReader(pcm, rate, score.sessionId, bars.length);
	expect(bars).toHaveLength(12);
	let checkpoint: RollingBackingCheckpoint | undefined;
	const changes = [];
	let t = 0;
	for (let i = 0; i < bars.length; i++) {
		const commitTime = Math.max(0, i * 2 - .45);
		for (; t <= commitTime; t += .025) reader.advance(t);
		const base = advanceRollingBacking(score, checkpoint);
		checkpoint = base.checkpoint;
		const result = makeDrumSpace(base, reader.windows(), commitTime);
		if (result) {
			const { played, decision } = result;
			expect(played.bassEvents).toBe(base.bassEvents);
			expect(played.compEvents).toBe(base.compEvents);
			expect(played.drumEvents).toEqual(base.drumEvents.filter(e => e.role !== 'commentary' || !['kick','snare'].includes(e.drum)));
			expect(makeDrumSpace(base, reader.windows(), i * 2)).toBeUndefined();
			changes.push(decision);
		}
	}
	expect(changes, JSON.stringify(reader.windows().map(w => [w.barIndex, w.status, w.attackCount, w.confidence]))).toHaveLength(hearBoth ? 1 : 0);
	if (hearBoth) expect(changes[0]).toMatchObject({ sourceBars: [1, 2], responseBar: 4, strokes: [
		{ drum: 'snare', absBeat: 16.5 }, { drum: 'snare', absBeat: 19 }
	] });
});
