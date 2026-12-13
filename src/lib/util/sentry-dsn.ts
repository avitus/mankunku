import { PUBLIC_SENTRY_DSN } from '$app/env/public';
import { sentryDestinationProblem } from './sentry-destination';

/**
 * Where this build reports, or `undefined` for nowhere. `SENTRY_DSN_PROBLEM`
 * is why a DSN the build was given is not used, or null.
 *
 * The DSN is a build-time setting, never a literal in the source. The
 * repository is public, and while the DSN was written into the two Sentry
 * inits every clone that ran the app reported to the production project: in
 * December 2026 an outside harness building commits from before July filed
 * 131 events for a bug fixed months earlier (MANKUNKU-2C) and 348 more tagged
 * production (MANKUNKU-21). Production gets its value from the CircleCI
 * project settings; the `build` job refuses to run without it.
 *
 * With no DSN the SDK still initialises, so the instrumented code paths are
 * the ones production runs, and it sends nothing.
 *
 * A DSN for any other host or project is treated as none. The browser's
 * events go through `/api/monitoring`, which forwards to one destination
 * (`sentry-destination.js`) and refuses the rest, so such a build would have
 * its server reporting to the other project and its browser reporting
 * nowhere. The production build job stops on that value before it gets here;
 * this covers a build made any other way.
 */
export const SENTRY_DSN_PROBLEM: string | null = PUBLIC_SENTRY_DSN
	? sentryDestinationProblem(PUBLIC_SENTRY_DSN)
	: null;

export const SENTRY_DSN: string | undefined =
	PUBLIC_SENTRY_DSN && SENTRY_DSN_PROBLEM === null ? PUBLIC_SENTRY_DSN : undefined;
