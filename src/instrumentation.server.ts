import * as Sentry from '@sentry/sveltekit';
import type { ErrorEvent, EventHint } from '@sentry/sveltekit';
import {
  isAnthropicContentFilterBlock,
  isEmptyErrorEvent,
  isLocalRequestEvent
} from '$lib/util/sentry-filters';
import { deniedModulePath } from '$lib/server/sentry-module-path';
import { TRACES_SAMPLE_RATE } from '$lib/util/sentry-sampling';
import { SENTRY_COMMON_OPTIONS } from '$lib/util/sentry-options';
import { SENTRY_DSN, SENTRY_DSN_PROBLEM } from '$lib/util/sentry-dsn';

// PM2 sets SENTRY_ENVIRONMENT on the deployed app. Builds and local previews
// also use NODE_ENV=production and can fail before there is a request URL.
const SENTRY_ENVIRONMENT = process.env.SENTRY_ENVIRONMENT || 'development';

// Sentry's `init` is not idempotent: every call registers another set of default
// integrations on the global carrier — another `child_process` diagnostics-channel
// subscriber, another `uncaughtException` / `unhandledRejection` / `beforeExit`
// handler, another `sw_vers` spawn on macOS — and nothing ever removes them. In
// production this file runs exactly once (`--import`). In `npm run dev` SvelteKit
// loads it through `vite.ssrLoadModule` on every request, so each SSR module-graph
// invalidation evaluates it AGAIN in the same long-lived process; eleven of those
// and Node prints "MaxListenersExceededWarning: 11 error listeners added to
// [ChildProcess]" (a 13-hour-old `vite dev`, 2026-09-10). One client per process —
// to apply an edit to the options below in dev, restart the dev server.
if (!Sentry.isInitialized()) {
  if (SENTRY_DSN_PROBLEM !== null) {
    // Said once, in the server log: the browser stays quiet about it.
    console.warn(`[sentry] PUBLIC_SENTRY_DSN is not used because ${SENTRY_DSN_PROBLEM}; this build reports nowhere.`);
  }
  Sentry.init({
    ...SENTRY_COMMON_OPTIONS,
    // '' and not undefined for "no DSN": the Node SDK reads
    // `options.dsn ?? process.env.SENTRY_DSN`, so an undefined option would let
    // a SENTRY_DSN the process inherited decide where this build reports.
    dsn: SENTRY_DSN ?? '',

    environment: SENTRY_ENVIRONMENT,

    // esbuild `Transform failed` errors during `npm run dev` are transient HMR
    // artifacts — they fire when the dev server tries to compile a file
    // mid-save (e.g. unresolved merge-conflict markers, in-progress edits).
    // Not actionable in dev; they cannot happen in production because the
    // bundle is pre-built. See MANKUNKU-7.
    ignoreErrors:
      process.env.NODE_ENV !== 'production'
        ? [/Transform failed with \d+ error/i]
        : [],

    // Drop empty "Error: undefined" events (no message, value, frames, or
    // original exception) — they read as "<unknown>" and aren't actionable. The
    // client hook already filters these; this mirrors it for the SSR/load path
    // (e.g. a preview server capturing an empty root-layout load error). See
    // MANKUNKU-K. Also drop the Anthropic content-filter block the AI
    // integration reports as unhandled although both routes handle it, and
    // file a local server's events under development (MANKUNKU-1V).
    beforeSend(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
      if (isEmptyErrorEvent(event, hint) || isAnthropicContentFilterBlock(event)) {
        return null;
      }
      if (isLocalRequestEvent(event)) {
        event.environment = 'development';
      }
      // The Node SDK strips system-error paths. For ESM loader failures keep
      // the app-relative module so the owning image can fix its permissions.
      if (event.exception?.values?.some(ex => ex.stacktrace?.frames?.some(
        frame => frame.filename?.startsWith('node:internal/modules/esm/')
      ))) {
        const modulePath = deniedModulePath(hint.originalException, process.cwd());
        if (modulePath) event.extra = { ...event.extra, modulePath };
      }
      return event;
    },

    // A local server's traces belong with its errors (MANKUNKU-1V).
    beforeSendTransaction(event) {
      if (isLocalRequestEvent(event)) {
        event.environment = 'development';
      }
      return event;
    },

    // A fraction, not every request: see $lib/util/sentry-sampling.
    tracesSampleRate: TRACES_SAMPLE_RATE,

    // uncomment the line below to enable Spotlight (https://spotlightjs.com)
    // spotlight: import.meta.env.DEV,
  });
}
