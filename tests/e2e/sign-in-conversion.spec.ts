import { test, expect } from './fixtures/test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { test as authenticatedTest } from './fixtures/auth';

test('an anonymous campaign landing never loads the pixel', async ({ page }) => {
	let loads = 0;
	await page.route('https://bzrcdn.openai.com/**', route => { loads++; return route.abort(); });
	await page.goto('/?oppref=example-click', { waitUntil: 'networkidle' });
	expect(loads).toBe(0);
});

authenticatedTest('the verified registration measures once on the signed-in home', async ({ signedInPage: page, context, baseURL }) => {
	const requests: string[] = [];
	const commands: unknown[][] = [];
	await page.exposeFunction('observePixel', (...args: unknown[]) => commands.push(args));
	await page.route('https://bzrcdn.openai.com/sdk/oaiq.min.js', route => {
		requests.push(route.request().url());
		return route.fulfill({ contentType: 'application/javascript', body: 'window.oaiq = window.observePixel;' });
	});

	// The auth route tests verify which server responses create this marker.
	const eventId = '6419ad2b-0e34-48b1-92cc-0e1d48e30047';
	await page.route('**/api/ads/registration', route => route.fulfill({ json: eventId }));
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


authenticatedTest('a fabricated marker cannot load the SDK', async ({ signedInPage: page, context, baseURL }) => {
	let loads = 0;
	await page.route('https://bzrcdn.openai.com/**', route => { loads++; return route.abort(); });
	await context.addCookies([{ name: 'mankunku-sign-in-event', value: 'fabricated', url: baseURL! }]);
	const validation = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ads/registration');
	await page.goto('/', { waitUntil: 'networkidle' });
	expect(await (await validation).json()).toBeNull();
	expect(loads).toBe(0);
});
