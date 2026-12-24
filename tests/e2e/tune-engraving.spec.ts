import type { Page } from '@playwright/test';
import type { Note } from '../../src/lib/types/music';
import type { Tune } from '../../src/lib/types/tune';
import { readFileSync } from 'node:fs';
import { RHYTHM_CHANGES } from '../../src/lib/data/tunes/rhythm-changes';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedTunes } from './fixtures/storage';
import { openTuneSettings } from './fixtures/tune-setup';

type RowMetrics = { gaps: number[]; inset: number; above: number; below: number };
type EndingMetrics = { clearance: number; highlightLeft: number; right: number; gaps: number[] };

const imported = (id: string): Tune => ({
	...JSON.parse(readFileSync(`tests/fixtures/leadsheets/pdf-vs-musescore/${id}.musescore-import.json`, 'utf8')),
	id, source: 'user', tags: []
});

for (const width of [1440, 390]) {
	test(`chord widths do not delay beamed eighths at ${width}px`, async ({ page }: { page: Page }): Promise<void> => {
		await seedOnboardedAnonymous(page);
		await seedTunes(page, [{
			...RHYTHM_CHANGES, id: 'eighths', source: 'user',
			sections: [{
				label: 'A', bars: 4, harmony: RHYTHM_CHANGES.sections[0].harmony.slice(0, 8),
				notes: Array.from({ length: 32 }, (_: unknown, i: number): Note => ({
					pitch: [62, 65, 67, 69, 70, 69, 67, 66][i % 8], duration: [1, 8], offset: [i, 8]
				}))
			}]
		}]);
		await page.setViewportSize({ width, height: 1000 });
		await page.goto('/tunes/eighths');
		const rows = page.locator('.td-score-well .abcjs-staff-wrapper');
		await expect(rows).toHaveCount(width === 390 ? 2 : 1);
		await expect(rows.locator('.abcjs-notehead')).toHaveCount(32);
		await expect(rows.locator('.abcjs-beam-elem')).toHaveCount(8);
		await expect(rows.locator('text.abcjs-chord')).toHaveText(['C6', 'A-7', 'D-7', 'G7', 'E-7', 'A7', 'D-7', 'G7']);
		await expect(rows.last().locator('.key-center-ink').first()).toBeVisible();
		const metrics = await rows.evaluateAll((lines: Element[]): RowMetrics[] => lines.map((row: Element): RowMetrics => {
			const boxes = (selector: string): DOMRect[] => [...row.querySelectorAll(selector)].map((el: Element): DOMRect => el.getBoundingClientRect());
			const notes = boxes('.abcjs-notehead');
			const bars = boxes('g.abcjs-bar.abcjs-v0');
			const strips = boxes('.key-center-ink rect');
			const chord = row.querySelector<SVGTextElement>('text.abcjs-chord')!;
			const scale = chord.getScreenCTM()!.a;
			const baseline = new DOMPoint(0, chord.y.baseVal[0].value).matrixTransform(chord.getScreenCTM()!).y;
			return {
				gaps: bars.slice(0, -1).map((b: DOMRect): number => (notes.find((n: DOMRect): boolean => n.left > b.right)!.left - b.right) / scale),
				inset: (chord.getBoundingClientRect().left - Math.min(...strips.map((r: DOMRect): number => r.left))) / scale,
				above: (baseline - Math.min(...strips.map((r: DOMRect): number => r.top))) / scale,
				below: (Math.max(...strips.map((r: DOMRect): number => r.bottom)) - baseline) / scale
			};
		}));
		for (const m of metrics) {
			expect(m.gaps.length).toBeGreaterThan(0);
			for (const gap of m.gaps) {
				expect(gap).toBeGreaterThan(5);
				expect(gap).toBeLessThan(15);
			}
			expect(m.inset).toBeCloseTo(3, 1);
			expect(m.above).toBeCloseTo(19.5, 1);
			expect(m.below).toBeCloseTo(5, 1);
		}
	});
}

