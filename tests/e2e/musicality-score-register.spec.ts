import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';

test('places the All the Things melody on the treble staff in both listening views', async ({ page }, info) => {
 await seedOnboardedAnonymous(page);
 for (const studio of [false, true]) {
  await page.goto(studio ? '/musicality?view=studio' : '/musicality');
  await page.getByTestId(studio ? 'listening-extended-fill' : 'listening-latest-guide').click();
  const sheet = page.getByTestId('listening-score');
  await expect(sheet.locator('text[data-marker-id="listening-cue-52"]')).toHaveText('Fill in 3');
  const stats = await sheet.evaluate(el => {
   let total = 0, inside = 0;
   for (const system of el.querySelectorAll('.abcjs-staff-wrapper')) {
    const lines = [...system.querySelectorAll('.abcjs-staff > :is(path, line)')].map(line => line.getBoundingClientRect());
    const top = Math.min(...lines.map(line => line.top));
    const bottom = Math.max(...lines.map(line => line.bottom));
    for (const head of system.querySelectorAll('.abcjs-notehead')) {
     const box = head.getBoundingClientRect();
     const y = box.top + box.height / 2;
     total++;
     if (y >= top - 1 && y <= bottom + 1) inside++;
    }
   }
   return { inside, total, height: el.querySelector('svg')!.getBoundingClientRect().height };
  });
  console.log(studio ? 'Studio' : 'Desk', stats);
  await sheet.screenshot({ path: info.outputPath(studio ? 'studio.png' : 'desk.png') });
  expect(stats.total).toBeGreaterThan(50);
  expect(stats.inside / stats.total).toBeGreaterThan(.65);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet.locator('text[data-marker-id="listening-cue-52"]')).toHaveText('Fill in 3');
  const covered = await sheet.evaluate(el => {
   const labels = [...el.querySelectorAll('text[data-marker-id^="listening-cue-"]')];
   const ink = [...el.querySelectorAll('.abcjs-notehead, .abcjs-chord text, text.abcjs-chord')];
   return labels.flatMap(label => {
    const a = label.getBoundingClientRect();
    return ink.some(mark => {
     const b = mark.getBoundingClientRect();
     return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    }) ? [label.textContent] : [];
   });
  });
  expect(covered).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
 }
});
