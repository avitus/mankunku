import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expect } from './test';
import type { ListeningSnapshot } from '../../../src/lib/musicality/listening-player';
import type { ListeningTuneBar } from '../../../src/lib/musicality/listening-tunes';

/**
 * What musicality-performance-arc.spec.ts and
 * musicality-performance-arc-later-cases.spec.ts share: the take they
 * export, the audio they count, and the four cases they play between them.
 *
 * The four cases were one file, musicality-performance-arc.spec.ts, until
 * 2026-12-13. CI hands whole spec files to nodes and a browser plays a
 * file's tests one after another, so the cases are two to a file. A new
 * case goes in a new spec file rather than growing either of those.
 */
export interface Take {
	completion: 'complete' | 'partial';
	session: { tuneId: string; bars: ListeningTuneBar[]; source?: unknown };
	playback: ListeningSnapshot;
	review?: { barIndex: number };
}

/** Count actual source starts; never replace or accelerate the audio clock. */
export async function observeAudio(page: Page): Promise<void> {
	await page.addInitScript(() => {
		// Stable arrangement seed for exact full-tune witnesses; the product still chooses fresh arcs.
		const random = crypto.getRandomValues.bind(crypto);
		crypto.getRandomValues = ((array: ArrayBufferView<ArrayBuffer>) => {
			if (array instanceof Uint32Array && array.length === 1) { array[0] = 42; return array; }
			return random(array);
		}) as typeof crypto.getRandomValues;
		const state = { starts: 0, microphoneCalls: 0 };
		(window as unknown as { __arcAudio: typeof state }).__arcAudio = state;
		MediaDevices.prototype.getUserMedia = async function () {
			state.microphoneCalls++;
			throw new Error('Listening must not request the microphone');
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			state.starts++;
			return Reflect.apply(start, this, args);
		};
	});
}

/** How many sources the page has started and how often it asked for the microphone. */
export async function audioCounts(page: Page): Promise<{ starts: number; microphoneCalls: number }> {
	return page.evaluate(() => (window as unknown as { __arcAudio: { starts: number; microphoneCalls: number } }).__arcAudio);
}

/** Open the take notes if they are closed, download the take from the listening desk and parse it. */
export async function exportTake(page: Page): Promise<Take> {
	const notes = page.locator('details.take-notes');
	if (!(await notes.evaluate(element => (element as HTMLDetailsElement).open))) await notes.locator('summary').click({ timeout: 3000 });
	const [download] = await Promise.all([
		page.waitForEvent('download', { timeout: 5000 }),
		page.getByTestId('listening-export').click({ timeout: 3000 })
	]);
	const path = await download.path();
	if (!path) throw new Error('Listening export has no local download');
	return JSON.parse(await readFile(path, 'utf8')) as Take;
}

/** The zero-based bar the desk reports as sounding, or -1 when it reports none. */
export async function soundingBar(page: Page): Promise<number> {
	const value = await page.getByTestId('listening-position').getAttribute('data-bar-index');
	return value ? Number(value) : -1;
}

/** Assert that the arc is on the bar that is sounding, inside the form, and that `pass` is its current step. */
export async function assertArcFollowsSoundingBar(page: Page, totalBars: number, pass: string): Promise<void> {
	// Atomic DOM read avoids comparing opposite sides of a real bar boundary.
	const position = await page.evaluate(() => ({
		sounding: document.querySelector('[data-testid="listening-position"]')?.getAttribute('data-bar-index'),
		arc: document.querySelector('[data-testid="listening-arc"]')?.getAttribute('data-bar-index')
	}));
	expect(position.arc).toBe(position.sounding);
	expect(Number(position.arc)).toBeGreaterThanOrEqual(0);
	expect(Number(position.arc)).toBeLessThan(totalBars);
	await expect(page.locator('[data-testid="listening-arc-pass"][aria-current="step"]')).toHaveText(pass);
	await expect(page.getByTestId('listening-arc-marker')).toBeVisible();
}

export const cases = [
	{ label: 'local AABA Swing', local: true, style: 'swing', bars: 128, boundaries: [32, 64, 96], passes: [32, 32, 32, 32], ending: 'continue' },
	{ label: 'Blues Straight', local: false, style: 'straight', bars: 52, boundaries: [16, 28, 40], passes: [16, 12, 12, 12], ending: 'continue' },
	{ label: 'Blues Bossa', local: false, style: 'bossa-nova', bars: 52, boundaries: [16, 28, 40], passes: [16, 12, 12, 12], ending: 'continue' },
	{ label: 'Blues Ballad hold and release', local: false, style: 'ballad', bars: 52, boundaries: [16, 28, 40], passes: [16, 12, 12, 12], ending: 'hold-release' }
] as const;
