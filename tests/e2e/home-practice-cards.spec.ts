import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/auth';
import { seedStorage, seedUserLicks, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';

const onboarded = { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED };
const tags = { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] };

test('First visit keeps the two practice choices and links an empty set to the library', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedStorage(page, onboarded);
	await page.goto('/');
	const ear = page.locator('#home-ear');
	const licks = page.locator('#home-vocabulary');
	await expect(page.locator('.studio-panel-number')).toHaveText(['A', 'B']);
	await expect(ear).toContainText('Listen to a phrase, then play it back by ear.');
	await expect(ear.getByRole('link', { name: 'Open Ear Training', exact: true })).toHaveAttribute('href', '/ear-training');
	await expect(licks).toContainText('Your practice set is empty.');
	await expect(licks.getByRole('link', { name: 'Choose a lick', exact: true })).toHaveAttribute('href', '/licks');
	await expect(licks).not.toContainText('Practice licks from your set');
	const library = page.getByRole('region', { name: 'Library', exact: true });
	await expect(library.getByRole('heading')).toHaveCount(0);
	await expect(library.locator('strong')).toHaveText(['Licks', 'Tricks', 'Tunes', 'Scales']);
	await expect(library.locator('small')).toHaveText(['Enclosures and triad pairs']);
	await expect(page.locator('.home-bottom a')).toHaveText(['Settings', 'Docs']);
	await ear.locator('.tooltip-wrapper').hover();
	await expect(ear.getByRole('tooltip')).toContainText('Once you unlock seven combinations');
	await licks.locator('.tooltip-wrapper').hover();
	await expect(licks.getByRole('tooltip')).toContainText('In My Licks, choose Add to practice set on a lick.');
});

test('A new practice set shows its first-session instructions and setup link', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedUserLicks(page);
	await seedStorage(page, { ...onboarded, 'user-lick-tags': tags });
	await page.goto('/');
	const licks = page.locator('#home-vocabulary');
	await expect(licks).toContainText('Practice licks from your set in the keys you’ve unlocked.');
	await expect(licks.getByRole('link', { name: 'Set up Lick Practice', exact: true })).toHaveAttribute('href', '/lick-practice');
});

test('Changing the practice set keeps the two activities’ histories separate', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedUserLicks(page);
	await seedStorage(page, {
		...onboarded,
		'user-lick-tags': tags,
		'lick-practice-progress': {
			'e2e-user-lick-blues': { C: { currentTempo: 110, lastPracticedAt: Date.now(), passCount: 3, rollingScore: 0.9 } }
		},
		progress: { sessions: [{ source: 'lick-practice', key: 'F', overall: 0.98, timestamp: Date.now() }] }
	});
	await page.goto('/');
	await expect(page.locator('#home-ear')).toContainText('Listen to a phrase, then play it back by ear.');
	const licks = page.locator('#home-vocabulary');
	await expect(licks).toContainText('1 lick ready');
	await expect(licks).not.toContainText('Practice licks from your set');
	await expect(licks).not.toContainText('110 BPM');
});

test('Returning players see their own latest result for each activity', async ({ signedInPage: page }: { signedInPage: Page }): Promise<void> => {
	await seedUserLicks(page);
	await seedStorage(page, {
		...onboarded,
		'user-lick-tags': tags,
		'lick-practice-progress': {
			'e2e-user-lick-bebop': { C: { currentTempo: 117, lastPracticedAt: Date.now(), passCount: 5, rollingScore: 0.95 } }
		},
		progress: { sessions: [
			{ source: 'lick-practice', key: 'F', overall: 0.98, timestamp: Date.now() },
			{ key: 'C', overall: 0.81, timestamp: Date.now() - 60000 }
		] }
	});
	await page.goto('/');
	const ear = page.locator('#home-ear');
	const licks = page.locator('#home-vocabulary');
	await expect(ear).toContainText('Last: D · 81%');
	await expect(ear).not.toContainText('Tonal Mastery');
	await expect(ear).not.toContainText('Listen to a phrase');
	await expect(licks).toContainText('Best 117 BPM');
	await expect(licks).toContainText('Last: Today');
	await expect(licks).not.toContainText('Practice licks from your set');
});
