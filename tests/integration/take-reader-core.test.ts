import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTakeCore, scoreReplay, type TakeMessage, type TakeScoringContext, type TakeWorkerResult } from '$lib/audio/take-reader-core';
import { createReplayReader } from '$lib/audio/replay-reader';
import { replaySamples, type ReplayOptions } from '$lib/audio/replay';
import { buildSchedule } from '$lib/audio/backing-track-schedule';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { appDecodeTable, mapMono16 } from '$lib/audio/wav';
import { INSTRUMENTS, type InstrumentId } from '$lib/types/instruments';
import { loadWavFixture } from '../helpers/audio-fixtures';

/**
 * The worker that reads an Ear Training take while it is played
 * (take-reader-core.ts), driven as the page drives it, on real takes.
 *
 * What it must give is what the page gave before there was a stream: the
 * whole recording replayed in one piece and scored (`whole` below). And it
 * must give that whatever happens to the stream, because a fault there is
 * only allowed to cost time.
 */
interface Fixture {
	name: string;
	/** The capture's own samples, before the WAV's rounding. */
	samples: Float32Array;
	sampleRate: number;
	opts: ReplayOptions;
	context: TakeScoringContext;
}

const TAKES: [string, InstrumentId][] = [
	['2026-12-18-step-up-blue', 'soprano-sax'],
	['2026-12-20-blues-walk-down', 'tenor-sax'],
	['2026-12-12-up-to-the-seventh', 'tenor-sax']
];
const table = appDecodeTable();
const fixtures: Fixture[] = [];

beforeAll(() => {
	for (const [name, instrumentId] of TAKES) {
		const wav = loadWavFixture(`recordings/${name}.wav`);
		const take = JSON.parse(readFileSync(new URL(`../fixtures/recordings/${name}.json`, import.meta.url), 'utf8'));
		const ppq = 192;
		// A band under the take, so the bleed evidence and the bleed filter both have work.
		const schedule = buildSchedule(
			Array.from({ length: 40 }, (_, b) => ({ time: String(b * ppq), midi: [48, 51, 53, 55][b % 4], duration: 0.5 })),
			Array.from({ length: 20 }, (_, b) => ({ time: String(b * 2 * ppq + 96), notes: [60, 63], duration: 0.3 })),
			Array.from({ length: 40 }, (_, b) => ({ time: String(b * ppq + 64) })),
			0, ppq, take.context.tempo
		);
		fixtures.push({
			name,
			samples: wav.channel,
			sampleRate: wav.sampleRate,
			opts: { votePhases: 5, lockBands: harmonicLockBandsFor(INSTRUMENTS[instrumentId]) },
			context: {
				phrase: take.phrase,
				tempo: take.context.tempo,
				swing: take.context.swing,
				transportSeconds: 9.75,
				schedule: name === TAKES[0][0] ? structuredClone(schedule.data) : null,
				metronomeEnabled: name !== TAKES[0][0],
				metronomeDenominator: 4,
				instrumentId
			}
		});
	}
});

/** The take scored as it was before there was a stream: the whole recording, read as the saved WAV reads back. */
async function whole(f: Fixture, samples: Float32Array = f.samples, opts: ReplayOptions = f.opts) {
	return scoreReplay(await replaySamples(mapMono16(samples.slice(), table), f.sampleRate, opts), f.context);
}

/** A core that has been given the app's decode table. */
async function core() {
	const made = createTakeCore();
	await made.handle({ type: 'table', table });
	return made;
}

/** The capture's chunks: 2048 samples each, the last partial one never posted. */
function chunks(samples: Float32Array, take: number, upTo = samples.length): Extract<TakeMessage, { type: 'chunk' }>[] {
	const out: Extract<TakeMessage, { type: 'chunk' }>[] = [];
	for (let offset = 0; offset + 2048 <= upTo; offset += 2048) {
		out.push({ type: 'chunk', take, samples: samples.slice(offset, offset + 2048), offset });
	}
	return out;
}

/** The result of the one message that is answered. */
async function finish(made: Awaited<ReturnType<typeof core>>, f: Fixture, take: number, samples = f.samples, mapped = true): Promise<TakeWorkerResult> {
	const reply = await made.handle({ type: 'finish', take, samples: samples.slice(), mapped, context: f.context });
	if (!reply || 'error' in reply) throw new Error(reply ? reply.error : 'no reply');
	return reply.result;
}

