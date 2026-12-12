import { PUBLIC_SENTRY_DSN } from '$app/env/public';

/**
 * Where this build reports, or `undefined` for nowhere.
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
 */
export const SENTRY_DSN: string | undefined = PUBLIC_SENTRY_DSN || undefined;
