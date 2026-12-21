import { readFile } from 'node:fs/promises';
import { CURRENT_MUSICALITY_RELEASE } from '../../src/lib/musicality/release';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

test.beforeEach(async ({ page }) => {
 await seedOnboardedAnonymous(page);
 await stubCdnInstrumentSamples(page);
});

test('explains an invalid detailed tempo on the compact desk', async ({ page }) => {
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-tempo').fill('241');
 await page.getByRole('link', { name: 'Back to listening' }).click();
 await expect(page.getByTestId('listening-play')).toBeDisabled();
 await expect(page.getByRole('status').filter({ hasText: '40 to 240 BPM' })).toBeVisible();
});

test('shows a real score beside factual band insights with a release and compact assessment controls', async ({ page }, testInfo) => {
 await page.setViewportSize({width:1440,height:1000});
 await page.goto('/musicality?view=studio');
 await expect(page.getByTestId('musicality-release')).toContainText(CURRENT_MUSICALITY_RELEASE.version);
 await expect(page.getByTestId('listening-release-focus')).toContainText('Bossa pickup and answer');
 await expect(page.getByTestId('musicality-engine-revision')).toHaveText(/^[a-f0-9]{8}$/);
 await expect(page.getByTestId('listening-score').locator('svg').first()).toBeVisible();
 await expect(page.getByTestId('musician-piano')).toContainText('Waiting for the first bar');
 await expect(page.getByText('Three players.',{exact:false})).toHaveCount(0);
 await expect(page.getByText('The shared intention',{exact:true})).toBeVisible();
 await expect(page.getByTestId('listening-ending').locator('option')).toHaveText(['Keep groove to the end','Hold & release']);
 await expect(page.getByTestId('listening-arc')).toBeVisible();
 await expect(page.getByTestId('listening-arc-description')).toContainText('Nominal planned energy:');
 await expect(page.getByTestId('listening-arc-pass')).toHaveText(['Head in','Solo 1','Solo 2','Head out']);
 await expect(page.getByTestId('listening-arc-position')).toHaveText('Whole tune');
 await expect(page.getByTestId('listening-arc-marker')).toHaveCount(0);
 await expect(page.getByTestId('listening-arc-curve')).toBeVisible();
 await expect(page.getByTestId('listening-release-focus')).toBeVisible();
 await expect(page.getByTestId('listening-arc-curve')).toBeVisible();
 const intention=await page.locator('.intention').boundingBox();
 const panel=await page.locator('.score-panel').boundingBox();
 expect(Math.abs(intention!.y-panel!.y)).toBeLessThan(2);
 const score=await page.getByTestId('listening-score').boundingBox();
 const insights=await page.getByRole('region',{name:'The shared intention',exact:true}).boundingBox();
 expect(score!.x+score!.width).toBeLessThan(insights!.x);
 const mixer = page.getByTestId('listening-mixer');
 const narrative = page.locator('.musicians');
 const assertMixBelowNarrative = async () => {
  const [cards, controls] = await Promise.all([narrative.boundingBox(), mixer.boundingBox()]);
  expect(controls!.y).toBeGreaterThanOrEqual(cards!.y + cards!.height);
 };
 await assertMixBelowNarrative();
 await expect(page.getByText('No invented commentary.', {exact:false})).toHaveCount(0);
 await expect(page.getByText('Hear each part clearly.', {exact:false})).toHaveCount(0);
 await expect(page.getByText('Structural intention, not measured loudness.', {exact:true})).toHaveCount(0);
 await expect(page.getByRole('slider', {name:'Bass volume'})).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('desktop.png'),fullPage:true});
 await page.getByTestId('listening-key').selectOption('F');
 await expect(page.getByTestId('listening-score')).toHaveAttribute('data-key','F');
 await page.setViewportSize({width:390,height:844});
 await expect(page.getByTestId('listening-play')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 const sheet = await page.getByTestId('listening-score-sheet').boundingBox();
 expect(sheet!.width).toBeGreaterThanOrEqual(650);
 const scroll = page.getByTestId('listening-score-scroll');
 expect(await scroll.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
 await scroll.focus();
 await scroll.press('ArrowRight');
 await expect.poll(()=>scroll.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
 await assertMixBelowNarrative();
 await page.screenshot({path:testInfo.outputPath('mobile.png'),fullPage:true});
});

test('pins actual sounding decisions, saves release-labelled feedback and preserves it after reload', async ({ page }) => {
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-tempo').fill('240');
 requireRealtimeAudio(page);
 await page.getByTestId('listening-play').click();
 await expect.poll(async()=>Number(await page.getByTestId('listening-position').getAttribute('data-bar-index'))).toBeGreaterThanOrEqual(1);
 await page.getByTestId('listening-pin').click();
 const pinned=await page.getByTestId('musician-piano').getAttribute('data-bar-index');
 await page.waitForTimeout(1500);
 await expect(page.getByTestId('musician-piano')).toHaveAttribute('data-bar-index',pinned!);
 await expect(page.getByTestId('listening-arc')).toHaveAttribute('data-bar-index',pinned!);
 await expect(page.getByTestId('listening-arc-position')).toContainText('Review · Bar');
 await page.getByRole('link',{name:'Back to listening'}).click();
 await expect.poll(async()=>Number(await page.getByTestId('listening-arc').getAttribute('data-bar-index'))).toBeGreaterThan(Number(pinned));
 await page.goBack();
 await page.getByTestId('listening-follow').click();
 await expect.poll(async()=>Number(await page.getByTestId('musician-piano').getAttribute('data-bar-index'))).toBeGreaterThan(Number(pinned));
 await page.getByRole('button',{name:'Mark moment',exact:true}).click();
 await page.getByLabel('Note for marked moment 1',{exact:true}).fill('The piano leaves useful space.');
 await page.getByTestId('listening-stop').click();
 await page.getByLabel('Your verdict',{exact:true}).selectOption('promising');
 await page.getByTestId('listening-save-feedback').click();
 await expect(page.getByRole('status').filter({hasText:'Feedback saved'})).toBeVisible();
 const downloaded=page.waitForEvent('download');
 await page.getByTestId('listening-export').click();
 const evidence=JSON.parse(await readFile((await(await downloaded).path())!,'utf8'));
 expect(evidence.playback.musicalityRelease).toEqual(CURRENT_MUSICALITY_RELEASE);
 expect(evidence.marks[0].note).toBe('The piano leaves useful space.');
 expect(evidence.feedback.verdict).toBe('promising');
 expect(evidence.completion).toBe('partial');
 await page.reload();
 await page.getByRole('button',{name:/Saved feedback/}).click();
 await expect(page.getByTestId('listening-feedback-archive')).toContainText(CURRENT_MUSICALITY_RELEASE.version);
 await expect(page.getByTestId('listening-feedback-archive')).toContainText('The piano leaves useful space.');
 await expect(page.getByTestId('listening-feedback-archive')).toContainText('Partial');
 const summaryDownloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export feedback',exact:true}).click();
 const summary=JSON.parse(await readFile((await(await summaryDownloaded).path())!,'utf8'));
 expect(summary.musicalityRelease).toEqual(evidence.playback.musicalityRelease);
 expect(summary.settings).toMatchObject({phraseId:evidence.playback.params.phrase.id,
  tempo:240,swing:evidence.playback.params.swing,volume:evidence.playback.params.volume,
  mix:evidence.playback.params.mix,ending:'continue',instrument:'piano'});
 expect(summary.marks).toEqual(evidence.marks);
});

test('keeps the current curated catalog within the unchanged full-tune listening budget', async ({ page }) => {
 await page.goto('/musicality?view=studio');
 const picker = page.getByTestId('listening-tune');
 await expect(picker.locator('optgroup[label="Built-in"] option')).toHaveText(['Mankunku Blues', 'Rhythm Changes']);
 await expect(picker.locator('optgroup[label="Test scenarios"] option')).toHaveText([
  'Fly Me to the Moon · The piano answers the sax', 'Fly Me to the Moon · The solo the piano answers',
  'Rhythm Changes · The drummer sets up the sax', 'Rhythm Changes · Setting up the soloist',
  'Mankunku Blues · The band follows the sax', 'Mankunku Blues · Following the soloist',
  'Mankunku Blues · Four-note exchange', 'Fly Me to the Moon · Varied snare replies',
  'Rhythm Changes · Snare reply', 'Mankunku Blues · Drum response', 'Synthetic sax solo',
  'Fly Me to the Moon', 'All the Things You Are'
 ]);
 await picker.selectOption('ls-rhythm-changes');
 await expect(page.locator('.transport')).toContainText('128 bars');
 for (const solos of ['3', '4']) {
  await page.getByTestId('listening-choruses').selectOption(solos);
  await expect(page.getByTestId('listening-unavailable')).toContainText('128');
  await expect(page.getByTestId('listening-play')).toBeDisabled();
 }
 await page.getByTestId('listening-choruses').selectOption('1');
 await expect(page.locator('.transport')).toContainText('96 bars');
 await expect(page.getByTestId('listening-play')).toBeEnabled();
});


test('waits for client readiness before opening saved feedback', async ({ page }) => {
 let releaseStartup!: () => void;
 let startupHeld = false;
 const startup = new Promise<void>(resolve => { releaseStartup = resolve; });
 await page.route(/\/_app\/immutable\/entry\/start\.[^/]+\.js$/, async route => {
  startupHeld = true;
  await startup;
  await route.continue();
 });
 // The shared goto fixture waits for hydration; inspect SSR while its
 // navigation is pending, then release startup before awaiting it.
 const navigation = page.goto('/musicality?view=studio', { waitUntil: 'commit' });
 try {
  await expect.poll(() => startupHeld).toBe(true);
  await expect(page.getByRole('button', { name: /Saved feedback/ })).toBeDisabled();
 } finally {
  releaseStartup();
  await navigation;
 }
 await page.getByRole('button', { name: /Saved feedback/ }).click();
 await expect(page.getByTestId('listening-feedback-archive')).toContainText('No saved feedback yet');
});

test('loads the release example without autoplay and keeps the chosen keyboard', async ({ page }) => {
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-keyboard').selectOption('organ');
 await page.getByTestId('listening-style').selectOption('ballad');
 await page.getByTestId('listening-tempo').fill('80');
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-release-example').click();
 await expect(page.getByTestId('listening-keyboard')).toHaveValue('organ');
 await expect(page.getByTestId('listening-style')).toHaveValue('bossa-nova');
 await expect(page.getByTestId('listening-tempo')).toHaveValue('128');
 await expect(page.getByTestId('listening-tune')).toHaveValue('ls-mankunku-blues');
 await expect(page.getByTestId('listening-choruses')).toHaveValue('2');
 await expect(page.getByTestId('listening-stop')).toHaveCount(0);
 await expect(page.getByTestId('listening-play')).toBeEnabled();
});
