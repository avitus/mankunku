import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishTake, type TakeFinish, type TakeOutcome } from '$lib/audio/take-finish';
import { createScoreTimer } from '$lib/audio/score-timing';
import type { RecordingMetadata } from '$lib/persistence/audio-store';
import type { Score } from '$lib/types/scoring';

const score = { overall: 0.91, grade: 'great' } as unknown as Score;
const liveScore = { overall: 0.5, grade: 'fair' } as unknown as Score;
const metadata = { phraseId: 'p', phraseName: 'P', source: 'ear-training', tempo: 100, key: 'C', swing: 0.5, score: liveScore, detectedNotes: [], backingTrackLog: null, bleedFilterLog: null, scoreSource: 'live' } as RecordingMetadata;
const mix = new Blob(['mix'], { type: 'audio/webm' });
const mic = new Blob(['mic'], { type: 'audio/wav' });
const outcome: TakeOutcome = { score, notes: [{ midi: 60 } as never], bleedLog: null, backingBleedOnsets: [0.5] };

/** A take whose every step is a spy and records the order it ran in. */
function take(over: Partial<TakeFinish> = {}) {
	const order: string[] = [];
	const step = <A extends unknown[], R>(name: string, value?: (...args: A) => R) =>
		vi.fn((...args: A) => { order.push(name); return value?.(...args) as R; });
	const t = {
		stopped: Promise.resolve({ blob: mix, scoringBlob: mic }),
		sessionId: 's1',
		metadata,
		analyse: step('analyse', async () => outcome),
		save: step('save', async () => {}),
		updateMetadata: step('updateMetadata', async () => {}),
		onScore: step('onScore'),
		onLive: step('onLive'),
		persistScore: step('persistScore'),
		timer: createScoreTimer(),
		...over
	} as unknown as TakeFinish & Record<'analyse' | 'save' | 'updateMetadata' | 'onScore' | 'onLive' | 'persistScore', ReturnType<typeof vi.fn>>;
	return { t, order };
}

afterEach(() => vi.restoreAllMocks());

describe('finishTake', () => {
	it('saves, replays, shows the final score, corrects the session row and the saved record', async () => {
		const { t, order } = take();
		await finishTake(t);
		expect(order).toEqual(['save', 'analyse', 'onScore', 'persistScore', 'updateMetadata']);
		expect(t.save).toHaveBeenCalledWith(mix, mic, { ...metadata, scoringAudio: 'microphone' });
		expect(t.onScore).toHaveBeenCalledWith(outcome);
		expect(t.persistScore).toHaveBeenCalledWith(score);
		const saved = t.updateMetadata.mock.calls[0][0] as RecordingMetadata;
		expect(saved).toMatchObject({ score, scoreSource: 'replay', detectedNotes: outcome.notes, bleedFilterLog: null, backingBleedOnsets: [0.5], scoringAudio: 'microphone' });
		expect(saved.scoreTiming).toMatchObject({ shown: 'replay' });
		for (const step of ['recordersStopped', 'saved', 'analysisStarted', 'analysisDone', 'scoreShown'] as const) {
			expect(saved.scoreTiming![step]).not.toBeNull();
		}
		expect(t.onLive).not.toHaveBeenCalled();
	});

	it('an empty listening mix shows the live score and saves nothing', async () => {
		const { t, order } = take({ stopped: Promise.resolve({ blob: new Blob([]), scoringBlob: mic }) });
		await finishTake(t);
		expect(order).toEqual(['onLive']);
		expect(t.timer.timing().shown).toBe('live');
	});

	it('a take with no session row shows the live score and saves nothing', async () => {
		const { t, order } = take({ sessionId: undefined });
		await finishTake(t);
		expect(order).toEqual(['onLive']);
	});

	it('no microphone audio: the take is saved as such, the live score shown, the timing kept', async () => {
		const { t, order } = take({ stopped: Promise.resolve({ blob: mix, scoringBlob: null }) });
		await finishTake(t);
		expect(order).toEqual(['save', 'onLive', 'updateMetadata']);
		expect(t.save).toHaveBeenCalledWith(mix, undefined, { ...metadata, scoringAudio: 'unavailable' });
		const saved = t.updateMetadata.mock.calls[0][0] as RecordingMetadata;
		expect(saved.score).toBe(liveScore);
		expect(saved.scoreSource).toBe('live');
		expect(saved.scoreTiming).toMatchObject({ shown: 'live', analysisStarted: null });
		expect('backingBleedOnsets' in saved).toBe(false);
	});

	it('a replay that fails shows the live score', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { t, order } = take({ analyse: vi.fn().mockRejectedValue(new Error('worker died')) });
		await finishTake(t);
		expect(order).toEqual(['save', 'onLive', 'updateMetadata']);
		expect(t.persistScore).not.toHaveBeenCalled();
	});

	it('a replay that read nothing shows the live score and still saves the bleed evidence', async () => {
		const { t, order } = take({ analyse: vi.fn(async () => ({ score: null, notes: [], bleedLog: null, backingBleedOnsets: [1.25] })) });
		await finishTake(t);
		expect(order).toEqual(['save', 'onLive', 'updateMetadata']);
		const saved = t.updateMetadata.mock.calls[0][0] as RecordingMetadata;
		expect(saved.backingBleedOnsets).toEqual([1.25]);
		expect(saved.score).toBe(liveScore);
		expect(saved.scoreSource).toBe('live');
	});

	it('a failure to persist the final score does not bring the live score back', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { t } = take({ updateMetadata: vi.fn().mockRejectedValue(new Error('quota')) });
		await expect(finishTake(t)).resolves.toBeUndefined();
		expect(t.onScore).toHaveBeenCalledTimes(1);
		expect(t.onLive).not.toHaveBeenCalled();
	});

	it('recorders that fail to stop show the live score', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { t, order } = take({ stopped: Promise.reject(new Error('stop failed')) });
		await finishTake(t);
		expect(order).toEqual(['onLive']);
	});

	it('a save that throws shows the live score once', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { t } = take({ save: vi.fn().mockRejectedValue(new Error('chunk failed to load')) });
		await finishTake(t);
		expect(t.onLive).toHaveBeenCalledTimes(1);
		expect(t.analyse).not.toHaveBeenCalled();
	});
});
