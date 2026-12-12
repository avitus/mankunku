/**
 * The one Sentry destination this app reports to.
 *
 * The DSN is a build-time setting (`sentry-dsn.ts`), but where it may point is
 * not configurable: `/api/monitoring` relays browser envelopes to this host
 * and these projects only, so a build given any other DSN would start, pass
 * its health check and lose every browser event to the tunnel's 400, while
 * the server SDK, which sends directly, reported to whatever project the
 * setting named. Two things hold a build to this destination:
 * `sentry-dsn.ts` hands the SDKs no DSN that fails the rule below, whoever
 * built the app, and `scripts/check-sentry-dsn.mjs` stops the production
 * build job before anything is packaged. Rotating the client key inside the
 * project needs no change here.
 *
 * Plain JavaScript on purpose: the build gate imports this file with bare
 * Node, with no bundler, no `$lib` alias and no type stripping (the lowest
 * Node `package.json` allows, 22.17, cannot load a `.ts` file unflagged).
 */
export const SENTRY_HOST = 'o135479.ingest.us.sentry.io';
/** @type {ReadonlySet<string>} */
export const SENTRY_PROJECT_IDS = new Set(['4511259307081728']);

/**
 * Why a build must not report to `dsn`, or null when it names the destination
 * above in a form the SDK reads. The reason never repeats the DSN: it is
 * printed to a build log.
 *
 * @param {string} dsn
 * @returns {string | null}
 */
export function sentryDestinationProblem(dsn) {
	// `new URL` forgives what the SDK does not. It drops whitespace before the
	// scheme and any tab or line break inside the string; the SDK's DSN pattern
	// is anchored at the start and stops at a line break, so it would read no
	// DSN, or half a project id. Whitespace after the value is harmless to both.
	if (/^\s/.test(dsn) || /[\t\n\r]/.test(dsn.trimEnd())) {
		return 'it has whitespace before or inside it';
	}
	let url;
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
