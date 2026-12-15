/**
 * IndexedDB storage for recorded audio blobs.
 * Keeps at most MAX_RECORDINGS (300) recordings locally AND in the cloud,
 * pruning oldest on save. That covers the 100-session report cap so /progress
 * can usually drill from a logged session's key chip back to its original
 * recording — but see MAX_RECORDINGS: it is not a derived 1:1 pairing.
 *
 * When a Supabase client and userId are provided, recordings are also
 * uploaded to the Supabase Storage bucket `recordings` for cross-device
 * access, and the user's cloud folder is pruned to the same cap after each
 * upload (`pruneCloudRecordings`). Downloads fall back to the cloud when a
 * recording is missing from the local IndexedDB store.
 *
 * Each record is `{ sessionId, bytes, type, timestamp, metadata | null }` —
 * the audio's BYTES plus its MIME type, never a Blob (see `StoredRecording`).
 * Metadata is a self-contained snapshot of the practice context at save
 * time (phrase, score, detected notes, backing-track log, bleed-filter
 * log). It is optional so cloud-restored recordings and legacy records
 * without metadata still work.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase/types';
import type { DetectedNote } from '$lib/types/audio';
import type { Score, BleedFilterLog } from '$lib/types/scoring';
import type { BackingTrackLog } from '$lib/audio/backing-track';
import type { CaptureTiming } from '$lib/audio/capture-timing';
import { getActiveUid } from './namespace';

/**
 * The IndexedDB database is namespaced per user (`mankunku-audio:<uid>`), so
 * two users on one browser never see each other's recordings and a switch needs
 * no wipe. The active uid is resolved from namespace.ts unless a caller passes
 * an explicit uid (account deletion targets a specific user's DB).
 */
const DB_NAME_BASE = 'mankunku-audio';
const STORE_NAME = 'recordings';
const DB_VERSION = 2;
const TIMESTAMP_INDEX = 'timestamp';
/**
 * Deliberately its OWN number, not derived from MAX_SESSIONS.
 *
 * Recordings are per practice WINDOW, not per session — one 12-key
 * deep-practice cycle writes 12 rows — and MAX_SESSIONS bounds two separate
 * logs, so the two caps are not 1:1 in either direction. Deriving one from
 * the other would mean a bump to a cheap JSON cap silently grew the blob
 * budget.
 *
 * The same cap bounds the cloud bucket. Until 2026-10-05 only IndexedDB was
 * pruned, and one account's `recordings/` folder grew to 13,755 takes
 * (1.14 GB) — past the Supabase plan's storage quota.
 */
export const MAX_RECORDINGS = 300;

function dbNameFor(uid: string): string {
	return `${DB_NAME_BASE}:${uid}`;
}

/**
 * How long a caller waits for the database to open.
 *
 * The first open after the version-2 release upgrades the database, and an
 * upgrade waits until every other connection to it has closed. Every build
 * closes its connection when an operation ends, so the wait is the length of
 * one operation in the other tab. A tab suspended in the middle of one never
 * closes, and the open then never answered: `saveRecording` did not reach its
 * cloud upload, ear training did not reach its replay score, and a reset or
 * an account deletion never finished (CodeRabbit on release PR #327).
 *
 * The deadline is the caller's, and every open has one. IndexedDB tells only
 * the request that is blocked; an open made meanwhile, in this tab or a third
 * one, queues behind it and is told nothing.
 */
export const OPEN_WAIT_MS = 3000;

/**
 * Open a recordings database at the current version. IndexedDB populates the
 * timestamp index for existing v1 recordings on upgrade. Rejects when the
 * database has not opened within `waitMs`; pass `Infinity` to wait for it.
 * A request its caller has stopped waiting for is left to finish by itself,
 * and its connection is closed when it does.
 */
