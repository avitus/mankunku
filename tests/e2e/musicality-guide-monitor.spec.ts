import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { createGuideMonitor } from '../../src/lib/musicality/guide-monitor';

test('keeps the score and controls near the top until guide notes are requested', async ({ page }) => {
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality');
 await page.getByRole('button', {name:'Piano replies to the sax'}).click();
 const guide = page.getByRole('region', {name:'Soloist-following guide'});
 const toggle = guide.getByText('Guide details', {exact:true});
 const instructions = guide.getByTestId('keys-answer-live');
 await expect(toggle).toBeVisible();
 await expect(instructions).toBeHidden();
 await expect(guide.getByRole('button', {name:'Hear the 0.48.0 band'})).toBeVisible();
 for (const width of [1280, 390]) {
  await page.setViewportSize({width, height:844});
  await expect(page.getByTestId('listening-score').locator('svg').first()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
 }
 await toggle.click();
 await expect(instructions).toBeVisible();
 await toggle.click();
 await expect(instructions).toBeHidden();
 await page.getByTestId('listening-tune').selectOption({label:'Mankunku Blues'});
 await expect(guide).toHaveCount(0);
 await expect(page.getByRole('group', {name:'Solo chorus mix'})).toHaveCount(0);
});

test('the live mix follows the three solo guides and resets when a different guide is loaded', async ({ page }) => {
 await seedOnboardedAnonymous(page);
 await page.goto('/musicality');
 const monitor = page.getByRole('group', { name: 'Solo chorus mix' });
 await expect(monitor).toHaveCount(0);
 await page.getByRole('button', { name: 'Piano replies to the sax' }).click();
 await expect(page.locator('text[data-marker-id="listening-cue-75"]')).toHaveText('Hear the trio');
 for (const name of ['Band only', 'Sax only', 'Full mix']) {
  await monitor.getByRole('button', { name }).click();
  await expect(monitor.locator('[aria-pressed="true"]')).toHaveText(name);
 }
 await page.setViewportSize({ width: 390, height: 844 });
 await page.goto('/musicality#guide-soloist-setups');
 await expect(page.locator('text[data-marker-id="listening-cue-48"]')).toHaveText('Half-bar fill');
 await monitor.getByRole('button', { name: 'Sax only' }).click();
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
 await page.goto('/musicality#guide-soloist-follow');
 await expect(page.locator('text[data-marker-id="listening-cue-48"]')).toHaveText('Drum fill');
 await expect(monitor.locator('[aria-pressed="true"]')).toHaveText('Full mix');
 await page.goto('/musicality?view=studio');
 await page.getByRole('button', { name: /Fly Me to the Moon · Piano replies to the sax/ }).click();
 await expect(monitor).toBeVisible();
 await page.getByRole('button', { name: /Section fills across four tunes/ }).click();
 await expect(monitor).toHaveCount(0);
});

test('the monitor passes each stem independently and brings the band back for the head', async ({ page }) => {
 // Exercise the production Web Audio automation with separate constant test signals.
 await page.addScriptTag({ content: 'window.makeMonitor = ' + createGuideMonitor.toString() });
 for (const mix of ['sax', 'band', 'mix'] as const) {
  const levels = await page.evaluate(async selection => {
   const rate = 24000;
   const context = new OfflineAudioContext(2, rate, rate);
   const monitor = (window as unknown as { makeMonitor: typeof createGuideMonitor }).makeMonitor(context);
   const channels = context.createChannelMerger(2);
   channels.connect(context.destination);
   for (const [channel, gain] of [monitor.band, monitor.sax].entries()) {
    const source = context.createConstantSource();
    source.connect(gain);
    gain.connect(channels, 0, channel);
    source.start();
   }
   monitor.select(selection, .15, .75);
   const rendered = await context.startRendering();
   return [0, 1].map(channel => [.1, .4, .8].map(at => Math.round(rendered.getChannelData(channel)[rate * at])));
  }, mix);
  const band = mix === 'sax' ? [1, 0, 1] : [1, 1, 1];
  const sax = mix === 'band' ? [0, 0, 0] : [1, 1, 1];
  expect(levels).toEqual([band, sax]);
 }
});
