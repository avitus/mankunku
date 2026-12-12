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
	// One anchored pattern over the raw string, and no URL parser: `new URL`
	// repairs what the SDK cannot read (whitespace before the scheme, a tab or
	// line break inside, `https:/` for `https://`, an upper-case host), and the
	// string the SDKs are handed is the raw one. This is stricter than the
	// SDK's own DSN pattern, so whatever passes here the SDK reads the same
	// way. Whitespace after the value is harmless: the SDK reads past it.
	const match = /^https:\/\/\w+@([\w.-]+)\/(\d+)\s*$/.exec(dsn);
	if (!match) return 'it is not written as https://<public key>@<host>/<project id>';
	if (match[1] !== SENTRY_HOST) return `its host is not ${SENTRY_HOST}`;
	if (!SENTRY_PROJECT_IDS.has(match[2])) return 'its project is not one /api/monitoring forwards to';
	return null;
}
