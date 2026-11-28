import { test, expect } from './fixtures/auth';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { broadcastTokenRefresh, createStubCloud, installStubCloud } from './fixtures/stub-cloud';

test('a transient network failure during session refresh keeps the current document', async ({ page, baseURL, testUser }) => {
	await installStubCloud(page.context(), createStubCloud(), testUser, baseURL!);
	await seedOnboardedAnonymous(page);
	await page.addInitScript(() => {
		const fetch = window.fetch.bind(window);
		window.fetch = (input, init) => {
			if (sessionStorage.getItem('fail-next-route-data') && typeof input === 'string' &&
				new URL(input, location.href).pathname.endsWith('/__data.json')) {
				sessionStorage.removeItem('fail-next-route-data');
				return Promise.reject(new TypeError('Load failed (mankunkujazz.com)'));
			}
			return fetch(input, init);
		};
	});
	await page.goto('/lick-practice');
	await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
	await page.evaluate(() => sessionStorage.setItem('fail-next-route-data', '1'));
	const documents: string[] = [];
	page.on('domcontentloaded', () => documents.push(page.url()));
	const refresh = page.waitForResponse(response =>
		new URL(response.url()).pathname === '/lick-practice/__data.json' && response.ok()
	);
	await broadcastTokenRefresh(page, testUser);
	await (await refresh).finished();
	await expect(page.getByRole('heading', { name: 'Lick Practice', exact: true }).first()).toBeVisible();
	expect(await page.evaluate(() => sessionStorage.getItem('fail-next-route-data'))).toBeNull();
	expect(documents).toEqual([]);
});
