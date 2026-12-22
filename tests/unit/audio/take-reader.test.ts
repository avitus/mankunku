import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTakeReader, type TakeReader, type TakeScoringContext, type TakeWorkerResult } from '$lib/audio/take-reader';
import type { TakeMessage } from '$lib/audio/take-reader-core';

/** A worker that keeps what it was sent and answers when told to. */
class FakeWorker {
	posted: { message: TakeMessage; transfer: Transferable[] }[] = [];
	terminated = false;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: ((event: { message: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	/** Keep the message and what was handed over with it; nothing is sent anywhere. */
	postMessage(message: TakeMessage, transfer: Transferable[] = []): void {
		this.posted.push({ message, transfer });
	}
	/** Note that the reader closed this worker. */
	terminate(): void {
		this.terminated = true;
	}
	/** The messages of one kind, in order. */
	sent<T extends TakeMessage['type']>(type: T): Extract<TakeMessage, { type: T }>[] {
		return this.posted.map((p) => p.message).filter((m): m is Extract<TakeMessage, { type: T }> => m.type === type);
	}
}

/** A reader over fake workers, each one kept. */
function reader(table: Float32Array | null = Float32Array.of(-1, 0, 1)): { made: TakeReader; workers: FakeWorker[] } {
	const workers: FakeWorker[] = [];
	const made = createTakeReader(table, () => {
		const worker = new FakeWorker();
		workers.push(worker);
		return worker as unknown as Worker;
	});
	return { made, workers };
}

const context = { tempo: 100 } as TakeScoringContext;
/** A worker's answer for a take whose overall score is `score`. */
const result = (score: number): TakeWorkerResult => ({
	outcome: { score: { overall: score } as never, notes: [], bleedLog: null },
	streamed: true,
	worker: { read: 1, score: 1 }
});

afterEach(() => vi.useRealTimers());

describe('createTakeReader', () => {
	it('starts no worker until a take is opened, then gives it a copy of the decode table', () => {
		const table = Float32Array.of(-1, 0, 0.5);
		const { made, workers } = reader(table);
		expect(workers).toHaveLength(0);
		made.begin(48000, { votePhases: 5 });
		made.begin(48000, { votePhases: 5 });
		expect(workers).toHaveLength(1);
		const [sent] = workers[0].sent('table');
		expect(sent.table).toEqual(table);
		expect(sent.table).not.toBe(table);
		expect(workers[0].posted[0].transfer).toEqual([sent.table!.buffer]);
		expect(workers[0].sent('begin')).toEqual([
			{ type: 'begin', take: 1, sampleRate: 48000, opts: { votePhases: 5 } },
			{ type: 'begin', take: 2, sampleRate: 48000, opts: { votePhases: 5 } }
		]);
	});

	it('a browser with no table says so to the worker', () => {
		const { made, workers } = reader(null);
		made.begin(44100, {});
		expect(workers[0].posted[0]).toEqual({ message: { type: 'table', table: null }, transfer: [] });
	});

	it('hands chunks and the whole recording over, and resolves a take with its own result', async () => {
		const { made, workers } = reader();
		const first = made.begin(44100, {});
		const second = made.begin(44100, {});
		const chunk = new Float32Array(2048);
		first.push(chunk, 0);
		first.enter();
		const whole = new Float32Array(44100);
		const one = first.finish(whole, true, context);
		const two = second.finish(new Float32Array(10), false, context);
		const worker = workers[0];
		expect(worker.sent('chunk')).toEqual([{ type: 'chunk', take: 1, samples: chunk, offset: 0 }]);
		expect(worker.posted.find((p) => p.message.type === 'chunk')!.transfer).toEqual([chunk.buffer]);
		expect(worker.sent('enter')).toEqual([{ type: 'enter', take: 1 }]);
		expect(worker.sent('finish')[0]).toEqual({ type: 'finish', take: 1, samples: whole, mapped: true, context });
		expect(worker.posted.find((p) => p.message.type === 'finish')!.transfer).toEqual([whole.buffer]);
		// The later take reports first.
		worker.onmessage!({ data: { take: 2, result: result(0.2) } });
		worker.onmessage!({ data: { take: 1, result: result(0.9) } });
		expect((await two).outcome.score).toEqual({ overall: 0.2 });
		expect((await one).outcome.score).toEqual({ overall: 0.9 });
	});

	it('a take the worker could not score rejects with its reason', async () => {
		const { made, workers } = reader();
		const take = made.begin(44100, {});
		const finished = take.finish(new Float32Array(4), true, context);
		workers[0].onmessage!({ data: { take: 1, error: 'Error: No decode table for this browser.' } });
		await expect(finished).rejects.toThrow('No decode table');
		// One take's failure is not the worker's: the next take stays with it.
		expect(workers[0].terminated).toBe(false);
		made.begin(44100, {});
		expect(workers).toHaveLength(1);
	});

	it('nothing follows a finished or dropped take', async () => {
		const { made, workers } = reader();
		const finished = made.begin(44100, {});
		const dropped = made.begin(44100, {});
		const pending = finished.finish(new Float32Array(4), true, context);
		dropped.drop();
		const before = workers[0].posted.length;
		finished.drop();
		finished.push(new Float32Array(4), 0);
		finished.enter();
		dropped.push(new Float32Array(4), 0);
		dropped.enter();
		dropped.drop();
		expect(workers[0].posted).toHaveLength(before);
		expect(workers[0].sent('drop')).toEqual([{ type: 'drop', take: 2 }]);
		await expect(finished.finish(new Float32Array(4), true, context)).rejects.toThrow('already ended');
		await expect(dropped.finish(new Float32Array(4), true, context)).rejects.toThrow('already ended');
		workers[0].onmessage!({ data: { take: 1, result: result(0.5) } });
		await pending;
	});

	it('a worker that dies fails the takes it held, and the next take gets a new worker', async () => {
		const { made, workers } = reader();
		const waiting = made.begin(44100, {});
		const dropped = made.begin(44100, {});
		const lost = waiting.finish(new Float32Array(4), true, context);
		workers[0].onerror!({ message: 'out of memory' });
		await expect(lost).rejects.toThrow('out of memory');
		expect(workers[0].terminated).toBe(true);
		// A window that was open in the dead worker sends it nothing more, and
		// dropping it starts no worker.
		const sent = workers[0].posted.length;
		dropped.push(new Float32Array(4), 0);
		dropped.enter();
		dropped.drop();
		expect(workers[0].posted).toHaveLength(sent);
		expect(workers).toHaveLength(1);
		const next = made.begin(44100, {});
		expect(workers).toHaveLength(2);
		expect(workers[1].sent('table')).toHaveLength(1);
		const scored = next.finish(new Float32Array(4), true, context);
		workers[1].onmessage!({ data: { take: 3, result: result(0.7) } });
		expect((await scored).outcome.score).toEqual({ overall: 0.7 });
	});

	it('a take that was still being played when its worker was lost is read whole by a new worker', async () => {
		// CodeRabbit on PR #333: the page keeps the handle it was given when
		// the capture was armed. When an earlier take's failure closed that
		// handle's worker, the handle refused the take's whole recording at its
		// end, and a take captured without a fault kept its live score.
		const { made, workers } = reader();
		const earlier = made.begin(44100, {}).finish(new Float32Array(4), true, context);
		const playing = made.begin(48000, { votePhases: 5 });
		workers[0].onerror!({ message: 'out of memory' });
		await expect(earlier).rejects.toThrow('out of memory');
		// Nothing more goes to the dead worker, and no worker is started for a
		// take that may yet be dropped.
		const sent = workers[0].posted.length;
		playing.push(new Float32Array(4), 0);
		playing.enter();
		expect(workers[0].posted).toHaveLength(sent);
		expect(workers).toHaveLength(1);

		const samples = new Float32Array(4);
		const scored = playing.finish(samples, true, context);
		expect(workers).toHaveLength(2);
		expect(workers[1].sent('table')).toHaveLength(1);
		// Opened afresh under a new number, with what it was opened with, and
		// handed the whole recording with no chunks before it.
		expect(workers[1].sent('begin')).toEqual([{ type: 'begin', take: 3, sampleRate: 48000, opts: { votePhases: 5 } }]);
		expect(workers[1].sent('chunk')).toEqual([]);
		expect(workers[1].sent('finish')).toEqual([{ type: 'finish', take: 3, samples, mapped: true, context }]);
		workers[1].onmessage!({ data: { take: 3, result: result(0.75) } });
		expect((await scored).outcome.score).toEqual({ overall: 0.75 });
		// It can end once.
		await expect(playing.finish(new Float32Array(4), true, context)).rejects.toThrow('already ended');
		// The take after it stays with the new worker.
		made.begin(44100, {});
		expect(workers).toHaveLength(2);
	});

	it('a take read by a new worker is under that worker\'s deadline', async () => {
		vi.useFakeTimers();
		const { made, workers } = reader();
		const playing = made.begin(44100, {});
		workers[0].onerror!({ message: 'out of memory' });
		const outcomes: string[] = [];
		playing.finish(new Float32Array(4), true, context).catch((e) => outcomes.push(e.message));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(outcomes).toEqual(['The take reader did not answer.']);
		expect(workers[1].terminated).toBe(true);
	});

	it('a worker that cannot make a reader even at a take\'s end is replaced, and the next take gets a new one', async () => {
		// CodeRabbit on PR #333: a browser can keep a module load that failed
		// for as long as the worker lives (retrying one is new in Chrome 156
		// and Firefox 155), so asking the same worker again is not enough. A
		// new worker loads its modules afresh.
		const { made, workers } = reader();
		const failed = made.begin(44100, {}).finish(new Float32Array(4), true, context);
		const open = made.begin(44100, {});
		workers[0].onmessage!({ data: { take: 1, error: 'TypeError: Failed to fetch dynamically imported module', unusable: true } });
		await expect(failed).rejects.toThrow('Failed to fetch dynamically imported module');
		expect(workers[0].terminated).toBe(true);
		// The take that was open in it goes to the new worker at its end.
		const late = open.finish(new Float32Array(4), true, context);
		expect(workers).toHaveLength(2);
		workers[1].onmessage!({ data: { take: 3, result: result(0.5) } });
		expect((await late).outcome.score).toEqual({ overall: 0.5 });
		const next = made.begin(44100, {});
		expect(workers).toHaveLength(2);
		const scored = next.finish(new Float32Array(4), true, context);
		workers[1].onmessage!({ data: { take: 4, result: result(0.9) } });
		expect((await scored).outcome.score).toEqual({ overall: 0.9 });
	});

	it('an answer that cannot be read is a dead worker too', async () => {
		const { made, workers } = reader();
		const finished = made.begin(44100, {}).finish(new Float32Array(4), true, context);
		workers[0].onmessageerror!();
		await expect(finished).rejects.toThrow('Could not read');
		expect(workers[0].terminated).toBe(true);
	});

	it('closing waits for every finished take to report', async () => {
		const { made, workers } = reader();
		const one = made.begin(44100, {}).finish(new Float32Array(4), true, context);
		const two = made.begin(44100, {}).finish(new Float32Array(4), true, context);
		made.dispose();
		expect(workers[0].terminated).toBe(false);
		workers[0].onmessage!({ data: { take: 1, result: result(0.4) } });
		await one;
		expect(workers[0].terminated).toBe(false);
		workers[0].onmessage!({ data: { take: 2, result: result(0.6) } });
		await two;
		expect(workers[0].terminated).toBe(true);
	});

	it('closing with nothing pending closes at once, an open take or not', () => {
		const { made, workers } = reader();
		made.begin(44100, {});
		made.dispose();
		expect(workers[0].terminated).toBe(true);
	});

	it.each([
		[5, 30_000],
		[45, 45_000]
	])('a %i s take that gets no answer in thirty seconds, or its own length if longer, rejects', async (seconds, deadline) => {
		vi.useFakeTimers();
		const { made, workers } = reader();
		const outcomes: string[] = [];
		made.begin(44100, {}).finish(new Float32Array(44100 * seconds), true, context).catch((e) => outcomes.push(e.message));
		await vi.advanceTimersByTimeAsync(deadline - 1);
		expect(outcomes).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(outcomes).toEqual(['The take reader did not answer.']);
		// A late answer to a take that gave up is nobody's.
		expect(() => workers[0].onmessage!({ data: { take: 1, result: result(1) } })).not.toThrow();
	});

	it('a worker that does not answer in time is taken for stalled: the takes behind it fail with it, and the next take gets a new worker', async () => {
		// CodeRabbit on PR #333: the worker serves the whole visit and handles
		// its messages in a chain, so one operation that never ends, with no
		// error to report, held every later take until that take's own
		// timeout. Before there was one worker for the visit, a take that
		// timed out had its own worker closed and the next take got a new one.
		vi.useFakeTimers();
		const { made, workers } = reader();
		const outcomes: string[] = [];
		made.begin(44100, {}).finish(new Float32Array(44100 * 5), true, context).catch((e) => outcomes.push(`stalled: ${e.message}`));
		made.begin(44100, {}).finish(new Float32Array(44100 * 45), true, context).catch((e) => outcomes.push(`behind: ${e.message}`));
		const open = made.begin(44100, {});
		await vi.advanceTimersByTimeAsync(30_000);
		expect(outcomes).toEqual(['stalled: The take reader did not answer.', 'behind: The take reader did not answer.']);
		expect(workers[0].terminated).toBe(true);
		// A take that was still open on the stalled worker is read by a new one.
		const late = open.finish(new Float32Array(4), true, context);
		expect(workers).toHaveLength(2);
		workers[1].onmessage!({ data: { take: 4, result: result(0.6) } });
		expect((await late).outcome.score).toEqual({ overall: 0.6 });

		const next = made.begin(44100, {});
		expect(workers).toHaveLength(2);
		expect(workers[1].sent('table')).toHaveLength(1);
		const scored = next.finish(new Float32Array(4), true, context);
		workers[1].onmessage!({ data: { take: 5, result: result(0.8) } });
		expect((await scored).outcome.score).toEqual({ overall: 0.8 });
		// Nothing is left waiting on a timer of the worker that was closed.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(outcomes).toHaveLength(2);
	});
});
