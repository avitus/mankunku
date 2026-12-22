/**
 * The page's side of the worker that reads and scores Ear Training takes
 * (take-reader-core.ts): one worker for the page visit, so its modules, the
 * pitch detector and its compiled code are loaded once and not per take.
 *
 * Until 2026-12-21 a worker was started for each take, after the take had
 * ended, and handed the whole recording. This one is told when a capture is
 * armed, is sent the capture's samples while the player plays, and has most
 * of the take read by the time it ends.
 */

import type { ReplayOptions } from './replay';
import type { TakeMessage, TakeReply, TakeScoringContext, TakeWorkerResult } from './take-reader-core';

export type { TakeScoringContext, TakeWorkerResult } from './take-reader-core';

/** One capture, from the moment it is armed. */
export interface OpenTake {
	/** The capture's next samples, `offset` samples into the recording. The chunk is handed over, not copied. */
	push(chunk: Float32Array, offset: number): void;
	/** The player has come in: read what has been sent, and each later chunk as it comes. */
	enter(): void;
	/**
	 * The take has ended. `samples` is the whole recording (handed over, not
	 * copied): the capture's own samples when `mapped`, to be read through
	 * the browser's decode table, or samples the browser has already decoded.
	 * Rejects when the worker fails or does not answer; the live score stands.
	 */
	finish(samples: Float32Array, mapped: boolean, context: TakeScoringContext): Promise<TakeWorkerResult>;
	/** Nobody came in. A take that has finished is never dropped. */
	drop(): void;
}

export interface TakeReader {
	/** Open a take for a capture at `sampleRate`. */
	begin(sampleRate: number, opts: ReplayOptions): OpenTake;
	/** Close the worker once every finished take has reported. */
	dispose(): void;
}

/** Start the worker module. */
function spawnWorker(): Worker {
	return new Worker(new URL('./take-reader-worker.ts', import.meta.url), { type: 'module' });
}

/** The least a finished take is given to report. */
const MIN_ANSWER_MS = 30_000;

/**
 * A reader for one page visit. `table` is the browser's decode of a 16-bit
 * WAV (`learnBrowserDecode`), or null where it has none.
 */
export function createTakeReader(table: Float32Array | null, spawn: () => Worker = spawnWorker): TakeReader {
	let worker: Worker | null = null;
	let closing = false;
	let nextTake = 1;
	const pending = new Map<number, { resolve(result: TakeWorkerResult): void; reject(error: Error): void; timeout: ReturnType<typeof setTimeout> }>();

	/** Settle a finished take, and close the worker if that was the last one a closing reader waited for. */
	function settle(take: number): { resolve(result: TakeWorkerResult): void; reject(error: Error): void } | undefined {
		const waiting = pending.get(take);
		if (!waiting) return undefined;
		clearTimeout(waiting.timeout);
		pending.delete(take);
		if (closing && pending.size === 0) {
			worker?.terminate();
			worker = null;
		}
		return waiting;
	}

	/** The worker is gone: every take it held fails, and the next take gets a new one. */
	function lose(lost: Worker, reason: string): void {
		if (worker !== lost) return;
		lost.terminate();
		worker = null;
		for (const take of [...pending.keys()]) settle(take)?.reject(new Error(reason));
	}

	/** The worker, started on first use and again after a failure. */
	function current(): Worker {
		if (worker) return worker;
		const started = spawn();
		started.onmessage = ({ data }: MessageEvent<TakeReply>) => {
			const waiting = settle(data.take);
			if ('error' in data) {
				waiting?.reject(new Error(data.error));
				// The worker could not load its pitch detector, at the take's
				// start or at its end. A browser can keep a failed module load
				// for the worker's whole life, and a new worker loads afresh.
				if (data.unusable) lose(started, data.error);
			} else {
				waiting?.resolve(data.result);
			}
		};
		started.onerror = (event) => lose(started, event.message || 'The take reader failed.');
		started.onmessageerror = () => lose(started, 'Could not read the take reader\'s answer.');
		// A copy: the page keeps its table for the next worker.
		const copy = table ? table.slice() : null;
		started.postMessage({ type: 'table', table: copy } satisfies TakeMessage, copy ? [copy.buffer] : []);
		worker = started;
		return started;
	}

	return {
		/** Start the worker if there is none, open a take in it, and hand back that take's handle. */
		begin(sampleRate, opts) {
			const owner = current();
			const take = nextTake++;
			let closed = false;
			owner.postMessage({ type: 'begin', take, sampleRate, opts } satisfies TakeMessage);
			/** Whether this take's worker is still the reader's. */
			const alive = () => worker === owner && !closed;
			return {
				/** Send a chunk on, unless the take has ended or its worker is gone. */
				push(chunk, offset) {
					if (alive()) owner.postMessage({ type: 'chunk', take, samples: chunk, offset } satisfies TakeMessage, [chunk.buffer]);
				},
				/** Tell the worker the player has come in, unless the take has ended or its worker is gone. */
				enter() {
					if (alive()) owner.postMessage({ type: 'enter', take } satisfies TakeMessage);
				},
				/**
				 * Send the whole recording and wait for the score: thirty seconds at
				 * least, the take's own length if longer. A worker that has not
				 * answered by then is taken for stalled and closed like one that
				 * failed. It handles its messages in order, so every take waiting
				 * behind this one fails with it, and the next take gets a new worker.
				 *
				 * If this take's own worker was lost while the take was being played
				 * (an earlier take's failure closed it), the recording is still whole:
				 * the take is opened afresh in a new worker, which reads all of it as
				 * it reads a take that was never streamed.
				 */
				finish(samples, mapped, context) {
					if (closed) return Promise.reject(new Error('This take has already ended.'));
					closed = true;
					let reads = owner;
					let id = take;
					if (worker !== owner) {
						reads = current();
						id = nextTake++;
						reads.postMessage({ type: 'begin', take: id, sampleRate, opts } satisfies TakeMessage);
					}
					return new Promise<TakeWorkerResult>((resolve, reject) => {
						const seconds = samples.length / sampleRate;
						const timeout = setTimeout(() => {
							const reason = 'The take reader did not answer.';
							lose(reads, reason);
							// Only if the worker had been replaced already, which settles its takes.
							settle(id)?.reject(new Error(reason));
						}, Math.max(MIN_ANSWER_MS, seconds * 1000));
						pending.set(id, { resolve, reject, timeout });
						reads.postMessage({ type: 'finish', take: id, samples, mapped, context } satisfies TakeMessage, [samples.buffer]);
					});
				},
				/** Tell the worker to forget a window nobody entered. Does nothing once the take has ended. */
				drop() {
					if (!alive()) return;
					closed = true;
					owner.postMessage({ type: 'drop', take } satisfies TakeMessage);
				}
			};
		},
		/** Close the worker now if no finished take is waiting on it, else when the last one has answered. */
		dispose() {
			closing = true;
			if (pending.size === 0) {
				worker?.terminate();
				worker = null;
			}
		}
	};
}
