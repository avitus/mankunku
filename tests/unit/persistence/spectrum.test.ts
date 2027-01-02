import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { SpectrumTake } from '$lib/audio/spectrum';
import { setActiveUid, __resetNamespaceCacheForTests } from '$lib/persistence/namespace';
import { load, save } from '$lib/persistence/storage';
import { clearSpectrumAudio, nameKey, openSpectrumAudio, readClips, restoreResult, resultKey, saveName, saveResult, writeClip } from '$lib/persistence/spectrum';

const key = resultKey('tenor-sax', 0, 69);
const name = nameKey('tenor-sax', 0);
const take: SpectrumTake = {
	hz: 196, levelDb: -23, warmth: 72, centroid: 828, lowPercent: 70, highPercent: 3,
	binHz: 12, db: [-12, 0], samples: new Float32Array([0.05, 0.2]), rate: 48000
};

beforeEach(() => {
	const data = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key)
	});
	vi.stubGlobal('indexedDB', new IDBFactory());
	__resetNamespaceCacheForTests();
	setActiveUid('one');
});

afterEach(() => {
	vi.unstubAllGlobals();
	__resetNamespaceCacheForTests();
});

it('keeps the name and measurements separate from audio and rejects stale or damaged data', () => {
	expect(saveName(name, 'Classic')).toBe(true);
	const first = saveResult(key, take)!;
	expect(load(key)).not.toHaveProperty('samples');
	expect(restoreResult(key, first)).toEqual(take);
	const second = saveResult(key, { ...take, warmth: 60 })!;
	expect(restoreResult(key, first)?.samples).toHaveLength(0);
	expect(restoreResult(key, second)?.warmth).toBe(60);
	setActiveUid('two');
	expect(load(name)).toBeNull();
	expect(restoreResult(key)).toBeNull();
	setActiveUid('one');
	expect(load(name)).toBe('Classic');
	saveResult(key, null);
	expect(restoreResult(key, first)).toBeNull();
	save(key, { ...take, revision: 'broken', db: [null] });
	expect(restoreResult(key)).toBeNull();
});

it('retains clips only within the owner scope and blocks writes after account deletion', async () => {
	const clip = saveResult(key, take)!;
	const db = await openSpectrumAudio('one');
	try {
		await writeClip(db, 'one', key, clip);
		expect(restoreResult(key, (await readClips(db)).get(key))).toEqual(take);
		setActiveUid('two');
		await expect(writeClip(db, 'one', key, null)).rejects.toBeDefined();
		setActiveUid('one');
		await clearSpectrumAudio('one');
		expect((await readClips(db)).size).toBe(0);
		await expect(writeClip(db, 'one', key, clip)).rejects.toBeDefined();
	} finally { db.close(); }
});

it('leaves a newer result its replay when another tab writes or clears late', async () => {
	// Two tabs of one account: the first measures, the second measures the
	// same note, and the first tab's clip write reaches the database last.
	const older = saveResult(key, take)!;
	const newer = saveResult(key, { ...take, warmth: 60 })!;
	const db = await openSpectrumAudio('one');
	try {
		await writeClip(db, 'one', key, newer);
		await writeClip(db, 'one', key, older);
		expect((await readClips(db)).get(key)?.revision).toBe(newer.revision);
		expect(restoreResult(key, (await readClips(db)).get(key))?.samples).toHaveLength(2);
		// A clear whose result was replaced since must not take the newer clip.
		await writeClip(db, 'one', key, null);
		expect((await readClips(db)).get(key)?.revision).toBe(newer.revision);
		// Once the result itself is cleared, the clip goes with it.
		saveResult(key, null);
		await writeClip(db, 'one', key, null);
		expect((await readClips(db)).has(key)).toBe(false);
	} finally { db.close(); }
});