describe('a take streamed while it is played', () => {
	it.each(TAKES.map(([name]) => name))('%s: the outcome is the whole recording\'s, read from the stream', async (name) => {
		const f = fixtures.find((x) => x.name === name)!;
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		const sent = chunks(f.samples, 1);
		// The player comes in a third of the way through.
		const entrance = Math.floor(sent.length / 3);
		for (const [i, chunk] of sent.entries()) {
			if (i === entrance) await made.handle({ type: 'enter', take: 1 });
			expect(await made.handle(chunk)).toBeNull();
		}
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(true);
		expect(result.outcome).toEqual(await whole(f));
		expect(result.outcome.score).not.toBeNull();
		expect(result.worker.read).toBeGreaterThanOrEqual(0);
		expect(made.open).toBe(0);
	}, 120_000);

	it('the capture ran past its stop: chunks hold samples the recording does not', async () => {
		const f = fixtures[0];
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle({ type: 'enter', take: 1 });
		for (const chunk of chunks(f.samples, 1)) await made.handle(chunk);
		// The stop named a frame 3000 samples before the last chunk's end.
		const recording = f.samples.subarray(0, Math.floor(f.samples.length / 2048) * 2048 - 3000);
		const result = await finish(made, f, 1, recording);
		expect(result.streamed).toBe(true);
		expect(result.outcome).toEqual(await whole(f, recording));
	}, 120_000);

	it('nobody told it the player came in: the take is read at its end, from the stream\'s samples', async () => {
		const f = fixtures[2];
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		for (const chunk of chunks(f.samples, 1)) await made.handle(chunk);
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(true);
		expect(result.outcome).toEqual(await whole(f));
	}, 120_000);
});

describe('a fault in the stream costs time and nothing else', () => {
	/** Two frame phases: the faults are in the samples, not the vote. */
	const two = (f: Fixture): Fixture => ({ ...f, opts: { ...f.opts, votePhases: 2 } });

	it('a chunk that never arrived', async () => {
		const f = two(fixtures[0]);
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle({ type: 'enter', take: 1 });
		for (const [i, chunk] of chunks(f.samples, 1).entries()) if (i !== 7) await made.handle(chunk);
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(await whole(f));
	}, 120_000);

	it('two chunks the wrong way round', async () => {
		const f = two(fixtures[1]);
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle({ type: 'enter', take: 1 });
		const sent = chunks(f.samples, 1);
		[sent[4], sent[5]] = [sent[5], sent[4]];
		for (const chunk of sent) await made.handle(chunk);
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(await whole(f));
	}, 120_000);

	it('one sample of the recording that is not what was streamed: the recording wins', async () => {
		const f = two(fixtures[2]);
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle({ type: 'enter', take: 1 });
		for (const chunk of chunks(f.samples, 1)) await made.handle(chunk);
		const recording = f.samples.slice();
		recording[50_000] += 0.01;
		const result = await finish(made, f, 1, recording);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(await whole(f, recording));
	}, 120_000);

	it('no chunks at all: the whole recording is read', async () => {
		const f = two(fixtures[0]);
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(await whole(f));
	}, 120_000);

	it('chunks before the browser\'s table is known are not trusted', async () => {
		const f = two(fixtures[0]);
		const made = createTakeCore();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		for (const chunk of chunks(f.samples, 1)) await made.handle(chunk);
		await made.handle({ type: 'table', table });
		const result = await finish(made, f, 1);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(await whole(f));
	}, 120_000);
});

describe('samples the browser decoded itself', () => {
	it('are read as they are given, with no table', async () => {
		const f = { ...fixtures[2], opts: { ...fixtures[2].opts, votePhases: 2 } };
		const made = createTakeCore();
		await made.handle({ type: 'table', table: null });
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		const result = await finish(made, f, 1, f.samples, false);
		expect(result.streamed).toBe(false);
		expect(result.outcome).toEqual(scoreReplay(await replaySamples(f.samples, f.sampleRate, f.opts), f.context));
	}, 120_000);
});

