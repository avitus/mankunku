import { test, expect } from './fixtures/test';
import { createStubCloud, installStubCloud, type Row } from './fixtures/stub-cloud';

const USER = { id: 'cccccccc-0000-4000-8000-000000000abc', email: 'settings@e2e.dev' };

function settingsRow(overrides: Row = {}): Row {
	return {
		user_id: USER.id,
		instrument_id: 'soprano-sax',
		default_tempo: 100,
		master_volume: 0.8,
		metronome_enabled: true,
		metronome_volume: 0.5,
		backing_track_enabled: false,
		backing_instrument: 'piano',
		backing_track_volume: 0.6,
		swing: 0.62,
		theme: 'dark',
		onboarding_complete: true,
		highest_note: null,
		...overrides
	};
}

test('fresh browser loads soprano and swing despite an edit while cloud settings are arriving', async ({ page, baseURL }) => {
	const cloud = createStubCloud();
	cloud.seedRow('user_profiles', { id: USER.id, display_name: 'Settings Test' });
	cloud.seedRow('user_settings', settingsRow());
	await installStubCloud(page.context(), cloud, USER, baseURL!);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	await page.route('**/rest/v1/user_settings?*', async (route) => {
		const request = route.request();
		if (request.method() === 'GET' && new URL(request.url()).searchParams.get('select') === '*') await gate;
		await route.fallback();
	});
	try {
		await page.goto('/settings');
		await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Light' }).click();
		release();
		const account = page.getByRole('region', { name: 'Account', exact: true });
		await expect(account).toContainText(USER.email);
		const header = page.locator('.studio-page-heading');
		await expect(header.getByRole('heading', { name: 'The control room', exact: true })).toBeVisible();
		await expect(header.locator('.studio-period[aria-hidden="true"] svg')).toBeVisible();
		await expect(header.locator('.studio-heading-plate, .studio-label, .studio-description, .studio-header-actions')).toHaveCount(0);
		await expect(page.locator('.studio-panel-number')).toHaveCount(0);
		await expect(page.getByRole('radio', { name: /Soprano Saxophone/ })).toHaveAttribute('aria-checked', 'true');
		await expect(page.getByRole('slider', { name: 'Swing feel' })).toHaveAttribute('aria-valuetext', '62%');
		await expect.poll(() => cloud.rows('user_settings')[0]).toMatchObject({
			instrument_id: 'soprano-sax', swing: 0.62, theme: 'light'
		});
		// Let the remaining hydration/auth requests settle before tearing down
		// the document; WebKit reports an aborted auth fetch as a page error.
		await page.waitForLoadState('networkidle');
		await page.reload();
		await expect(page.getByRole('radio', { name: /Soprano Saxophone/ })).toHaveAttribute('aria-checked', 'true');
		await expect(page.locator('html')).toHaveClass(/light/);
		await page.waitForLoadState('networkidle');
	} finally {
		release();
	}
});

test('a stale browser changing volume cannot overwrite another device’s instrument and swing', async ({ page, browser, baseURL }) => {
	const cloud = createStubCloud();
	cloud.seedRow('user_profiles', { id: USER.id, display_name: 'Settings Test' });
	cloud.seedRow('user_settings', settingsRow({ instrument_id: 'tenor-sax', swing: 0.5 }));
	await installStubCloud(page.context(), cloud, USER, baseURL!);
	await page.goto('/settings');
	await expect(page.getByRole('slider', { name: 'Swing feel' })).toHaveAttribute('aria-valuetext', '50%');
	await page.waitForLoadState('networkidle');

	// Another device has now saved the correct choices. This open browser still
	// has the earlier snapshot and must send only the setting it actually edits.
	Object.assign(cloud.rows('user_settings')[0], { instrument_id: 'soprano-sax', swing: 0.62 });
	await page.getByRole('slider', { name: 'Master volume', exact: true }).press('ArrowDown');
	// ArrowDown snaps the saved 0.8 amplitude to 91% fader travel (-2.16 dB).
	// The cloud still stores linear amplitude rather than the control position.
	await expect.poll(() => cloud.rows('user_settings')[0].master_volume).toBeCloseTo(10 ** (-2.16 / 20), 10);
	expect(cloud.rows('user_settings')[0]).toMatchObject({ instrument_id: 'soprano-sax', swing: 0.62 });

	const fresh = await browser.newContext({ baseURL });
	try {
		await installStubCloud(fresh, cloud, USER, baseURL!);
		const newPage = await fresh.newPage();
		const errors: string[] = [];
		newPage.on('pageerror', (error) => errors.push(error.message));
		newPage.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
		await newPage.goto('/settings');
		await expect(newPage.getByRole('radio', { name: /Soprano Saxophone/ })).toHaveAttribute('aria-checked', 'true');
		await expect(newPage.getByRole('slider', { name: 'Swing feel' })).toHaveAttribute('aria-valuetext', '62%');
		await expect(newPage.getByRole('slider', { name: 'Master volume', exact: true })).toHaveAttribute('aria-valuetext', '-2.2 dB');
		await newPage.waitForLoadState('networkidle');
		expect(errors).toEqual([]);
	} finally {
		await fresh.close();
	}
});

