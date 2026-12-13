/**
 * `src/instrumentation.server.ts` is loaded by SvelteKit's dev middleware through
 * `vite.ssrLoadModule` on every request, so whenever Vite invalidates the SSR
 * module graph the file is evaluated AGAIN in the same long-lived Node process.
 * Sentry's `init` is not idempotent: every call stacks another set of default
 * integrations on the global carrier — another `child_process` diagnostics-channel
 * subscriber, another `uncaughtException` / `unhandledRejection` / `beforeExit`
 * handler, another `sw_vers` spawn on macOS — until Node's
 * MaxListenersExceededWarning fires ("11 error listeners added to [ChildProcess]",
 * seen on a 13-hour-old `vite dev`, 2026-09-10). The init must run once per process.
 */
import { createRequire } from 'node:module';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TRACES_SAMPLE_RATE } from '../../../src/lib/util/sentry-sampling';
import { SENTRY_HOST, SENTRY_PROJECT_IDS } from '../../../src/lib/util/sentry-destination';

const sentry = vi.hoisted(() => {
	const state = { initialized: false };
	return {
		state,
		init: vi.fn(() => {
			state.initialized = true;
		}),
		isInitialized: vi.fn(() => state.initialized)
	};
});

vi.mock('@sentry/sveltekit', () => ({
	init: sentry.init,
	isInitialized: sentry.isInitialized
}));

const built = vi.hoisted(() => ({ dsn: undefined as string | undefined }));

vi.mock('$app/env/public', () => ({
	/** The build's DSN, read at access time so each test sets its own. */
	get PUBLIC_SENTRY_DSN() {
		return built.dsn;
	}
}));

beforeEach(() => {
	vi.resetModules();
	sentry.state.initialized = false;
	built.dsn = undefined;
	sentry.init.mockClear();
	sentry.isInitialized.mockClear();
});

afterEach(() => vi.unstubAllEnvs());

interface SentOptions {
	dsn: string | undefined;
	environment: string;
	beforeSend(event: Record<string, unknown>, hint: unknown): Record<string, unknown> | null;
	beforeSendTransaction(event: Record<string, unknown>): Record<string, unknown> | null;
	tracesSampleRate: number;
	traceLifecycle: string;
	dataCollection: Record<string, unknown>;
}

async function initOptions(): Promise<SentOptions> {
	await import('../../../src/instrumentation.server');
	return (sentry.init.mock.calls as unknown as [SentOptions][])[0][0];
}

