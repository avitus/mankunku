import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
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

const samples = Float32Array.of(0, 0.5);
const audio = { blob: mic, samples, sampleRate: 48000 };

/** A promise settled by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

/** The steps of a take that the tests spy on. */
type Spied = 'analyse' | 'save' | 'updateMetadata' | 'onScore' | 'onLive' | 'persistScore';
/** A take whose steps are spies. */
type SpiedTake = TakeFinish & Record<Spied, ReturnType<typeof vi.fn>>;

/** A take whose every step is a spy and records the order it ran in. */
function take(over: Partial<TakeFinish> = {}): { t: SpiedTake; order: string[] } {
	const order: string[] = [];
	/** A spy that writes `name` to `order` each time it runs and returns what `value` returns. */
	const step = <A extends unknown[], R>(name: string, value?: (...args: A) => R): Mock<(...args: A) => R> =>
		vi.fn((...args: A) => { order.push(name); return value?.(...args) as R; });
	const t = {
		parts: { playback: Promise.resolve(mix), scoring: Promise.resolve(audio) },
		sessionId: 's1',
		metadata,
		analyse: step('analyse', async () => outcome),
		save: step('save', async () => {}),
		updateMetadata: step('updateMetadata', async () => {}),
		onScore: step('onScore', () => true),
		onLive: step('onLive', () => true),
		persistScore: step('persistScore'),
		timer: createScoreTimer(),
		...over
	} as unknown as SpiedTake;
	return { t, order };
}

afterEach(() => vi.restoreAllMocks());

describe('finishTake', () => {
	it('replays as soon as the microphone audio is in hand, shows the score, then corrects the session row and the saved record', async () => {
		const { t, order } = take();
		await finishTake(t);
		expect(order).toEqual(['analyse', 'save', 'onScore', 'persistScore', 'updateMetadata']);
		expect(t.analyse).toHaveBeenCalledWith(audio);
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

	it('the replay does not wait for the MediaRecorder to stop', async () => {
		const playback = deferred<Blob>();
		const { t, order } = take({ parts: { playback: playback.promise, scoring: Promise.resolve(audio) } });
		const finished = finishTake(t);
		await vi.waitFor(() => expect(t.analyse).toHaveBeenCalled());
		// Scored, but not shown: whether the take is kept at all is not yet known.
		expect(order).toEqual(['analyse']);
		playback.resolve(mix);
		await finished;
		expect(order).toEqual(['analyse', 'save', 'onScore', 'persistScore', 'updateMetadata']);
	});

	it('the score is shown while the save is still under way, and the saved record is corrected only after it', async () => {
		const saving = deferred<void>();
		const { t, order } = take({ save: vi.fn(() => saving.promise) });
		const finished = finishTake(t);
		await vi.waitFor(() => expect(t.persistScore).toHaveBeenCalled());
		expect(order).toEqual(['analyse', 'onScore', 'persistScore']);
		expect(t.timer.timing()).toMatchObject({ shown: 'replay', saved: null });
		saving.resolve();
		await finished;
		expect(order).toEqual(['analyse', 'onScore', 'persistScore', 'updateMetadata']);
		expect((t.updateMetadata.mock.calls[0][0] as RecordingMetadata).scoreTiming!.saved).not.toBeNull();
	});

	it('an empty listening mix shows the live score and saves nothing, whatever the replay made of the take', async () => {
		const { t, order } = take({ parts: { playback: Promise.resolve(new Blob([])), scoring: Promise.resolve(audio) } });
		await finishTake(t);
		expect(order).toEqual(['analyse', 'onLive']);
		expect(t.persistScore).not.toHaveBeenCalled();
		expect(t.timer.timing().shown).toBe('live');
	});

	it('a take with no session row shows the live score and saves nothing', async () => {
		const { t } = take({ sessionId: undefined });
		await finishTake(t);
		expect(t.onLive).toHaveBeenCalledTimes(1);
		expect(t.save).not.toHaveBeenCalled();
		expect(t.onScore).not.toHaveBeenCalled();
	});

	it('no microphone audio: the take is saved as such, the live score shown, the timing kept', async () => {
		const { t, order } = take({ parts: { playback: Promise.resolve(mix), scoring: Promise.resolve(null) } });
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

	it('a take gone stale by the time its score comes: the row and the record are still corrected, and the timing does not say a score was shown', async () => {
		// CodeRabbit on PR #333. The page ignores a stale take's score on the
		// screen, and the saved timing said "replay score after N ms" all the same.
		const { t, order } = take({ onScore: vi.fn(() => false) });
		await finishTake(t);
		expect(t.onScore).toHaveBeenCalledWith(outcome);
		expect(order).toEqual(['analyse', 'save', 'persistScore', 'updateMetadata']);
		expect(t.onLive).not.toHaveBeenCalled();
		const saved = t.updateMetadata.mock.calls[0][0] as RecordingMetadata;
		expect(saved).toMatchObject({ score, scoreSource: 'replay' });
		expect(saved.scoreTiming).toMatchObject({ shown: null, scoreShown: null });
		expect(saved.scoreTiming?.analysisDone).not.toBeNull();
	});

	it('a stale take with no final score: the live score is not shown either, and the timing says so', async () => {
		const { t } = take({ analyse: vi.fn(async () => null), onLive: vi.fn(() => false) });
		await finishTake(t);
		expect(t.onLive).toHaveBeenCalledTimes(1);
		const saved = t.updateMetadata.mock.calls[0][0] as RecordingMetadata;
		expect(saved.scoreTiming).toMatchObject({ shown: null, scoreShown: null });
	});

	it('a failure to persist the final score does not bring the live score back', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { t } = take({ updateMetadata: vi.fn().mockRejectedValue(new Error('quota')) });
		await expect(finishTake(t)).resolves.toBeUndefined();
		expect(t.onScore).toHaveBeenCalledTimes(1);
		expect(t.onLive).not.toHaveBeenCalled();
	});

	it('a save that fails still shows the final score, and leaves the record it could not write alone', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { t } = take({ save: vi.fn().mockRejectedValue(new Error('chunk failed to load')) });
		await finishTake(t);
		expect(t.onScore).toHaveBeenCalledTimes(1);
		expect(t.persistScore).toHaveBeenCalledWith(score);
		expect(t.onLive).not.toHaveBeenCalled();
		expect(t.updateMetadata).not.toHaveBeenCalled();
	});

	it('recorders that fail to stop show the live score', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const failed = Promise.reject(new Error('stop failed'));
		failed.catch(() => {});
		const { t } = take({ parts: { playback: failed, scoring: Promise.resolve(audio) } });
		await finishTake(t);
		expect(t.onLive).toHaveBeenCalledTimes(1);
		expect(t.save).not.toHaveBeenCalled();
		expect(t.onScore).not.toHaveBeenCalled();
	});
});
