import { test, expect } from './fixtures/test';
import { createStubCloud, installStubCloud } from './fixtures/stub-cloud';
import type { Page } from '@playwright/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';

// Freeze calendar dates only. Playwright’s clock also wraps idle callbacks,
// which can conflict with Sentry Replay’s timeout cleanup on WebKit.
const NOW = new Date('2026-07-19T12:00:00Z');
/** Pin `Date` (constructor, call and `Date.now`) to {@link NOW} before any page script runs. */
async function freezeCalendarDate(page: Page): Promise<void> {
	await page.addInitScript((timestamp: number) => {
		const NativeDate = Date;
		globalThis.Date = new Proxy(NativeDate, {
			/** `new Date()` with no arguments is the frozen instant; explicit dates pass through. */
			construct(target, args, newTarget) {
				return Reflect.construct(target, args.length ? args : [timestamp], newTarget);
			},
			/** `Date()` called as a function returns the frozen instant's string. */
			apply() { return new NativeDate(timestamp).toString(); },
			/** `Date.now` reads the frozen instant; every other static passes through. */
			get(target, property, receiver) {
				return property === 'now' ? () => timestamp : Reflect.get(target, property, receiver);
			}
		});
	}, NOW.getTime());
}
const history = [
	{ date: '2026-07-08', tonalMastery: 8, practiceMinutes: 0 },
	{ date: '2026-07-15', tonalMastery: 12, practiceMinutes: 60 },
	{ date: '2026-07-19', tonalMastery: 18, practiceMinutes: 30 }
].map(day => ({
	...day, sessionCount: 2, earTrainingSessions: 2, lickPracticeSessions: 0,
	avgOverall: .85, avgPitch: .9, avgRhythm: .8, bestScore: .95,
	notesTotal: 40, notesHit: 34, grades: {}, categories: {}
}));
const proficiency = {
	level: 18, recentScores: [.9, .85], attemptsAtLevel: 2,
	attemptsSinceChange: 2, totalAttempts: 30
};

test('overview survives keyboard view changes and cancelling reset preserves history', async ({ page }) => {
	await freezeCalendarDate(page);
	await seedStorage(page, {
		settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED,
		'daily-summaries': history,
		progress: { sessions: [], scaleProficiency: { major: proficiency } }
	});
	await page.goto('/progress');
	const total = page.getByTestId('practice-time-total');
	await expect(total).toHaveText(/2h\s+Practice Time/);
	const position = await total.boundingBox();
	await page.getByRole('tab', { name: 'Overview', exact: true }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('tab', { name: 'Sessions', exact: true })).toBeFocused();
	await expect(page.getByRole('tabpanel', { name: 'Sessions', exact: true })).toBeVisible();
	await expect(total).toHaveText(/2h\s+Practice Time/);
	// The total holds still across tabs. Allow x to shift by half a classic
	// scrollbar: the short Sessions tab can drop the page's vertical scrollbar
	// (Firefox), recentring the 1440px container.
	const moved = await total.boundingBox();
	expect(Math.abs(moved!.y - position!.y)).toBeLessThanOrEqual(1);
	expect(Math.abs(moved!.x - position!.x)).toBeLessThanOrEqual(9);
	const recent = page.getByRole('region', { name: 'Recent Sessions', exact: true });
	await expect(recent).toBeVisible();
	await expect(recent.getByRole('heading')).toHaveCount(0);
	await expect(recent.locator('.studio-panel-number')).toHaveCount(0);
	await expect(recent.getByText('No ear training sessions yet.', { exact: true })).toBeVisible();
	await expect(recent.getByRole('link')).toHaveCount(1);
	await expect(recent.getByRole('link', { name: 'Open Ear Training' })).toHaveAttribute('href', '/ear-training');
	await page.getByRole('tab', { name: 'Ear Training', exact: true }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(page.getByRole('tab', { name: 'Lick Practice', exact: true })).toBeFocused();
	await expect(recent.getByText('No lick-practice sessions yet.', { exact: true })).toBeVisible();
	await expect(recent.getByRole('link')).toHaveCount(1);
	await expect(recent.getByRole('link', { name: 'Set up Lick Practice' })).toHaveAttribute('href', '/lick-practice');
	await page.getByRole('tab', { name: 'Overview', exact: true }).click();
	await page.getByRole('button', { name: 'Reset Progress', exact: true }).click();
	await expect(page.getByText('This will erase practice progress')).toBeVisible();
	await expect(page.getByText(/deletes local practice recordings except saved Freestyle takes/)).toBeVisible();
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page.getByText('This will erase practice progress')).not.toBeVisible();
	await page.reload();
	await expect(total).toHaveText(/2h\s+Practice Time/);
	await expect(page.getByRole('button', { name: 'Major proficiency trend' })).toContainText('Lv 18');
});

