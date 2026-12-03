import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installStubCloud, createStubCloud } from './fixtures/stub-cloud';

test('an anonymous landing preserves the click without loading the pixel', async ({ page, context }) => {
	let loads = 0;
	await page.route('https://bzrcdn.openai.com/**', route => { loads++; return route.abort(); });
	await page.goto('/?oppref=example-click', { waitUntil: 'networkidle' });
	const click = (await context.cookies()).find(cookie => cookie.name === 'mankunku-ad-click');
	expect(click).toMatchObject({ value: 'example-click', path: '/auth', httpOnly: true });
	expect(loads).toBe(0);
});

test('the new-account marker measures once on the signed-in home', async ({ page, context, baseURL }) => {
	const requests: string[] = [];
	const commands: unknown[][] = [];
	await page.exposeFunction('observePixel', (...args: unknown[]) => commands.push(args));
	await page.route('https://bzrcdn.openai.com/sdk/oaiq.min.js', route => {
		requests.push(route.request().url());
		return route.fulfill({ contentType: 'application/javascript', body: 'window.oaiq = window.observePixel;' });
	});

	// The auth route tests verify which server responses create this marker.
	const eventId = '6419ad2b-0e34-48b1-92cc-0e1d48e30047';
	await installStubCloud(context, createStubCloud(), { id: 'aaaaaaaa-0000-4000-8000-000000000abc', email: 'player@example.com' }, baseURL!);
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await context.addCookies([{ name: 'mankunku-sign-in-event', value: eventId, url: baseURL! }]);
	await page.goto('/?oppref=example-click', { waitUntil: 'networkidle' });
	await expect.poll(() => commands).toEqual([
		['init', { pixelId: 'Td5PN1FMz8Lhxn6UamCgNb', debug: true }],
		['measure', 'registration_completed', { type: 'customer_action' }, { event_id: eventId }]
	]);
	await page.waitForLoadState('networkidle');
	await page.reload({ waitUntil: 'networkidle' });
	expect(requests).toHaveLength(1);
	expect(commands).toHaveLength(2);
});
