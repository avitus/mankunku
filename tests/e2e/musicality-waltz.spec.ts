import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedTunes } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { assertNoMicrophone, exportTake, observeAudio, sourceStarts } from './fixtures/musicality-listening';
import { AMAZING_GRACE } from '../fixtures/tunes/amazing-grace';

// A four-bar, harmony-only excerpt of the existing meter fixture. Never shipped.
const waltz = {
 ...AMAZING_GRACE, source: 'user', id: 'local-waltz', title: 'Local meter check',
 sections: [{ label: 'A', bars: 4, notes: [], harmony: AMAZING_GRACE.sections[0].harmony.slice(0, 2) }]
};

const chart = { ...AMAZING_GRACE, id: 'local-heads', source: 'user' };

const shortHead = { ...waltz, id:'waltz-head', title:'Four bars in three',
 sections:[{...waltz.sections[0], notes:AMAZING_GRACE.sections[0].notes.filter(n => n.offset[0]/n.offset[1] < 3)}] };

/**
 * What the waltz desk said in the first task in which its position row showed
 * `barIndex`: the row's text and the next-cue line. With `click`, the page
 * presses that button itself in the same task. A bar at 144 BPM lasts 1.25 s,
 * and a read or a click sent from the test lands when its round trips are
 * done, which can be a bar later. Fails if that bar has already sounded.
 */
async function atWaltzBar(page: Page, barIndex: number, timeout: number, click?: Locator): Promise<{ position: string; cue: string }> {
 // A trial click makes the checks a real click makes, and waits for the take to start.
 if (click) await click.click({ trial: true, timeout });
 const button = click ? await click.elementHandle() : null;
 return page.evaluate(({ barIndex, timeout, button }) => new Promise<{ position: string; cue: string }>((resolve, reject) => {
  const started = performance.now();
  const timer = setInterval(() => {
   const row = document.querySelector('[data-testid="waltz-position"]');
   const shown = row?.getAttribute('data-bar-index') ?? '';
   if (shown !== '' && Number(shown) > barIndex) {
    clearInterval(timer);
    reject(new Error(`Bar index ${barIndex} had already sounded: the desk shows ${shown}`));
   } else if (shown === String(barIndex)) {
    clearInterval(timer);
    (button as HTMLElement | null)?.click();
    resolve({ position: row?.textContent ?? '', cue: document.querySelector('[data-testid="waltz-cue"]')?.textContent ?? '' });
   } else if (performance.now() - started > timeout) {
    clearInterval(timer);
    reject(new Error(`The desk did not reach bar index ${barIndex} in ${timeout} ms (it shows "${shown}")`));
   }
  }, 20);
 }), { barIndex, timeout, button });
}

test.beforeEach(async ({ page }) => {
 await seedTunes(page, [waltz, chart, shortHead]);
 await seedOnboardedAnonymous(page);
 await observeAudio(page);
 await stubCdnInstrumentSamples(page);
});

test('studio distinguishes basic 3/4 from coordinated 4/4 and restores controls', async ({ page }) => {
 await page.goto('/musicality?view=studio');
 const picker = page.getByTestId('listening-tune');
 await page.getByTestId('listening-style').selectOption('ballad');
 await picker.selectOption(waltz.id);
 await expect(page.getByTestId('listening-waltz')).toContainText('Swing · 3/4 · Basic trio');
 await expect(page.getByTestId('listening-style')).toBeDisabled();
 await expect(page.getByTestId('listening-ending')).toHaveCount(0);
 await expect(page.getByTestId('listening-new-arc')).toHaveCount(0);
 await expect(page.getByTestId('musician-piano')).toHaveCount(0);
 await expect(page.getByTestId('listening-score').locator('svg').first()).toBeVisible();
 await picker.selectOption({label:'Mankunku Blues'});
 await expect(page.getByTestId('listening-style')).toHaveValue('ballad');
 await expect(page.getByTestId('listening-ending')).toBeEnabled();
});

