import type { Locator, Page, TestInfo } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, seedUserLicks, SAMPLE_USER_LICKS } from './fixtures/storage';

/**
 * /lick-practice setup page — exercises the empty practice-set state
 * without starting a real session (which requires audio + tagged licks).
 * Basic route rendering is covered by smoke.spec.ts; the full session flow
 * (start → round → scored report) by lick-practice-session.spec.ts.
 */

test.describe('lick-practice setup', () => {
	test.beforeEach(async ({ page }: { page: Page }): Promise<void> => {
		await seedOnboardedAnonymous(page);
	});

	test('shows tag-some-licks guidance when no licks are tagged', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/lick-practice');
		// Keep the entry action discoverable, with guidance explaining why it is disabled.
		await expect(page.getByRole('button', { name: 'Start Daily Practice', exact: true })).toBeDisabled();
		await expect(
			page.locator('main').getByText('No licks tagged for practice yet.').first()
		).toBeVisible();
		// Page should point users at the library to tag their first lick.
		// Scope to <main> so the assertion proves the empty-state guidance link
		// renders — an unscoped /licks/i locator would match the global nav's
		// "Licks" link and pass even with the guidance missing.
		await expect(
			page.locator('main').getByRole('link', { name: /browse your licks/i })
		).toBeVisible();
	});
	test('An empty drill has one library action in the picker', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/lick-practice');
		await page.getByRole('radio', { name: /Deep Practice/ }).click();
		const main = page.locator('main');
		await expect(main.getByText('Your practice set is empty.')).toBeVisible();
		const link = main.locator('a[href="/licks"]');
		await expect(link).toHaveText('Choose a lick');
		const launch = main.getByRole('region', { name: 'Start practice' });
		await expect(launch.getByRole('button', { name: 'Start Drill' })).toBeDisabled();
		await expect(launch.locator('a, p, h2')).toHaveCount(0);
	});

	test('Deep Practice recognises practice tags on the lick itself', async ({ page }: { page: Page }): Promise<void> => {
		await seedUserLicks(page, [{
			...(SAMPLE_USER_LICKS[0] as Record<string, unknown>),
			tags: ['practice']
		}]);
		await page.goto('/lick-practice');
		await page.getByRole('radio', { name: /Deep Practice/ }).click();
		await expect(page.getByText('Your practice set is empty.')).toHaveCount(0);
		await page.getByRole('button', { name: /Test Bebop Line/ }).click();
		await expect(page.getByRole('button', { name: 'Start Drill' })).toBeEnabled();
	});

	test('Setup help describes the active keys, backing and tempo rule', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/lick-practice');
		const help = async (label: string): Promise<Locator> => {
			const control = page.locator('main .console-engrave').filter({ hasText: label });
			await control.locator('.tooltip-wrapper').hover();
			return control.getByRole('tooltip').locator('.tooltip-text');
		};
		await expect(await help('Mode')).toHaveText('Continuous plays the lick once, then you play through the unlocked keys without stopping. In Call & Response, listen and then play in each unlocked key.');
		await page.getByRole('radio', { name: /Focused Session/ }).click();
		await expect(await help('Chord Progression')).toHaveText('Choose the chords the band will play behind each lick.');
		await page.getByRole('radio', { name: /Tricks Drill/ }).click();
		await page.getByRole('radio', { name: 'Triad Pairs', exact: true }).click();
		await expect(await help('Tempo Bump')).toHaveText('Each time you clear the rotation, the tempo increases by this percentage, rounded up to a whole BPM.');
	});

	test('Tricks explains locked pairs and shows the shared tempo control', async ({ page }: { page: Page }): Promise<void> => {
		await page.goto('/lick-practice');
		await page.getByRole('radio', { name: /Tricks Drill/ }).click();
		await page.getByRole('radio', { name: 'Triad Pairs', exact: true }).click();
		const locked = page.getByRole('radio', { name: 'Major + minor a whole step apart (C·D-) Locked' });
		await expect(locked).toBeDisabled();
		await expect(locked).toHaveAttribute('title', 'Locked. Complete 3 passes of Major pair a whole step apart (C·D) to unlock this pair.');
		await page.getByText('Locked pairs', { exact: true }).click();
		await expect(page.getByText('Complete 3 passes of Major pair a whole step apart (C·D) to unlock this pair.')).toBeVisible();
		await expect(page.getByText('Tempo increases are saved for this variant.')).toBeVisible();
		await expect(page.getByRole('slider', { name: 'Tempo bump per cleared rotation' })).toBeVisible();
	});
});

