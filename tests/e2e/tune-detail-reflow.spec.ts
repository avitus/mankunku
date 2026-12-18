import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous, seedTunes } from './fixtures/storage';

test('tune detail reflows a three-bar PDF into four-bar rows with the last endings stacked', async ({ page }) => {
	await seedOnboardedAnonymous(page);
	await seedTunes(page, ['pdf-reflow', 'pdf-printed-nc'].map(id => ({
		id, title: 'PDF reflow', source: 'imported-pdf', key: 'C', timeSignature: [4, 4], tags: [],
		sections: [
			{ bars: 1, pickupLength: [1, 4], notes: [{ pitch: 60, offset: [3, 4], duration: [1, 4] }] },
			{ bars: 11, repeatStart: true, directions: [{ offset: [10, 1], text: 'Fine' }],
				harmony: [{ chord: { root: 'G', quality: '7' }, startOffset: [10, 1], duration: [1, 1], scaleId: 'major.mixolydian' }],
				notes: Array.from({ length: 11 }, (_, i) =>
					({ pitch: 60, offset: [i, 1], duration: [1, 1] })) },
			{ bars: 1, ending: 1, repeatEnd: true, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }],
				directions: id === 'pdf-printed-nc' ? [{ offset: [0, 1], text: 'N.C.' }] : [] },
			{ bars: 1, ending: 2, endingAtLeftMargin: true, notes: [],
				directions: [{ offset: [0, 1], text: 'Solo break', extendsToBarline: true }] }
		].map(section => ({ label: '', harmony: [], printedBarsPerLine: 3, ...section,
			...(section.ending && { printedEndingBracket: { width: 8, height: 5 } }) }))
	})));
	await page.goto('/tunes/pdf-reflow');
	const rows = page.locator('.abcjs-container g.abcjs-staff-wrapper');
	await expect(rows).toHaveCount(4);
	// The pickup shares row one. Only the existing row numbers should appear.
	await expect(rows.nth(1).locator('.abcjs-bar-number')).toHaveText(['5']);
	await expect(rows.nth(2).locator('.abcjs-bar-number')).toHaveText(['9']);
	/** Check the stacked brackets, carried harmony and cue positions after layout. */
	async function checkEndings() {
		const firstRow = rows.nth(-2);
		const secondRow = rows.last();
		await expect(firstRow).not.toContainText('N.C.');
		await expect(firstRow.locator('.abcjs-chord')).toHaveCount(1);
		const first = await firstRow.locator('.abcjs-ending path').boundingBox();
		const second = await secondRow.locator('.abcjs-ending path').boundingBox();
		const staff = await secondRow.locator('.abcjs-staff').boundingBox();
		// Measure both hooks in staff spaces, allowing for the different
		// strokes of the repeat and final barlines.
		const halfSpace = staff!.height / 8;
		expect(Math.abs(second!.x - first!.x)).toBeLessThan(halfSpace);
		expect(Math.abs(second!.x + second!.width - first!.x - first!.width)).toBeLessThan(halfSpace);
		for (const bracket of [first!, second!]) expect(bracket.height).toBeLessThan(staff!.height);
		const fine = await firstRow.locator('text.abcjs-annotation').boundingBox();
		expect(fine!.y + fine!.height).toBeLessThan(second!.y);
		const number = await secondRow.locator('.abcjs-ending text').boundingBox();
		const cue = await secondRow.locator('text.abcjs-annotation').boundingBox();
		expect(cue!.x).toBeGreaterThan(number!.x + number!.width);
		expect(Math.abs(cue!.y + cue!.height - number!.y - number!.height)).toBeLessThan(2);
		await expect(secondRow.locator('.tune-direction-line')).toHaveCount(2);
	}
	await checkEndings();

	await page.setViewportSize({ width: 390, height: 844 });
	await expect(rows).toHaveCount(7);
	await expect(rows.nth(1).locator('.abcjs-bar-number')).toHaveText(['3']);
	await checkEndings();

	await page.goto('/tunes/pdf-printed-nc');
	await expect(rows.nth(-2)).toContainText('N.C.');
	await page.setViewportSize({ width: 1280, height: 900 });
	await expect(rows).toHaveCount(4);
	await expect(rows.nth(-2)).toContainText('N.C.');
});
