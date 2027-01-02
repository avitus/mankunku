import type { SpectrumHorn, SpectrumTake } from '$lib/audio/spectrum';
import { getActiveUid, recordingScope } from './namespace';
import { load, remove, save } from './storage';

type SavedResult = Omit<SpectrumTake, 'samples'> & { revision: string };
type Clip = { revision: string; samples: Float32Array };
const prefix = 'spectrum.v1.';

/** Store each field independently so another open tab cannot overwrite unrelated takes. */
export function nameKey(horn: SpectrumHorn, slot: number): string {
	return prefix + horn + '.' + slot + '.name';
}

/** Key by written pitch. Zero is reserved for the free comparison. */
export function resultKey(horn: SpectrumHorn, slot: number, midi: number): string {
	return prefix + horn + '.' + slot + '.' + midi;
}

/** storage.save handles namespace and guest ownership. Confirm it survived quota failures. */
export function saveName(key: string, name: string): boolean {
	save(key, name);
	return load(key) === name;
}

/** Keep the measured result even where replay storage is unavailable. */
export function saveResult(key: string, take: SpectrumTake | null): Clip | null {
	if (!take) {
		remove(key);
		if (load(key) !== null) throw new Error('Could not remove saved result.');
		return null;
	}
	const { samples, ...result } = take;
	const revision = crypto.randomUUID();
	save(key, { ...result, revision });
	if (load<SavedResult>(key)?.revision !== revision) throw new Error('Could not save result.');
	return { revision, samples: samples.slice() };
}

/** Ignore damaged records and never attach stale audio to a newer measurement. */
export function restoreResult(key: string, clip?: Clip): SpectrumTake | null {
	const row = load<SavedResult>(key);
	if (!row || typeof row.revision !== 'string' || !Array.isArray(row.db) || !row.db.length ||
		!row.db.every(Number.isFinite) || ![row.hz, row.centroid, row.highPercent, row.lowPercent,
			row.levelDb, row.warmth, row.binHz, row.rate].every(Number.isFinite) ||
		row.hz <= 0 || row.rate < 20000 || row.warmth < 0 || row.warmth > 100) return null;
	const { revision, ...result } = row;
	const samples = clip?.revision === revision && clip.samples instanceof Float32Array ? clip.samples : new Float32Array();
	return { ...result, samples };
}

/** Open once per page. The existing recording scope isolates guest replays to the owning tab. */
export async function openSpectrumAudio(uid: string): Promise<IDBDatabase> {
	const scope = await recordingScope(uid);
	return new Promise((resolve, reject) => {
		const req = indexedDB.open('mankunku-spectrum-audio:' + scope, 1);
		const timeout = setTimeout(() => {
			req.onsuccess = () => req.result.close();
			reject(new Error('Replay storage did not open in time.'));
		}, 5000);
		req.onupgradeneeded = () => req.result.createObjectStore('clips');
		req.onerror = () => { clearTimeout(timeout); reject(req.error); };
		req.onsuccess = () => {
			clearTimeout(timeout);
			req.result.onversionchange = () => req.result.close();
			resolve(req.result);
		};
	});
}

/** Read the bounded set of clips, indexed by their result keys. */
export function readClips(db: IDBDatabase): Promise<Map<string, Clip>> {
	return new Promise((resolve, reject) => {
		const clips = new Map<string, Clip>();
		const tx = db.transaction('clips');
		const cursor = tx.objectStore('clips').openCursor();
		cursor.onsuccess = () => {
			const row = cursor.result;
			if (!row) return;
			if (typeof row.key === 'string' && row.key.startsWith(prefix)) clips.set(row.key, row.value);
			row.continue();
		};
		tx.oncomplete = () => resolve(clips);
		tx.onabort = () => reject(tx.error);
	});
}

/**
 * Store only the measured excerpt. A deleted account cannot be repopulated by a stale tab.
 *
 * The saved result owns its key: two tabs of one account can finish their
 * writes in either order, so a clip is stored only while the result still
 * carries its revision, and a clear removes a clip only while no result is
 * saved. A write that arrives after a newer result changes nothing.
 */
export function writeClip(db: IDBDatabase, uid: string, key: string, clip: Clip | null): Promise<void> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction('clips', 'readwrite');
		const store = tx.objectStore('clips');
		const retired = store.get('retired');
		retired.onsuccess = () => {
			if (retired.result || uid !== getActiveUid()) return tx.abort();
			const saved = load<SavedResult>(key)?.revision;
			if (clip && saved === clip.revision) store.put(clip, key);
			else if (!clip && saved === undefined) store.delete(key);
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(tx.error);
	});
}

/** Retire the account's local clips alongside the other recording stores. */
export async function clearSpectrumAudio(uid: string): Promise<void> {
	const db = await openSpectrumAudio(uid);
	try {
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction('clips', 'readwrite');
			tx.objectStore('clips').clear();
			tx.objectStore('clips').put(true, 'retired');
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
	} finally { db.close(); }
}
