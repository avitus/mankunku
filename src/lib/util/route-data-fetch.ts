/**
 * Kit loads server data through window.fetch, including background invalidations.
 * A transient network rejection there otherwise replaces the current route with
 * the error page, even when the next GET would succeed (MANKUNKU-1M).
 */
export function withRouteDataRetry(fetch: typeof window.fetch, origin: string): typeof window.fetch {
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
		return fetch(input, init).catch((error: unknown) => {
			if (!(error instanceof TypeError) || init?.signal?.aborted || navigator.onLine === false) {
				throw error;
			}
			return fetch(input, init);
		});
	};
}
