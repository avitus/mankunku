/**
 * Active-user reconciliation + per-user storage namespacing.
 *
 * The old "wipe the previous user's data on account switch" model is gone (it
 * caused the 2026-07-13 data-loss incident). Storage is now per-user-namespaced
 * (`mankunku:u:<uid>:<key>`), so switching accounts re-homes to a different
 * bucket and reloads — it never destroys the prior user's data.
 *
 * These tests cover the new surface:
 *   - `reconcileActiveUser(serverUid, degraded)` — none / reload decisions and
 *     the scope-generation counter, including the degraded-null regression guard.
 *   - `namespace.ts` — active-uid resolution.
 */

import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import {
	reconcileActiveUser,
	getScopeGeneration,
	scopeLifetime,
	getLastUserId,
	wipeUserData
} from '$lib/persistence/user-scope';
import {
	getActiveUid,
	getActiveUidOrNull,
	setActiveUid,
	__resetNamespaceCacheForTests
} from '$lib/persistence/namespace';

type MockStorage = Storage & { _store: Record<string, string> };

const ORIGINAL_LOCAL = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const ORIGINAL_SESSION = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');

function createStorageMock(): MockStorage {
	const store: Record<string, string> = {};
	return {
		getItem: (key: string) => store[key] ?? null,
		setItem: (key: string, value: string) => {
			store[key] = value;
		},
		removeItem: (key: string) => {
			delete store[key];
		},
		clear: () => {
			for (const k of Object.keys(store)) delete store[k];
		},
		get length() {
			return Object.keys(store).length;
		},
		key: (i: number) => Object.keys(store)[i] ?? null,
		_store: store
	};
}

let local: MockStorage;
let session: MockStorage;
let reloadMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	local = createStorageMock();
	session = createStorageMock();
	Object.defineProperty(globalThis, 'localStorage', { value: local, writable: true, configurable: true });
	Object.defineProperty(globalThis, 'sessionStorage', { value: session, writable: true, configurable: true });
	// reconcileActiveUser calls location.reload() on a real switch; stub it.
	reloadMock = vi.fn();
	vi.stubGlobal('location', { reload: reloadMock });
	// Re-resolve the active namespace from scratch for each test.
	__resetNamespaceCacheForTests();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

afterAll(() => {
	if (ORIGINAL_LOCAL) Object.defineProperty(globalThis, 'localStorage', ORIGINAL_LOCAL);
	if (ORIGINAL_SESSION) Object.defineProperty(globalThis, 'sessionStorage', ORIGINAL_SESSION);
});

