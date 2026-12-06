import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

test('open the exchange from the desk and listen before revealing the notes', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/musicality');
	await page.getByRole('link', { name: /Play the four-note exchange/ }).click();
	const desk = page.getByRole('region', { name: 'The four-note exchange' });
	await expect(desk.getByRole('button', { name: 'Listen', exact: true })).toBeVisible();
	await expect(desk.getByText('Reveal what the band heard')).toHaveCount(0);
	for (const width of [1280, 768, 360]) {
		await page.setViewportSize({ width, height: 800 });
		const fits = await desk.evaluate(el => {
			const bounds = el.getBoundingClientRect();
			return bounds.left >= 0 && bounds.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
		});
		expect(fits).toBe(true);
		await expect(desk.getByRole('button', { name: 'Change the rhythm' })).toBeVisible();
	}
	await desk.getByText('Try it with your horn').click();
	await expect(desk.getByRole('button', { name: 'Record with microphone' })).toBeVisible();
	await page.getByRole('link', { name: 'Back to listening' }).click();
	await expect(page.getByTestId('listening-tune')).toBeVisible();
});
