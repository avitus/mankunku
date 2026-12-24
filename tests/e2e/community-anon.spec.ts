import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

for (const book of ['licks', 'tunes']) {
	test(`Community ${book} sends a signed-out visitor to the sign-in form`, async ({ page }: { page: Page }): Promise<void> => {
		await seedOnboardedAnonymous(page);
		await page.goto(`/${book}/community`);
		const main = page.getByRole('main');
		await expect(main.getByRole('heading', { name: new RegExp(`^Community ${book}$`, 'i') })).toBeVisible();
		await expect(main.getByText(`Sign in to browse community ${book}.`)).toBeVisible();
		await expect(main.getByRole('searchbox')).toHaveCount(0);

		// The global nav also has a sign-in link. Exercise the one in the gate.
		await main.getByRole('link', { name: 'Sign in', exact: true }).click();
		await expect(page).toHaveURL('/auth');
		await expect(main.getByLabel('Email')).toBeVisible();
	});
}
