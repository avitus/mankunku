import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

for (const path of ['/licks/editor', '/tunes/editor', '/licks/record']) {
	test(`${path} supports exact tempo entry, cancellation and the weighted drag`, async ({ page }) => {
		await seedOnboardedAnonymous(page);
		await page.setViewportSize({ width: 390, height: 844 });
		if (path === '/licks/editor') await page.goto('/licks/editor');
		else if (path === '/tunes/editor') await page.goto('/tunes/editor');
		else await page.goto('/licks/record');
		const slider = page.getByRole('slider', { name: 'Tempo' });
		const field = page.getByRole('spinbutton', { name: 'Tempo' });
		await slider.press('Enter');
		await field.fill('123');
		await field.press('Enter');
		await expect(slider).toBeFocused();
		await expect(slider).toHaveAttribute('aria-valuenow', '123');
		await slider.click();
		await field.fill('99');
		await field.press('Escape');
		await expect(slider).toHaveAttribute('aria-valuenow', '123');
		await slider.press('Home');
		await expect(slider).toHaveAttribute('aria-valuenow', '40');
		await slider.hover();
		await page.mouse.down();
		const box = (await slider.boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 14);
		await page.mouse.up();
		await expect(field).toBeHidden();
		await expect(slider).toHaveAttribute('aria-valuenow', '45');
		if (path === '/tunes/editor') {
			const swing = page.getByRole('switch', { name: 'Swing' });
			await expect(swing).toBeEnabled();
			await page.getByRole('switch', { name: 'Backing track' }).click();
			await expect(swing).toBeDisabled();
			await expect(page.getByRole('switch', { name: 'Show key centers' })).toBeVisible();
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
	});
}
