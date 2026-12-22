import { describe, expect, it } from 'vitest';
import { createTakeQueue, type TakeMessage, type TakeReply, type TakeScoringContext } from '$lib/audio/take-reader-core';

/**
 * The order the take-reading worker handles its messages in
 * (`createTakeQueue`, which take-reader-worker.ts puts behind `onmessage`).
 *
 * CodeRabbit on PR #333, 2026-12-21: the worker chained each message onto one
 * promise with nothing catching a failure, so the first message that failed
 * left the chain rejected and no later message ran. Every later take then
 * waited out the page's thirty-second timeout before its live score showed.
 */
/** The message that opens take `take`. */
const begin = (take: number): TakeMessage => ({ type: 'begin', take, sampleRate: 44100, opts: {} });
/** The message that ends take `take`: the one message that is answered. */
const finish = (take: number): TakeMessage => ({
	type: 'finish', take, samples: new Float32Array(4), mapped: false, context: {} as TakeScoringContext
});

describe('createTakeQueue', () => {
	it('handles one message at a time, in the order they came', async () => {
		const seen: string[] = [];
		const receive = createTakeQueue({
			/** Note when the message is taken up and when it is done; opening a take is the slow one. */
			async handle(message) {
				seen.push(`start ${message.type}`);
				// The first message takes longest: it must still finish first.
				await new Promise((resolve) => setTimeout(resolve, message.type === 'begin' ? 20 : 0));
				seen.push(`end ${message.type}`);
				return null;
			}
		}, () => {});
		const all = [receive(begin(1)), receive({ type: 'enter', take: 1 }), receive({ type: 'drop', take: 1 })];
		await Promise.all(all);
		expect(seen).toEqual(['start begin', 'end begin', 'start enter', 'end enter', 'start drop', 'end drop']);
	});

	it('posts each answer', async () => {
		const posted: TakeReply[] = [];
		const reply: TakeReply = { take: 3, error: 'no' };
		const receive = createTakeQueue({ handle: async (message) => (message.type === 'finish' ? reply : null) }, (r) => posted.push(r));
		await receive(begin(3));
		await receive(finish(3));
		expect(posted).toEqual([reply]);
	});

	it('a message that fails does not stop the messages after it', async () => {
		const handled: number[] = [];
		const posted: TakeReply[] = [];
		const receive = createTakeQueue({
			/** Fail on opening take 1; note every other message, and answer a take's end. */
			async handle(message) {
				if (message.type === 'begin' && message.take === 1) throw new Error('could not open');
				if ('take' in message) handled.push(message.take);
				return message.type === 'finish' ? { take: message.take, error: 'scored' } : null;
			}
		}, (r) => posted.push(r));
		await expect(receive(begin(1))).resolves.toBeUndefined();
		await receive(begin(2));
		await receive(finish(2));
		expect(handled).toEqual([2, 2]);
		expect(posted).toEqual([{ take: 2, error: 'scored' }]);
	});

	it('a take whose end could not be handled is answered with the error, so the page is not left waiting', async () => {
		const posted: TakeReply[] = [];
		const receive = createTakeQueue({ handle: async () => { throw new Error('lost'); } }, (r) => posted.push(r));
		await receive(finish(7));
		expect(posted).toEqual([{ take: 7, error: 'Error: lost' }]);
	});

	it('an answer that cannot be posted is answered with that error instead', async () => {
		const posted: TakeReply[] = [];
		let first = true;
		const receive = createTakeQueue(
			{ handle: async (message) => (message.type === 'finish' ? { take: message.take, error: 'whole answer' } : null) },
			(r) => {
				if (first) {
					first = false;
					throw new Error('could not be cloned');
				}
				posted.push(r);
			}
		);
		await receive(finish(4));
		expect(posted).toEqual([{ take: 4, error: 'Error: could not be cloned' }]);
	});
});