test('compact desk follows the full fixed take and restores the bar 5 note after reload', async ({ page }) => {
 requireRealtimeAudio(page);
 test.setTimeout(75000);
 await page.goto('/musicality');
 const picker = page.getByTestId('listening-tune');
 await picker.selectOption(waltz.id);
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-tempo').fill('144');
 await page.getByTestId('listening-play').click();
 const position = page.getByTestId('waltz-position');
 // The page takes the mark itself while bar 5 sounds.
 const bar5 = await atWaltzBar(page, 4, 35000, page.getByRole('button',{name:'Mark this bar'}));
 expect(bar5.position).toContain('Solo 1 · Bar 5 of 12');
 await page.getByLabel('Note for marked moment 1').fill('First solo downbeat');
 await expect(page.locator('[data-playback-status="completed"]')).toBeVisible({timeout:30000});
 await expect(page.getByTestId('listening-review')).toHaveAttribute('max','11');
 await page.getByRole('button',{name:'Bar 5 · First solo downbeat'}).click();
 await expect(page.getByTestId('listening-score')).toHaveAttribute('data-notation-bar','0');
 await expect(position).toContainText('Solo 1 · Bar 5');
 await page.getByTestId('listening-save-feedback').click();
 await expect(page.getByText(/Feedback saved/)).toBeVisible();
 const take = await exportTake(page);
 expect(take.playback.provenance).toMatchObject({engine:'fixed',totalBars:12,committedThroughTick:36*take.playback.ppq});
 expect(take.decisions).toEqual([]);
 expect(take.playback.durationBeats).toBe(36);
 expect(take.marks[0].elapsedBeats).toBeGreaterThanOrEqual(12);
 expect(take.marks[0].elapsedBeats).toBeLessThan(15);
 expect(await sourceStarts(page)).toBeGreaterThan(0);
 await assertNoMicrophone(page);
 await page.reload();
 await picker.selectOption(waltz.id);
 await page.getByRole('button',{name:/Saved feedback/}).click();
 const archive = page.getByTestId('listening-feedback-archive');
 await expect(archive).toContainText('3/4');
 await expect(archive).toContainText('Bar 5 · First solo downbeat');
});

test('written waltz melody is optional and leaves the solo chorus open', async ({ page }) => {
 requireRealtimeAudio(page);
 await page.goto('/musicality');
 await page.getByTestId('listening-tune').selectOption(chart.id);
 const heads = page.getByRole('checkbox', {name:'Play tenor melody on heads'});
 await expect(heads).not.toBeChecked();
 await heads.check();
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-play').click();
 await expect(page.locator('[data-playback-status="playing"]')).toBeVisible({ timeout: 25000 });
 await expect(heads).toBeDisabled();
 await page.getByTestId('listening-stop').click();
 const take = await exportTake(page);
 expect(take.playback.params?.syntheticSax).toBe('tenor-sax');
 const attacks = take.playback.params!.phrase.notes.filter(n => n.pitch !== null)
  .map(n => Math.floor(4*n.offset[0]/n.offset[1]/(17*3)));
 expect(new Set(attacks)).toEqual(new Set([0,2]));
 await heads.uncheck();
 await expect(page.getByTestId('waltz-position')).toContainText('Rhythm section only');
});

test('rolling waltz keeps the sax fader on the two heads and the solo open', async ({page}) => {
 requireRealtimeAudio(page);
 test.setTimeout(75000);
 await page.goto('/musicality');
 await page.getByTestId('listening-tune').selectOption(shortHead.id);
 const sax=page.getByRole('slider',{name:'Sax volume'});
 const position=page.getByTestId('waltz-position');
 const heads=page.getByRole('checkbox',{name:'Play tenor melody on heads'});
 await expect(page.getByTestId('waltz-rolling')).not.toBeChecked();
 await page.getByTestId('waltz-rolling').check();
 await heads.check();
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-tempo').fill('144');
 await expect(sax).toHaveCount(0);
 await page.getByTestId('listening-play').click();
 await expect(sax).toBeVisible({timeout:30000});
 await sax.fill('0.43');
 await expect(sax).toHaveValue('0.43');
 const mute=page.getByRole('button',{name:'Mute Sax'});
 await mute.click();
 await expect(sax).toHaveValue('0');
 await mute.click();
 await expect(sax).toHaveValue('0.43');
 await expect(position).toContainText('Solo 1',{timeout:10000});
 await expect(sax).toHaveCount(0);
 await expect(position).toContainText('Head out',{timeout:10000});
 await expect(sax).toHaveValue('0.43');
 await expect(page.locator('[data-playback-status="completed"]')).toBeVisible({timeout:15000});
 await expect(sax).toHaveCount(0);
 const take=await exportTake(page);
 expect(take.playback.provenance).toMatchObject({engine:'causal-rolling',meter:'3/4',committedBars:12,committedThroughTick:6912});
 expect(take.playback.monitoring?.saxGain).toBeGreaterThan(0);
 expect(take.decisions).toEqual([]);
 await heads.uncheck();
 await page.getByTestId('listening-play').click();
 await expect(position).toContainText('Head in');
 await expect(sax).toHaveCount(0);
 await page.getByTestId('listening-stop').click();
});

