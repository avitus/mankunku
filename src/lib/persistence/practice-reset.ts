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
export function watchPracticeReset(armLegacyReset: boolean = false): (event?: StorageEvent) => boolean {
	const key = resetKey();
	const meta = 'mankunku:' + nsKey('progress-meta');
	const read = (name: string): string | null => {
		try {
			return typeof window === 'undefined' ? null : window.localStorage.getItem(name);
		} catch {
			return null;
		}
	};
	const initial = read(key);
	// The previous release's clearHistory removes progress-meta. If there is
	// no history yet, JSON null reads exactly like an absent value in loadHistory
	// but still gives that reset a key to remove. Never touch the summaries.
	// Only arm this on practice entry, never from a delayed audio write.
	let storage: Storage | undefined;
	let hadMeta = false;
	try {
		if (typeof window !== 'undefined') {
			storage = window.localStorage;
			hadMeta = storage.getItem(meta) !== null;
			if (armLegacyReset && !hadMeta) {
				storage.setItem(meta, 'null');
				hadMeta = true;
			}
		}
	} catch {
		// Storage may be unavailable. Keep the normal marker check.
	}
	let retired = false;
	return (event?: StorageEvent): boolean => {
		// Latch a deletion even if another tab has since rebuilt the cache.
		retired ||= read(key) !== initial ||
			(hadMeta && read(meta) === null) ||
			(event?.key === meta && event.newValue === null && event.storageArea === storage);
		return retired;
	};
}
