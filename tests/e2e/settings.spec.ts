import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

test.describe('settings persistence', () => {
	test.beforeEach(async ({ page }) => {
		await seedOnboardedAnonymous(page);
	});

	test('groups tune defaults, tours and history in the settings column', async ({ page }) => {
		await page.goto('/settings');
		const sections = page.locator('.settings-main-bank > section');
		await expect(sections.locator('.studio-panel-heading h2')).toHaveText([
			'Your instrument', 'Rhythm & band', 'Key center highlighting in tunes', 'Ear Training', 'Help & data'
		]);
		await expect(page.getByRole('complementary', { name: 'Your setup' })).toHaveCount(0);
		const help = page.getByRole('region', { name: 'Help & data' });
		await expect(help.getByRole('link', { name: 'User guide' })).toHaveAttribute('href', '/docs');
		await help.getByText('Guided tours', { exact: true }).click();
		const welcome = help.locator('.utility-detail').filter({ hasText: 'Welcome to Mankunku' });
		await expect(welcome.getByRole('button', { name: 'Start tour' })).toBeVisible();
		await expect(help.getByRole('button', { name: 'Reset tour history' })).toBeVisible();
		await help.getByText('Practice history', { exact: true }).click();
		await help.getByRole('button', { name: 'Reset practice history' }).click();
		await expect(help.getByText(/deletes local practice recordings except saved Freestyle takes/)).toBeVisible();
		await help.getByRole('button', { name: 'Cancel' }).click();
		await expect(help.getByRole('button', { name: 'Reset practice history' })).toBeVisible();
	});

	test('locked choices explain their requirements without selecting them', async ({ page }) => {
		await page.goto('/settings');
		for (const name of ['Key center', 'Scale type']) {
			const bank = page.getByRole('radiogroup', { name, exact: true });
			const locked = bank.locator('[aria-disabled="true"]').first();
			await expect(bank.locator('[tabindex="0"]')).toHaveCount(1);
			await locked.press('ArrowLeft');
			await page.keyboard.press('ArrowRight');
			await expect(locked).toBeFocused();
			const status = bank.locator('+ [role="status"]');
			await expect(status).toHaveText((await locked.getAttribute('title'))!);
			await locked.press('Enter');
			await expect(locked).toHaveAttribute('aria-checked', 'false');
			await locked.blur();
			await expect(status).toHaveCount(0);
			await locked.dispatchEvent('click');
			await expect(status).toBeVisible();
		}
	});

	test('theme toggle persists across reload', async ({ page }) => {
		await page.goto('/settings');

		const themeGroup = page.getByRole('radiogroup', { name: 'Theme' });
		await expect(themeGroup).toBeVisible();
		await themeGroup.getByRole('radio', { name: 'Light' }).click();

		// applyTheme() toggles a `light` class on <html> (see settings.svelte.ts).
		await expect(page.locator('html')).toHaveClass(/light/);

		await page.reload();
		await expect(page.locator('html')).toHaveClass(/light/);

		// Restore so this isn't order-dependent.
		await page
			.getByRole('radiogroup', { name: 'Theme' })
			.getByRole('radio', { name: 'Dark' })
			.click();
		await expect(page.locator('html')).not.toHaveClass(/light/);
	});

	test('instrument change persists across reload', async ({ page }) => {
		await page.goto('/settings');

		// `exact: true` disambiguates from "Backing instrument" radiogroup.
		const instrumentGroup = page.getByRole('radiogroup', {
			name: 'Instrument',
			exact: true
		});
		await expect(instrumentGroup).toBeVisible();

		// Pick a different instrument than the seeded default (tenor-sax).
		await instrumentGroup.getByRole('radio', { name: /Alto/i }).first().click();

		await page.reload();

		const altoRadio = page
			.getByRole('radiogroup', { name: 'Instrument', exact: true })
			.getByRole('radio', { name: /Alto/i })
			.first();
		await expect(altoRadio).toHaveAttribute('aria-checked', 'true');
	});

	test('singers can choose a range by keyboard and keep it on a narrow phone', async ({ page }) => {
		await page.goto('/settings');
		await page.getByRole('radio', { name: /Concert Pitch/ }).click();
		await page.getByRole('radio', { name: 'Voice', exact: true }).click();
		const ranges = page.getByRole('radiogroup', { name: 'Vocal range' });
		await ranges.getByRole('radio', { name: /Soprano/ }).press('ArrowRight');
		await expect(ranges.getByRole('radio', { name: /Alto/ })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await page.reload();
		await expect(ranges.getByRole('radio', { checked: true })).toContainText('Tenor');
		const highest = page.getByRole('slider', { name: 'Highest note' });
		await expect(highest).toHaveAttribute('aria-valuetext', 'A4');
		for (const width of [1440, 320]) {
			await page.setViewportSize({ width, height: 900 });
			await page.evaluate(() => document.fonts.ready);
			const rows = await ranges.evaluate(group =>
				new Set(Array.from(group.children, pad => pad.getBoundingClientRect().top)).size);
			expect(rows).toBe(width === 320 ? 2 : 1);
			const labels = await page.locator('.settings-general-controls .console-engrave').evaluateAll(
				elements => elements.map(el => el.getBoundingClientRect().toJSON()));
			expect(labels).toHaveLength(3);
			expect(labels[0].right).toBeLessThan(labels[1].left);
			expect(labels[1].right).toBeLessThan(labels[2].left);
		}
	});

	test('Concert Pitch asks which C instrument before changing anything', async ({ page }) => {
		await page.goto('/settings');

		const instrumentGroup = page.getByRole('radiogroup', { name: 'Instrument', exact: true });
		const concertGroup = page.getByRole('radiogroup', { name: 'C instrument', exact: true });
		await expect(concertGroup).toHaveCount(0);

		await instrumentGroup.getByRole('radio', { name: /Concert Pitch/ }).click();

		// The follow-up is open and unanswered: no C instrument chosen, and the
		// seeded tenor is still the saved instrument.
		await expect(concertGroup).toBeVisible();
		await expect(concertGroup.getByRole('radio', { checked: true })).toHaveCount(0);
		await expect(concertGroup.getByRole('radio', { name: 'Piano' })).toHaveAttribute('tabindex', '0');
		await page.reload();
		await expect(
			page.getByRole('radiogroup', { name: 'Instrument', exact: true }).getByRole('radio', { name: /Tenor/ })
		).toHaveAttribute('aria-checked', 'true');

		await page.getByRole('radiogroup', { name: 'Instrument', exact: true })
			.getByRole('radio', { name: /Concert Pitch/ })
			.click();
		await concertGroup.getByRole('radio', { name: 'Guitar' }).click();
		await page.reload();

		await expect(
			page.getByRole('radiogroup', { name: 'Instrument', exact: true }).getByRole('radio', { name: /Concert Pitch/ })
		).toHaveAttribute('aria-checked', 'true');
		await expect(concertGroup.getByRole('radio', { name: 'Guitar' })).toHaveAttribute('aria-checked', 'true');
	});
});

// Layout is part of the control contract: switching the band off keeps the
// voice and level in place, preserves their values, and prevents input.
for (const width of [1440, 768, 390]) {
	test(`backing controls retain geometry and settings at ${width}px`, async ({
		page
	}) => {
		await seedOnboardedAnonymous(page);
		await page.setViewportSize({ width, height: 1000 });
		await page.goto('/settings');
		const section = page.getByRole('region', { name: 'Rhythm & band' });
		const backing = page.getByRole('switch', {
			name: 'Backing track',
			exact: true
		});
		const volume = page.getByRole('slider', {
			name: 'Backing track volume',
			exact: true
		});
		const organ = page
			.getByRole('radiogroup', { name: 'Backing instrument' })
			.getByRole('radio', { name: 'Organ' });
		await expect(volume).toBeVisible();
		await expect(volume).toBeDisabled();
		await expect(organ).toBeDisabled();
		const before = await section.boundingBox();
		await backing.click();
		await expect(volume).toBeEnabled();
		await organ.click();
		await volume.focus();
		await volume.press('Home');
		await volume.press('ArrowUp');
		await expect(volume).toHaveAttribute('aria-valuenow', '0.01');
		const enabled = await section.boundingBox();
		// Firefox's scrolled bounding boxes differ by ~0.00003px; keep the
		// invariant at hundredth-pixel precision, well below a visible shift.
		expect(enabled!.height).toBeCloseTo(before!.height, 2);
		await backing.click();
		await expect(volume).toBeDisabled();
		await expect(organ).toBeDisabled();
		expect((await section.boundingBox())!.height).toBeCloseTo(before!.height, 2);
		await backing.click();
		await expect(organ).toHaveAttribute('aria-checked', 'true');
		await expect(volume).toHaveAttribute('aria-valuenow', '0.01');
		await page.reload();
		await expect(organ).toHaveAttribute('aria-checked', 'true');
		await expect(volume).toHaveAttribute('aria-valuenow', '0.01');
		await expect(backing).toHaveAttribute('aria-checked', 'true');
		for (const theme of ['Light', 'Dark']) {
			await page
				.getByRole('radiogroup', { name: 'Theme' })
				.getByRole('radio', { name: theme })
				.click();
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth <= window.innerWidth
				)
			).toBe(true);
			const lit = await section.boundingBox();
			await backing.click();
			expect((await section.boundingBox())!.height).toBeCloseTo(lit!.height, 2);
			await backing.click();
		}
	});
}

