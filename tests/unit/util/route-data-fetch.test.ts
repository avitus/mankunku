import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRouteDataRetry } from '$lib/util/route-data-fetch';

const origin = 'https://mankunkujazz.com';
const dataUrl = origin + '/lick-practice/__data.json?x-sveltekit-invalidated=10';
const failure = new TypeError('Load failed (mankunkujazz.com)');

afterEach(() => vi.unstubAllGlobals());

describe('SvelteKit route-data fetch', () => {
	it('retries a lost route-data GET once with the same arguments', async () => {
		const response = new Response('{}');
		const fetch = vi.fn<typeof window.fetch>().mockRejectedValueOnce(failure).mockResolvedValue(response);
		const options = { signal: new AbortController().signal };
		expect(await withRouteDataRetry(fetch, origin)(dataUrl, options)).toBe(response);
		expect(fetch.mock.calls).toEqual([[dataUrl, options], [dataUrl, options]]);
	});

	it.each([
		'/admin/__data.json?x-sveltekit-invalidated=10',
		'/__data.json?x-sveltekit-trailing-slash=1&x-sveltekit-invalidated=10'
	])('recovers the Firefox route refresh on %s (MANKUNKU-10)', async path => {
		const response = new Response('{}');
		const fetch = vi.fn<typeof window.fetch>()
			.mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource. (mankunkujazz.com)'))
			.mockResolvedValueOnce(response);
		const url = origin + path;
		expect(await withRouteDataRetry(fetch, origin)(url)).toBe(response);
		expect(fetch.mock.calls).toEqual([[url, undefined], [url, undefined]]);
	});

	it('propagates a persistent connection error after the second attempt', async () => {
		const fetch = vi.fn<typeof window.fetch>().mockRejectedValue(failure);
		await expect(withRouteDataRetry(fetch, origin)(dataUrl)).rejects.toBe(failure);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it.each([
		[dataUrl, { method: 'POST' }],
		[dataUrl.replace(origin, 'https://example.com'), {}],
		[origin + '/api/health?next=__data.json', {}],
		[origin + '/lick-practice/__data.json', {}],
		[dataUrl, { signal: AbortSignal.abort() }]
	] as const)('preserves failures outside retryable reads (%s)', async (input, init) => {
		const fetch = vi.fn<typeof window.fetch>().mockRejectedValue(failure);
		await expect(withRouteDataRetry(fetch, origin)(input, init)).rejects.toBe(failure);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	describe('a read the leaving document cancelled (MANKUNKU-10)', () => {
		/** `stayed` as LeaveWatch gives it: each answer is one call's "did I wait?". */
		const leaving = (...answers: boolean[]) => vi.fn(async () => answers.shift() ?? false);

		it('is held until the document is known to have stayed, then read again', async () => {
			const response = new Response('{}');
			let release!: (waited: boolean) => void;
			const stayed = vi.fn(() => new Promise<boolean>(resolve => { release = resolve; }));
			const fetch = vi.fn<typeof window.fetch>().mockRejectedValueOnce(failure).mockResolvedValue(response);
			const settled = vi.fn();
			const read = withRouteDataRetry(fetch, origin, stayed)(dataUrl);
			read.then(settled, settled);
			await vi.waitFor(() => expect(stayed).toHaveBeenCalledTimes(1));
			// The document is leaving: Kit is told nothing and nothing is re-read.
			await new Promise(resolve => setTimeout(resolve, 20));
			expect(settled).not.toHaveBeenCalled();
			expect(fetch).toHaveBeenCalledTimes(1);
			release(true);
			expect(await read).toBe(response);
			expect(fetch).toHaveBeenCalledTimes(2);
		});

		it('does not use up the retry: a second start cancels the re-read too', async () => {
			// 2026-12-11, Firefox: two clicks on a slow Sign Out, two cancelled reads.
			const response = new Response('{}');
			const fetch = vi.fn<typeof window.fetch>()
				.mockRejectedValueOnce(failure)
				.mockRejectedValueOnce(failure)
				.mockRejectedValueOnce(failure)
				.mockResolvedValue(response);
			// Cancelled, cancelled, then a real lost read with the page staying.
			const stayed = leaving(true, true, false);
			expect(await withRouteDataRetry(fetch, origin, stayed)(dataUrl)).toBe(response);
			expect(fetch).toHaveBeenCalledTimes(4);
		});

		it('still gives up after one retry on a document that is staying', async () => {
			const fetch = vi.fn<typeof window.fetch>().mockRejectedValue(failure);
			const stayed = leaving(false, false);
			await expect(withRouteDataRetry(fetch, origin, stayed)(dataUrl)).rejects.toBe(failure);
			expect(fetch).toHaveBeenCalledTimes(2);
		});

		it('a caller that aborts a held read is answered at once, with its reason', async () => {
			// CodeRabbit on PR #333: the hold is up to ten seconds, and an aborted
			// fetch must reject when it is aborted.
			const controller = new AbortController();
			const signal = controller.signal;
			const removed = vi.spyOn(signal, 'removeEventListener');
			let release!: (waited: boolean) => void;
			const stayed = vi.fn(() => new Promise<boolean>(resolve => { release = resolve; }));
			const fetch = vi.fn<typeof window.fetch>().mockRejectedValue(failure);
			const read = withRouteDataRetry(fetch, origin, stayed)(dataUrl, { signal });
			const settled = vi.fn();
			read.then(settled, settled);
			await vi.waitFor(() => expect(stayed).toHaveBeenCalledTimes(1));
			const reason = new DOMException('The caller moved on.', 'AbortError');
			controller.abort(reason);
			await expect(read).rejects.toBe(reason);
			// Nothing is read again for a caller that has gone, now or when the hold ends.
			release(true);
			await new Promise(resolve => setTimeout(resolve, 10));
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(settled).toHaveBeenCalledTimes(1);
			expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
		});

		it('a held read whose caller never aborts is read again, and stops listening for an abort', async () => {
			const signal = new AbortController().signal;
			const added = vi.spyOn(signal, 'addEventListener');
			const removed = vi.spyOn(signal, 'removeEventListener');
			const response = new Response('{}');
			const fetch = vi.fn<typeof window.fetch>().mockRejectedValueOnce(failure).mockResolvedValue(response);
			expect(await withRouteDataRetry(fetch, origin, leaving(true))(dataUrl, { signal })).toBe(response);
			expect(fetch).toHaveBeenCalledTimes(2);
			const listener = added.mock.calls.find(([type]) => type === 'abort')?.[1];
			expect(listener).toBeTypeOf('function');
			expect(removed).toHaveBeenCalledWith('abort', listener);
		});

		it('is not asked about a read it would not retry', async () => {
			const fetch = vi.fn<typeof window.fetch>().mockRejectedValue(failure);
			const stayed = leaving(true);
			await expect(withRouteDataRetry(fetch, origin, stayed)(origin + '/lick-practice/__data.json'))
				.rejects.toBe(failure);
			await expect(withRouteDataRetry(fetch, origin, stayed)(dataUrl, { signal: AbortSignal.abort() }))
				.rejects.toBe(failure);
			expect(stayed).not.toHaveBeenCalled();
		});
	});

	it('leaves offline failures and HTTP errors to Kit', async () => {
		vi.stubGlobal('navigator', { onLine: false });
		const fetch = vi.fn<typeof window.fetch>().mockRejectedValueOnce(failure);
		const get = withRouteDataRetry(fetch, origin);
		await expect(get(dataUrl)).rejects.toBe(failure);
		const unavailable = new Response(null, { status: 503 });
		fetch.mockResolvedValueOnce(unavailable);
		expect(await get(dataUrl)).toBe(unavailable);
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});