describe('reconcileActiveUser', () => {
	it('server user equals the active uid → no-op, no reload, generation unchanged', () => {
		setActiveUid('user-A');
		const genBefore = getScopeGeneration();

		const result = reconcileActiveUser('user-A', false);

		expect(result.action).toBe('none');
		expect(getScopeGeneration()).toBe(genBefore);
		expect(getActiveUid()).toBe('user-A');
		expect(reloadMock).not.toHaveBeenCalled();
	});

	it.each(['user-B', null])('retires the previous capture before a reload to %s even if the document stays open', async (next: string | null): Promise<void> => {
		setActiveUid('user-A');
		const scope = scopeLifetime();
		const stop = vi.fn();
		scope.addEventListener('abort', stop);
		const verdict = Promise.withResolvers<void>();
		const persist = vi.fn();
		const closed = verdict.promise.then(() => {
			if (!scope.aborted) persist(getActiveUid());
		});
		reconcileActiveUser(null, true);
		expect(scope.aborted).toBe(false);
		reconcileActiveUser(next, false, { reload: () => {
			expect(stop).toHaveBeenCalledOnce();
			expect(scope.aborted).toBe(true);
		} });
		verdict.resolve();
		await closed;
		expect(stop).toHaveBeenCalledOnce();
		expect(persist).not.toHaveBeenCalled();
		expect(scopeLifetime().aborted).toBe(false);
	});

	it('a real switch (server uid differs) → reload, re-homes namespace, bumps generation', () => {
		setActiveUid('user-A');
		const genBefore = getScopeGeneration();

		const result = reconcileActiveUser('user-B', false);

		expect(result.action).toBe('reload');
		expect(getScopeGeneration()).toBe(genBefore + 1);
		// Namespace re-homed to the new user (no wipe of user-A's bucket).
		expect(getActiveUid()).toBe('user-B');
		expect(reloadMock).toHaveBeenCalledTimes(1);
	});

	it('degraded null user → NO change (the 2026-07-13 regression guard)', () => {
		// A transient auth outage yields a null user WITHOUT a genuine sign-out.
		// Treating that as a switch is exactly what destroyed local-first data;
		// reconcile must do nothing.
		setActiveUid('user-A');
		const genBefore = getScopeGeneration();

		const result = reconcileActiveUser(null, true);

		expect(result.action).toBe('none');
		expect(getScopeGeneration()).toBe(genBefore);
		expect(getActiveUid()).toBe('user-A');
		expect(reloadMock).not.toHaveBeenCalled();
	});

	it('genuine sign-out (null, not degraded) → re-homes to the anon bucket + reload', () => {
		setActiveUid('user-A');
		const genBefore = getScopeGeneration();

		const result = reconcileActiveUser(null, false);

		expect(result.action).toBe('reload');
		expect(getScopeGeneration()).toBe(genBefore + 1);
		// Re-homed to anon; user-A's own bucket is untouched (survives re-login).
		expect(getActiveUidOrNull()).toBeNull();
		expect(reloadMock).toHaveBeenCalledTimes(1);
	});
});

describe('wipeUserData', () => {
	beforeEach(() => {
		vi.stubGlobal('indexedDB', new IDBFactory());
	});

	it('reports a PDF cleanup failure even when the other stores were cleared', async () => {
		setActiveUid('user-A');
		const open = indexedDB.open.bind(indexedDB);
		vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
			if (name.includes('tune-pdfs')) throw new Error('PDF store unavailable');
			return open(name, version);
		});
		expect((await wipeUserData('user-A')).localCleanupComplete).toBe(false);
		expect(getActiveUidOrNull()).toBeNull();
	});

	it('reports incomplete erasure if namespaced data could not be removed', async () => {
		setActiveUid('user-A');
		local.setItem('mankunku:u:user-A:progress', '{}');
		vi.spyOn(local, 'removeItem').mockImplementation(() => { throw new Error('storage unavailable'); });
		expect((await wipeUserData('user-A')).localCleanupComplete).toBe(false);
		expect(getActiveUidOrNull()).toBeNull();
	});

	it('erases the active user bucket, invalidates in-flight writebacks, and re-homes to anon', async () => {
		setActiveUid('user-A');
		local.setItem('mankunku:u:user-A:progress', '{"a":1}');
		local.setItem('mankunku:u:user-B:progress', '{"b":1}');
		const genBefore = getScopeGeneration();

		expect((await wipeUserData('user-A')).localCleanupComplete).toBe(true);

		// Generation bumps BEFORE the wipe so a straggling sync cannot re-persist
		// the deleted state (or copy it into the anon bucket).
		expect(getScopeGeneration()).toBe(genBefore + 1);
		expect(local.getItem('mankunku:u:user-A:progress')).toBeNull();
		expect(local.getItem('mankunku:u:user-B:progress')).toBe('{"b":1}');
		expect(getActiveUidOrNull()).toBeNull();
	});

	it('wiping an INACTIVE user leaves the realm homed where it was and does not bump the generation', async () => {
		setActiveUid('user-A');
		local.setItem('mankunku:u:user-A:progress', '{"a":1}');
		local.setItem('mankunku:u:user-B:progress', '{"b":1}');
		const genBefore = getScopeGeneration();

		await wipeUserData('user-B');

		expect(getScopeGeneration()).toBe(genBefore);
		expect(getActiveUid()).toBe('user-A');
		expect(local.getItem('mankunku:u:user-A:progress')).toBe('{"a":1}');
		expect(local.getItem('mankunku:u:user-B:progress')).toBeNull();
	});
});

