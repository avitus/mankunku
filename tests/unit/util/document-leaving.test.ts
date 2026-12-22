import { describe, expect, it, vi } from 'vitest';
import {
	LEAVE_GRACE_MS,
	createLeaveWatch,
	watchForLeaving,
	type NavigateEventLike
} from '$lib/util/document-leaving';

/** A watch on a clock the test moves; `sleep` advances it, as a timer would. */
function watchOnClock() {
	let time = 1000;
	const sleeps: number[] = [];
	const watch = createLeaveWatch(
		() => time,
		async (ms) => {
			sleeps.push(ms);
			time += ms;
		}
	);
	return { watch, sleeps, advance: (ms: number) => { time += ms; } };
}

describe('createLeaveWatch', () => {
	it('answers at once, without waiting, on a document that never started to leave', async () => {
		const { watch, sleeps } = watchOnClock();
		expect(await watch.stayed()).toBe(false);
		expect(sleeps).toEqual([]);
	});

	it('waits out the grace period after a start, then says it waited', async () => {
		const { watch, sleeps, advance } = watchOnClock();
		watch.mark();
		advance(3);
		expect(await watch.stayed()).toBe(true);
		expect(sleeps).toEqual([LEAVE_GRACE_MS - 3]);
	});

	it('counts from the LAST start: a second click on a slow Sign Out extends the wait', async () => {
		let time = 0;
		let wake!: () => void;
		const sleeps: number[] = [];
		const watch = createLeaveWatch(
			() => time,
			(ms) => {
				sleeps.push(ms);
				return new Promise((resolve) => { wake = resolve; });
			}
		);
		watch.mark();
		const stayed = watch.stayed();
		await Promise.resolve();
		// 1.6 s later the user clicks again (2026-12-11), then the first timer fires.
		time = 1600;
		watch.mark();
		time = LEAVE_GRACE_MS;
		wake();
		await vi.waitFor(() => expect(sleeps).toEqual([LEAVE_GRACE_MS, 1600]));
		time = LEAVE_GRACE_MS + 1600;
		wake();
		expect(await stayed).toBe(true);
	});

	it('forgets a start once the grace period has passed: the document stayed', async () => {
		const { watch, sleeps, advance } = watchOnClock();
		watch.mark();
		advance(LEAVE_GRACE_MS);
		expect(await watch.stayed()).toBe(false);
		expect(sleeps).toEqual([]);
	});
});

describe('watchForLeaving', () => {
	/**
	 * Attach `watchForLeaving` to a mock watch and to stand-ins for the window
	 * and `window.navigation`, and return the watch with the two listeners it
	 * registered so a test can fire them.
	 */
	function sources() {
		const listeners: { navigate?: (event: NavigateEventLike) => void; pagehide?: () => void } = {};
		const watch = { mark: vi.fn(), stayed: vi.fn(async () => false) };
		watchForLeaving(
			watch,
			{ addEventListener: (_type, listener) => { listeners.pagehide = listener; } },
			{ addEventListener: (_type, listener) => { listeners.navigate = listener; } }
		);
		return { watch, listeners };
	}

	it('marks a navigation to another document', () => {
		const { watch, listeners } = sources();
		listeners.navigate!({ destination: { sameDocument: false }, downloadRequest: null });
		expect(watch.mark).toHaveBeenCalledTimes(1);
	});

	it("ignores the router's own navigations, which stay in this document", () => {
		const { watch, listeners } = sources();
		listeners.navigate!({ destination: { sameDocument: true }, downloadRequest: null });
		expect(watch.mark).not.toHaveBeenCalled();
	});

	it('ignores a download, which leaves the document where it is', () => {
		const { watch, listeners } = sources();
		listeners.navigate!({ destination: { sameDocument: false }, downloadRequest: 'take.wav' });
		listeners.navigate!({ destination: { sameDocument: false }, downloadRequest: '' });
		expect(watch.mark).not.toHaveBeenCalled();
	});

	it('marks pagehide, where Chromium cancels what is in flight', () => {
		const { watch, listeners } = sources();
		listeners.pagehide!();
		expect(watch.mark).toHaveBeenCalledTimes(1);
	});

	it('listens for pagehide alone in a browser with no Navigation API', () => {
		const watch = { mark: vi.fn(), stayed: vi.fn(async () => false) };
		let pagehide!: () => void;
		watchForLeaving(watch, { addEventListener: (_type, listener) => { pagehide = listener; } }, undefined);
		pagehide();
		expect(watch.mark).toHaveBeenCalledTimes(1);
	});
});
