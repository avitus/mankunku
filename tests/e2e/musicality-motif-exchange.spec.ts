import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

test('loads the four marked exchange bars on the familiar listening desk', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/musicality');
	await page.getByTestId('listening-tune').selectOption('blues-four-note-exchange');
	const score = page.getByTestId('listening-score');
	const labels = score.locator('text[data-marker-id^="listening-cue-"]');
	for (const width of [1440, 1280, 768, 360]) {
		await page.setViewportSize({ width, height: 800 });
		await expect(labels).toHaveText(['Sax call', 'Piano answer', 'Sax repeats', 'Bass answer']);
		for (const bar of [2, 3, 4, 5]) {
			await expect(score.locator('rect[data-marker-id="listening-cue-' + bar + '"]').first()).toBeVisible();
		}
		const withinBars = await labels.evaluateAll(elements => elements.every(label => {
			const bar = label.parentElement!.querySelector('rect[data-marker-id="' + label.getAttribute('data-marker-id') + '"]')!;
			const text = label.getBoundingClientRect(), bounds = bar.getBoundingClientRect();
			return text.width > 0 && text.left >= bounds.left - 1 && text.right <= bounds.right + 1;
		}));
		expect(withinBars).toBe(true);
		await expect(page.getByTestId('listening-play')).toBeEnabled();
	}
	await expect(page.getByRole('button', { name: 'Compare exact echo' })).toBeHidden();
	await page.getByText('Listening notes & take export').click();
	await expect(page.getByRole('button', { name: 'Change the rhythm' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Record with microphone' })).toBeVisible();
	await expect(page.getByText('Reveal what the band heard')).toHaveCount(0);
	await page.getByTestId('listening-tune').selectOption('ls-mankunku-blues');
	await expect(labels).toHaveCount(0);
	await page.goto('/musicality#four-note-exchange');
	await expect(labels).toHaveCount(4);
});
