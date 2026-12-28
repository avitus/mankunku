import { nsKey } from './namespace';

/** Keep the marker in the same local namespace as the history it retires. */
function resetKey(): string {
	return 'mankunku:' + nsKey('practice-history-reset');
}

/** Publish before clearing history so another tab cannot credit a closed take
 * while the reset is waiting for IndexedDB. The caller still runs cleanup if
 * the marker cannot be persisted, then reports the incomplete reset. */
export function markPracticeReset(): void {
	if (typeof window === 'undefined') return;
	window.localStorage.setItem(resetKey(), JSON.stringify(crypto.randomUUID()));
}

/** Capture the original key as well as the value. An already-started audio
 * write belongs to that account even if the active account later changes. */
export function watchPracticeReset(): () => boolean {
	const key = resetKey();
	const read = (): string | null => {
		try {
			return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
		} catch {
			return null;
		}
	};
	const initial = read();
	return (): boolean => read() !== initial;
}
