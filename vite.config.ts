import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sentrySvelteKit } from "@sentry/sveltekit/vite";
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import tailwindcss from '@tailwindcss/vite';
import { snapshotPreviewOutput } from './scripts/preview-output.ts';
import { defineConfig } from 'vitest/config';

// Release creation + source-map upload need a Sentry auth token (SENTRY_AUTH_TOKEN
// env var or the local .env.sentry-build-plugin file). Skip the upload step for
// throwaway e2e builds (PLAYWRIGHT=1, set by playwright.config.ts webServer) and
// for token-less environments (e.g. CI e2e), where sentry-vite-plugin would only
// emit "No auth token" warnings on every build. autoInstrument is unaffected, so
// the built app matches production either way.
const uploadSourceMaps =
    process.env.PLAYWRIGHT !== '1' &&
    (Boolean(process.env.SENTRY_AUTH_TOKEN) || existsSync('.env.sentry-build-plugin'));

// Claude Code worktrees are full checkouts nested at .claude/worktrees/<name>/,
// and Vite watches the whole root (ignoring only .git, node_modules and
// SvelteKit's outDir), so a tsconfig.json created, removed or checked out in
// any of them fired reloadOnTsconfigChange in THIS server — module graph
// invalidated, browser tab force-reloaded (measured 2026-09-10). Anchored to
// this file rather than `**/.claude/worktrees/**`: chokidar matches ignore
// globs against absolute paths, so the unanchored form would also blank the
// watcher of a dev server started inside a worktree. Vite concatenates this
// with SvelteKit's own `<outDir>/!(generated)` entry rather than replacing it.
const claudeWorktrees = fileURLToPath(new URL('.claude/worktrees/**', import.meta.url));

// CircleCI test impact analysis (.circleci/test-suites.yml, "unit tests")
// sets CIRCLECI_COVERAGE to the file it reads: per-test V8 coverage, written
// in CircleCI's coverage format. Unset, the runner and reporters are Vitest's
// own, so `npm test` is untouched. Collecting coverage after every test slows
// the heavy ones far past the 5 s default timeout, hence the longer one.
const circleciCoverage = process.env.CIRCLECI_COVERAGE
	? {
			runner: '@circleci/vitest-circleci-coverage/runner',
			// CircleCI's reporter, minus Vite query ids the CLI rejects.
			reporters: ['dot', './tests/helpers/circleci-coverage-reporter.ts'],
			testTimeout: 60_000,
			hookTimeout: 60_000
		}
	: {};

export default defineConfig(({ isPreview }) => ({
	worker: { format: 'es' },
	ssr: { noExternal: ['@anthropic-ai/sdk'] },
	// No PWA/service-worker plugin — removed 2026-07-25. The generated worker
	// was never registered by SSR pages (the registerSW <script> injection
	// only applies to prerendered HTML, and this app SSRs everything), and the
	// sw.js it produced threw mid-evaluation (createHandlerBoundToURL('/')
	// with '/' never precached), silently disabling its own runtime caching.
	// Devices that registered a worker under older builds are cleaned up by
	// the kill-switch worker at static/sw.js. Installability is preserved via
	// static/manifest.webmanifest. If offline support is ever a real goal, it
	// needs a prerendered shell + injectManifest SW, registered explicitly —
	// not a resurrected copy of this config.
	plugins: [sentrySvelteKit({
        org: "veetle",
        project: "mankunku",
        autoUploadSourceMaps: uploadSourceMaps
    }), tailwindcss(), sveltekit({
		// The adapter's gzip and brotli copies are for the production server.
		// A throwaway e2e build (PLAYWRIGHT=1) is served by `vite preview`
		// straight from Vite's output and never reads them, and making them
		// was most of the build: 23 s against 7 s here, and each CI e2e node
		// builds once before its first test (2026-12-13).
		adapter: adapter({ precompress: process.env.PLAYWRIGHT !== '1' }),
		...(isPreview ? { outDir: snapshotPreviewOutput('.svelte-kit') } : {}),
		// Preserve the app's established imports; Kit 3 no longer supplies $lib.
		alias: { $lib: './src/lib' },
		version: {
			...(process.env.CIRCLE_SHA1 ? { name: process.env.CIRCLE_SHA1 } : {}),
			pollInterval: 60_000
		},
		tracing: { server: true },
		dynamicCompileOptions: ({ filename }) =>
			filename.includes('node_modules') ? undefined : { runes: true }
	})],
	server: { watch: { ignored: [claudeWorktrees] } },
	// The e2e impact-analysis build (tests/e2e/fixtures/circleci-coverage.ts)
	// maps each chunk the browser loaded back to its sources through these
	// maps. Hidden: written to disk, never referenced from the served code.
	...(process.env.E2E_SOURCEMAPS === '1' ? { build: { sourcemap: 'hidden' as const } } : {}),
	test: {
		include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
		environment: 'node',
		// The font-token check inspects the app stylesheet after Tailwind resolves its imports.
		css: { include: [/\/src\/app\.css(?:\?|$)/] },
		setupFiles: ['./vitest.setup.ts'],
		// The full-performance Musicality tests generate whole tunes per case:
		// 2–3 s locally, 7–14 s on CI's shared vCPUs, where Vitest's 5 s default
		// failed 35 of them on main's first hosted run (2026-11-12) and starved
		// the anthropic import test beside them.
		testTimeout: 30_000,
		...circleciCoverage
	}
}));