describe('instrumentation.server', () => {
	it('keeps requestless preview startup errors visible under development', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('SENTRY_ENVIRONMENT', undefined);
		const { environment, beforeSend } = await initOptions();
		const event = { environment, exception: { values: [{ value: 'EACCES: permission denied, open' }] } };
		expect(environment).toBe('development');
		expect(beforeSend(event, {})).toBe(event);
	});

	it.each([
		['build/server/chunks/index.js', 'build/server/chunks/index.js'],
		['.svelte-kit/preview-abc123/output/server/manifest.js', '.svelte-kit/preview-abc123/output/server/manifest.js'],
		['node_modules/@sentry/core/build/esm/index.js', 'node_modules/@sentry/core/build/esm/index.js'],
		['../private/index.js', undefined],
		['build/.private/key.js', undefined],
		['build/../private/index.js', undefined],
		['build/server/.env', undefined],
	])('reports only project module paths on an ESM permission failure (%s)', async (path, expected) => {
		const { beforeSend } = await initOptions();
		const event = { extra: { detail: 1 }, exception: { values: [{ stacktrace: {
			frames: [{ filename: 'node:internal/modules/esm/load' }]
		} }] } };
		const error = Object.assign(new Error('permission denied'), {
			code: 'EACCES', syscall: 'open', path: process.cwd() + '/' + path
		});
		const result = beforeSend(event, { originalException: error });
		expect(result?.extra).toEqual(expected ? { detail: 1, modulePath: expected } : { detail: 1 });
	});

	it('uses the deployed environment from the PM2 production configuration', async () => {
		const { apps } = createRequire(import.meta.url)('../../../ecosystem.config.cjs');
		vi.stubEnv('SENTRY_ENVIRONMENT', apps[0].env_production.SENTRY_ENVIRONMENT);
		expect((await initOptions()).environment).toBe('production');
	});

	it('initialises Sentry on the first evaluation', async () => {
		await import('../../../src/instrumentation.server');
		expect(sentry.init).toHaveBeenCalledTimes(1);
	});

	it('does not initialise again when the module is re-evaluated in a process that already has a client', async () => {
		await import('../../../src/instrumentation.server');
		// What Vite's SSR runner does when the dev server invalidates the module graph:
		// the module is dropped from the registry and evaluated afresh on the next request.
		vi.resetModules();
		await import('../../../src/instrumentation.server');
		expect(sentry.init).toHaveBeenCalledTimes(1);
	});

	// 2026-12-12: the DSN was a literal here, the repository is public, and an
	// outside harness building old commits reported into the production project
	// (MANKUNKU-2C, MANKUNKU-21). It is the build's setting or nothing.
	it('reports to the DSN the build was given', async () => {
		const dsn = `https://examplePublicKey@${SENTRY_HOST}/${[...SENTRY_PROJECT_IDS][0]}`;
		built.dsn = dsn;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect((await initOptions()).dsn).toBe(dsn);
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	// CodeRabbit on PR #325: the server SDK sends directly, so a DSN for another
	// project would have it report there while the browser's events are refused
	// by /api/monitoring. Such a build reports nowhere and says so once.
	it('reports nowhere, and says why, when the build was given a DSN for another project', async () => {
		built.dsn = 'https://examplePublicKey@o0.ingest.sentry.io/0';
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect((await initOptions()).dsn).toBe('');
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toContain('PUBLIC_SENTRY_DSN is not used');
		expect(String(warn.mock.calls[0][0])).not.toContain('examplePublicKey');
		warn.mockRestore();
	});

	// CodeRabbit on PR #325: the Node SDK reads `options.dsn ?? process.env.SENTRY_DSN`
	// (@sentry/node-core sdk/index.js), so an undefined option hands the choice
	// to whatever the process inherited. An empty string is the SDK's "no DSN"
	// and stops the fallback.
	it('reports nowhere when the build was given no DSN, whatever the process inherited', async () => {
		vi.stubEnv('SENTRY_DSN', 'https://examplePublicKey@o0.ingest.sentry.io/1');
		expect((await initOptions()).dsn).toBe('');
	});

	// MANKUNKU-1V: `vite preview` (and Playwright's web server, which runs it) is
	// NODE_ENV=production, so a PDF import on this Mac filed its errors, and its
	// traces, under the production environment. The browser side already reads
	// its hostname for the same reason.
	it('files an error from a request to a local server under development', async () => {
		const { beforeSend } = await initOptions();
		const event = {
			environment: 'production',
			request: { url: 'http://localhost:4174/api/tune-parse' },
			exception: { values: [{ type: 'Error', value: 'boom' }] }
		};
		expect(beforeSend(event, {})).toMatchObject({ environment: 'development' });
	});

	it('leaves an error from the public site in its environment', async () => {
		const { beforeSend } = await initOptions();
		const event = {
			environment: 'production',
			request: { url: 'https://mankunkujazz.com/api/tune-parse' },
			exception: { values: [{ type: 'Error', value: 'boom' }] }
		};
		expect(beforeSend(event, {})).toMatchObject({ environment: 'production' });
	});

	// 2026-11-05: tracing every request (1.0) on both sides spent the Sentry
	// organisation's span quota by 2026-10-24, after which ingest refused every
	// trace. The server samples at the shared rate the browser uses.
	it('samples traces at the shared rate, not every request', async () => {
		const { tracesSampleRate } = await initOptions();
		expect(tracesSampleRate).toBe(TRACES_SAMPLE_RATE);
		expect(tracesSampleRate).toBeLessThanOrEqual(0.1);
	});

	it('keeps transaction hooks active and request, user and AI payloads private after SDK upgrades', async () => {
		const options = await initOptions();
		expect(options.traceLifecycle).toBe('static');
		expect(options.dataCollection).toMatchObject({
			userInfo: false, cookies: false, httpBodies: [],
			genAI: { inputs: false, outputs: false }, databaseQueryData: false,
			graphQL: { document: false, variables: false }
		});
	});

	it('files a trace from a request to a local server under development', async () => {
		const { beforeSendTransaction } = await initOptions();
		const event = { environment: 'production', request: { url: 'http://127.0.0.1:4173/' } };
		expect(beforeSendTransaction(event)).toMatchObject({ environment: 'development' });
	});

	// Fable's output filter blocks some well-known tunes; /api/tune-parse falls
	// back to the baseline model and /api/chat reports it to the reader, but the
	// Anthropic integration captures the stream error as unhandled first.
	it('drops the content-filter block both Anthropic routes already handle', async () => {
		const { beforeSend } = await initOptions();
		const event = {
			exception: {
				values: [
					{
						type: 'Error',
						value:
							'{"type":"error","error":{"details":null,"type":"invalid_request_error","message":"Output blocked by content filtering policy"}}',
						mechanism: { type: 'auto.ai.anthropic.stream_error', handled: false }
					}
				]
			}
		};
		expect(beforeSend(event, {})).toBeNull();
	});
});
