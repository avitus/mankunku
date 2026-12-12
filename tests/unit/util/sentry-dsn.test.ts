/**
 * The Sentry DSN is a build-time setting and never a literal in the source.
 * 2026-12-12: the repository is public and the DSN was written into both
 * inits, so an outside harness building old commits filed MANKUNKU-2C (131
 * events for a bug fixed in July) and MANKUNKU-21 (348, tagged production)
 * against the production project.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const built = vi.hoisted(() => ({ dsn: undefined as string | undefined }));

vi.mock('$app/env/public', () => ({
	/** The build's DSN, read at access time so each test sets its own. */
	get PUBLIC_SENTRY_DSN() {
		return built.dsn;
	}
}));

const root = resolve(__dirname, '../../..');

/** Every file under `directory`, recursively. */
function filesUnder(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? filesUnder(join(directory, entry.name)) : [join(directory, entry.name)]
	);
}

/** The DSN the module exports when the build was given `value`. */
async function builtDsn(value: string | undefined): Promise<string | undefined> {
	built.dsn = value;
	return (await import('../../../src/lib/util/sentry-dsn')).SENTRY_DSN;
}

beforeEach(() => {
	vi.resetModules();
});

describe('Sentry DSN', () => {
	it('is the value the build was given', async () => {
		const dsn = 'https://examplePublicKey@o0.ingest.sentry.io/0';
		expect(await builtDsn(dsn)).toBe(dsn);
	});

	it.each([undefined, ''])('is undefined when the build was given %j, so the SDK sends nothing', async (value) => {
		expect(await builtDsn(value)).toBeUndefined();
	});

	// The server passes '' for "no DSN": the Node SDK falls back to the
	// process's SENTRY_DSN when the option is undefined.
	it.each([
		['src/hooks.client.ts', 'SENTRY_DSN'],
		['src/instrumentation.server.ts', "SENTRY_DSN ?? ''"]
	])('%s takes its DSN from the build setting', (file, expected) => {
		const source = readFileSync(join(root, file), 'utf8');
		const dsns = [...source.matchAll(/\bdsn:\s*([^,\n]+)/g)].map((m) => m[1].trim());
		expect(dsns).toEqual([expected]);
	});

	it('appears nowhere in the source as a literal', () => {
		// A DSN is `https://<public key>@<host>/<project id>`.
		const literal = /https:\/\/[0-9a-f]{16,}@[\w.-]+\/\d+/i;
		const offenders = filesUnder(join(root, 'src'))
			.filter((file) => /\.(ts|js|svelte|html)$/.test(file))
			.filter((file) => literal.test(readFileSync(file, 'utf8')))
			.map((file) => file.slice(root.length + 1));
		expect(offenders).toEqual([]);
	});
});