describe('more than one take', () => {
	it('two takes open at once are read apart', async () => {
		const a = { ...fixtures[0], opts: { ...fixtures[0].opts, votePhases: 2 } };
		const b = { ...fixtures[1], opts: { ...fixtures[1].opts, votePhases: 2 } };
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: a.sampleRate, opts: a.opts });
		await made.handle({ type: 'begin', take: 2, sampleRate: b.sampleRate, opts: b.opts });
		await made.handle({ type: 'enter', take: 1 });
		await made.handle({ type: 'enter', take: 2 });
		const first = chunks(a.samples, 1);
		const second = chunks(b.samples, 2);
		for (let i = 0; i < Math.max(first.length, second.length); i++) {
			if (first[i]) await made.handle(first[i]);
			if (second[i]) await made.handle(second[i]);
		}
		expect(made.open).toBe(2);
		const two = await finish(made, b, 2);
		const one = await finish(made, a, 1);
		expect(one.streamed && two.streamed).toBe(true);
		expect(one.outcome).toEqual(await whole(a));
		expect(two.outcome).toEqual(await whole(b));
		expect(made.open).toBe(0);
	}, 120_000);

	it('a window nobody entered is dropped and forgotten', async () => {
		const f = fixtures[0];
		const made = await core();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle(chunks(f.samples, 1)[0]);
		expect(made.open).toBe(1);
		await made.handle({ type: 'drop', take: 1 });
		expect(made.open).toBe(0);
		// What still arrives for it is nobody's.
		expect(await made.handle(chunks(f.samples, 1)[1])).toBeNull();
		expect(await made.handle({ type: 'enter', take: 1 })).toBeNull();
	});
});

describe('a reader that could not be made', () => {
	/** A core whose first `failures` readers cannot be made, as when the pitch detector's chunk fails to load. */
	async function faulty(failures: number): Promise<ReturnType<typeof createTakeCore>> {
		let left = failures;
		const made = createTakeCore(undefined, async (...args: Parameters<typeof createReplayReader>) => {
			if (left-- > 0) throw new TypeError('Failed to fetch dynamically imported module');
			return createReplayReader(...args);
		});
		await made.handle({ type: 'table', table });
		return made;
	}

	it('when the take was opened: the take is read whole at its end, and the take after it is read from its stream', async () => {
		const f = fixtures[1];
		const made = await faulty(1);
		// Opening must not throw: the worker handles messages in a chain, and a
		// rejection here used to end the chain for the rest of the page visit.
		expect(await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts })).toBeNull();
		await made.handle({ type: 'enter', take: 1 });
		for (const chunk of chunks(f.samples, 1)) expect(await made.handle(chunk)).toBeNull();
		const first = await finish(made, f, 1);
		expect(first.streamed).toBe(false);
		expect(first.outcome).toEqual(await whole(f));

		await made.handle({ type: 'begin', take: 2, sampleRate: f.sampleRate, opts: f.opts });
		await made.handle({ type: 'enter', take: 2 });
		for (const chunk of chunks(f.samples, 2)) await made.handle(chunk);
		const second = await finish(made, f, 2);
		expect(second.streamed).toBe(true);
		expect(second.outcome).toEqual(first.outcome);
		expect(made.open).toBe(0);
	}, 120_000);

	it('at the take\'s end as well: the take is answered with the error, at once', async () => {
		const f = fixtures[0];
		const made = await faulty(2);
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		const reply = await made.handle({ type: 'finish', take: 1, samples: f.samples.slice(), mapped: true, context: f.context });
		// `unusable`: a browser can keep a module load that failed for as long
		// as the worker lives, so the page is told to start another worker.
		expect(reply).toEqual({ take: 1, error: 'TypeError: Failed to fetch dynamically imported module', unusable: true });
		expect(made.open).toBe(0);
	});

	it('a take that cannot be scored for another reason does not call the worker unusable', async () => {
		const f = fixtures[0];
		const made = await faulty(0);
		const reply = await made.handle({ type: 'finish', take: 5, samples: f.samples.slice(), mapped: true, context: f.context });
		expect(reply).toEqual({ take: 5, error: 'Error: This take was never opened.' });
	});
});

describe('what cannot be scored says so', () => {
	it('a take that was never opened', async () => {
		const f = fixtures[0];
		const made = await core();
		const reply = await made.handle({ type: 'finish', take: 9, samples: f.samples.slice(), mapped: true, context: f.context });
		expect(reply).toEqual({ take: 9, error: 'Error: This take was never opened.' });
	});

	it('the capture\'s own samples with no table to read them through', async () => {
		const f = fixtures[0];
		const made = createTakeCore();
		await made.handle({ type: 'begin', take: 1, sampleRate: f.sampleRate, opts: f.opts });
		const reply = await made.handle({ type: 'finish', take: 1, samples: f.samples.slice(), mapped: true, context: f.context });
		expect(reply).toEqual({ take: 1, error: 'Error: No decode table for this browser.' });
		expect(made.open).toBe(0);
	});
});
