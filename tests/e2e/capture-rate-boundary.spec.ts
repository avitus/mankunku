import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';
import { seedOnboardedAnonymous, seedStorage, seedUserLicks } from './fixtures/storage';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { requireRealtimeAudio } from './fixtures/realtime-audio';

/** Hold one real observation until the score boundary, then deliver a speed
 * fault with that block's timestamp ahead of the worker's acknowledgement. */
async function delayLastObservation(page: Page): Promise<void> {
	requireRealtimeAudio(page);
	test.setTimeout(85000);
	await seedOnboardedAnonymous(page);
	await installAudioMock(page, { pulsedMicrophone: true });
	await stubCdnInstrumentSamples(page);
	await page.addInitScript(() => {
		const send = Worker.prototype.postMessage;
		let installed = false;
		Worker.prototype.postMessage = function(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
			const block = message as { mic?: unknown; output?: unknown } | null;
			if (!installed && block?.mic instanceof Float32Array && block.output instanceof Float32Array) {
				installed = true;
				const deliver = this.onmessage!.bind(this);
				let held: MessageEvent | undefined;
				this.onmessage = event => {
					if (typeof event.data === 'number' && held) {
						const fault = new MessageEvent('message', { data: { ...held.data, scale: 0.95 } });
						held = undefined;
						const queued = [fault, event];
						this.onmessage = next => { queued.push(next); };
						setTimeout(() => {
							this.onmessage = deliver;
							sessionStorage.lateFault = 'delivered';
							queued.forEach(row => deliver(row));
						}, 100);
						return;
					}
					if (held) deliver(held);
					held = event;
				};
			}
			Reflect.apply(send, this, [message, options]);
		};
	});
}

test('Ear Training rejects a fault delivered after the answer closes', async ({ page }: { page: Page }): Promise<void> => {
	await delayLastObservation(page);
	await page.goto('/ear-training', { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: 'Start practice' }).click();
	await expect(page.getByText(/Microphone speed changed/)).toBeVisible({ timeout: 45000 });
	expect(await page.evaluate(() => sessionStorage.lateFault)).toBe('delivered');
	await expect(page.getByLabel('Last take score')).toHaveCount(0);
	expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mankunku:progress') ?? '{}').sessions ?? [])).toEqual([]);
});

test('Daily retries the final pass when its fault arrives at score time', async ({ page }: { page: Page }): Promise<void> => {
	await delayLastObservation(page);
	await seedUserLicks(page);
	await seedStorage(page, {
		'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
		...SEEDED_PROGRESS
	});
	await page.goto('/lick-practice');
	/** Read persisted progress independently of the visible score. */
	const history = (): Promise<string | null> => page.evaluate(() => localStorage.getItem('mankunku:lick-practice-progress'));
	const before = await history();
	await page.getByRole('button', { name: /start daily practice/i }).click();
	await expect(page.getByText(/Microphone speed changed/)).toBeVisible({ timeout: 45000 });
	expect(await page.evaluate(() => sessionStorage.lateFault)).toBe('delivered');
	expect(await history()).toEqual(before);
	await page.getByRole('button', { name: 'Resume', exact: true }).click();
	await expect(page.getByRole('heading', { name: /session notes/i })).toBeVisible({ timeout: 35000 });
	expect(await history()).not.toEqual(before);
});
