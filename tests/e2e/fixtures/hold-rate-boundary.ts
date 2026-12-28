import type { Page } from '@playwright/test';
import { test } from './test';
import { installAudioMock, stubCdnInstrumentSamples } from './audio';
import { seedOnboardedAnonymous } from './storage';

/** Hold a boundary longer than Tone's lookahead, inside the monitor deadline. */
export async function holdBoundary(page: Page, mode: 'settings' | 'leave' | 'passes' | 'error' | 'Pause' | 'End Session'): Promise<void> {
	test.setTimeout(65000);
	if (mode !== 'settings') await seedOnboardedAnonymous(page);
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
					const unload = new Event('beforeunload', { cancelable: true });
					window.dispatchEvent(unload);
					sessionStorage.protectedScore = String(unload.defaultPrevented);
					if (scenario === 'Pause' || scenario === 'End Session') {
						const buttons = Array.from(document.querySelectorAll('button'));
						buttons.find(button => button.textContent?.trim() === scenario)!.click();
					}
					if (scenario === 'leave') document.querySelector<HTMLAnchorElement>('a[href="/progress"]')!.click();
					setTimeout(() => {
						sessionStorage.duringWait = sessionStorage.recorderStarts ?? '0';
						if (scenario === 'settings') sessionStorage.scaleAtVerdict = document.querySelector('.scale h2')?.textContent?.trim();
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
