import { test, expect, expectCloudWritesSettled } from './fixtures/auth';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { broadcastTokenRefresh, createStubCloud, installStubCloud, watchCloudTraffic } from './fixtures/stub-cloud';

/**
 * MANKUNKU-10. A document that starts a full-page navigation cancels the
 * requests it has in flight: Firefox and WebKit at the start, with the old page
 * still on screen. A route-data read cancelled that way reached SvelteKit as a
 * failed load, and its last resort for one is a full-page load of the CURRENT
 * url, which replaced the navigation the user had asked for. Measured here on
 * 2026-12-21 before the fix: WebKit ended on /lick-practice after ONE start,
 * Firefox after the second (one retry hid the first), Chromium went through.
 * In production that was a Sign Out (a native form POST) clicked while the
 * session refresh was reading route data, twice on a slow one in Firefox.
 *
 * Everything is driven from timers inside the page: while a navigation is
 * pending Playwright's own page calls wait for it.
 */
test('a full-page navigation that cancels route data in flight still arrives', async ({
	page,
	baseURL,
	testUser,
	consoleCollector
}) => {
	await installStubCloud(page.context(), createStubCloud(), testUser, baseURL!);
	await seedOnboardedAnonymous(page);
	const cloud = watchCloudTraffic(page);
	await page.goto('/lick-practice');
	await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
	// The sign-in sync must be over before this document starts to leave, so
	// that the held route-data read is the one request the navigation cancels.
	// The app is mounted before its outbox has drained, and a sync request
	// still in flight is cancelled like any other: WebKit then reports "Fetch
	// API cannot load …/auth/v1/user due to access control checks", which
	// failed this test on the release's second pipeline (1618, 2026-12-21)
	// and in two of three sandbox runs, each time with the drain under way
	// when the timers below were set.
	await cloud.quiet();
	await expectCloudWritesSettled(page, testUser);

	// The refresh stays in flight: nothing answers it.
	await page.route('**/lick-practice/__data.json*', () => {});
	// The next documents are slow, so this one stays on screen while it leaves.
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	for (const path of ['**/docs', '**/scales']) {
		await page.route(path, async route => {
			await held;
			// The first navigation's request is gone once the second starts.
			await route.continue().catch(() => {});
		});
	}

	const refresh = page.waitForRequest(request =>
		new URL(request.url()).pathname === '/lick-practice/__data.json'
	);
	await broadcastTokenRefresh(page, testUser);
	await refresh;

	const documents: string[] = [];
	page.on('framenavigated', frame => {
		if (frame === page.mainFrame()) documents.push(new URL(frame.url()).pathname);
	});
	// Two starts, as two clicks on a slow Sign Out make.
	await page.evaluate(() => {
		setTimeout(() => { location.href = '/docs'; }, 100);
		setTimeout(() => { location.href = '/scales'; }, 500);
	});
	await new Promise(resolve => setTimeout(resolve, 1500));
	release();

	await expect(page).toHaveURL(/\/scales$/, { timeout: 20_000 });
	await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
	// No reload of the page being left on the way. (/scales is seen twice: the
	// document, then the router's own replaceState as it hydrates.)
	expect([...new Set(documents)]).toEqual(['/scales']);

	// WebKit's own line for the read the navigation cancelled. One: the read is
	// not issued again while the document leaves.
	const cancelled = /Fetch API cannot load .*\/lick-practice\/__data\.json\?x-sveltekit-invalidated=10 due to access control checks/;
	const lines = consoleCollector.pageErrors.filter(line => cancelled.test(line));
	expect(lines.length).toBeLessThanOrEqual(1);
	for (const line of lines) consoleCollector.pageErrors.splice(consoleCollector.pageErrors.indexOf(line), 1);
});
