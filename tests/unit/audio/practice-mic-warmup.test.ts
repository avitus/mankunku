import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getNativeAudioContext } from '$lib/audio/audio-context';
import { stabilizeMicrophone } from '$lib/audio/mic-stabilization';
import { PracticeMicWarmup } from '$lib/audio/practice-mic-warmup';
import { scopeLifetime } from '$lib/persistence/user-scope';
import { watchPracticeReset } from '$lib/persistence/practice-reset';

vi.mock('$lib/audio/audio-context', () => ({ getNativeAudioContext: vi.fn() }));
vi.mock('$lib/persistence/user-scope', () => ({ scopeLifetime: vi.fn() }));
vi.mock('$lib/persistence/practice-reset', () => ({ watchPracticeReset: vi.fn() }));

/** A granted Mac input with the playback clock advancing at wall speed. */
function setup() {
	const account = new AbortController();
	vi.mocked(scopeLifetime).mockReturnValue(account.signal);
	vi.mocked(watchPracticeReset).mockReturnValue(() => true);
	const context = {
		state: 'running',
		/** Follow the fake wall clock until a test suspends playback. */
		get currentTime() { return performance.now() / 1000; }
	} as AudioContext;
	vi.mocked(getNativeAudioContext).mockResolvedValue(context);
	const grant = Object.assign(new EventTarget(), { state: 'granted' });
	const query = vi.fn().mockResolvedValue(grant);
	const stop = vi.fn();
	const track = { stop, readyState: 'live' };
	const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
	const open = vi.fn().mockResolvedValue(stream);
	const browser = {
		platform: 'MacIntel', maxTouchPoints: 0,
		userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15',
		permissions: { query }, mediaDevices: { getUserMedia: open }
	};
	const page = Object.assign(new EventTarget(), { hidden: false });
	vi.stubGlobal('document', page);
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('navigator', browser);
	return { warmup: new PracticeMicWarmup(), open, stop, grant, query, account, page, browser, track, stream, context };
}

describe('practice setup on Mac Safari', () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it.each(['prompt', 'denied', 'unsupported', 'hidden', 'iPad', 'Firefox'])('does not request a mic for %s', async condition => {
		const { warmup, open, query, grant, browser, page } = setup();
		if (condition === 'unsupported') query.mockRejectedValue(new Error());
		else if (condition === 'hidden') page.hidden = true;
		else if (condition === 'iPad') browser.maxTouchPoints = 5;
		else if (condition === 'Firefox') browser.userAgent = 'Gecko/20100101 Firefox/146';
		else grant.state = condition;
		warmup.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(open).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each(['hide', 'pagehide', 'idle', 'account', 'reset', 'revoked', 'ended'])('cleans up on %s', async reason => {
		const { warmup, grant, page, account, stop, track } = setup();
		warmup.start();
		await vi.advanceTimersByTimeAsync(0);
		if (reason === 'hide') {
			page.hidden = true;
			page.dispatchEvent(new Event('visibilitychange'));
		} else if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'));
		else if (reason === 'account') account.abort();
		else if (reason === 'reset') window.dispatchEvent(new Event('storage'));
		else if (reason === 'idle') vi.advanceTimersByTime(90_000);
		else if (reason === 'ended') track.readyState = 'ended';
		else {
			grant.state = 'denied';
			grant.dispatchEvent(new Event('change'));
		}
		expect(await warmup.take()).toBeUndefined();
		expect(stop).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('joins the early request and starts the clock when the device actually opens', async () => {
		const { warmup, open, stream, stop } = setup();
		const grant = Promise.withResolvers<typeof stream>();
		open.mockReturnValue(grant.promise);
		warmup.start();
		await vi.advanceTimersByTimeAsync(5000);
		const run = new AbortController();
		const pending = warmup.take(run.signal);
		grant.resolve(stream);
		const input = (await pending)!;
		expect(input.stream).toBe(stream);
		expect(input.ready()).toBe(false);
		expect(open).toHaveBeenCalledOnce();
		run.abort();
		expect(stop).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('releases the late grant when Start is cancelled', async () => {
		const { warmup, open, stream, stop } = setup();
		const grant = Promise.withResolvers<typeof stream>();
		open.mockReturnValue(grant.promise);
		warmup.start();
		await vi.advanceTimersByTimeAsync(0);
		const run = new AbortController();
		const pending = warmup.take(run.signal);
		run.abort();
		expect(await pending).toBeUndefined();
		grant.resolve(stream);
		await vi.advanceTimersByTimeAsync(0);
		expect(stop).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('falls back on an unsuccessful early open', async () => {
		const { warmup, open } = setup();
		open.mockRejectedValue(new Error('busy'));
		warmup.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(await warmup.take()).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([[2000, 2200], [5200, 0]])('credits %i ms of continuous setup observations', async (setupMs, waitMs) => {
		const { warmup, open, stop, stream } = setup();
		warmup.start();
		warmup.start();
		await vi.advanceTimersByTimeAsync(setupMs);
		const input = (await warmup.take())!;
		expect(input.stream).toBe(stream);
		expect(open).toHaveBeenCalledOnce();
		expect(await warmup.take()).toBeUndefined();
		const waiting = vi.fn();
		const ready = stabilizeMicrophone(input.context, input.stream.getAudioTracks()[0], undefined, waiting, input.ready);
		vi.advanceTimersByTime(waitMs);
		expect(await ready).toBe(waitMs);
		expect(waiting).toHaveBeenCalledTimes(waitMs ? 1 : 0);
		warmup.cancel();
		expect(stop).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('requires a fresh stable interval after a late interruption', async () => {
		const { warmup, context } = setup();
		warmup.start();
		await vi.advanceTimersByTimeAsync(6000);
		Object.assign(context, { state: 'suspended' });
		vi.advanceTimersByTime(100);
		Object.assign(context, { state: 'running' });
		const input = (await warmup.take())!;
		const ready = stabilizeMicrophone(context, input.stream.getAudioTracks()[0], undefined, undefined, input.ready);
		vi.advanceTimersByTime(900);
		expect(await ready).toBe(900);
	});
});
