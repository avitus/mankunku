import { test, expect } from './fixtures/auth';
import {
	seedOnboardedAnonymous,
	seedUserLicks,
	seedTunes,
	seedStorage,
	SAMPLE_USER_LICKS,
	SAMPLE_USER_TUNES,
	SETTINGS_ONBOARDED,
	TOUR_DISMISSED
} from './fixtures/storage';

for (const count of [40, 100]) {
	test(`Licks keeps ${count} phrases reachable through paging, search, views and practice filters`, async ({
		page
	}) => {
		await seedOnboardedAnonymous(page);
		const licks = Array.from({ length: count }, (_, index) => ({
			...(SAMPLE_USER_LICKS[0] as Record<string, unknown>),
			id: `studio-lick-${index}`,
			name: `Studio Phrase ${String(index).padStart(3, '0')}`
		}));
		await seedUserLicks(page, licks);
		await seedStorage(page, {
			'user-lick-tags': Object.fromEntries(
				licks.map((lick, index) => [
					lick.id,
					index < 10 ? ['practice', 'prog:ii-V-I-major'] : index < 15 ? ['practice'] : []
				])
			)
		});
		await page.goto('/licks');
		const titles = page.locator('.library-records h3');
		const paging = page.getByRole('navigation', {
			name: 'Top licks pagination'
		});
		await expect(titles).toHaveCount(20);
		const seen = new Set<string>();
		for (let index = 0; index < count / 20; index++) {
			for (const title of await titles.allTextContents()) seen.add(title);
			if (index < count / 20 - 1) await paging.getByRole('button', { name: 'Next page' }).click();
		}
		expect(seen.size).toBe(count);
		await expect(paging.getByRole('button', { name: 'Next page' })).toBeDisabled();
		await page
			.getByLabel('Search by name or tag')
			.fill(`Studio Phrase ${String(count - 1).padStart(3, '0')}`);
		await expect(titles).toHaveCount(1);
		await expect(paging).toHaveCount(0);
		await expect(page.getByLabel('Licks per page')).toHaveCount(0);
		await page.getByLabel('Search by name or tag').fill('');
		await page.getByLabel('Licks per page').selectOption('40');
		await expect(titles).toHaveCount(40);
		await page.getByRole('button', { name: 'Cards', exact: true }).click();
		await expect(page.locator('.library-cards')).toHaveCount(3);
		await page.getByRole('button', { name: 'Compact', exact: true }).click();
		await page
			.getByRole('group', { name: 'Collection filters' })
			.getByRole('button', { name: /^Practice set/ })
			.click();
		await expect(titles).toHaveCount(10);
		await page.locator('.library-entry summary').first().click();
		await page.getByRole('button', { name: 'Remove from practice set', exact: true }).click();
		await expect(titles).toHaveCount(9);
		await page
			.getByRole('group', { name: 'Collection filters' })
			.getByRole('button', { name: /^All licks/ })
			.click();
		await page.getByLabel('Licks per page').selectOption({ label: 'All' });
		await expect(titles).toHaveCount(count);
		await page.getByLabel('Filter by progression').selectOption('ii-V-I-major');
		await expect(titles).toHaveCount(10);
	});
}

test('Lick controls align across views and keep practice removal in More actions', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedUserLicks(page);
	const adopted = { ...(SAMPLE_USER_LICKS[0] as object), id: 'adopted', name: 'Adopted line' };
	await seedStorage(page, {
		'community-adopted-payloads': [adopted],
		'user-lick-tags': { adopted: ['practice', 'prog:ii-V-I-major'] },
		'lick-practice-progress': {
			adopted: { C: { currentTempo: 108, lastPracticedAt: 1, passCount: 1 } }
		}
	});
	await page.goto('/licks');
	const entry = page.locator('.library-entry').filter({ hasText: adopted.name });
	const more = entry.getByLabel('More actions for Adopted line');
	const remove = entry.getByRole('button', { name: 'Remove from practice set' });
	const add = entry.getByRole('button', { name: 'Add to practice set', exact: true });
	await expect(entry.getByText('108 BPM')).toBeVisible();

	for (const width of [1200, 768, 390]) {
		await page.setViewportSize({ width, height: 900 });
		for (const view of ['Compact', 'Cards']) {
			await page.getByRole('button', { name: view, exact: true }).click();
			const playBox = await entry.getByRole('button', { name: 'Play', exact: true }).boundingBox();
			const moreBox = await more.boundingBox();
			expect(playBox).toBeTruthy();
			expect(moreBox).toBeTruthy();
			expect(Math.abs(playBox!.y - moreBox!.y)).toBeLessThanOrEqual(1);
			expect(moreBox!.x).toBeGreaterThanOrEqual(playBox!.x + playBox!.width);
			if (view === 'Compact') {
				const edges = await page.locator('.library-entry .tempo').evaluateAll(elements =>
					elements.map(el => el.getBoundingClientRect().right)
				);
				expect(edges).toHaveLength(3);
				expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1);
			}
			await expect(remove).toBeHidden();
			const closedHeight = await entry.evaluate(el => el.getBoundingClientRect().height);
			await more.focus();
			await more.press('Enter');
			await expect(remove).toBeVisible();
			expect(await entry.evaluate(el => el.getBoundingClientRect().height)).toBe(closedHeight);
			await expect(entry.getByRole('button', { name: 'Remove from My Licks' })).toBeVisible();
			await remove.focus();
			await remove.press('Escape');
			await expect(remove).toBeHidden();
			await expect(more).toBeFocused();
		}
	}
	await more.click();
	await page.getByRole('heading', { name: 'My Licks', exact: true }).click();
	await expect(remove).toBeHidden();
	await more.click();
	await remove.click();
	await expect(add).toBeVisible();
	await add.click();
	await expect(page.locator('[data-tour="practice-set"]')).toContainText(adopted.name);
	await expect(remove).toBeHidden();
});

