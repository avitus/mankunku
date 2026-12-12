import { describe, it, expect, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { resolveSupabaseTarget } from '../../e2e/fixtures/stub-cloud';

/**
 * The stub-cloud fixture bridges the browser's Supabase client to an in-memory
 * cloud via Playwright route interception. That only works if it targets the
 * SAME host the app bundle was built against, and names the auth cookie the
 * same way supabase-js does.
 *
 * It used to hardcode the production host. Once `.env` pointed at the local
 * Supabase stack (the documented dev setup since 2026-06-21), the build baked
 * in `http://127.0.0.1:54321`, no request matched the route, and the three
 * convergence/smoke specs failed on every developer machine while still
 * passing in CI — where PUBLIC_SUPABASE_URL is a project-level env var holding
 * the production URL. Environment-dependent green.
 */

describe('stub-cloud target resolution', () => {
	it('derives the project ref exactly as supabase-js does (hostname first label)', () => {
		// supabase-js: `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
		expect(resolveSupabaseTarget('https://ynzfliunzejusnlvpeey.supabase.co')).toEqual({
			url: 'https://ynzfliunzejusnlvpeey.supabase.co',
			projectRef: 'ynzfliunzejusnlvpeey'
		});
	});

	it('handles a local-stack URL, where the ref is the first octet', () => {
		expect(resolveSupabaseTarget('http://127.0.0.1:54321')).toEqual({
			url: 'http://127.0.0.1:54321',
			projectRef: '127'
		});
	});

	it('strips a trailing slash so route globbing and URL joins stay well-formed', () => {
		expect(resolveSupabaseTarget('http://127.0.0.1:54321/').url).toBe('http://127.0.0.1:54321');
	});

	it('intercepts the Supabase URL supplied to the build', async () => {
		const root = fileURLToPath(new URL('../../../', import.meta.url));
		const built = loadEnv('production', root, 'PUBLIC_').PUBLIC_SUPABASE_URL;
		const target = built || 'https://cloud-fixture.invalid/';
		if (!built) vi.stubEnv('PUBLIC_SUPABASE_URL', target);
		try {
			vi.resetModules();
			const fixture = await import('../../e2e/fixtures/stub-cloud');
			expect(fixture.SUPABASE_URL).toBe(target.replace(/\/$/, ''));
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
