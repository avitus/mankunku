import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedStorage, SETTINGS_ONBOARDED } from './fixtures/storage';

test.describe('docs reading desk', () => {
	test.beforeEach(async ({ page }) => {
		await seedOnboardedAnonymous(page);
		await page.route('**/api/chat', async route => {
			if (route.request().method() === 'GET') return route.fulfill({ json: { configured: true } });
			await route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"delta","text":"Start with a comfortable tempo."}\n\ndata: {"type":"done"}\n\n' });
		});
	});

	test('searches the guide index, shows an empty state, and follows the selected guide', async ({ page }) => {
		await page.goto('/docs');
		await expect(page.getByRole('heading', { name: /^documentation$/i })).toBeVisible();
		const search = page.getByRole('searchbox', { name: 'Search guide titles and descriptions' });
		const index = page.getByRole('navigation', { name: 'Documentation', exact: true });
		await search.fill('scoring');
		await expect(index.getByRole('link')).toHaveCount(1);
		await expect(index.getByRole('link', { name: 'How Scoring Works' })).toBeVisible();
		await search.fill('no matching guide');
		await expect(page.getByRole('status')).toContainText('No guides match');
		await page.getByRole('button', { name: 'Clear search' }).click();
		await expect(index.getByRole('link')).toHaveCount(18);
		await search.fill('daily key');
		await index.getByRole('link', { name: 'The Daily Key' }).click();
		await expect(page).toHaveURL(/\/docs\/architecture\/tonality-system$/);
		await expect(search).toHaveValue('');
	});

	test('the start card opens the getting-started guide', async ({ page }) => {
		await page.goto('/docs');
		await page.locator('.docs-start').getByRole('link', { name: 'Welcome', exact: true }).click();
		await expect(page).toHaveURL(/\/docs\/getting-started$/);
		await expect(page.getByRole('heading', { name: /welcome to mankunku/i })).toBeVisible();
	});

	test('practice guides name the visible tune modes and distinguish the two pass rules', async ({ page }) => {
		const article = page.locator('.docs-article');
		for (const slug of ['getting-started', 'tunes', 'tune-practice']) {
			await page.goto('/docs/' + slug);
			await expect(article).toContainText('Automatic licks, Play for points or Freestyle');
		}
		await expect(article).toContainText('choose Practice this spot. The footer then shows Practice 1 selected spot');
		await page.goto('/docs/architecture/scoring-algorithm');
		await expect(article).toContainText('pitch counts for 60% of your score and rhythm for 40%');
		await expect(article).toContainText('Trick drills score how closely you follow the pattern (70%) and your rhythm (30%)');
		await expect(article).toContainText('On Side A, a score of 70% or higher advances you');
		await expect(article).toContainText(/Side B.*90% and up, 75–89%, under 75%/s);
	});

	test('article anchors and sequential guides stay navigable', async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 1000 });
		await page.goto('/docs/getting-started');
		const contents = page.getByRole('navigation', { name: 'On this page', exact: true });
		await contents.getByRole('link', { name: 'Your first session' }).click();
		await expect(page).toHaveURL(/#your-first-session$/);
		await expect(page.getByRole('heading', { name: 'Your first session', exact: true })).toBeInViewport();
		await page.getByRole('navigation', { name: 'More guides' }).getByRole('link', { name: /Next guide/ }).click();
		await expect(page).toHaveURL(/\/docs\/user-guide$/);
		await expect(page.getByRole('heading', { name: 'How to Practice', exact: true, level: 1 })).toBeVisible();
		await page.getByRole('navigation', { name: 'More guides' }).getByRole('link', { name: /Previous guide/ }).click();
		await expect(page).toHaveURL(/\/docs\/getting-started$/);
	});

	test('mobile guide navigation closes on selection and contents links work', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto('/docs');
		await expect(page.getByRole('navigation', { name: 'Documentation', exact: true })).toBeHidden();
		await page.getByRole('button', { name: 'Browse guides' }).click();
		await page.getByRole('navigation', { name: 'Documentation', exact: true }).getByRole('link', { name: 'Glossary', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Browse guides' })).toHaveAttribute('aria-expanded', 'false');
		await page.locator('.docs-mobile-contents summary').click();
		const contents = page.getByRole('navigation', { name: 'Article sections', exact: true });
		const first = contents.getByRole('link').first();
		const href = await first.getAttribute('href');
		await first.click();
		await expect(page).toHaveURL(new RegExp(`${href}$`));
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
	});

	test('assistant is keyboard contained, receives page context, and retains its conversation', async ({ page }) => {
		await page.goto('/docs/architecture/scoring-algorithm');
		await page.getByRole('button', { name: 'Ask AI' }).click();
		const dialog = page.getByRole('dialog', { name: 'Ask AI' });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Close assistant' })).toBeFocused();
		await page.getByRole('textbox', { name: 'Your question' }).fill('How should I start?');
		const request = page.waitForRequest(req => req.url().endsWith('/api/chat') && req.method() === 'POST');
		await dialog.getByRole('button', { name: 'Send', exact: true }).click();
		expect((await request).postDataJSON()).toMatchObject({ pageSlug: 'architecture/scoring-algorithm', message: 'How should I start?' });
		await expect(dialog).toContainText('Start with a comfortable tempo.');
		await page.keyboard.press('Escape');
		await expect(dialog).not.toBeVisible();
		await expect(page.getByRole('button', { name: 'Ask AI' })).toBeFocused();
		await page.getByRole('navigation', { name: 'Documentation', exact: true }).getByRole('link', { name: 'Welcome', exact: true }).click();
		await page.getByRole('button', { name: 'Ask AI' }).click();
		await expect(dialog).toContainText('Start with a comfortable tempo.');
		await dialog.getByRole('button', { name: 'Close assistant' }).click();
	});

	test('unavailable assistant keeps readable guidance and disabled input', async ({ page }) => {
		await page.unroute('**/api/chat');
		await page.route('**/api/chat', route => route.fulfill({ json: { configured: false } }));
		await page.goto('/docs');
		await page.getByRole('button', { name: 'Ask AI' }).click();
		await expect(page.getByRole('dialog')).toContainText('You can still browse all of the guides.');
		const dialog = page.getByRole('dialog', { name: 'Ask AI' });
		await expect(dialog.locator('.suggestion-btn')).toHaveCount(0);
		await dialog.getByRole('link', { name: 'All guides' }).click();
		await expect(dialog).not.toBeVisible();
	});

	test('assistant renders untrusted markdown safely and keeps guide links usable', async ({ page }) => {
		const answer = [
			'Here is a safe answer.',
			'<script>window.__unsafeDocs = true</script>',
			'<p onclick="window.__unsafeDocs = true">Click this text</p>',
			'<a href="javascript:window.__unsafeDocs=true">Unsafe link</a>',
			'```html\n<img src=x onerror="window.__unsafeDocs=true">\n```',
			'[Welcome](/docs/getting-started)'
		].join('\n\n');
		await page.route('**/api/chat', route => route.fulfill(
			route.request().method() === 'GET'
				? { json: { configured: true } }
				: { contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'delta', text: answer })}\n\ndata: {"type":"done"}\n\n` }
		));
		await page.goto('/docs');
		await page.getByRole('button', { name: 'Ask AI' }).click();
		const dialog = page.getByRole('dialog', { name: 'Ask AI' });
		await dialog.getByRole('textbox', { name: 'Your question' }).fill('Show the welcome guide');
		await dialog.getByRole('button', { name: 'Send', exact: true }).click();
		await expect(dialog).toContainText('Here is a safe answer.');
		await expect(dialog.locator('script, [onclick], [onerror], a[href^="javascript:"]')).toHaveCount(0);
		await expect(dialog.locator('pre code')).toContainText('<img src=x');
		await dialog.getByText('Click this text', { exact: true }).click();
		expect(await page.evaluate(() => '__unsafeDocs' in window)).toBe(false);
		await dialog.getByRole('link', { name: 'Welcome', exact: true }).click();
		await expect(page).toHaveURL(/\/docs\/getting-started$/);
	});
});

test('light theme keeps article and reference tables within the mobile page', async ({ page }) => {
	await seedStorage(page, { settings: { ...SETTINGS_ONBOARDED, theme: 'light' } });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/docs/reference/scale-and-lick-catalog');
	await expect(page.locator('html')).toHaveClass(/light/);
	await expect(page.locator('.docs-article')).toBeVisible();
	await expect(page.locator('.docs-table-wrap').first()).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
