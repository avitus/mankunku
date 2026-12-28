import { test, expect } from './fixtures/test';
import type { Locator, Page } from '@playwright/test';
import { installAudioMock } from './fixtures/audio';
import { broadcastTokenRefresh, createStubCloud, installStubCloud } from './fixtures/stub-cloud';

/**
 * Onboarding's instrument step: the transposing horns are one tap, and
 * "Concert Pitch" asks a follow-up — which C instrument — before moving on.
 * Runs with NO storage seeding, the state a first-time visitor arrives in.
 */
test.describe('onboarding instrument step', () => {
	test('Concert Pitch asks which C instrument, and saves the answer', async ({ page }) => {
		await page.goto('/ear-training');
		const overlay = page.getByTestId('onboarding-overlay');
		await expect(overlay).toBeVisible();

		await overlay.getByTestId('onboarding-concert-pitch').click();
		const choices = overlay.getByTestId('onboarding-concert-instruments');
		await expect(overlay.getByRole('heading', { name: 'Which instrument?' })).toBeVisible();
		for (const name of ['Piano', 'Guitar', 'Bass', 'Trombone', 'Flute', 'Vibraphone', 'Violin', 'Voice', 'Other']) {
			await expect(choices.getByRole('button', { name, exact: true })).toBeVisible();
		}

		await choices.getByRole('button', { name: 'Trombone', exact: true }).click();
		await expect(overlay.getByRole('heading', { name: 'Microphone Access' })).toBeVisible();

		const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:settings') ?? '{}'));
		expect(saved.instrumentId).toBe('trombone');
	});

	test('Back returns from the follow-up to the instrument list', async ({ page }) => {
		await page.goto('/ear-training');
		const overlay = page.getByTestId('onboarding-overlay');
		await overlay.getByTestId('onboarding-concert-pitch').click();
		await overlay.getByRole('button', { name: 'Back' }).click();
		await expect(overlay.getByRole('button', { name: /Tenor Saxophone/ })).toBeVisible();
	});
});
const activity = '/lick-practice?from=setup';
const scoringOff = 'Scoring is off until you allow microphone access.';

/** Move from the initial instrument choice to the microphone step. */
async function chooseHorn(page: Page): Promise<Locator> {
	const overlay = page.getByTestId('onboarding-overlay');
	await expect(overlay.getByRole('heading', { name: 'Choose your instrument' })).toBeVisible();
	await expect(overlay).toContainText('This sets your written pitch and playing range.');
	await overlay.getByRole('button', { name: /Tenor Saxophone/ }).click();
	await expect(overlay).toContainText('Mankunku needs microphone access to score your pitch and rhythm.');
	return overlay;
}

/** Read the first permission probe even after the overlay closes. */
function trackState(page: Page): Promise<MediaStreamTrackState | undefined> {
	return page.evaluate(() =>
		(window as unknown as { __mockMicTracks: MediaStreamTrack[] }).__mockMicTracks[0]?.readyState);
}

test('Granting access releases the probe and resumes the original activity directly', async ({ page }) => {
	await installAudioMock(page, { trackMicrophoneStreams: true });
	await page.goto(activity);
	const overlay = await chooseHorn(page);
	await overlay.getByRole('button', { name: 'Allow Microphone' }).click();
	await expect(overlay).toHaveCount(0);
	await expect(page).toHaveURL(activity);
	await expect.poll(() => trackState(page)).toBe('ended');
	await page.reload();
	await expect(page.locator('[data-hydrated="true"]').first()).toBeAttached();
	await expect(overlay).toHaveCount(0);
});

test('Skipping a pending request keeps Continue available even if permission arrives late', async ({ page }) => {
	await installAudioMock(page, { trackMicrophoneStreams: true, delayMicrophonePermission: true });
	await page.goto(activity);
	const overlay = await chooseHorn(page);
	await overlay.getByRole('button', { name: 'Allow Microphone' }).click();
	await page.waitForFunction(() => (window as unknown as { __mockMicPending: boolean }).__mockMicPending);
	await overlay.getByRole('button', { name: 'Skip for now' }).click();
	await page.evaluate(() => (window as unknown as { __releaseMockMic: () => void }).__releaseMockMic());
	await expect.poll(() => trackState(page)).toBe('ended');
	await expect(overlay.getByRole('heading', { name: scoringOff })).toBeVisible();
	await expect(overlay).not.toContainText('site settings');
	await overlay.getByRole('button', { name: 'Continue' }).click();
	await expect(overlay).toHaveCount(0);
	await expect(page).toHaveURL(activity);
});

test('Denied access explains browser settings and offers Home', async ({ page }) => {
	await page.addInitScript(() => {
		MediaDevices.prototype.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
	});
	await page.goto(activity);
	const overlay = await chooseHorn(page);
	await overlay.getByRole('button', { name: 'Allow Microphone' }).click();
	await expect(overlay.getByRole('heading', { name: scoringOff })).toBeVisible();
	await expect(overlay).toContainText('Allow microphone access for Mankunku in your browser’s site settings.');
	await overlay.getByRole('link', { name: 'Home', exact: true }).click();
	await expect(page).toHaveURL('/');
});

const returningUser = { id: 'aaaaaaaa-0000-4000-8000-000000000abc', email: 'setup@e2e.dev' };

