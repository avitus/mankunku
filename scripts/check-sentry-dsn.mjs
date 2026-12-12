#!/usr/bin/env node
// Build gate for the production Sentry DSN (the `build` job runs it before
// `npm run build`). PUBLIC_SENTRY_DSN is inlined into the bundle and lives
// only in the CircleCI project settings, so nothing in the repository can
// vouch for its value:
//   - unset: the build would succeed and report nowhere;
//   - another host or project: the browser's events go to /api/monitoring,
//     which forwards to one destination and answers 400 to the rest, and the
//     server SDK would report to whatever the setting named.
// Either way the release would deploy and pass its health check unwatched.
// The approved destination is the tunnel's own (src/lib/util/sentry-destination.js,
// plain JavaScript so this runs on every Node the package allows).
// Never prints the DSN.
import { sentryDestinationProblem } from '../src/lib/util/sentry-destination.js';

const dsn = process.env.PUBLIC_SENTRY_DSN;
if (!dsn) {
	console.error('Set PUBLIC_SENTRY_DSN in the CircleCI project settings.');
	process.exit(1);
}
const problem = sentryDestinationProblem(dsn);
if (problem) {
	console.error(`PUBLIC_SENTRY_DSN cannot ship: ${problem}. Set it to a client key of the production Sentry project.`);
	process.exit(1);
}
console.log('PUBLIC_SENTRY_DSN names the destination /api/monitoring forwards to.');
