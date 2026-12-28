import { describe, expect, it, vi } from 'vitest';
import { setActiveUid } from '$lib/persistence/namespace';
import { watchPracticeReset } from '$lib/persistence/practice-reset';

describe('Practice reset during a mixed release', () => {
	it('notices a first legacy reset without Web Locks or preexisting metadata', (): void => {
		const values = new Map<string, string>();
		const storage = {
			getItem: (key: string): string | null => values.get(key) ?? null,
			setItem: (key: string, value: string): void => { values.set(key, value); }
		};
		vi.stubGlobal('window', { localStorage: storage });
		try {
			setActiveUid('player');
			const practice = watchPracticeReset(true);
			const key = 'mankunku:u:player:progress-meta';
			expect(values.get(key)).toBe('null');
			const audio = watchPracticeReset();
			values.set(key, '{"allTimeSessionCount":2}');
			expect(practice()).toBe(false);
			values.delete(key);
			expect(audio()).toBe(true);
			expect(practice()).toBe(true);
		} finally {
			setActiveUid(null);
			vi.unstubAllGlobals();
		}
	});

	it('detects the old reset before its storage event without replacing metadata or watching other accounts', (): void => {
		const cache = 'mankunku:u:player:progress-meta';
		const existing = '{"allTimeSessionCount":3}';
		const values = new Map([[cache, existing]]);
		const storage = {
			getItem: (key: string): string | null => values.get(key) ?? null,
			setItem: (key: string, value: string): void => { values.set(key, value); }
		};
		const queue: Array<() => void> = [];
		const locks = {
			request: async (key: string, initialize: () => void): Promise<void> => {
				expect(key).toBe(cache);
				queue.push(initialize);
			}
		};
		vi.stubGlobal('window', { localStorage: storage, navigator: { locks } });
		try {
			setActiveUid('player');
			const practice = watchPracticeReset(true);
			const background = watchPracticeReset(true);
			// Both tabs arrive before either gets the lock.
			expect(queue).toHaveLength(2);
			queue.shift()!();
			const first = values.get(cache);
			queue.shift()!();
			expect(values.get(cache)).toBe(first);
			const audio = watchPracticeReset();
			const stamped = JSON.parse(values.get(cache)!);
			expect(stamped).toMatchObject({ allTimeSessionCount: 3, historyId: expect.any(String) });
			values.set(cache, JSON.stringify({ ...stamped, allTimeSessionCount: 4 }));
			expect(practice()).toBe(false);
			expect(audio()).toBe(false);
			setActiveUid('next-player');
			expect(practice()).toBe(false);
			values.delete(cache);
			expect(practice()).toBe(true);
			expect(audio()).toBe(true);
			values.set(cache, existing);
			// Rebuild and start new practice before the queued deletion
			// reaches the background tab. Only the older watcher retires.
			setActiveUid('player');
			const next = watchPracticeReset(true);
			queue.shift()!();
			expect(background()).toBe(true);
			expect(next()).toBe(false);
			values.delete(cache);
			watchPracticeReset(true);
			setActiveUid('next-player');
			queue.shift()!();
			expect(values.has(cache)).toBe(false);
			expect(practice()).toBe(true);
			expect(audio()).toBe(true);
		} finally {
			setActiveUid(null);
			vi.unstubAllGlobals();
		}
	});
});