async function seedPracticeSet(page: Page): Promise<void> {
	await seedOnboardedAnonymous(page);
	const licks = Array.from({ length: 12 }, (_, index) => ({
		...(SAMPLE_USER_LICKS[0] as Record<string, unknown>),
		id: `e2e-duration-${index}`, name: `Duration lick ${index + 1}`
	}));
	await seedUserLicks(page, licks);
	await seedStorage(page, {
		'user-lick-tags': Object.fromEntries(licks.map(lick => [lick.id, ['practice', 'prog:ii-V-I-major']]))
	});
}

test('Duration controls the queued count beside Start and keeps its value across session choices', async ({ page }: { page: Page }): Promise<void> => {
	await seedPracticeSet(page);
	await page.goto('/lick-practice');
	const launch = page.getByRole('region', { name: 'Start practice' });
	const duration = launch.getByRole('slider', { name: 'Practice time' });
	const count = launch.locator('[aria-live="polite"]');
	await expect(page.getByRole('radiogroup', { name: 'Session type' }).getByRole('radio')).toHaveText([
		'Daily Practice Licks from your practice set', 'Deep Practice Master one lick',
		'Focused Session One progression at a time', 'Tricks Drill a melodic device'
	], { useInnerText: false });
	await expect(launch.getByRole('button', { name: 'Start Daily Practice', exact: true })).toBeEnabled();
	await expect(launch.locator('h2, p')).toHaveCount(0);
	await expect(launch.getByRole('button')).not.toContainText('→');
	await expect(page.getByText(/A little of everything/)).toHaveCount(0);
	await duration.focus();
	await page.keyboard.press('End');
	await expect(count).toHaveText('12 licks in this session');
	await page.keyboard.press('Home');
	await expect(duration).toHaveAttribute('aria-valuenow', '3');
	await expect.poll(async () => Number((await count.innerText()).match(/\d+/)?.[0])).toBeLessThan(12);
	await expect(count).toContainText('licks in this session');
	await page.getByRole('radio', { name: /Focused Session/ }).click();
	await expect(duration).toHaveAttribute('aria-valuenow', '3');
	await expect(launch.getByRole('button', { name: 'Start Session', exact: true })).toBeEnabled();
	await page.getByRole('radio', { name: /Deep Practice/ }).click();
	await expect(page.getByRole('slider', { name: 'Practice time' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Start Drill', exact: true })).toBeDisabled();
	await page.getByRole('radio', { name: /Daily Practice/ }).click();
	await expect(duration).toHaveAttribute('aria-valuenow', '3');
	await page.reload();
	await expect(duration).toHaveAttribute('aria-valuenow', '3');
	await expect(page.locator('[aria-label="Backing style"]')).toBeVisible();
	await expect(page.locator('[aria-label="Practice mode"]')).toBeVisible();
	await expect(launch).not.toContainText(/of playing|may finish before the time budget/);
});

for (const width of [1200, 390, 320]) {
	test(`Practice launch fits ${width}px`, async ({ page }: { page: Page }, testInfo: TestInfo): Promise<void> => {
		await seedPracticeSet(page);
		await page.setViewportSize({ width, height: 1000 });
		await page.goto('/lick-practice');
		const launch = page.getByRole('region', { name: 'Start practice' });
		await expect.poll((): Promise<boolean> => page.evaluate((): boolean => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await expect(launch.getByRole('button', { name: 'Start Daily Practice', exact: true })).toBeEnabled();
		type Pad = { row: number; label: number; detail: number };
		const rows = await page.getByRole('radiogroup', { name: 'Session type' })
			.getByRole('radio').evaluateAll((pads: Element[]): Pad[] => pads.map((pad: Element): Pad => ({
				row: pad.getBoundingClientRect().top,
				label: pad.querySelector('.pad-label')!.getBoundingClientRect().top,
				detail: pad.querySelector('.pad-sublabel')!.getBoundingClientRect().top
			})));
		expect(rows).toHaveLength(4);
		// Session buttons occupy four columns on desktop and two below 701px.
		const columns = width > 700 ? 4 : 2;
		for (let i = 0; i < rows.length; i += columns) {
			for (const peer of rows.slice(i + 1, i + columns)) expect(peer).toEqual(rows[i]);
		}
		if (columns === 2) expect(rows[2].row).toBeGreaterThan(rows[0].row);
		const offset = await launch.locator('.launch-go').evaluate((go: Element): number => {
			const button = go.querySelector('button')!.getBoundingClientRect();
			const area = go.getBoundingClientRect();
			return Math.abs(button.left + button.width / 2 - area.left - area.width / 2);
		});
		expect(offset).toBeLessThan(1);
		await page.screenshot({ path: testInfo.outputPath(`setup-${width}.png`), fullPage: true });
	});
}
