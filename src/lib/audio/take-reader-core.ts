/**
 * What the take-reading worker does, as plain code a test can drive
 * (2026-12-21). take-reader-worker.ts is this behind `onmessage`;
 * take-reader.ts is the page's side.
 *
 * A take is opened when its capture is armed. The capture's samples arrive
 * in chunks while the player plays, and from the moment the player comes
 * in they are read as they arrive (replay-reader.ts). When the take ends,
 * the page sends the capture's whole recording and what scoring needs, and
 * gets the score back.
 *
 * The whole recording is the source of truth. Before anything is taken
 * from the stream, every streamed sample is compared with it. If they are
 * the same samples, only the tail is left to read. If a chunk went missing,
 * came out of order or differs in one sample, the recording is read from
 * its start, as it was before there was a stream. A fault in the stream
 * costs time. It cannot change a score.
 *
 * Samples are read as the page used to read them: through the browser's own
 * decode of the 16-bit WAV the capture is saved as. `table` is that decode,
 * learned once per visit (`learnBrowserDecode`), and `mapMono16` applies it
 * to the capture's samples. A browser with no table sends samples it has
 * decoded itself, and no chunks.
 */

import { INSTRUMENTS, type InstrumentId } from '$lib/types/instruments';
import type { Phrase } from '$lib/types/music';
import { scheduleFromData, type BackingScheduleData } from './backing-track-schedule';
import { createReplayReader, type ReplayReader } from './replay-reader';
import type { ReplayOptions, ReplayResult } from './replay';
import type { TakeOutcome } from './take-finish';
import { readTake, scoreTakeReading } from './take-score';
import { mapMono16 } from './wav';

/** What scoring a take needs, as plain data that can cross to a worker. */
export interface TakeScoringContext {
	phrase: Phrase;
	tempo: number;
	swing: number;
	/** Transport clock at the recording's first sample: the raw stamp, before any trim. */
	transportSeconds: number;
	/** The backing scheduled under the take (`BackingTrackSchedule.data`), or null. */
	schedule: BackingScheduleData | null;
	metronomeEnabled: boolean;
	metronomeDenominator: number;
	/** The instrument the take was read as. */
	instrumentId: InstrumentId;
}

export interface TakeWorkerResult {
	outcome: TakeOutcome;
	/** Whether the take was read from the stream (true) or from the whole recording (false). */
	streamed: boolean;
	/** Milliseconds in the worker after the take ended: the read that was left, then segmenting and scoring. */
	worker: { read: number; score: number };
}

export type TakeMessage =
	| { type: 'table'; table: Float32Array | null }
	| { type: 'begin'; take: number; sampleRate: number; opts: ReplayOptions }
	| { type: 'chunk'; take: number; samples: Float32Array; offset: number }
	| { type: 'enter'; take: number }
	| { type: 'finish'; take: number; samples: Float32Array; mapped: boolean; context: TakeScoringContext }
	| { type: 'drop'; take: number };

/**
 * The worker's answer to a take's end. `unusable` on an error says the worker
 * could not make a reader for the take even then, so it can read no take: the
 * page closes it and starts another (take-reader.ts).
 */
export type TakeReply = { take: number; result: TakeWorkerResult } | { take: number; error: string; unusable?: true };

/** No reader could be made for a take: the pitch detector did not load. `cause` is why. */
class NoReader extends Error {}

/**
 * Score a replayed take as the Ear Training rescore does: the armed lead-in
 * trimmed, the schedule as bleed evidence whenever one was built for the
 * take, the notes under the instrument's floor dropped.
 */
export function scoreReplay(raw: ReplayResult, context: TakeScoringContext): TakeOutcome {
	const schedule = context.schedule ? scheduleFromData(context.schedule) : null;
	const scoring = {
		source: 'ear-training',
		phrase: context.phrase,
		tempo: context.tempo,
		swing: context.swing,
		transportSeconds: context.transportSeconds,
		schedule,
		backingTrackEnabled: schedule !== null,
		metronomeEnabled: context.metronomeEnabled,
		metronomeDenominator: context.metronomeDenominator,
		instrument: INSTRUMENTS[context.instrumentId]
	};
	const read = readTake(raw, scoring);
	// Recording-relative backing onsets, kept even when the replay read
	// nothing: a silent take still carries its evidence for /diagnostics.
	const backingBleedOnsets = schedule ? read.bleedOnsets : undefined;
	// An alternate phase can win the vote even when the first is silent.
	if (read.readings.length === 0) return { score: null, notes: [], bleedLog: null, backingBleedOnsets };
	const scored = scoreTakeReading(read, scoring);
	return {
		score: scored.chosen,
		notes: scored.useFiltered ? scored.filteredNotes : scored.detected,
		bleedLog: scored.bleedLog,
		backingBleedOnsets
	};
}