function openRawDb(name: string, waitMs: number = OPEN_WAIT_MS): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(name, DB_VERSION);
		let abandoned = false;
		const deadline = Number.isFinite(waitMs)
			? setTimeout(() => {
				abandoned = true;
				reject(new Error('The recordings database did not open in time: another tab is upgrading or holding it'));
			}, waitMs)
			: undefined;
		request.onupgradeneeded = () => {
			const db = request.result;
			const store = db.objectStoreNames.contains(STORE_NAME)
				? request.transaction!.objectStore(STORE_NAME)
				: db.createObjectStore(STORE_NAME, { keyPath: 'sessionId' });
			store.createIndex(TIMESTAMP_INDEX, 'timestamp');
		};
		request.onsuccess = () => {
			clearTimeout(deadline);
			// Nobody is waiting for an abandoned open. Left open, its
			// connection would block the next upgrade or deletion in turn.
			if (abandoned) request.result.close();
			else resolve(request.result);
		};
		request.onerror = () => {
			clearTimeout(deadline);
			reject(request.error);
		};
	});
}

/**
 * Self-contained snapshot of the practice context at save time.
 * Everything the diagnostics UI needs to display a recording without
 * reaching back into live session state.
 */
export interface RecordingMetadata {
	/** The demonstrated lick in its played register, including its meter and rests. */
	reference?: Pick<import('$lib/types/music').Phrase, 'notes' | 'timeSignature'>;
	/** Absent on legacy mixed-only takes. New takes never fall back to scoring the mix. */
	scoringAudio?: 'microphone' | 'unavailable';
	/** Verified room correction on the scoring mic at the window boundaries. */
	speakerReduction?: { atOpen: boolean; atClose: boolean };
	/** Whether persisted score/notes came from live detection or the completed replay. */
	scoreSource?: 'live' | 'replay';
	phraseId: string;
	phraseName: string;
	source: 'ear-training' | 'lick-practice';
	tempo: number;
	/** Concert-pitch key — display layer transposes to written as needed. */
	key: string;
	swing: number;
	score: Score | null;
	detectedNotes: DetectedNote[];
	backingTrackLog: BackingTrackLog | null;
	bleedFilterLog: BleedFilterLog | null;
	/**
	 * Transport clock at the scoring audio origin (arm instant for microphone
	 * WAVs, first blob sample for legacy takes), and whether the
	 * metronome was audible. Together these let a replay reconstruct the
	 * click grid via `getMetronomeBleedOnsets` — without them the segmenter
	 * runs unsuppressed and /diagnostics can report a different segmentation
	 * than the app actually scored (a phantom split on a click, most often).
	 *
	 * Optional: recordings captured before 2026-08-01 have neither, and the
	 * metadata is a schema-less JSON blob, so readers must tolerate their
	 * absence rather than a migration filling them in.
	 */
	transportSeconds?: number;
	metronomeEnabled?: boolean;
	/** Written click unit; absent on legacy quarter-note captures. */
	metronomeDenominator?: number;
	/** Transport seconds at a known click downbeat after a meter or tempo change. */
	metronomeGridOriginSeconds?: number;
	/**
	 * Recording-relative backing-track transient onsets (bass + comp +
	 * drums), captured from the live schedule so a /diagnostics replay uses
	 * the same bleed evidence the app scored with. Absent on recordings made
	 * without backing or before 2026-08-04 — readers fall back to the
	 * metronome grid reconstruction, then to unsuppressed.
	 */
	backingBleedOnsets?: number[];
	/**
	 * Where the blob's first sample sits on the audio clock: the arm instant's
	 * clocks, the recorder's start timing and the live detectors' view of the
	 * same take (capture-timing.ts). Diagnostic only — the click-grid drift
	 * investigation reads it through /diagnostics. Absent on recordings made
	 * before 2026-09-17.
	 */
	captureTiming?: CaptureTiming;
}

