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
