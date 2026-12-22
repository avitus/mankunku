import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The pitch detector is a lazy chunk, and the take-reading worker lives for
 * a whole page visit. A load that failed once must not be kept: until
 * 2026-12-21 the rejected import was cached, so one failed chunk load cost
 * every later take of the visit its replay score (CodeRabbit on PR #333).
 */
afterEach(() => {
	vi.doUnmock('pitchy');
	vi.resetModules();
});

describe('the pitch detector the replay reader loads', () => {
	it('is asked for again after a load that failed', async () => {
		vi.resetModules();
		let failing = true;
		vi.doMock('pitchy', async () => {
			if (failing) throw new TypeError('Failed to fetch dynamically imported module');
			return await vi.importActual<typeof import('pitchy')>('pitchy');
		});
		const { createReplayReader } = await import('$lib/audio/replay-reader');
		await expect(createReplayReader(44100, {})).rejects.toThrow();
		failing = false;
		const reader = await createReplayReader(44100, {});
		expect(reader.length).toBe(0);
	});
});
