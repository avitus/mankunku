import { test, expect } from './fixtures/auth';
import type { Page } from '@playwright/test';
import type { StubCloud } from './fixtures/stub-cloud';

const entry = '**/_app/immutable/entry/app.*.js';
const retryKey = 'mankunku:startup-retry';

function returningPlayer(cloud: StubCloud, user_id: string) {
	cloud.seedRow('user_progress', {
		user_id, adaptive_state: { difficultyLevel: 1 }, category_progress: {}, key_progress: {},
		total_practice_time: 60, streak_days: 3, last_practice_date: '2026-12-28'
	});
	cloud.seedRow('session_results', {
		id: 'saved-session', user_id, timestamp: Date.now(), key: 'F', overall: 0.85, note_results: []
	});
}

// The normal page.goto waits for hydration, which would hide the broken document.
// Use another page in the same authenticated, console-guarded context.
async function breakEntry(signedInPage: Page, browserName: string, brokenDocuments: number) {
	const page = await signedInPage.context().newPage();
	let documents = 0;
	let probes = 0;
	page.on('request', request => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
		if (request.method() === 'HEAD' && new URL(request.url()).pathname === '/api/health') probes++;
	});
	await page.route(entry, route => {
		// A preload and the import itself can request the same URL separately.
		if (documents > brokenDocuments) return route.continue();
		// Reproduce Safari's native network error. The other engines also log
		// transport failures to the console, so reject at module evaluation there.
		if (browserName === 'webkit') return route.abort('failed');
		const message = browserName === 'firefox'
			? 'error loading dynamically imported module: '
			: 'Failed to fetch dynamically imported module: ';
		return route.fulfill({
			contentType: 'application/javascript',
			body: `throw new TypeError(${JSON.stringify(message)} + import.meta.url)`
		});
	});
	return { page, counts: () => ({ documents, probes }) };
}

async function expectRecovered(page: Page) {
	await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
	await expect(page.locator('#home-ear')).toContainText('85%');
	await expect(page.locator('[data-tour="streak-counter"] dd')).toHaveText('3');
	await expect(page.locator('#startup-recovery')).toHaveCount(0);
	expect(await page.evaluate(key => sessionStorage.getItem(key), retryKey)).toBeNull();
	await page.waitForLoadState('networkidle');
}

test('a failed home entry retries once and restores cloud history', async ({ signedInPage, cloud, testUser, browserName }) => {
	returningPlayer(cloud, testUser.id);
	const { page, counts } = await breakEntry(signedInPage, browserName, 1);
	await page.goto('/?from=signin', { waitUntil: 'commit' });
	await expectRecovered(page);
	await expect(page).toHaveURL('/?from=signin');
	expect(counts()).toEqual({ documents: 2, probes: 1 });
});

test('a persistent failure replaces empty stats with a working manual retry', async ({ signedInPage, cloud, testUser, browserName }, testInfo) => {
	returningPlayer(cloud, testUser.id);
	const { page, counts } = await breakEntry(signedInPage, browserName, 2);
	await page.goto('/', { waitUntil: 'commit' });
	const retry = page.getByRole('button', { name: 'Reload page' });
	await expect(retry).toBeVisible();
	await expect(page.getByRole('alert')).toContainText('new tab');
	await expect(page.locator('[data-hydrated="false"]')).toBeAttached();
	await expect(page.locator('.home-progress')).toHaveCount(0);
	await expect(page.getByText('Your practice set is empty.')).toHaveCount(0);
	const settingsKey = `mankunku:u:${testUser.id}:settings`;
	await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ melodyVolume: 0.42 })), settingsKey);
	for (const width of [1280, 320]) {
		await page.setViewportSize({ width, height: 720 });
		await expect(retry).toBeInViewport();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: testInfo.outputPath(`recovery-${width}.png`) });
	}
	expect(counts()).toEqual({ documents: 2, probes: 1 });
	await retry.click();
	await expectRecovered(page);
	expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').melodyVolume, settingsKey)).toBe(0.42);
	expect(counts()).toEqual({ documents: 3, probes: 1 });
});

test('an offline browser keeps the recovery controls without navigating', async ({ signedInPage, browserName }) => {
	const { page, counts } = await breakEntry(signedInPage, browserName, 1);
	await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false }));
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
	expect(counts()).toEqual({ documents: 1, probes: 0 });
});

test('the retry guard must be writable before automatically reloading', async ({ signedInPage, browserName }) => {
	const { page, counts } = await breakEntry(signedInPage, browserName, 1);
	await page.addInitScript(key => {
		const write = Storage.prototype.setItem;
		Storage.prototype.setItem = function (name, value) {
			if (name === key) throw new DOMException('Unavailable', 'QuotaExceededError');
			write.call(this, name, value);
		};
	}, retryKey);
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
	expect(counts()).toEqual({ documents: 1, probes: 1 });
});

test('startup failure on a practice route offers manual recovery only', async ({ signedInPage, browserName }) => {
	const { page, counts } = await breakEntry(signedInPage, browserName, 1);
	await page.goto('/ear-training');
	await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
	expect(counts()).toEqual({ documents: 1, probes: 0 });
});

test('a slow entry offers recovery without reloading and removes it on mount', async ({ signedInPage, cloud, testUser }) => {
	returningPlayer(cloud, testUser.id);
	const page = await signedInPage.context().newPage();
	await page.clock.install();
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	let documents = 0;
	page.on('request', request => { if (request.isNavigationRequest()) documents++; });
	await page.route(entry, async route => {
		await held;
		await route.continue();
	});
	try {
		await page.goto('/', { waitUntil: 'commit' });
		await expect(page.getByText('Loading your practice data…')).toBeVisible();
		await expect(page.locator('.home-progress')).toHaveCount(0);
		await page.clock.fastForward(16_000);
		await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
	} finally {
		release();
	}
	await expectRecovered(page);
	expect(documents).toBe(1);
});