export interface RecordingRecord {
	/** Local microphone WAV on the capture arm clock, separate from playback. */
	scoringBlob?: Blob;
	sessionId: string;
	blob: Blob;
	timestamp: number;
	metadata: RecordingMetadata | null;
}

/**
 * The stored shape: the take's BYTES plus its MIME type, never a Blob.
 * Playwright's WebKit aborts every IndexedDB put whose value holds a Blob
 * while an ArrayBuffer stores fine (the tune-PDF store hit it first,
 * 2026-09-16), and `saveRecording` swallows the local failure by design, so
 * Safari kept no local copy of any take: no Play Recording, no /diagnostics,
 * no Flag Scoring Error. Reads still accept the Blob-valued records earlier
 * builds wrote.
 */
interface ByteRecording {
	scoringBytes?: ArrayBuffer;
	scoringType?: string;
	sessionId: string;
	bytes: ArrayBuffer;
	type: string;
	timestamp: number;
	metadata: RecordingMetadata | null;
}

interface BlobRecording {
	sessionId: string;
	blob: Blob;
	timestamp: number;
	metadata: RecordingMetadata | null;
}

type StoredRecording = ByteRecording | BlobRecording;

function toBlob(record: StoredRecording | undefined): Blob | null {
	if (!record) return null;
	if ('bytes' in record && record.bytes) return new Blob([record.bytes], { type: record.type });
	if ('blob' in record && record.blob) return record.blob;
	return null;
}

export interface RecordingSummary {
	sessionId: string;
	timestamp: number;
	metadata: RecordingMetadata | null;
}

export interface SaveRecordingOptions {
	/** Saved locally with metadata; cloud playback continues to use the mix. */
	scoringBlob?: Blob;
	metadata?: RecordingMetadata;
	supabase?: SupabaseClient<Database>;
	userId?: string;
}

/** Open a user's recordings database, the active user's by default, within `waitMs` (`openRawDb`). */
async function openDb(uid?: string, waitMs?: number): Promise<IDBDatabase> {
	const targetUid = uid ?? getActiveUid();
	return openRawDb(dbNameFor(targetUid), waitMs);
}

function idbReq<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

function idbTx(t: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		t.oncomplete = () => resolve();
		t.onerror = () => reject(t.error);
	});
}

/** Read one row at a time, retaining metadata rather than every take's PCM. */
function recordingSummaries(store: IDBObjectStore): Promise<RecordingSummary[]> {
	return new Promise((resolve, reject) => {
		const summaries: RecordingSummary[] = [];
		const request = store.openCursor();
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const cursor = request.result;
			if (!cursor) { resolve(summaries); return; }
			const row = cursor.value as StoredRecording;
			summaries.push({ sessionId: row.sessionId, timestamp: row.timestamp, metadata: row.metadata ?? null });
			cursor.continue();
		};
	});
}

/**
 * Takes whose local write is still waiting for the database, each with the
 * metadata it will store. `updateRecordingMetadata` replaces an entry, so a
 * write that lands late stores the replay score and not the provisional one.
 */
const waitingWrites = new Map<string, { metadata: RecordingMetadata | null }>();

/**
 * The most takes held in memory for a database that will not open. Past it a
 * take is not stored locally, as when the write fails; its upload still runs.
 */
export const MAX_WAITING_WRITES = 8;

/** JSON round-trip: strips the Svelte 5 $state proxies IndexedDB's structuredClone cannot handle. */
function plain(metadata: RecordingMetadata | undefined): RecordingMetadata | null {
	return metadata ? JSON.parse(JSON.stringify(metadata)) : null;
}

/**
 * Write one take to IndexedDB and prune the store to its cap. It waits for
 * the database however long that takes: a take that gave up after a few
 * seconds was lost for good when the other tab let go a moment later, and a
 * signed-out player has no cloud copy.
 */
