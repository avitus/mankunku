/**
 * The one Sentry destination this app reports to.
 *
 * The DSN is a build-time setting (`sentry-dsn.ts`), but where it may point is
 * not configurable: `/api/monitoring` relays browser envelopes to this host
 * and these projects only, so a build given any other DSN would start, pass
 * its health check and lose every browser event to the tunnel's 400, and the
 * server SDK, which sends directly, would report to whatever project the
 * setting named. `scripts/check-sentry-dsn.mjs` holds the production build to
 * this destination before anything is packaged. Rotating the client key
 * inside the project needs no change here.
 *
 * Plain constants and erasable types only: the build gate imports this file
 * through Node's type stripping, with no bundler and no `$lib` alias.
 */
export const SENTRY_HOST = 'o135479.ingest.us.sentry.io';
export const SENTRY_PROJECT_IDS: ReadonlySet<string> = new Set(['4511259307081728']);

/**
 * Why a build must not ship with `dsn`, or null when it names the destination
 * above. The reason never repeats the DSN: it is printed to a build log.
 */
export function sentryDestinationProblem(dsn: string): string | null {
	let url: URL;
	try {
		url = new URL(dsn);
	} catch {
		return 'it is not a URL';
	}
	if (url.protocol !== 'https:' || url.username === '') {
		return 'it is not an https DSN with a public key';
	}
	if (url.hostname !== SENTRY_HOST) return `its host is not ${SENTRY_HOST}`;
	if (!SENTRY_PROJECT_IDS.has(url.pathname.replace(/^\//, ''))) {
		return 'its project is not one /api/monitoring forwards to';
	}
	return null;
}
