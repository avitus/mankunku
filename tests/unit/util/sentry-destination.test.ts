/**
 * Where a build's Sentry DSN may point (CodeRabbit on PR #325). The DSN became
 * a build setting on 2026-12-12 while `/api/monitoring` kept forwarding to one
 * fixed host and project, so a DSN for anywhere else would build, deploy and
 * pass its health check with every browser event refused by the tunnel and
 * the server reporting to the other project. The build gate holds the setting
 * to the tunnel's destination.
 */
import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { SENTRY_HOST, SENTRY_PROJECT_IDS, sentryDestinationProblem } from '../../../src/lib/util/sentry-destination';
import { POST } from '../../../src/routes/api/monitoring/+server';

const root = resolve(__dirname, '../../..');
const [PROJECT] = SENTRY_PROJECT_IDS;
const GOOD = `https://examplePublicKey@${SENTRY_HOST}/${PROJECT}`;

/** The gate's exit status and output for a build given `dsn`. */
function gate(dsn: string | undefined): { status: number | null; output: string } {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.PUBLIC_SENTRY_DSN;
	if (dsn !== undefined) env.PUBLIC_SENTRY_DSN = dsn;
	const run = spawnSync(process.execPath, [resolve(root, 'scripts/check-sentry-dsn.mjs')], { env, encoding: 'utf8' });
	return { status: run.status, output: run.stdout + run.stderr };
}

/** The tunnel's answer to an envelope addressed to `dsn`. */
async function tunnel(dsn: string): Promise<number> {
	const request = new Request('http://localhost/api/monitoring', {
		method: 'POST',
		body: JSON.stringify({ dsn }) + '\n{"type":"event"}\n{}'
	});
	const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
	const response = await POST({ request, fetch: fetchMock } as unknown as Parameters<typeof POST>[0]);
	return response.status;
}

describe('Sentry destination', () => {
	it('accepts any client key of the production project', () => {
		expect(sentryDestinationProblem(GOOD)).toBeNull();
		expect(sentryDestinationProblem(`https://anotherKey@${SENTRY_HOST}/${PROJECT}`)).toBeNull();
	});

	it.each([
		['another project', `https://examplePublicKey@${SENTRY_HOST}/1`],
		['another host', `https://examplePublicKey@o0.ingest.sentry.io/${PROJECT}`],
		['a host that only ends like ours', `https://examplePublicKey@evil.example/${SENTRY_HOST}/${PROJECT}`],
		['no public key', `https://${SENTRY_HOST}/${PROJECT}`],
		['plain http', `http://examplePublicKey@${SENTRY_HOST}/${PROJECT}`],
		['not a URL', 'production'],
		// `new URL` strips these and would pass them; the SDK's DSN pattern is
		// anchored at the start and stops at a line break, so it reads no DSN
		// or half a project id (CodeRabbit on PR #325).
		['a leading space', ` ${GOOD}`],
		['a leading line break', `\n${GOOD}`],
		['a line break inside the project id', GOOD.slice(0, -4) + '\n' + GOOD.slice(-4)],
		['a tab inside the host', GOOD.replace('.ingest', '\t.ingest')],
		// More that `new URL` repairs and the SDK's pattern does not read.
		['a single slash after the scheme', GOOD.replace('https://', 'https:/')],
		['backslashes after the scheme', GOOD.replace('https://', 'https:\\\\')],
		['an upper-case scheme and host', GOOD.toUpperCase()],
		['a path before the project id', GOOD.replace(`/${PROJECT}`, `/relay/${PROJECT}`)],
		['a query after the project id', `${GOOD}?x=1`]
	])('refuses %s', (_name, dsn) => {
		expect(sentryDestinationProblem(dsn)).toEqual(expect.any(String));
	});

	it.each([' ', '\n'])('accepts trailing %j, which the SDK reads past', (tail) => {
		expect(sentryDestinationProblem(GOOD + tail)).toBeNull();
	});

	it('accepts only what the installed SDK reads as this destination', () => {
		// The rule is one anchored pattern, stricter than the SDK's own, so that
		// nothing a URL parser would repair gets through. Checked against the
		// parser the app ships: @sentry/core, as @sentry/sveltekit resolves it.
		const fromKit = createRequire(createRequire(import.meta.url).resolve('@sentry/sveltekit'));
		const { makeDsn } = fromKit('@sentry/core') as {
			makeDsn(dsn: string): { protocol: string; host: string; projectId: string; publicKey: string } | undefined;
		};
		for (const dsn of [GOOD, `https://0123456789abcdef0123456789abcdef@${SENTRY_HOST}/${PROJECT}`, `${GOOD} `, `${GOOD}\n`]) {
			expect(sentryDestinationProblem(dsn)).toBeNull();
			expect(makeDsn(dsn)).toMatchObject({ protocol: 'https', host: SENTRY_HOST, projectId: PROJECT });
		}
	});

	it('agrees with the tunnel: what the gate accepts is forwarded, what it refuses is not', async () => {
		expect(await tunnel(GOOD)).toBe(200);
		for (const dsn of [`https://examplePublicKey@${SENTRY_HOST}/1`, `https://examplePublicKey@o0.ingest.sentry.io/${PROJECT}`]) {
			expect(sentryDestinationProblem(dsn)).not.toBeNull();
			expect(await tunnel(dsn)).toBe(400);
		}
	});
});

describe('scripts/check-sentry-dsn.mjs, the build job\'s gate', () => {
	it('passes a DSN for the production project', () => {
		expect(gate(GOOD).status).toBe(0);
	});

	it.each([undefined, ''])('stops a build given %j', (dsn) => {
		const { status, output } = gate(dsn);
		expect(status).toBe(1);
		expect(output).toContain('Set PUBLIC_SENTRY_DSN');
	});

	it('stops a build whose DSN names another project, without printing the DSN', () => {
		const dsn = `https://secretLookingKey@${SENTRY_HOST}/1`;
		const { status, output } = gate(dsn);
		expect(status).toBe(1);
		expect(output).toContain('project');
		expect(output).not.toContain('secretLookingKey');
	});

	it('stops a build whose DSN has a leading space', () => {
		expect(gate(` ${GOOD}`).status).toBe(1);
	});

	it('loads with no TypeScript support: the lowest Node the package allows has none unflagged', () => {
		// package.json allows Node 22.17, where importing a `.ts` file throws
		// (CodeRabbit on PR #325), so the gate and what it imports are plain
		// JavaScript all the way down.
		const script = readFileSync(resolve(root, 'scripts/check-sentry-dsn.mjs'), 'utf8');
		const imports = [...script.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
		expect(imports).toEqual(['../src/lib/util/sentry-destination.js']);
		const module = readFileSync(resolve(root, 'src/lib/util/sentry-destination.js'), 'utf8');
		expect(module).not.toMatch(/^import /m);
	});

	it('is what the build job runs before building', () => {
		const config = readFileSync(resolve(root, '.circleci/continue-config.yml'), 'utf8');
		const gateAt = config.indexOf('node scripts/check-sentry-dsn.mjs');
		expect(gateAt).toBeGreaterThan(-1);
		expect(gateAt).toBeLessThan(config.indexOf('name: Build SvelteKit app'));
	});
});