test('Tunes keeps a large book searchable without catalog metadata and preserves detail links', async ({
	page
}) => {
	await seedOnboardedAnonymous(page);
	// 98 of the player's own + the two curated tunes = 100.
	await seedTunes(
		page,
		Array.from({ length: 98 }, (_, index) => ({
			...(SAMPLE_USER_TUNES[0] as Record<string, unknown>),
			id: `studio-tune-${index}`,
			title: `Studio Tune ${String(index).padStart(3, '0')}`
		}))
	);
	await page.goto('/tunes');
	const rows = page.locator('.library-tune-card');
	await expect(rows).toHaveCount(20);
	const paging = page.getByRole('navigation', { name: 'Bottom tunes pagination' });
	await paging.getByRole('button', { name: 'Next page' }).click();
	await page.getByLabel('Search tunes').fill('Studio Tune 096');
	await expect(rows).toHaveCount(1);
	await expect(paging).toHaveCount(0);
	await expect(rows.first()).not.toContainText(/Key of|\d+ bars|4\/4/);
	await page.getByLabel('Search tunes').fill('');
	await page.getByLabel('Tunes per page').selectOption({ label: 'All' });
	await expect(rows).toHaveCount(100);
	await page.getByRole('group', { name: 'Collection filters' }).getByRole('button', { name: /^Curated/ }).click();
	await expect(rows).toHaveCount(2);
	await page.getByLabel('Tune view').selectOption('cards');
	await expect(page.locator('.library-cards .library-tune-card')).toHaveCount(2);
	await page.getByRole('link', { name: 'Open Rhythm Changes' }).click();
	await expect(page).toHaveURL(/\/tunes\/rhythm-changes$/);
});

for (const width of [1440, 768, 390]) {
	test(`Studio pages fit ${width}px in both themes`, async ({ page }, testInfo) => {
		await seedOnboardedAnonymous(page);
		await seedUserLicks(page);
		await seedTunes(page);
		await page.setViewportSize({ width, height: 1000 });
		for (const theme of ['Light', 'Dark']) {
			await page.goto('/settings');
			await page
				.getByRole('radiogroup', { name: 'Theme' })
				.getByRole('radio', { name: theme })
				.click();
			for (const route of ['/', '/licks', '/tunes', '/lick-practice']) {
				await page.goto(route);
				await expect(page.locator('.studio-desk')).toBeVisible();
				if (process.env.STUDIO_SCREENSHOTS)
					await page.screenshot({
						path: testInfo.outputPath(`${route.replaceAll('/', '') || 'landing'}-${theme}.png`),
						fullPage: true,
						animations: 'disabled'
					});
				expect(
					await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
					`${route} at ${width}px in ${theme}`
				).toBe(true);
			}
		}
	});
}

test('Practice setup keeps one duration dial with launch guidance across modes', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/lick-practice');
	const time = page.getByRole('slider', { name: 'Practice time' });
	await expect(time).toHaveCount(1);
	await time.press('Home');
	await time.press('ArrowUp');
	await expect(time).toHaveAttribute('aria-valuetext', '4 min');
	const launch = page.getByRole('region', { name: 'Start practice' });
	await expect(launch.getByRole('slider', { name: 'Practice time' })).toHaveAttribute('aria-valuetext', '4 min');
	await expect(launch).toContainText('0 licks in this session');
	await expect(launch.getByRole('button', { name: 'Start Daily Practice', exact: true })).toBeDisabled();
	await expect(launch).toContainText('No licks tagged for practice yet.');
	await page.getByRole('radio', { name: /Focused Session/ }).click();
	await expect(time).toHaveCount(1);
	await expect(time).toHaveAttribute('aria-valuetext', '4 min');
	await page.getByRole('radio', { name: 'Bossa Nova', exact: true }).click();
	await expect(page.getByRole('radio', { name: 'Bossa Nova', exact: true })).toHaveAttribute('aria-checked', 'true');
	await page.getByRole('radio', { name: /Deep Practice/ }).click();
	await expect(time).toHaveCount(0);
	await expect(launch).toContainText('Open-ended practice');
	await expect(launch.getByRole('button', { name: 'Start Drill', exact: true })).toBeDisabled();
});

for (const width of [1440, 768, 390]) {
	test(`Signed-in Home fits ${width}px in both themes`, async ({
		signedInPage: page
	}, testInfo) => {
		await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
		await seedUserLicks(page);
		await page.setViewportSize({ width, height: 1000 });
		await page.goto('/settings');
		for (const theme of ['Light', 'Dark']) {
			if (theme === 'Dark') await page.goBack();
			await page
				.getByRole('radiogroup', { name: 'Theme' })
				.getByRole('radio', { name: theme })
				.click();
			await page.getByRole('link', { name: 'MANKUNKU', exact: true }).click();
			await expect(page).toHaveURL('/');
			await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('light'))).toBe(theme === 'Light');
			await expect(page.getByRole('heading', { name: 'Lick Practice', exact: true })).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
			).toBe(true);
			if (process.env.STUDIO_SCREENSHOTS)
				await page.screenshot({
					path: testInfo.outputPath(`home-${theme}.png`),
					fullPage: true,
					animations: 'disabled'
				});
		}
	});
}
