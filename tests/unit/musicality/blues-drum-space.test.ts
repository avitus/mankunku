import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BLUES_DRUM_SPACE, DRUM_SPACE_RECIPE } from '$lib/musicality/scenarios/blues-drum-space';
import { createDrySoloReader, makeDrumSpace } from '$lib/musicality/drum-space-trial';
import { createRollingBacking, advanceRollingBacking, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { drumBufferForVelocity } from '$lib/audio/sample-maps';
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

it.each([[true, .025], [true, .25], [false, .25]] as const)('responds to two dense bars (second bar present: %s, poll interval: %s s)', async (hearBoth, interval) => {
	const pcm = samples.slice();
	if (!hearBoth) pcm.fill(0, rate * 4, rate * 6);
	const reader = await createDrySoloReader(pcm, rate, score.sessionId, bars.length);
	expect(bars).toHaveLength(12);
	let checkpoint: RollingBackingCheckpoint | undefined;
	const changes = [];
	let t = 0;
	for (let i = 0; i < bars.length; i++) {
		const commitTime = Math.max(0, i * 2 - .45);
		for (; t <= commitTime; t += interval) reader.advance(t);
		expect(reader.windows().every(w => w.endSeconds <= commitTime && w.availableAtSeconds <= commitTime)).toBe(true);
		const base = advanceRollingBacking(score, checkpoint);
		checkpoint = base.checkpoint;
		if (i === 4) {
			expect(base.compEvents).toHaveLength(0);
			const optional = base.drumEvents.filter(e => e.drum === 'snare' && e.role === 'commentary');
			expect(optional.map(e => [e.absBeat, drumBufferForVelocity(e.drum, e.velocity)]))
				.toEqual([[18, 'snare_med'], [19.5, 'snare_med']]);
			expect(optional[1].velocity).toBeGreaterThan(optional[0].velocity);
		}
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
		{ drum: 'snare', absBeat: 18 }, { drum: 'snare', absBeat: 19.5 }
	] });
});
