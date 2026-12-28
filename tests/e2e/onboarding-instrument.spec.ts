import { test, expect } from './fixtures/test';
import type { Page } from '@playwright/test';
import { installAudioMock } from './fixtures/audio';
import { createStubCloud, installStubCloud } from './fixtures/stub-cloud';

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

async function chooseHorn(page: Page) {
	const overlay = page.getByTestId('onboarding-overlay');
	await expect(overlay.getByRole('heading', { name: 'Choose your instrument' })).toBeVisible();
	await expect(overlay).toContainText('This sets your written pitch and playing range.');
	await overlay.getByRole('button', { name: /Tenor Saxophone/ }).click();
	await expect(overlay).toContainText('Mankunku needs microphone access to score your pitch and rhythm.');
	return overlay;
}

function trackState(page: Page) {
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

async function openSavedProgress(page: Page, baseURL: string) {
	const user = { id: 'aaaaaaaa-0000-4000-8000-000000000abc', email: 'setup@e2e.dev' };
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