test('narrow rehearsal mark, ending brackets and compressed chord row clear one another', async ({ page }: { page: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [imported('body-and-soul')]);
	await page.setViewportSize({ width: 320, height: 900 });
	await page.goto('/tunes/body-and-soul');
	const rows = page.locator('.td-score-well .abcjs-staff-wrapper');
	await expect(rows.locator('g.abcjs-ending')).toHaveCount(2);
	const mark = await rows.first().locator('g.abcjs-part').boundingBox();
	const first = await rows.first().locator('text.abcjs-chord').first().boundingBox();
	expect(mark!.x + mark!.width).toBeLessThan(first!.x);
	const endings = await rows.locator('g.abcjs-ending').evaluateAll((groups: Element[]): EndingMetrics[] => groups.map((g: Element): EndingMetrics => {
		const rail = g.querySelector('path')!.getBoundingClientRect();
		const label = g.querySelector('text')!.getBoundingClientRect();
		const row = g.closest('.abcjs-staff-wrapper')!;
		const strips = [...row.querySelectorAll('.key-center-ink rect')].map((s: Element): number => s.getBoundingClientRect().left);
		const chords = [...row.querySelectorAll('text.abcjs-chord')].map((c: Element): DOMRect => c.getBoundingClientRect());
		return {
			clearance: Math.min(...chords.map((c: DOMRect): number => c.top)) - Math.max(label.bottom, rail.bottom),
			highlightLeft: Math.min(...strips) - rail.left,
			right: rail.right - chords.at(-1)!.right,
			gaps: chords.slice(1).map((c: DOMRect, i: number): number => c.left - chords[i].right)
		};
	}));
	for (const ending of endings) expect(ending.clearance).toBeGreaterThan(0);
	expect(endings[1].right).toBeGreaterThanOrEqual(-0.5);
	expect(Math.abs(endings[1].highlightLeft)).toBeLessThan(3);
	expect(endings[1].gaps).toHaveLength(2);
	expect(Math.min(...endings[1].gaps)).toBeGreaterThan(0);
});

test('ten systems fit an A4 lead sheet with 12 mm margins', async ({ page }: { page: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [imported('all-the-things-you-are')]);
	await page.goto('/tunes/all-the-things-you-are');
	await openTuneSettings(page);
	await page.getByRole('button', { name: 'Print lead sheet' }).click();
	await expect(page.locator('.systems > svg')).toHaveCount(10);
	await page.evaluate(async (): Promise<void> => { await document.fonts.ready; });
	await page.emulateMedia({ media: 'print' });
	const paper = await page.locator('article.paper').boundingBox();
	expect(paper!.height * 25.4 / 96).toBeLessThan(297 - 24);
	expect(paper!.width * 25.4 / 96).toBeCloseTo(176, 0);
	await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('a stalled chord font allows fallback engraving and late remeasurement', async ({ page }: { page: Page }): Promise<void> => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, [imported('body-and-soul')]);
	await page.addInitScript((): void => {
		const load = document.fonts.load.bind(document.fonts);
		const held = new Promise<void>((resolve: () => void): void => {
			window.addEventListener('release-chord-font', (): void => resolve(), { once: true });
		});
		document.fonts.load = async (font: string, text?: string): Promise<FontFace[]> => {
			if (font.includes('Edwin') && text === 'Δ♭♯') {
				document.documentElement.setAttribute('data-font-held', '');
				await held;
			}
			return load(font, text);
		};
	});
	await page.goto('/tunes/body-and-soul');
	await expect(page.locator('html')).toHaveAttribute('data-font-held', '');
	const staff = page.locator('.td-score-well .abcjs-staff-wrapper').first();
	await expect(staff).toBeVisible({ timeout: 3000 });
	await staff.evaluate((row: Element): void => {
		row.setAttribute('data-fallback', '');
		window.dispatchEvent(new Event('release-chord-font'));
	});
	await expect(staff).not.toHaveAttribute('data-fallback', '');
	await expect(staff.locator('text.abcjs-chord').first()).toBeVisible();
});
