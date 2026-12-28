import { readFileSync } from "node:fs";
import { test, expect } from "./fixtures/test";
import { createStubCloud, installStubCloud } from "./fixtures/stub-cloud";
import { seedOnboardedAnonymous } from "./fixtures/storage";

test('Changing artist and progression clears stale results and finds matching scores', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await page.setViewportSize({width:390,height:844});
	await page.goto('/lickbrowser');
	const artist = page.getByLabel('Artist', { exact: true });
	const progression = page.getByLabel('Progression', { exact: true });
	const results = page.locator('article');
	await expect(results.first().locator('.abcjs-note').first()).toBeVisible({ timeout: 30_000 });

	// The collection's Ornette Coleman solos have no major ii–V–I changes.
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await expect(page.getByRole('button', { name: 'Find licks' })).toHaveCount(0);
	await artist.selectOption('Ornette Coleman');
	await progression.selectOption('ii-V-I-major');
	await expect(page.getByRole('status').filter({ hasText: '0 matching excerpts' })).toBeVisible();
	await expect(page.getByText('No matching phrases.', { exact: false })).toBeVisible();
	await expect(results).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);

	await artist.selectOption('Art Pepper');
	await expect(results.first().getByRole('heading')).toContainText('Art Pepper');
	await expect(results.first().locator('.abcjs-note').first()).toBeVisible();
	await expect(results.filter({ hasNot: page.getByRole('heading', { name: /^Art Pepper — / }) })).toHaveCount(0);
	await expect(page.getByText('No matching phrases.', { exact: false })).toHaveCount(0);
});