test('a failed reset keeps the workout visible and explains the failure', async ({ page, baseURL }) => {
	const user = { id: 'aaaaaaaa-0000-4000-8000-000000000abc', email: 'progress@e2e.dev' };
	const cloud = createStubCloud();
	cloud.seedRow('user_settings', { user_id: user.id, onboarding_complete: true, tour_state: TOUR_DISMISSED });
	await installStubCloud(page.context(), cloud, user, baseURL!);
	await seedStorage(page, {
		settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED,
		'lick-practice-sessions': [{
			id: 'reset-workout', timestamp: Date.now(), progressionType: 'major-vamp', practiceMode: 'call-response',
			report: { licks: [], overallAverage: 1, totalAttempts: 1, totalPassed: 1, elapsedMinutes: 2 }
		}]
	});
	await page.goto('/progress');
	const sessions = page.getByRole('tab', { name: 'Sessions', exact: true });
	const workout = page.getByRole('button', { name: /Call & Response/ });
	async function openWorkouts() {
		await sessions.click();
		await page.getByRole('tab', { name: 'Lick Practice', exact: true }).click();
		await expect(workout).toBeVisible();
	}
	await openWorkouts();
	await page.getByRole('tab', { name: 'Overview', exact: true }).click();
	await page.evaluate(() => {
		const write = Storage.prototype.setItem;
		Storage.prototype.setItem = function (key, value) {
			if (key.includes(':lick-report-reset/')) throw new DOMException('Storage full', 'QuotaExceededError');
			write.call(this, key, value);
		};
	});
	await page.getByRole('button', { name: 'Reset Progress', exact: true }).click();
	const message = page.waitForEvent('dialog').then(async dialog => {
		const message = dialog.message();
		await dialog.accept();
		return message;
	});
	await page.getByRole('button', { name: 'Yes, Reset', exact: true }).click();
	expect(await message).toContain('Could not finish resetting practice history');
	await openWorkouts();
});