describe('initCrossTabSync', () => {
	type Listener = (ev: unknown) => void;

	interface FakeChannel {
		listeners: Map<string, Set<Listener>>;
		addEventListener: (type: string, fn: Listener) => void;
		removeEventListener: (type: string, fn: Listener) => void;
		postMessage: (data: unknown) => void;
		emit: (type: string, ev: unknown) => void;
	}

	/** A BroadcastChannel stand-in with inspectable listeners and an `emit` that delivers a message as another tab would. */
	function makeFakeChannel(): FakeChannel {
		const listeners = new Map<string, Set<Listener>>();
		return {
			listeners,
			addEventListener: (type, fn) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(fn);
			},
			removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
			postMessage: () => {},
			emit: (type, ev) => {
				for (const fn of listeners.get(type) ?? []) fn(ev);
			}
		};
	}

	/** Fresh module instances so the memoised BroadcastChannel is per-test. */
	async function freshModules(channel: FakeChannel, windowListeners: Map<string, Listener>) {
		vi.stubGlobal('BroadcastChannel', function () {
			return channel;
		});
		vi.stubGlobal('window', {
			addEventListener: (type: string, fn: Listener) => windowListeners.set(type, fn),
			removeEventListener: (type: string) => windowListeners.delete(type)
		});
		vi.resetModules();
		const ns = await import('$lib/persistence/namespace');
		const us = await import('$lib/persistence/user-scope');
		return { ns, us };
	}

	it('reloads when another tab announces a DIFFERENT uid, and ignores an announcement of the current one', async () => {
		const channel = makeFakeChannel();
		const windowListeners = new Map<string, Listener>();
		const { ns, us } = await freshModules(channel, windowListeners);
		ns.setActiveUid('user-A');

		const teardown = us.initCrossTabSync(vi.fn());
		const scope = us.scopeLifetime();
		reloadMock.mockImplementationOnce((): void => { expect(scope.aborted).toBe(true); });

		channel.emit('message', { data: { type: 'user-changed', uid: 'user-A' } });
		expect(scope.aborted).toBe(false);
		expect(reloadMock).not.toHaveBeenCalled();

		local.setItem('mankunku:__active', JSON.stringify('user-B'));
		channel.emit('message', { data: { type: 'user-changed', uid: 'user-B' } });
		expect(reloadMock).toHaveBeenCalledTimes(1);

		teardown();
		expect(channel.listeners.get('message')?.size ?? 0).toBe(0);
		expect(windowListeners.has('storage')).toBe(false);
	});

	it('reloads on a storage event that moves the __active pointer to another uid', async () => {
		const channel = makeFakeChannel();
		const windowListeners = new Map<string, Listener>();
		const { ns, us } = await freshModules(channel, windowListeners);
		ns.setActiveUid('user-A');
		us.initCrossTabSync(vi.fn());

		const onStorage = windowListeners.get('storage')!;
		onStorage({ key: 'mankunku:u:user-A:progress', newValue: '{}' }); // ordinary data write
		onStorage({ key: 'mankunku:__active', newValue: JSON.stringify('user-A') }); // same uid
		expect(reloadMock).not.toHaveBeenCalled();

		local.setItem('mankunku:__active', JSON.stringify('user-B'));
		onStorage({ key: 'mankunku:__active', newValue: JSON.stringify('user-B') });
		expect(reloadMock).toHaveBeenCalledTimes(1);
	});

	it.each(['conflicting', 'missing', 'malformed', 'unreadable'])('rechecks a %s pointer before retiring practice', async (state: string): Promise<void> => {
		const channel = makeFakeChannel();
		const { ns, us } = await freshModules(channel, new Map());
		ns.setActiveUid('user-A');
		const scope = us.scopeLifetime();
		const key = 'mankunku:__active';
		if (state === 'missing') local.removeItem(key);
		if (state === 'malformed') local.setItem(key, '{');
		if (state === 'unreadable') vi.spyOn(local, 'getItem').mockImplementation(() => { throw new Error('Unavailable'); });
		const verify = vi.fn();
		const teardown = us.initCrossTabSync(verify);
		const notify = (): void => channel.emit('message', { data: { type: 'user-changed', uid: 'user-B' } });
		notify();
		expect(verify).toHaveBeenCalledOnce();
		expect(scope.aborted).toBe(false);
		us.reconcileActiveUser('user-A', false);
		expect(scope.aborted).toBe(false);
		expect(reloadMock).not.toHaveBeenCalled();
		notify();
		expect(verify).toHaveBeenCalledTimes(2);
		us.reconcileActiveUser('user-B', false);
		expect(scope.aborted).toBe(true);
		expect(reloadMock).toHaveBeenCalledOnce();
		teardown();
	});

	it.each(['broadcast', 'storage'])('retires practice on %s even when reload is guarded', async (source: string): Promise<void> => {
		const channel = makeFakeChannel();
		const windowListeners = new Map<string, Listener>();
		const { ns, us } = await freshModules(channel, windowListeners);
		ns.setActiveUid('user-A');
		session.setItem('mankunku:reload-target', 'user-B');
		const teardown = us.initCrossTabSync(vi.fn());
		const scope = us.scopeLifetime();
		const generation = us.getScopeGeneration();
		const broadcast = (): void => channel.emit('message', { data: { type: 'user-changed', uid: 'user-B' } });
		const storage = (): void => windowListeners.get('storage')!({ key: 'mankunku:__active', newValue: JSON.stringify('user-B') });
		// A → B → A completed while this tab was suspended. Neither
		// notification for B may retire the current A session.
		local.setItem('mankunku:__active', JSON.stringify('user-A'));
		broadcast();
		storage();
		expect(scope.aborted).toBe(false);
		expect(us.getScopeGeneration()).toBe(generation);
		local.setItem('mankunku:__active', JSON.stringify('user-B'));
		if (source === 'broadcast') broadcast();
		else storage();
		expect(scope.aborted).toBe(true);
		broadcast();
		storage();
		expect(us.getScopeGeneration()).toBe(generation + 1);
		expect(reloadMock).not.toHaveBeenCalled();
		expect(ns.getActiveUid()).toBe('user-A');
		us.reconcileActiveUser(null, true);
		expect(us.scopeLifetime().aborted).toBe(true);
		us.reconcileActiveUser('user-A', false);
		expect(us.scopeLifetime().aborted).toBe(false);
		expect(scope.aborted).toBe(true);
		teardown();
	});

	it('guards against a reload loop: the same target is reloaded once per tab-session', async () => {
		const channel = makeFakeChannel();
		const { ns, us } = await freshModules(channel, new Map());
		ns.setActiveUid('user-A');
		us.initCrossTabSync(vi.fn());

		local.setItem('mankunku:__active', JSON.stringify('user-B'));
		channel.emit('message', { data: { type: 'user-changed', uid: 'user-B' } });
		channel.emit('message', { data: { type: 'user-changed', uid: 'user-B' } });
		expect(reloadMock).toHaveBeenCalledTimes(1);
		expect(session.getItem('mankunku:reload-target')).toBe('user-B');
	});
});

describe('getLastUserId', () => {
	it('reflects the active uid, and is null in the anonymous bucket', () => {
		setActiveUid('user-A');
		expect(getLastUserId()).toBe('user-A');

		setActiveUid(null); // → anon
		expect(getLastUserId()).toBeNull();
	});
});