test('Adding an excerpt creates a persistent personal lick and prevents duplicate copies',async({page})=>{
 await seedOnboardedAnonymous(page);
 const manifest = JSON.parse(readFileSync('.svelte-kit/output/client/.vite/manifest.json', 'utf8'));
 const chunk = manifest['node_modules/abcjs/index.js'].file;
 const requested = Promise.withResolvers<void>();
 const release = Promise.withResolvers<void>();
 await page.route(`**/${chunk}`, async route => {
  requested.resolve();
  await release.promise;
  await route.continue();
 });
 const first=page.locator('article').first();
 try {
  const collection = page.waitForResponse('**/data/weimar-licks.json');
  await page.goto('/lickbrowser', { waitUntil: 'domcontentloaded' });
  await Promise.all([requested.promise, collection.then(response => response.finished())]);
  await expect(page.getByRole('status').filter({ hasText: 'Loading collection' })).toHaveAttribute('data-waiting-for-notation', 'true');
  await expect(first).toHaveCount(0);
 } finally {
  release.resolve();
 }
 await expect(first.locator('.abcjs-note').first()).toBeVisible({timeout:30000});
 const name=await first.getByRole('heading').innerText();
 await first.getByRole('button',{name:'Add to My Licks',exact:true}).click();
 await expect(first.getByRole('button',{name:'In My Licks',exact:true})).toBeDisabled();
 const link = first.getByRole('link',{name:'View lick',exact:true});
 await expect(link).toHaveAttribute('href', /^\/licks\//);
 const href = await link.getAttribute('href');
 await page.reload();
 await expect(page.locator('article').first().getByRole('button',{name:'In My Licks',exact:true})).toBeDisabled({timeout:30000});
 await expect(first.locator('.abcjs-note').first()).toBeVisible();
 await expect(link).toHaveAttribute('href', href!);
 await link.click();
 await expect(page.locator('.ld-identity')).toContainText('Weimar Jazz Database');
 await expect(page.locator('.ld-identity')).not.toContainText('Recorded by you');
 await page.goto('/licks');
 await expect(page.getByText(name,{exact:false}).first()).toBeVisible({timeout:30000});
});

for (const [reference, count] of [['1-63', 11], ['1-96', 12]] as const) {
test(`WJD ${reference} engraves its eighth-note line`, async ({ page }) => {
  await seedOnboardedAnonymous(page);
  await page.goto('/lickbrowser');
  await expect(page.locator('article').first()).toBeVisible({ timeout: 30000 });
  await page.getByLabel(/^Artist/).selectOption('Art Pepper');
  await page.getByLabel('Progression', { exact: true }).selectOption('ii-V-I-major');
  const lick = page.locator('article').filter({ has: page.getByText(`WJD ${reference}`, { exact: true }) });
  for (let batch = 0; batch < 10 && await lick.count() === 0; batch++) {
    await page.getByRole('button', { name: 'Show more', exact: true }).click();
  }
  await expect(lick.locator('.abcjs-note')).toHaveCount(count);
  await expect(lick.locator('.abcjs-note.abcjs-d0-125')).toHaveCount(count);
  await lick.screenshot({ path: test.info().outputPath(`wjd-${reference}-eighths.png`) });
});
}

// CodeRabbit on #306: a signed-in device that mounts before its cloud licks
// arrive must not Steal a second copy of an excerpt the cloud already holds.
test('Adding waits for cloud hydration before checking for an earlier copy', async ({ page, baseURL }) => {
 await installStubCloud(page.context(), createStubCloud(), { id: 'aaaaaaaa-0000-4000-8000-000000000306', email: 'steal@e2e.dev' }, baseURL as string);
 await seedOnboardedAnonymous(page);
 let release!: () => void;
 const held = new Promise<void>(resolve => { release = resolve; });
 let requested = false;
 // A page route runs before the context's stub cloud; fallback hands it on.
 await page.route('**/rest/v1/user_licks**', async route => {
  if (route.request().method() === 'GET') {
   requested = true;
   await held;
  }
  await route.fallback();
 });
 try {
  await page.goto('/lickbrowser');
  const first = page.locator('article').first();
  await expect(first).toBeVisible({ timeout: 30000 });
  await expect.poll(() => requested).toBe(true);
  await expect(first.getByRole('button', { name: 'Add to My Licks', exact: true })).toBeDisabled();
 } finally {
  release();
 }
 await expect(page.locator('article').first().getByRole('button', { name: 'Add to My Licks', exact: true })).toBeEnabled();
});

test('A copy saved on another device reads In My Licks once its cloud licks arrive, even after a failed read', async ({ page, baseURL, browser }) => {
 const cloud = createStubCloud();
 const user = { id: 'aaaaaaaa-0000-4000-8000-000000000307', email: 'steal-twice@e2e.dev' };
 // Device A steals the first excerpt; the copy reaches the shared cloud.
 await installStubCloud(page.context(), cloud, user, baseURL as string);
 await seedOnboardedAnonymous(page);
 await page.goto('/lickbrowser');
 const firstA = page.locator('article').first();
 await expect(firstA).toBeVisible({ timeout: 30000 });
 const name = await firstA.getByRole('heading').innerText();
 await firstA.getByRole('button', { name: 'Add to My Licks', exact: true }).click();
 await expect(firstA.getByRole('button', { name: 'In My Licks', exact: true })).toBeDisabled();
 await expect.poll(() => cloud.rows('user_licks').some(row =>
  (row.tags as string[] | undefined)?.some(tag => tag.startsWith('wjazzd:'))), { timeout: 15000 }).toBe(true);

 // Device B: same account, nothing local, its cloud read held back.
 const contextB = await browser.newContext({ baseURL });
 const pageB = await contextB.newPage();
 const errors: string[] = [];
 pageB.on('console', msg => {
  if (msg.type() !== 'error') return;
  // The browser reports each read the test refuses; that one resource only.
  if (msg.location().url.includes('/rest/v1/user_licks') && msg.text().includes('500')) return;
  errors.push(`${msg.text()} (${msg.location().url})`);
 });
 pageB.on('pageerror', err => errors.push(err.message));
 try {
  await installStubCloud(contextB, cloud, user, baseURL as string);
  await seedOnboardedAnonymous(pageB);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  // hold → the read is pending; fail → it errors; pass → the stub cloud answers.
  let mode: 'hold' | 'fail' | 'pass' = 'hold';
  await pageB.route('**/rest/v1/user_licks**', async route => {
   if (route.request().method() === 'GET') {
    requested = true;
    if (mode === 'hold') await held;
    if (mode === 'fail') {
     await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'unavailable' }) });
     return;
    }
   }
   await route.fallback();
  });
  await pageB.goto('/lickbrowser');
  const firstB = pageB.locator('article').first();
  await expect(firstB).toBeVisible({ timeout: 30000 });
  await expect(firstB.getByRole('heading')).toHaveText(name);
  await expect.poll(() => requested).toBe(true);
  await expect(firstB.getByRole('button', { name: 'Add to My Licks', exact: true })).toBeDisabled();
  // The read fails: Steal stays paused rather than trusting an empty local book.
  mode = 'fail';
  release();
  await expect(pageB.getByRole('alert').filter({ hasText: 'Adding licks is paused' })).toBeVisible();
  await expect(firstB.getByRole('button', { name: 'Add to My Licks', exact: true })).toBeDisabled();
  // The cloud recovers: a retry finds device A's copy.
  mode = 'pass';
  await pageB.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(firstB.getByRole('button', { name: 'In My Licks', exact: true })).toBeDisabled();
  await expect(pageB.getByRole('alert').filter({ hasText: 'Adding licks is paused' })).toHaveCount(0);
  expect(cloud.rows('user_licks').filter(row => !row.deleted_at)).toHaveLength(1);
  expect(errors, errors.join('\n')).toEqual([]);
 } finally {
  await contextB.close();
 }
});

// The quarter-triplet crossing ii -> V must split into tied glyphs. The
// original defect put 4 1/3 beats in ii and 3 2/3 in V with false dotted glyphs.
test('WJD 325-49 renders its barline tie and mixed triplets', async ({ page }) => {
  await seedOnboardedAnonymous(page);
  await page.goto('/lickbrowser');
  await expect(page.locator('article').first()).toBeVisible({ timeout: 30000 });
  await page.getByLabel(/^Artist/).selectOption('Miles Davis');
  const lick = page.locator('article').filter({ has: page.getByText('WJD 325-49', { exact: true }) });
  for (let batch = 0; batch < 20 && await lick.count() === 0; batch++) {
    await page.getByRole('button', { name: 'Show more', exact: true }).click();
  }
  await expect(lick.locator('.abcjs-note')).toHaveCount(22);
  await expect(lick.locator('.abcjs-triplet')).toHaveCount(3);
  await expect(lick.locator('.abcjs-slur')).toHaveCount(1);
  await lick.screenshot({ path: test.info().outputPath('wjd-325-49-corrected.png') });
});
