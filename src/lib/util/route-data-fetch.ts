/**
 * Kit loads server data through window.fetch, including background invalidations.
 * A transient network rejection there otherwise replaces the current route with
 * the error page, even when the next GET would succeed (MANKUNKU-1M).
 *
 * A read the document itself cancelled by starting to leave is not a failure
 * (document-leaving.ts, MANKUNKU-10). It is held until the document has gone or
 * is known to have stayed, then read again, and it does not use up the retry:
 * Kit's answer to a failed load is a full-page load of the current url, which
 * replaces the navigation the user asked for.
 *
 * @param fetch - the fetch to wrap
 * @param origin - this app's origin; only its route data is retried
 * A caller that aborts its signal while its read is held is answered at
 * once, as `fetch` answers an abort, and not when the hold ends.
 *
 * @param stayed - waits until the document is not leaving, and says whether it
 *   waited (`LeaveWatch.stayed`). Without one no read is held.
 */
export function withRouteDataRetry(
	fetch: typeof window.fetch,
	origin: string,
	stayed: () => Promise<boolean> = () => Promise.resolve(false)
): typeof window.fetch {
	return (input, init) => {
		// Kit supplies an absolute string. Leave other callers' Requests, bodies
		// and fetch semantics alone, including every application/API mutation.
		if (typeof input !== 'string' || !input.startsWith(origin + '/') ||
			!input.includes('__data.json') || (init?.method ?? 'GET') !== 'GET') {
			return fetch(input, init);
		}
		const url = new URL(input);
		if (!/(?:\/|\.html)__data\.json$/.test(url.pathname) ||
			!url.searchParams.has('x-sveltekit-invalidated')) {
			return fetch(input, init);
		}
		/**
		 * Wait for `stayed`, unless the caller aborts first: then reject with the
		 * signal's reason. The abort listener is removed whichever comes first.
		 */
		const held = (): Promise<boolean> => {
			const signal = init?.signal;
			if (!signal) return stayed();
			return new Promise<boolean>((resolve, reject) => {
				/** The caller gave up on this read while it was held. */
				const aborted = () => reject(signal.reason);
				signal.addEventListener('abort', aborted, { once: true });
				stayed().then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
			});
		};
		/**
		 * One read of the route data. A network rejection that the caller did not
		 * abort, with the browser online, is read again: without using up `retry`
		 * when the document was leaving and has stayed, otherwise once.
		 */
		const read = async (retry: boolean): Promise<Response> => {
			try {
				return await fetch(input, init);
			} catch (error) {
				if (!(error instanceof TypeError) || init?.signal?.aborted || navigator.onLine === false) {
					throw error;
				}
				const waited = await held();
				// An abort can race the resolution of the hold before this continuation runs.
				init?.signal?.throwIfAborted();
				if (waited) return read(retry);
				if (!retry) throw error;
				return read(false);
			}
		};
		return read(true);
	};
}