test('console keyboard controls update the real setup and persist', async ({
	page
}) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/settings');
	const instruments = page.getByRole('radiogroup', {
		name: 'Instrument',
		exact: true
	});
	const selected = instruments.getByRole('radio', { checked: true });
	await selected.focus();
	await selected.press('End');
	await expect(
		instruments.getByRole('radio', { name: /Trumpet/ })
	).toHaveAttribute('aria-checked', 'true');
	await instruments.getByRole('radio', { name: /Trumpet/ }).press('Home');
	await expect(
		instruments.getByRole('radio', { name: /Concert Pitch/ })
	).toHaveAttribute('aria-checked', 'true');
	// Concert Pitch asks which C instrument; the answer is what persists.
	const concert = page.getByRole('radiogroup', { name: 'C instrument', exact: true });
	await concert.getByRole('radio', { name: 'Piano' }).press('Enter');
	await expect(concert.getByRole('radio', { name: 'Piano' })).toHaveAttribute('aria-checked', 'true');
	const tempo = page.getByRole('slider', { name: 'Default tempo' });
	await tempo.press('End');
	await tempo.press('ArrowUp');
	await expect(tempo).toHaveAttribute('aria-valuenow', '200');
	await tempo.press('Home');
	await tempo.press('ArrowDown');
	await expect(tempo).toHaveAttribute('aria-valuenow', '60');
	await tempo.press('PageUp');
	await expect(tempo).toHaveAttribute('aria-valuenow', '110');
	const swing = page.getByRole('slider', { name: 'Swing feel' });
	await swing.press('Home');
	await expect(swing).toContainText('50%');
	await expect(swing).toHaveAttribute('aria-valuetext', '50%');
	await swing.press('End');
	await expect(swing).toContainText('80%');
	await swing.press('ArrowDown');
	await expect(swing).toHaveAttribute('aria-valuenow', '0.79');
	await expect(swing).toHaveAttribute('aria-valuetext', '79%');
	const metro = page.getByRole('switch', { name: 'Metronome', exact: true });
	const level = page.getByRole('slider', { name: 'Click and count-in volume' });
	const rhythm = page.getByRole('region', { name: 'Rhythm & band' });
	const before = await rhythm.boundingBox();
	await metro.click();
	await expect(level).toBeVisible();
	await expect(level).toBeEnabled(); // Count-off remains independently controllable.
	expect((await rhythm.boundingBox())?.height).toBe(before?.height);
	await page.reload();
	await expect(tempo).toHaveAttribute('aria-valuenow', '110');
	await expect(swing).toHaveAttribute('aria-valuenow', '0.79');
	await expect(swing).toHaveAttribute('aria-valuetext', '79%');
	await expect(metro).toHaveAttribute('aria-checked', 'false');
	await expect(
		instruments.getByRole('radio', { name: /Concert Pitch/ })
	).toHaveAttribute('aria-checked', 'true');
	await expect(concert.getByRole('radio', { name: 'Piano' })).toHaveAttribute('aria-checked', 'true');
});