test('Voice ranges keep their own Highest adjustments across instruments and devices', async ({ page, browser, baseURL }) => {
	const cloud = createStubCloud();
	cloud.seedRow('user_profiles', { id: USER.id, display_name: 'Singer' });
	cloud.seedRow('user_settings', settingsRow({ instrument_id: 'voice', highest_note: 72 }));
	await installStubCloud(page.context(), cloud, USER, baseURL!);
	await page.goto('/settings');
	const ranges = page.getByRole('radiogroup', { name: 'Vocal range' });
	const highest = page.getByRole('slider', { name: 'Highest note' });
	await expect(highest).toHaveAttribute('aria-valuetext', 'C5');
	await expect(ranges.getByRole('radio', { checked: true })).toHaveCount(0);
	await page.waitForLoadState('networkidle');
	for (const [name, range] of [['Soprano', 'C4–C6'], ['Alto', 'G3–E5'], ['Tenor', 'C3–A4'], ['Bass', 'E2–E4']]) {
		await ranges.getByRole('radio', { name: new RegExp(name) }).click();
		await expect(ranges.getByRole('radio', { checked: true })).toContainText(range);
		await expect(highest).toHaveAttribute('aria-valuetext', range.split('–')[1]);
	}
	await highest.press('ArrowUp');
	await expect(highest).toHaveAttribute('aria-valuetext', 'F4');
	await ranges.getByRole('radio', { name: /Tenor/ }).click();
	await expect(highest).toHaveAttribute('aria-valuetext', 'A4');
	await ranges.getByRole('radio', { name: /Bass/ }).click();
	const concert = page.getByRole('radiogroup', { name: 'C instrument', exact: true });
	await concert.getByRole('radio', { name: 'Piano' }).click();
	await expect(ranges).toHaveCount(0);
	await expect(highest).toHaveAttribute('aria-valuetext', 'C6');
	await concert.getByRole('radio', { name: 'Voice' }).click();
	await expect(highest).toHaveAttribute('aria-valuetext', 'F4');
	await expect.poll(() => cloud.rows('user_settings')[0]).toMatchObject({
		instrument_id: 'voice', vocal_ranges: { selected: 'bass', highest: { bass: 65 } }
	});

	const fresh = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
	try {
		await installStubCloud(fresh, cloud, USER, baseURL!);
		const next = await fresh.newPage();
		// The automatic console guard watches the fixture's page only.
		const errors: string[] = [];
		next.on('pageerror', (error) => errors.push(error.message));
		next.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
		await next.goto('/settings');
		await expect(next.getByRole('radiogroup', { name: 'Vocal range' }).getByRole('radio', { checked: true })).toContainText('Bass');
		await expect(next.locator('.settings-instrument-bank')).toContainText('E2–F4');
		expect(await next.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		await next.waitForLoadState('networkidle');
		expect(errors).toEqual([]);
	} finally {
		await fresh.close();
	}
});
