import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { seedStorage, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';

test('uses the selected interface and channel for both the check and each recording', async ({ page }, info) => {
	requireRealtimeAudio(page);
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
	for (const width of [1360, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		expect(await channel.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(44);
		await page.screenshot({ path: info.outputPath('inputs-' + width + '.png'), fullPage: true });
	}
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(device).toBeDisabled();
	await expect(page.getByText(/B4 · 440 Hz/)).toBeVisible();
	await expect(page.getByText(/Universal Audio Thunderbolt · Ch 2/)).toBeVisible();
	await expect.poll(live).toBe(0);
	const requests = await page.evaluate(() => Reflect.get(window, 'inputProbe').requests);
	expect(requests.slice(1).map((r: MediaTrackConstraints) => r.deviceId)).toEqual([{ exact: 'ua' }, { exact: 'ua' }]);
	await channel.selectOption('1');
	await page.getByRole('button', { name: 'Record B' }).click();
	await expect(page.getByText(/· 330 Hz ·/)).toBeVisible();
	await expect(page.getByText(/different mic inputs/)).toBeVisible();
	await channel.selectOption('2');
	await page.evaluate(() => Reflect.get(window, 'inputProbe').playTenor());
	await page.getByRole('button', { name: 'Record C' }).click();
	await expect(page.getByText(/Below soprano range/)).toBeVisible();
	await page.getByRole('button', { name: 'Tenor' }).click();
	await expect.poll(live).toBe(0);
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByText(/G4 · 175 Hz/)).toBeVisible();
	await expect(page.getByText(/Universal Audio Thunderbolt · Ch 2/)).toBeVisible();
	await page.getByRole('button', { name: 'Live tone' }).click();
	await page.getByRole('button', { name: 'Start listening' }).click();
	await expect(channel).toBeDisabled();
	await expect(page.getByText('At reference')).toBeVisible();
	await expect(page.getByText(/G4 · .*dBFS/)).toBeVisible();
	const warmth = page.getByRole('meter', { name: 'Live warmth' });
	await expect(warmth).toHaveAttribute('aria-valuenow', '100');
	await expect(page.getByText('0.5 s average')).toBeVisible();
	const left = page.getByText('100 · Warmer');
	const right = page.getByText('Brighter · 0');
	expect((await left.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
	/** The pointer and reference line share a scale running from 100 on the left to 0 on the right. */
	const offset = () => page.locator('.scale').evaluate(scale =>
		parseFloat(scale.querySelector('b')!.style.left) - parseFloat(scale.querySelector('i')!.style.left)
	);
	await expect.poll(offset).toBeCloseTo(0, 0);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').brighten());
	await expect(page.getByText(/points brighter/)).toBeVisible();
	await expect(warmth).toHaveAttribute('aria-valuenow', /^[5-7]\d$/);
	await expect.poll(offset).toBeGreaterThan(20);
	await page.getByRole('button', { name: 'Set reference' }).click();
	await page.evaluate(() => Reflect.get(window, 'inputProbe').warm());
	await expect(page.getByText(/points warmer/)).toBeVisible();
	await expect.poll(offset).toBeLessThan(-10);
	for (const width of [1360, 390, 320]) {
		await page.setViewportSize({ width, height: 900 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
		await page.screenshot({ path: info.outputPath('live-' + width + '.png'), fullPage: true });
	}
	await page.getByRole('button', { name: 'Stop listening' }).click();
	await expect.poll(live).toBe(0);
	await expect(channel).toBeEnabled();
	await page.getByRole('button', { name: 'Start listening' }).click();
	await expect.poll(live).toBe(1);
	await page.getByRole('button', { name: 'Compare', exact: true }).click();
	await expect.poll(live).toBe(0);
	await expect(page.getByText(/G4 · 175 Hz/)).toBeVisible();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Tenor' })).toHaveAttribute('aria-pressed', 'true');
	await expect(device).toHaveValue('ua');
	await expect(channel).toHaveValue('2');
	await page.getByRole('button', { name: 'Show inputs' }).click();
	await expect(device.locator('option')).toHaveCount(3);
	await page.evaluate(() => Reflect.get(window, 'inputProbe').disconnect());
	await expect(page.getByText(/Reconnect your saved/)).toBeVisible();
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByRole('alert')).toContainText('Could not open');
	await device.selectOption('builtin');
	await page.getByRole('button', { name: 'Record A' }).click();
	await expect(page.getByText(/· 550 Hz ·/)).toBeVisible();
	await expect.poll(live).toBe(0);
});