/** One open take. */
interface Take {
	sampleRate: number;
	opts: ReplayOptions;
	/** The reader following the capture, or null when one could not be made as the take was opened. */
	reader: ReplayReader | null;
	/** A chunk went missing or came out of place, or there is no reader: the stream is not the recording. */
	broken: boolean;
}

/** What handles the worker's messages: `createTakeCore`'s result. */
export interface TakeCore {
	/** Take the next message. Only `finish` is answered. */
	handle(message: TakeMessage): Promise<TakeReply | null>;
	/** Takes still open: for tests. */
	readonly open: number;
}

/**
 * The worker's state and its answer to each message. Messages are handled one at a time, in order.
 *
 * @param now - the clock, in ms
 * @param makeReader - makes a take's reader; it rejects when the pitch
 *   detector cannot be loaded, and a test passes one that does
 */
export function createTakeCore(
	now: () => number = () => performance.now(),
	makeReader: typeof createReplayReader = createReplayReader
): TakeCore {
	let table: Float32Array | null = null;
	const takes = new Map<number, Take>();

	/** Read and score a finished take. */
	async function finish(message: Extract<TakeMessage, { type: 'finish' }>): Promise<TakeWorkerResult> {
		const take = takes.get(message.take);
		if (!take) throw new Error('This take was never opened.');
		takes.delete(message.take);
		const started = now();
		let recording = message.samples;
		if (message.mapped) {
			if (!table) throw new Error('No decode table for this browser.');
			recording = mapMono16(recording, table);
		}
		let reader = take.broken ? null : take.reader;
		const streamed = reader !== null && reader.length > 0 && reader.matches(recording);
		if (reader && streamed) {
			// The capture's last samples may not have filled a chunk.
			if (recording.length > reader.length) reader.push(recording.subarray(reader.length));
		} else {
			reader = await makeReader(take.sampleRate, take.opts, { capacity: recording.length }).catch((cause) => {
				throw new NoReader('No reader for this take.', { cause });
			});
			reader.push(recording);
		}
		const raw = reader.finish(recording.length);
		const read = now();
		const outcome = scoreReplay(raw, message.context);
		return { outcome, streamed, worker: { read: read - started, score: now() - read } };
	}

	return {
		/** Take the next message. Only `finish` is answered. */
		async handle(message: TakeMessage): Promise<TakeReply | null> {
			switch (message.type) {
				case 'table':
					table = message.table;
					return null;
				case 'begin': {
					// A reader that cannot be made (the pitch detector's chunk did
					// not load) costs this take its stream and nothing else: the
					// take stays open, and its end asks for a reader again and
					// reads the whole recording. Where that fails too, the answer
					// says the worker is unusable: a browser can keep a module load
					// that failed for as long as the worker lives.
					const reader = await makeReader(message.sampleRate, message.opts, { hold: true }).catch(() => null);
					takes.set(message.take, {
						sampleRate: message.sampleRate,
						opts: message.opts,
						reader,
						broken: reader === null
					});
					return null;
				}
				case 'chunk': {
					const take = takes.get(message.take);
					if (!take || take.broken || !take.reader) return null;
					if (!table || message.offset !== take.reader.length) {
						take.broken = true;
						return null;
					}
					take.reader.push(mapMono16(message.samples, table));
					return null;
				}
				case 'enter': {
					const take = takes.get(message.take);
					if (take && !take.broken) take.reader?.read();
					return null;
				}
				case 'drop':
					takes.delete(message.take);
					return null;
				case 'finish':
					try {
						return { take: message.take, result: await finish(message) };
					} catch (error) {
						takes.delete(message.take);
						if (error instanceof NoReader) return { take: message.take, error: String(error.cause), unusable: true };
						return { take: message.take, error: String(error) };
					}
			}
		},
		/** Takes still open: for tests. */
		get open(): number {
			return takes.size;
		}
	};
}

/**
 * The worker's message queue: each message is handled when the one before it
 * is done, in the order they came (opening a take loads the pitch detector,
 * and a chunk must not overtake it), and each answer is posted.
 *
 * A message that fails does not stop the ones after it. A `finish` that
 * fails, or whose answer cannot be posted, is answered with the error, so
 * the page shows the live score at once and does not wait out its timeout.
 *
 * @param core - handles one message
 * @param post - sends an answer to the page
 * @returns takes a message; the promise resolves when it has been handled, and never rejects
 */
export function createTakeQueue(
	core: Pick<TakeCore, 'handle'>,
	post: (reply: TakeReply) => void
): (message: TakeMessage) => Promise<void> {
	let queue: Promise<void> = Promise.resolve();
	return (message) => {
		queue = queue.then(async () => {
			try {
				const reply = await core.handle(message);
				if (reply) post(reply);
			} catch (error) {
				if (message.type !== 'finish') return;
				try {
					post({ take: message.take, error: String(error) });
				} catch {
					// Nothing can be told to the page: its own timeout ends the wait.
				}
			}
		});
		return queue;
	};
}