async function storeLocally(
	sessionId: string,
	blob: Blob,
	scoringBlob: Blob | undefined,
	metadata: RecordingMetadata | undefined
): Promise<void> {
	if (waitingWrites.size >= MAX_WAITING_WRITES) {
		throw new Error('Too many takes are already waiting for the recordings database');
	}
	// Pick the destination first: `openDb` reads the active account when
	// it is called, and that account can change while the bytes are read.
	// The take belongs to the account that recorded it.
	const opening = openDb(undefined, Infinity);
	const waiting = { metadata: plain(metadata) };
	waitingWrites.set(sessionId, waiting);
	// When the take was made, not when a held-up write lands: the cap prunes
	// by this, and takes that land together would otherwise tie.
	const timestamp = Date.now();
	let db: IDBDatabase | undefined;
	try {
		db = await opening;
		// Read the bytes before the transaction opens: an await on anything
		// but an IDB request inside it lets the transaction auto-commit.
		const bytes = await blob.arrayBuffer();
		const scoringBytes = await scoringBlob?.arrayBuffer();
		const transaction = db.transaction(STORE_NAME, 'readwrite');
		const store = transaction.objectStore(STORE_NAME);
		// From here a metadata update finds the record in the store: it
		// queues behind this transaction.
		if (waitingWrites.get(sessionId) === waiting) waitingWrites.delete(sessionId);
		const record: ByteRecording = {
			sessionId,
			bytes,
			type: blob.type,
			scoringBytes,
			scoringType: scoringBlob?.type,
			timestamp,
			metadata: waiting.metadata
		};
		store.put(record);

		const surplus = await idbReq(store.count()) - MAX_RECORDINGS;
		if (surplus > 0) {
			// Read only the excess primary keys. Equal timestamps sort by
			// sessionId, preserving the old tie-break without loading audio.
			const oldest = await idbReq(store.index(TIMESTAMP_INDEX).getAllKeys(undefined, surplus));
			for (const id of oldest) store.delete(id);
		}

		await idbTx(transaction);
	} finally {
		if (waitingWrites.get(sessionId) === waiting) waitingWrites.delete(sessionId);
		db?.close();
	}
}