test('shows a pending reset until another tab acknowledges it', async ({ page, baseURL }) => {
	const user = { id: 'aaaaaaaa-0000-4000-8000-000000000abc', email: 'progress@e2e.dev' };
	const cloud = createStubCloud();
	cloud.seedRow('user_settings', { user_id: user.id, onboarding_complete: true, tour_state: TOUR_DISMISSED });
	await installStubCloud(page.context(), cloud, user, baseURL!);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.goto('/progress');
	await expect(page.getByRole('button', { name: 'Reset Progress', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Reset Progress', exact: true }).click();
	await expect(page.getByText(/try to delete cloud recordings and daily scores/)).toBeVisible();
	await expect(page.getByText(/If you are offline, repeat the reset when connected/)).toBeVisible();
	await expect(page.getByText(/A delayed reset can also erase daily scores/)).toBeVisible();
	await expect(page.getByText(/sync old workouts back into daily scores/)).toBeVisible();
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	const other = await page.context().newPage();
	await other.goto('/robots.txt');
	const key = 'mankunku:u:' + user.id + ':lick-report-reset/9ed57728-3945-414e-b238-83ca0ba96caa';
	await other.evaluate(key => localStorage.setItem(key, '1'), key);
	const status = page.getByRole('status').filter({ hasText: 'Cloud workout deletion is pending' });
	await expect(status).toBeVisible();
	await other.evaluate(key => localStorage.removeItem(key), key);
	await expect(status).toHaveCount(0);
	await other.close();
});

for (const theme of ['dark', 'light']) {
	test(`${theme} panels reflow without page overflow or shrinking the calendar`, async ({ page }, testInfo) => {
		await freezeCalendarDate(page);
		await seedStorage(page, {
			settings: { ...SETTINGS_ONBOARDED, theme }, 'tour-state': TOUR_DISMISSED,
			'daily-summaries': history,
			progress: { sessions: [], scaleProficiency: { major: proficiency, dorian: proficiency }, keyProgress: { C: { attempts: 12, averageScore: .85 }, G: { attempts: 4, averageScore: .7 } } }
		});
		await page.goto('/progress');
		const heading = page.getByRole('heading', { name: 'Progress', exact: true, level: 1 });
		await expect(page.getByText('Liner notes', { exact: true })).toBeVisible();
		await expect(heading.locator('.studio-period[aria-hidden="true"] svg')).toBeVisible();
		await expect(heading).toHaveCSS('color', theme === 'dark' ? 'rgb(245, 241, 232)' : 'rgb(23, 35, 52)');
		for (const width of [1440, 900, 390]) {
			await page.setViewportSize({ width, height: 1000 });
			await expect(page.getByRole('heading', { name: 'This Period', exact: true })).toBeVisible();
			const trend = await page.getByRole('region', { name: 'Tonal Mastery', exact: true }).boundingBox();
			const period = await page.getByRole('region', { name: 'This Period', exact: true }).boundingBox();
			expect(trend).not.toBeNull();
			expect(period).not.toBeNull();
			if (width > 1100) {
				expect(Math.abs(trend!.y - period!.y)).toBeLessThan(2);
				expect(period!.x).toBeGreaterThan(trend!.x + trend!.width);
			} else {
				expect(period!.y).toBeGreaterThan(trend!.y + trend!.height);
			}
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
			const calendar = await page.getByRole('img', { name: 'Practice calendar heatmap', exact: true }).boundingBox();
			expect(calendar!.width).toBeGreaterThanOrEqual(680);
			const legend = await page.getByText('Lick practice', { exact: true }).boundingBox();
			expect(legend!.x + legend!.width).toBeLessThanOrEqual(width);
			await page.screenshot({ path: testInfo.outputPath(`progress-${theme}-${width}.png`), fullPage: true });
		}
	});
}

test('empty Progress shows honest empty states and an Ear Training entry point', async ({ page }) => {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.goto('/progress');
	await expect(page.getByTestId('practice-time-total')).toHaveText(/0h\s+Practice Time/);
	await expect(page.getByText('No data for this period.')).toBeVisible();
	const period = page.getByRole('region', { name: 'This Period', exact: true });
	await expect(period.getByText('No sessions this week or last.')).toBeVisible();
	await period.getByRole('button', { name: 'Month', exact: true }).click();
	await expect(period.getByText('No sessions this month or last.')).toBeVisible();
	for (const [id, text] of [
		['practice-calendar', 'Each square is one day. The top half shows Lick Practice and the bottom half shows Ear Training. Stronger colour means more sessions.'],
		['key-scale-unlocks', 'Keys and scales unlock as your proficiency grows — each new one needs a set level in its prerequisite. Ear training draws its material from what you have unlocked.']
	]) {
		const hint = page.locator(`#${id} .tooltip-wrapper`);
		await hint.hover();
		await expect(hint.getByRole('tooltip').locator('.tooltip-text')).toHaveText(text);
	}
	await expect(page.getByRole('link', { name: 'Start Ear Training', exact: true })).toHaveAttribute('href', '/ear-training');
	await expect(page.getByRole('button', { name: /proficiency trend/ })).toHaveCount(0);
});
