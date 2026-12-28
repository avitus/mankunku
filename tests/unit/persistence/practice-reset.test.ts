import { describe, expect, it, vi } from 'vitest';
import { setActiveUid } from '$lib/persistence/namespace';
import { watchPracticeReset } from '$lib/persistence/practice-reset';

describe('Practice reset during a mixed release', () => {
	it('detects the old reset before its storage event without replacing metadata or watching other accounts', (): void => {
		const cache = 'mankunku:u:player:progress-meta';
		const existing = '{"allTimeSessionCount":3}';
		const values = new Map([[cache, existing]]);
		const storage = {
			getItem: (key: string): string | null => values.get(key) ?? null,
			setItem: (key: string, value: string): void => { values.set(key, value); }
		};
		vi.stubGlobal('window', { localStorage: storage });
		try {
			setActiveUid('player');
			const practice = watchPracticeReset(true);
			const audio = watchPracticeReset();
			const background = watchPracticeReset(true);
			expect(values.get(cache)).toBe(existing);
			values.set(cache, '{"allTimeSessionCount":4}');
			expect(practice()).toBe(false);
			expect(audio()).toBe(false);
			setActiveUid('next-player');
			expect(practice()).toBe(false);
			values.delete(cache);
			expect(practice()).toBe(true);
			expect(audio()).toBe(true);
			values.set(cache, existing);
			const deletion = { key: cache, newValue: null, storageArea: storage } as StorageEvent;
			expect(background(deletion)).toBe(true);
			expect(background()).toBe(true);
			expect(practice()).toBe(true);
			expect(audio()).toBe(true);
		} finally {
			setActiveUid(null);
			vi.unstubAllGlobals();
		}
	});
});
