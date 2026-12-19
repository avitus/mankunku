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

test.beforeEach(async ({ page }) => {
 await seedTunes(page, [waltz, chart]);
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
 await expect.poll(() => position.getAttribute('data-bar-index'), { intervals: [50], timeout: 35000 }).toBe('4');
 await expect(position).toContainText('Solo 1 · Bar 5 of 12');
 await page.getByRole('button',{name:'Mark moment'}).click();
 await page.getByLabel('Note for marked moment 1').fill('First solo downbeat');
 await expect(page.locator('[data-playback-status="completed"]')).toBeVisible({timeout:30000});
 await expect(page.getByTestId('listening-review')).toHaveAttribute('max','11');
 await page.getByRole('button',{name:'Bar 5 · First solo downbeat'}).click();
 await expect(page.getByTestId('listening-score')).toHaveAttribute('data-notation-bar','0');
 await expect(position).toContainText('Solo 1 · Bar 5');
 await page.getByTestId('listening-save-feedback').click();
 await expect(page.getByText(/Feedback saved on this browser/)).toBeVisible();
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
