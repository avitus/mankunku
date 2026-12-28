import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { holdBoundary } from './fixtures/hold-rate-boundary';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { createStubCloud, installStubCloud } from './fixtures/stub-cloud';

test('A late cloud scale change cannot move a closed answer to the new scale', async ({
	page, baseURL
}: { page: Page; baseURL: string | undefined }): Promise<void> => {
	requireRealtimeAudio(page);
	const user = { id: 'cccccccc-0000-4000-8000-000000000abc', email: 'scale@e2e.dev' };
	const cloud = createStubCloud();
	cloud.seedRow('user_profiles', { id: user.id, display_name: 'Scale Test' });
	cloud.seedRow('user_settings', {
		user_id: user.id, instrument_id: 'tenor-sax', onboarding_complete: true,
		default_tempo: 100, tonality_override: { key: 'C', scaleType: 'major' }
	});
	await installStubCloud(page.context(), cloud, user, baseURL!);
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, tonalityOverride: { key: 'C', scaleType: 'major-pentatonic' } },
		'tour-state': TOUR_DISMISSED
	});
	await holdBoundary(page, 'settings');
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	await page.route('**/rest/v1/user_settings?*', async route => {
		const request = route.request();
		if (request.method() === 'GET' && new URL(request.url()).searchParams.get('select') === '*') await gate;
		await route.fallback();
	});
	try {
		await page.goto('/ear-training');
		await expect(page.locator('.scale h2')).toHaveText('Major Pentatonic');
		await page.getByRole('button', { name: 'Start practice' }).click();
		await page.waitForFunction(() => sessionStorage.protectedScore === 'true', undefined, { timeout: 45000 });
		release();
		await page.waitForFunction(() => sessionStorage.duringWait != null);
		expect(await page.evaluate(() => sessionStorage.scaleAtVerdict)).toBe('Major');
		await expect.poll(() => page.evaluate(id =>
			JSON.parse(localStorage.getItem('mankunku:u:' + id + ':progress') ?? '{}').sessions?.[0]?.scaleType,
			user.id)).toBe('major-pentatonic');
		await page.waitForLoadState('networkidle');
	} finally {
		release();
	}
});
