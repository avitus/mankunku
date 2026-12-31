import type { Page } from '@playwright/test';
import { expect } from './test';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './storage';

/** Open the synthetic two-channel interface with its second channel selected and the meter running. */
export async function checkSpectrumMic(page: Page) {
	await seedStorage(page, { settings: SETTINGS_ONBOARDED, 'tour-state': TOUR_DISMISSED });
	await page.addInitScript(() => {
		const tracks: MediaStreamTrack[] = [];
		const requests: MediaTrackConstraints[] = [];
		let allowed = false;
		let connected = true;
		let channelTwoHz = 440;
		let upper: GainNode;
		Object.assign(window, {
			inputProbe: {
				tracks, requests,
				brighten: () => { upper.gain.value = 0.1; },
				warm: () => { upper.gain.value = 0; },
				playTenor: () => { channelTwoHz = 174.61; },
				disconnect: () => {
					connected = false;
					navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
				}
			}
		});
		MediaDevices.prototype.enumerateDevices = async () => ([
			{ kind: 'audioinput', deviceId: 'builtin', label: allowed ? 'Built-in' : '' },
			...(connected ? [{ kind: 'audioinput', deviceId: 'ua', label: allowed ? 'Universal Audio Thunderbolt' : '' }] : []),
			{ kind: 'audiooutput', deviceId: 'out', label: 'Speakers' }
		] as MediaDeviceInfo[]);
		MediaDevices.prototype.getUserMedia = async constraints => {
			const audio = constraints?.audio as MediaTrackConstraints;
			requests.push(audio);
			const deviceId = (audio.deviceId as ConstrainDOMStringParameters)?.exact ?? 'builtin';
			if (deviceId === 'ua' && !connected) throw new DOMException('Missing', 'NotFoundError');
			allowed = true;
			const context = new AudioContext();
			const merger = context.createChannelMerger(2);
			// A downmix, the wrong channel, or fallback to the built-in mic cannot give the expected pitch.
			for (const [channel, hz] of (deviceId === 'ua' ? [330, channelTwoHz] : [550, 550]).entries()) {
				const oscillator = context.createOscillator();
				oscillator.frequency.value = hz;
				const gain = context.createGain();
				gain.gain.value = 0.15;
				oscillator.connect(gain).connect(merger, 0, channel);
				oscillator.start();
			}
			const partial = context.createOscillator();
			partial.frequency.value = channelTwoHz * 7;
			upper = context.createGain();
			upper.gain.value = 0;
			partial.connect(upper).connect(merger, 0, 1);
			partial.start();
			const destination = context.createMediaStreamDestination();
			merger.connect(destination);
			const track = destination.stream.getAudioTracks()[0];
			Object.defineProperty(track, 'getSettings', { value: () => ({ deviceId, channelCount: 2 }) });
			Object.defineProperty(track, 'label', { value: deviceId === 'ua' ? 'Universal Audio Thunderbolt' : 'Built-in' });
			tracks.push(track);
			return destination.stream;
		};
	});
	await page.goto('/spectrum');
	await page.getByRole('button', { name: 'Any note' }).click();
	/** Only the current check or recording may own an open stream. */
	const live = () => page.evaluate(() => Reflect.get(window, 'inputProbe').tracks.filter((t: MediaStreamTrack) => t.readyState === 'live').length);
	const device = page.getByRole('combobox', { name: 'Mic input' });
	const channel = page.getByRole('combobox', { name: 'Channel' });
	await expect(device.locator('option')).toHaveCount(1);
	expect(await page.evaluate(() => Reflect.get(window, 'inputProbe').requests.length)).toBe(0);
	await page.getByRole('button', { name: 'Show inputs' }).click();
	await expect(device.locator('option')).toHaveCount(3);
	await expect.poll(live).toBe(0);
	await device.selectOption('ua');
	await page.getByRole('button', { name: 'Check input' }).click();
	await channel.selectOption('2');
	await expect(page.getByRole('meter', { name: 'Input level' })).toHaveAttribute('aria-valuenow', /^[1-9]/);
	return { device, channel, live };
}
