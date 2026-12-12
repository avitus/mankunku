import type { HarmonicSegment } from '$lib/types/music';
import { getActiveUid, recordingScope } from './namespace';
import { wavHeader } from '$lib/audio/wav';

export type TakeMix = 'Together' | 'Sax' | 'Band';

export interface FreestyleTake {
	id: string;
	tuneId: string;
	title: string;
	created: number;
	tempo: number;
	concertKey: string;
	instrument: string;
	style: string;
	swing: number;
	backingInstrument: string;
	performanceSeed: number;
	writtenKey: string;
	transpositionSemitones: number;
	sampleRate: number;
	barSeconds: number;
	/** One entry per performed bar, including count-in, repeated choruses and outro. */
	bars: string[];
	phraseId: string;
	harmony: readonly HarmonicSegment[];
	countInBars: number;
	startFrame: number;
	frames: number;
	chunks: number;
	status: 'partial' | 'ended' | 'complete';
}

const database = (uid: string) => 'mankunku-freestyle-takes:' + recordingScope(uid);
const maxTakeBytes = 192 * 1024 * 1024;
const range = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

function open(uid: string): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(database(uid), 1);
		request.onupgradeneeded = () => {
			const takes = request.result.createObjectStore('takes', { keyPath: 'id' });
			takes.createIndex('tune', 'tuneId');
			request.result.createObjectStore('chunks');
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function transaction(uid: string, stores: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => void): Promise<void> {
	const db = await open(uid);
	try {
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction(stores, mode);
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error ?? new Error('Take storage interrupted.'));
			run(tx);
		});
	} finally { db.close(); }
}

/** Commit each contiguous prefix and its manifest atomically, including on tab loss. */
export function appendTakeChunk(uid: string, take: FreestyleTake, pcm: Int16Array<ArrayBuffer>): Promise<void> {
	if (take.frames * 6 > maxTakeBytes) throw new Error('Take size limit reached.');
	return transaction(uid, ['takes', 'chunks'], 'readwrite', tx => {
		const takes = tx.objectStore('takes');
		// Account deletion and append serialize on the same stores across tabs.
		// Chunk keys are arrays. A string key permanently retires this deleted UID.
		const erased = tx.objectStore('chunks').get('account-deleted');
		erased.onsuccess = () => { if (erased.result) tx.abort(); };
		const previous = takes.get(take.id);
		previous.onsuccess = () => {
			const prefix: FreestyleTake | undefined = previous.result;
			if ((prefix?.chunks ?? 0) + 1 !== take.chunks ||
				(prefix?.frames ?? 0) + pcm.length / 3 !== take.frames ||
				(prefix && prefix.status !== 'partial')) { tx.abort(); return; }
			tx.objectStore('chunks').add(pcm, [take.id, take.chunks - 1]);
			takes.put(take);
		};
	});
}

export function finishTake(uid: string, take: FreestyleTake): Promise<void> {
	return transaction(uid, ['takes'], 'readwrite', tx => {
		const store = tx.objectStore('takes');
		const previous = store.get(take.id);
		previous.onsuccess = () => {
			if (previous.result?.chunks !== take.chunks) { tx.abort(); return; }
			store.put(take);
		};
	});
}

export async function listTakes(tuneId: string, uid = getActiveUid()): Promise<FreestyleTake[]> {
	let takes: FreestyleTake[] = [];
	await transaction(uid, ['takes'], 'readonly', tx => {
		const req = tx.objectStore('takes').index('tune').getAll(tuneId);
		req.onsuccess = () => { takes = req.result; };
	});
	return takes.sort((a, b) => b.created - a.created);
}

export function deleteTake(id: string, uid = getActiveUid()): Promise<void> {
	return transaction(uid, ['takes', 'chunks'], 'readwrite', tx => {
		tx.objectStore('chunks').delete(range(id));
		tx.objectStore('takes').delete(id);
	});
}

export function clearFreestyleTakes(uid: string): Promise<void> {
	return transaction(uid, ['takes', 'chunks'], 'readwrite', tx => {
		tx.objectStore('chunks').clear();
		tx.objectStore('chunks').put(true, 'account-deleted');
		tx.objectStore('takes').clear();
	});
}

/** Project the selected stems to a stereo WAV, keeping only one decoded chunk in JS at a time. */
export async function takeWav(take: FreestyleTake, mix: TakeMix, uid = getActiveUid(), signal?: AbortSignal): Promise<Blob> {
	const parts: BlobPart[] = [wavHeader(take.frames, take.sampleRate, 2)];
	let frames = 0;
	let sequence = 0;
	await transaction(uid, ['chunks'], 'readonly', tx => {
		const req = tx.objectStore('chunks').openCursor(range(take.id));
		req.onsuccess = () => {
			if (signal?.aborted) { tx.abort(); return; }
			const cursor = req.result;
			if (!cursor || sequence >= take.chunks) return;
			const pcm: Int16Array = cursor.value;
			if ((cursor.key as [string, number])[1] !== sequence || pcm.length % 3) { tx.abort(); return; }
			const output = new Int16Array(pcm.length / 3 * 2);
			for (let i = 0, j = 0; i < pcm.length; i += 3) {
				const sax = mix === 'Band' ? 0 : pcm[i];
				const gain = mix === 'Together' ? 0.5 : 1;
				output[j++] = (sax + (mix === 'Sax' ? 0 : pcm[i + 1])) * gain;
				output[j++] = (sax + (mix === 'Sax' ? 0 : pcm[i + 2])) * gain;
			}
			parts.push(new Blob([output.buffer]));
			frames += pcm.length / 3;
			sequence++;
			cursor.continue();
		};
	});
	if (frames !== take.frames || sequence !== take.chunks) throw new Error('Incomplete take audio.');
	return new Blob(parts, { type: 'audio/wav' });
}