test('S48 distinguishes phrased and basic waltz takes without changing the clock or other tunes', async ({page})=>{
 requireRealtimeAudio(page);
 await page.goto('/musicality?view=studio');
 const picker=page.getByTestId('listening-tune');
 const release=page.getByTestId('musicality-release');
 await picker.selectOption(shortHead.id);
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-tempo').fill('144');
 const phrasing=page.getByTestId('waltz-phrasing');
 await expect(phrasing).not.toBeChecked();
 await phrasing.check();
 await expect(page.getByTestId('waltz-rolling')).toBeChecked();
 await expect(release).toContainText('0.49.0');
 await page.getByTestId('listening-play').click();
 await expect(phrasing).toBeDisabled();
 await expect(page.getByTestId('waltz-position')).toContainText('Solo 1',{timeout:30000});
 await page.getByTestId('listening-stop').click();
 const take=await exportTake(page);
 expect(take.playback.musicalityRelease?.version).toBe('0.49.0');
 expect(take.playback.generated!.drumEvents.filter(e=>e.role==='commentary' && e.absBeat<12)).toHaveLength(2);
 await page.getByTestId('listening-save-feedback').click();
 await page.getByRole('button',{name:/Saved feedback/}).click();
 await expect(page.getByTestId('listening-feedback-archive')).toContainText('0.49.0');
 await phrasing.uncheck();
 await expect(page.getByTestId('waltz-rolling')).toBeChecked();
 await expect(release).toContainText('0.48.0');
 await expect(page.getByTestId('listening-tempo')).toHaveValue('144');
 await phrasing.check();
 await picker.selectOption({label:'Mankunku Blues'});
 await expect(release).toContainText('0.48.0');
 await expect(phrasing).toHaveCount(0);
});

test('S48 can replay the same waltz with or without the drum reply and archive the selected version',async({page})=>{
 requireRealtimeAudio(page);
 test.setTimeout(65000);
 await page.goto('/musicality');
 await page.getByTestId('listening-tune').selectOption(shortHead.id);
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('listening-tempo').fill('144');
 await page.getByTestId('waltz-phrasing').check();
 const version=page.getByTestId('waltz-version');
 await version.selectOption('dialogue');
 await expect(version.locator('option:checked')).toContainText('0.50.0 · Keys and drums');
 await page.getByTestId('listening-play').click();
 await expect(version).toBeDisabled();
 expect((await atWaltzBar(page, 5, 30000)).cue).toContain('Snare replies');
 await page.getByTestId('listening-stop').click();
 const take=await exportTake(page);
 expect(take.playback.musicalityRelease?.version).toBe('0.50.0');
 const solo=take.playback.generated!;
 expect(solo.drumEvents.filter(e=>e.drum==='snare' && e.absBeat>=15 && e.absBeat<18)).toHaveLength(2);
 expect(solo.compEvents.filter(e=>e.absBeat>=15 && e.absBeat<18)).toHaveLength(1);
 await page.getByTestId('listening-save-feedback').click();
 await version.selectOption('phrased');
 await expect(version.locator('option:checked')).toContainText('0.49.0 · Phrasing');
 await expect(page.getByTestId('listening-tempo')).toHaveValue('144');
 await page.getByRole('button',{name:/Saved feedback/}).click();
 await expect(page.getByTestId('listening-feedback-archive')).toContainText('0.50.0');
});

test('S48 marks the walk into the next pass and switches back to the same 0.50 chart', async ({page})=>{
 await page.goto('/musicality?view=studio');
 await page.getByTestId('listening-tune').selectOption(shortHead.id);
 await page.getByTestId('listening-choruses').selectOption('1');
 await page.getByTestId('waltz-phrasing').check();
 const version=page.getByTestId('waltz-version');
 await version.selectOption('connected');
 await expect(page.getByTestId('musicality-release')).toContainText('0.53.0 preview');
 await version.selectOption('comping');
 await expect(page.getByTestId('musicality-release')).toContainText('0.52.0 preview');
 await version.selectOption('walking');
 await expect(page.getByTestId('musicality-release')).toContainText('0.51.1 preview');
 const marker=page.locator('text[data-marker-id="listening-cue-4"]');
 await expect(marker).toHaveText(/^Step (up|down)$/);
 await version.selectOption('dialogue');
 await expect(page.getByTestId('musicality-release')).toContainText('0.50.0 preview');
 await expect(marker).toHaveCount(0);
 await expect(page.getByTestId('listening-tune')).toHaveValue(shortHead.id);
});