/** Seed a returning player whose cloud history triggers the restore step. */
async function openSavedProgress(page: Page, baseURL: string): Promise<Locator> {
	const user = returningUser;
	const cloud = createStubCloud();
	cloud.seedRow('user_progress', {
		user_id: user.id, adaptive_state: { difficultyLevel: 1 }, category_progress: {}, key_progress: {},
		total_practice_time: 60, streak_days: 1, last_practice_date: '2026-12-01'
	});
	cloud.seedRow('session_results', {
		id: 'saved-session', user_id: user.id, timestamp: Date.now(), key: 'C', overall: 85, note_results: []
	});
	await installStubCloud(page.context(), cloud, user, baseURL);
	await page.goto(activity);
	const overlay = page.getByTestId('onboarding-overlay');
	await expect(overlay.getByRole('heading', { name: 'Restore your practice data?' })).toBeVisible();
	await expect(overlay).toContainText('We found saved progress from another device.');
	await expect(overlay.getByRole('button', { name: 'Restore My Progress' })).toBeVisible();
	await expect(overlay.getByRole('button', { name: 'Start Fresh Instead' })).toBeVisible();
	return overlay;
}

test('Restore returns a signed-in player to their activity', async ({ page, baseURL }) => {
	const overlay = await openSavedProgress(page, baseURL!);
	await overlay.getByRole('button', { name: 'Restore My Progress' }).click();
	await expect(overlay).toHaveCount(0);
	await expect(page).toHaveURL(activity);
	await expect(page.getByRole('heading', { name: 'Lick Practice', level: 1 })).toBeVisible();
});

test('Returning players can start fresh and skip the microphone', async ({ page, baseURL }) => {
	const overlay = await openSavedProgress(page, baseURL!);
	await overlay.getByRole('button', { name: 'Start Fresh Instead' }).click();
	await chooseHorn(page);
	await overlay.getByRole('button', { name: 'Skip for now' }).click();
	await expect(overlay.getByRole('heading', { name: scoringOff })).toBeVisible();
	await expect(overlay.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute('href', '/');
	await overlay.getByRole('button', { name: 'Continue' }).click();
	await expect(overlay).toHaveCount(0);
	await expect(page).toHaveURL(activity);
});

test('A fresh Allow after Skip ignores the previous permission result', async ({ page, baseURL }: { page: Page; baseURL: string | undefined }): Promise<void> => {
	await installAudioMock(page, { trackMicrophoneStreams: true });
	const overlay = await openSavedProgress(page, baseURL!);
	await page.evaluate(() => {
		const grant = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		let visit = 0;
		MediaDevices.prototype.getUserMedia = async (): Promise<MediaStream> => {
			const current = ++visit;
			sessionStorage.request = String(current);
			await new Promise<void>(resolve => window.addEventListener('answer-' + current, () => resolve(), { once: true }));
			if (current === 1) throw new DOMException('Denied', 'NotAllowedError');
			return grant({ audio: true });
		};
	});
	for (const visit of [1, 2]) {
		await overlay.getByRole('button', { name: 'Start Fresh Instead' }).click();
		await chooseHorn(page);
		await overlay.getByRole('button', { name: 'Allow Microphone' }).click();
		await expect.poll(() => page.evaluate(() => Number(sessionStorage.request))).toBe(visit);
		if (visit === 1) {
			await overlay.getByRole('button', { name: 'Skip for now' }).click();
			await broadcastTokenRefresh(page, returningUser);
		}
	}
	await page.evaluate(() => window.dispatchEvent(new Event('answer-1')));
	await expect(overlay.getByRole('button', { name: /Requesting/ })).toBeDisabled();
	await page.evaluate(() => window.dispatchEvent(new Event('answer-2')));
	await expect(overlay).toHaveCount(0);
	await expect.poll(() => trackState(page)).toBe('ended');
});

for (const saved of [true, false]) {
	test(`A microphone grant waits for a refreshed cloud check with ${saved ? 'saved' : 'no'} progress`, async ({
		page, baseURL
	}: { page: Page; baseURL: string | undefined }): Promise<void> => {
		await installAudioMock(page, { trackMicrophoneStreams: true, delayMicrophonePermission: true });
		const overlay = await openSavedProgress(page, baseURL!);
		await overlay.getByRole('button', { name: 'Start Fresh Instead' }).click();
		await chooseHorn(page);
		await overlay.getByRole('button', { name: 'Allow Microphone' }).click();
		await page.waitForFunction(() => (window as unknown as { __mockMicPending: boolean }).__mockMicPending);

		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		await page.route('**/rest/v1/user_progress?*', async route => {
			if (route.request().method() !== 'GET') return route.fallback();
			await gate;
			if (saved) return route.fallback();
			await route.fulfill({ json: [] });
		});
		try {
			await broadcastTokenRefresh(page, returningUser);
			const checking = overlay.getByText('Checking for existing data...');
			await expect(checking).toBeVisible();
			await page.evaluate(() => (window as unknown as { __releaseMockMic: () => void }).__releaseMockMic());
			await expect.poll(() => trackState(page)).toBe('ended');
			await expect(checking).toBeVisible();
		} finally {
			release();
		}
		if (saved) await expect(overlay.getByRole('heading', { name: 'Restore your practice data?' })).toBeVisible();
		else await expect(overlay).toHaveCount(0);
		await page.waitForLoadState('networkidle');
	});
}