test('sound checks stay aligned and highlighting previews keep their columns', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.goto('/settings');
	const calibrate = page.getByRole('button', { name: 'Calibrate speakers' });
	const check = page.getByRole('button', { name: 'Check level of microphone' });
	await expect(calibrate).toBeDisabled();
	await expect(page.getByTestId('mic-level-check')).toHaveCSS('border-top-style', 'solid');
	await expect(calibrate).toHaveAccessibleDescription('Stay quiet during the 6-second hiss.');
	await expect(check).toHaveAccessibleDescription('Play your loudest notes.');
	await page.getByRole('switch', { name: 'Speaker bleed reduction' }).click();
	await expect(calibrate).toBeEnabled();
	const choices = page.locator('#settings-key-centers .hc-option');
	await expect(choices.locator('.hc-option-name')).toHaveText([
		'Chord stroke', 'Staff wash', 'Top strip', 'Full bar'
	]);
	await page.evaluate(() => document.fonts.ready);
	for (const width of [1280, 768, 390, 320]) {
		await page.setViewportSize({ width, height: 1000 });
		const [stroke, wash, strip, bar] = await choices.evaluateAll(labels =>
			labels.map(label => label.getBoundingClientRect().x)
		);
		expect(stroke).toBeLessThan(wash);
		expect(strip).toBeCloseTo(stroke);
		expect(bar).toBeCloseTo(wash);
		const speakerButton = await calibrate.boundingBox();
		const micButton = await check.boundingBox();
		const meter = await page.getByTestId('mic-meter').boundingBox();
		expect(speakerButton!.x).toBeCloseTo(micButton!.x);
		expect(speakerButton!.width).toBeCloseTo(micButton!.width);
		expect(meter!.x + meter!.width).toBeLessThan(micButton!.x);
		expect(micButton!.x + micButton!.width).toBeLessThanOrEqual(width);
	}
	const info = page.getByRole('button', { name: 'About Microphone level' });
	await info.focus();
	await expect(info).toHaveAccessibleDescription(/red lamp/);
	await info.press('Escape');
	await expect(page.getByRole('tooltip')).toHaveCount(0);
});