/** Resolve when `work` settles or after `ms`, whichever is first. `work` must not reject. */
function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		void work.then(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/**
 * Save a recording blob (and optional metadata), pruning oldest entries
 * beyond the local cap.
 *
 * The primary write always targets IndexedDB for instant local availability
 * and offline resilience. When an authenticated Supabase client and userId
 * are supplied, the blob is additionally uploaded to the Supabase Storage
 * bucket `recordings` in a fire-and-forget manner (the upload never blocks
 * the function return and failures are logged but not thrown).
 *
 * The caller waits for the local write, but no longer than `OPEN_WAIT_MS`:
 * while another tab holds the database the write goes on waiting by itself
 * (`storeLocally`), and the upload and the caller's replay score go ahead.
 *
 * Metadata is persisted locally only — cloud-restored recordings re-hydrate
 * with `metadata: null`.
 */
export async function saveRecording(
	sessionId: string,
	blob: Blob,
	options: SaveRecordingOptions = {}
): Promise<void> {
	const { metadata, scoringBlob, supabase, userId } = options;

	// The local IndexedDB write is best-effort and MUST NOT throw: a quota /
	// private-mode failure should neither lose the take (the cloud upload below
	// still runs) nor short-circuit the caller's authoritative post-hoc rescore.
	const stored = storeLocally(sessionId, blob, scoringBlob, metadata).catch((err) => {
		console.warn('Failed to persist recording to IndexedDB (continuing to cloud upload):', err);
	});
	await settledWithin(stored, OPEN_WAIT_MS);

	// Cloud upload — runs independently of the local save so an IDB failure
	// doesn't lose the recording when the user is online and authenticated.
	if (supabase && userId) {
		const path = `${userId}/${sessionId}.webm`;
		supabase.storage
			.from('recordings')
			.upload(path, blob, {
				contentType: 'audio/webm',
				upsert: true
			})
			.then(async ({ error }) => {
				if (error) {
					console.warn('Failed to upload recording to cloud:', error);
					return;
				}
				await pruneCloudRecordings(supabase, userId);
			})
			.catch((error) => {
				console.warn('Failed to upload recording to cloud:', error);
			});
	}
}

/**
 * Delete the user's cloud recordings beyond the newest MAX_RECORDINGS.
 * Runs after every successful upload and drains the surplus a page at a
 * time, re-listing at the same offset because each removal shrinks the tail.
 * Bounded by `PRUNE_MAX_PASSES`: storage `remove` reports no error when RLS
 * filters a path out, so a refused delete would otherwise re-list the same
 * page forever. Best-effort: a failure is logged and the next upload retries.
 */
const PRUNE_PAGE = 100;
const PRUNE_MAX_PASSES = 20;

export async function pruneCloudRecordings(
	supabase: SupabaseClient<Database>,
	userId: string
): Promise<void> {
	try {
		const bucket = supabase.storage.from('recordings');
		for (let pass = 0; pass < PRUNE_MAX_PASSES; pass++) {
			const { data: surplus, error: listError } = await bucket.list(userId, {
				limit: PRUNE_PAGE,
				offset: MAX_RECORDINGS,
				sortBy: { column: 'created_at', order: 'desc' }
			});
			if (listError) {
				console.warn('Failed to list cloud recordings for pruning:', listError);
				return;
			}
			if (!surplus || surplus.length === 0) return;
			const { error: removeError } = await bucket.remove(
				surplus.map((f) => `${userId}/${f.name}`)
			);
			if (removeError) {
				console.warn('Failed to prune cloud recordings:', removeError);
				return;
			}
		}
	} catch (error) {
		console.warn('Failed to prune cloud recordings:', error);
	}
}

/**
 * Replace the metadata for an existing recording without touching the blob.
 * Used by the post-hoc rescore path to upgrade a provisional score/notes
 * snapshot to the authoritative replay result. No-op when the record is
 * missing (e.g. pruned since the original save). When the take's own write is
 * still waiting for the database, that write is given the new metadata.
 */
export async function updateRecordingMetadata(
	sessionId: string,
	metadata: RecordingMetadata
): Promise<void> {
	// The take is not in the store yet: hand its waiting write the new metadata.
	const waiting = waitingWrites.get(sessionId);
	if (waiting) {
		waiting.metadata = plain(metadata);
		return;
	}
	const db = await openDb();
	try {
		const transaction = db.transaction(STORE_NAME, 'readwrite');
		const store = transaction.objectStore(STORE_NAME);
		const existing = await idbReq(store.get(sessionId));
		if (!existing) {
			await idbTx(transaction);
			return;
		}
		const plainMetadata = JSON.parse(JSON.stringify(metadata));
		store.put({ ...existing, metadata: plainMetadata });
		await idbTx(transaction);
	} finally {
		db.close();
	}
}

/**
 * Retrieve a recording blob by session ID.
 *
 * Follows a local-first strategy: IndexedDB is checked first for the
 * fastest possible retrieval. If the blob is not found locally and an
 * authenticated Supabase client with userId is provided, the function
 * falls back to downloading the blob from the Supabase Storage bucket
 * `recordings`. Cloud download errors are caught and logged; the
 * function returns null in case of any failure.
 */
export async function getRecording(
	sessionId: string,
	supabase?: SupabaseClient<Database>,
	userId?: string
): Promise<Blob | null> {
	let localResult: Blob | null = null;
	let db: IDBDatabase | null = null;
	try {
		db = await openDb();
		const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		localResult = toBlob(await idbReq<StoredRecording | undefined>(store.get(sessionId)));
	} catch (err) {
		console.warn('Failed to read recording from local storage:', err);
		localResult = null;
	} finally {
		if (db) {
			db.close();
		}
	}

	if (localResult !== null) {
		return localResult;
	}

	// Cloud fallback — only attempted when the recording is missing locally
	if (supabase && userId) {
		try {
			const path = `${userId}/${sessionId}.webm`;
			const { data, error } = await supabase.storage
				.from('recordings')
				.download(path);
			if (error) {
				console.warn('Failed to download recording from cloud:', error);
				return null;
			}
			return data;
		} catch (err) {
			console.warn('Failed to download recording from cloud:', err);
			return null;
		}
	}

	return null;
}

/** Read one take's score without allocating replay or scoring blobs. */
export async function getRecordingMetadata(sessionId: string): Promise<RecordingMetadata | null> {
	const db = await openDb();
	try {
		const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		const record = await idbReq<StoredRecording | undefined>(store.get(sessionId));
		return record?.metadata ?? null;
	} finally {
		db.close();
	}
}

/**
 * Retrieve a recording plus its metadata (local only — cloud blobs do not
 * carry sidecar metadata). Returns null when the sessionId is not found
 * in IndexedDB.
 */
export async function getRecordingFull(sessionId: string): Promise<RecordingRecord | null> {
	const db = await openDb();
	try {
		const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		const result = await idbReq<StoredRecording | undefined>(store.get(sessionId));
		if (!result) return null;
		return {
			sessionId: result.sessionId,
			// A metadata-only record (no audio) still serves its metadata.
			blob: toBlob(result) ?? new Blob([]),
			scoringBlob: 'scoringBytes' in result && result.scoringBytes
				? new Blob([result.scoringBytes], { type: result.scoringType ?? 'audio/wav' })
				: undefined,
			timestamp: result.timestamp,
			metadata: result.metadata ?? null
		};
	} finally {
		db.close();
	}
}

/**
 * Return every local recording's summary (sessionId + timestamp + metadata),
 * sorted newest first. Omits the blob so the diagnostics list can render
 * many rows without retaining every take’s audio in memory.
 */
export async function getAllRecordingSummaries(): Promise<RecordingSummary[]> {
	const db = await openDb();
	try {
		const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		const all = await recordingSummaries(store);
		return all.sort((a: RecordingSummary, b: RecordingSummary) => b.timestamp - a.timestamp);
	} finally {
		db.close();
	}
}

/** Get the set of session IDs that have recordings. */
export async function getRecordingIds(): Promise<Set<string>> {
	const db = await openDb();
	try {
		const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
		const keys = await idbReq(store.getAllKeys());
		return new Set(keys as string[]);
	} finally {
		db.close();
	}
}

/**
 * Delete a single recording by session ID. When authenticated, also removes
 * the cloud copy so a subsequent sync does not resurrect the deleted entry.
 * Cloud delete failures are logged but do not throw.
 */
export async function deleteRecording(
	sessionId: string,
	supabase?: SupabaseClient<Database>,
	userId?: string
): Promise<void> {
	const db = await openDb();
	try {
		const transaction = db.transaction(STORE_NAME, 'readwrite');
		transaction.objectStore(STORE_NAME).delete(sessionId);
		await idbTx(transaction);
	} finally {
		db.close();
	}

	if (supabase && userId) {
		const path = `${userId}/${sessionId}.webm`;
		supabase.storage
			.from('recordings')
			.remove([path])
			.then(({ error }) => {
				if (error) console.warn('Failed to delete cloud recording:', error);
			})
			.catch((err) => console.warn('Failed to delete cloud recording:', err));
	}
}

/** Delete all recordings for a user (defaults to the active user's DB). */
export async function clearAllRecordings(uid?: string): Promise<void> {
	const db = await openDb(uid);
	try {
		const transaction = db.transaction(STORE_NAME, 'readwrite');
		transaction.objectStore(STORE_NAME).clear();
		await idbTx(transaction);
	} finally {
		db.close();
	}
}
