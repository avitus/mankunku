import type { Page } from '@playwright/test';
import { test } from './test';
import { installAudioMock, stubCdnInstrumentSamples } from './audio';
import { seedOnboardedAnonymous } from './storage';

/** Hold a boundary longer than Tone's lookahead, inside the monitor deadline. */
export async function holdBoundary(page: Page, mode: 'account' | 'deploy' | 'settings' | 'leave' | 'passes' | 'error' | 'Pause' | 'End Session'): Promise<void> {
	test.setTimeout(65000);
	if (mode !== 'settings') await seedOnboardedAnonymous(page);
	await installAudioMock(page, {
		pulsedMicrophone: true,
		fixturePath: mode === 'deploy' || mode === 'account' ? '2026-07-08-four-to-five.wav' : undefined
	});
	await stubCdnInstrumentSamples(page);
	await page.addInitScript((scenario: string): void => {
		let installed = false;
		let sample = 123456;
		const send = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
			const block = message as { mic?: unknown; output?: unknown } | null;
			// Supply a known unity-rate loopback to the monitor only. The
			// unrelated pulsed oscillator used for pitch can match a shifted
			// backing harmonic by chance. Keep the real worker and its queue.
			const mic = block?.mic;
			const output = block?.output;
			const rateBlock = mic instanceof Float32Array && output instanceof Float32Array;
			if (rateBlock) {
				// Use the non-repeating reference from capture-rate.test.ts.
				// A repeated click alone can match several rates and delays.
				for (let i = 0; i < output.length; i++) {
					sample = (Math.imul(sample, 1664525) + 1013904223) | 0;
					output[i] = sample * 1e-10;
				}
				mic.set(output);
			}
			if (!installed && rateBlock) {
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
					if (scenario === 'leave' || scenario === 'deploy') document.querySelector<HTMLAnchorElement>('a[href="/progress"]')!.click();
					const acknowledge = (): void => {
						sessionStorage.duringWait = sessionStorage.recorderStarts ?? '0';
						if (scenario === 'settings') sessionStorage.scaleAtVerdict = document.querySelector('.scale h2')?.textContent?.trim();
						this.onmessage = deliver;
						queued.forEach(row => deliver(row));
					};
					if (scenario === 'account') {
						// The session reload guard leaves this document alive. Only
						// deliver the late reply after the new account is active.
						void (window as typeof window & { switchTestAccount(): Promise<void> }).switchTestAccount().then(acknowledge);
						return;
					}
					if (scenario !== 'settings') {
						setTimeout(acknowledge, 450);
						return;
					}
					// Release the stub directly at close. Observe the actual render,
					// leaving headroom inside the monitor's 750 ms deadline.
					const scale = document.querySelector('.scale h2')!;
					const observer = new MutationObserver(() => {
						if (scale.textContent?.trim() !== 'Major') return;
						observer.disconnect();
						clearTimeout(deadline);
						acknowledge();
					});
					observer.observe(scale, { childList: true, characterData: true, subtree: true });
					const deadline = setTimeout(() => {
						observer.disconnect();
						sessionStorage.scaleAtVerdict = 'Cloud settings did not render in time';
						sessionStorage.duringWait = 'timeout';
					}, 650);
					void (window as typeof window & { releaseCloudSettings(): Promise<void> }).releaseCloudSettings();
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
