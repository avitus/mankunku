import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { seedOnboardedAnonymous, seedStorage, seedUserLicks } from './fixtures/storage';
import { SUB_FLOOR_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

/** Hold a boundary longer than Tone's lookahead, inside the monitor deadline. */
async function holdBoundary(page: Page, mode: 'leave' | 'passes' | 'error'): Promise<void> {
	requireRealtimeAudio(page);
	test.setTimeout(65000);
	await seedOnboardedAnonymous(page);
	await installAudioMock(page, { pulsedMicrophone: true });
	await stubCdnInstrumentSamples(page);
	await page.addInitScript((scenario: string): void => {
		let installed = false;
		const send = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
			const block = message as { mic?: unknown; output?: unknown } | null;
			if (!installed && block?.mic instanceof Float32Array && block.output instanceof Float32Array) {
				installed = true;
				const deliver = this.onmessage!.bind(this);
				this.onmessage = event => {
					if (scenario === 'error' && document.querySelector('[data-phase="play"]')) {
						this.dispatchEvent(new ErrorEvent('error'));
						return;
					}
					if (event.data !== (scenario === 'passes' ? 2 : 1)) {
						deliver(event);
						return;
					}
					// Keep replies in order while the acknowledgment is held.
					const queued = [event];
					this.onmessage = next => { queued.push(next); };
					if (scenario === 'leave') document.querySelector<HTMLAnchorElement>('a[href="/progress"]')!.click();
					setTimeout(() => {
						sessionStorage.duringWait = sessionStorage.recorderStarts ?? '0';
						this.onmessage = deliver;
						queued.forEach(row => deliver(row));
					}, 450);
				};
			}
			Reflect.apply(send, this, [message, options]);
		};
		const start = MediaRecorder.prototype.start;
		MediaRecorder.prototype.start = function(timeslice?: number): void {
			sessionStorage.recorderStarts = String(Number(sessionStorage.recorderStarts ?? 0) + 1);
			start.call(this, timeslice);
		};
	}, mode);
}

test('Leaving during a valid speed check preserves the completed answer', async ({ page }: { page: Page }): Promise<void> => {
	await holdBoundary(page, 'leave');
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await expect(page.locator('a[href="/progress"]').first()).toBeAttached();
	await page.getByRole('button', { name: 'Start practice' }).click();
	await expect(page).toHaveURL(/\/progress$/, { timeout: 50000 });
	// Kit writes history before awaiting the route’s navigation callbacks.
	await expect(page.getByRole('heading', { name: 'Progress', exact: true, level: 1 })).toBeVisible();
	expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions)).toHaveLength(1);
});

test('A worker error before close discards the active answer', async ({ page }: { page: Page }): Promise<void> => {
	await holdBoundary(page, 'error');
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'Start practice' }).click();
	await expect(page.getByText(/Microphone speed check interrupted/)).toBeVisible({ timeout: 40000 });
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions ?? [])).toEqual([]);
});

test('Daily arms the final recorder while the preceding rehearsal verdict is pending', async ({ page }: { page: Page }): Promise<void> => {
	await holdBoundary(page, 'passes');
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SUB_FLOOR_PROGRESS
	});
	await page.goto('/lick-practice');
	await page.getByRole('button', { name: /start daily practice/i }).click();
	await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible({ timeout: 55000 });
	// Only the third pass records. Its recorder must start before marker 2 returns.
	expect(await page.evaluate(() => sessionStorage.duringWait)).toBe('1');
	expect(await page.evaluate(() => sessionStorage.recorderStarts)).toBe('1');
});
