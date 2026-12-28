import type { ProgressMeta } from '$lib/types/progress';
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

/** Metadata shared by the history cache and the first practice on a new device. */
export function createDefaultMeta(): ProgressMeta {
	return {
		version: 2,
		lastAggregationTimestamp: 0,
		longestStreak: 0,
		longestStreakEndDate: '',
		allTimeSessionCount: 0
	};
}

/** Serialize every metadata writer with practice entry. A restricted browser
 * keeps synchronous cache writes and checks for deletion without minting IDs. */
export function withHistoryLock(write: (locked: boolean) => void): void {
	let entered = false;
	try {
		if (typeof window !== 'undefined' && window.navigator?.locks) {
			const key = 'mankunku:' + nsKey('progress-meta');
			void window.navigator.locks.request(key, () => {
				entered = true;
				write(true);
			}).catch((error: unknown): void => {
				if (!entered) write(false);
				else console.warn('Could not update practice history metadata', error);
			});
			return;
		}
	} catch {
		// Some browser contexts expose the API but deny the request.
	}
	write(false);
}

/** The previous release deletes this metadata on reset. Give it an identity
 * that survives ordinary updates but disappears on deletion, even when the
 * cache is rebuilt before the storage event arrives. Only practice entry may
 * initialize it. A delayed audio write must never rearm a cleared history. */
function historyId(key: string, initialize: boolean): string | undefined {
	try {
		if (typeof window === 'undefined') return;
		const raw = window.localStorage.getItem(key);
		const meta: ProgressMeta | null = raw === null ? null : JSON.parse(raw);
		if (meta?.historyId || !initialize) return meta?.historyId;
		const id = crypto.randomUUID();
		window.localStorage.setItem(key, JSON.stringify({ ...(meta ?? createDefaultMeta()), historyId: id }));
		return id;
	} catch {
		// Storage may be unavailable. Keep the normal marker check.
		return;
	}
}

/** Capture the original account's keys and generations. Treat storage events
 * only as wakeups. An old event can arrive after a new session has begun. */
export function watchPracticeReset(armLegacyReset: boolean = false): () => boolean {
	const key = resetKey();
	const meta = 'mankunku:' + nsKey('progress-meta');
	const read = (name: string = key): string | null => {
		try {
			return typeof window === 'undefined' ? null : window.localStorage.getItem(name);
		} catch {
			return null;
		}
	};
	const initial = read();
	let history = historyId(meta, false);
	let retired = false;
	let watchDeletion = history === undefined && read(meta) !== null;
	if (armLegacyReset && history === undefined && typeof window !== 'undefined') {
		withHistoryLock((locked: boolean): void => {
			if (retired || resetKey() !== key || read() !== initial) return;
			if (locked) {
				history = historyId(meta, true);
				return;
			}
			// Without locks an older Settings tab still removes this key.
			// JSON null is the loader's missing value, even for a first take.
			try {
				if (window.localStorage.getItem(meta) === null) window.localStorage.setItem(meta, 'null');
				watchDeletion = true;
			} catch {
				// Current reset markers work independently of the cache.
			}
		});
	}
	return (): boolean => {
		retired ||= read() !== initial || (history !== undefined && historyId(meta, false) !== history) ||
			(watchDeletion && read(meta) === null);
		return retired;
	};
}
