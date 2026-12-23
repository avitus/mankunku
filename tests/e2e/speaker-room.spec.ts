import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { SEEDED_PROGRESS } from './fixtures/lick-practice-seeds';
import { seedOnboardedAnonymous, seedUserLicks, seedStorage, SAMPLE_USER_LICKS, SETTINGS_ONBOARDED, TOUR_DISMISSED } from './fixtures/storage';
import { installAudioMock, stubCdnInstrumentSamples } from './fixtures/audio';

/** Count actual starts of the stereo calibration signal across page loads. */
async function countSoundChecks(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			if (this.buffer?.numberOfChannels === 2 && Math.abs(this.buffer.duration - 5.6) < 0.001) {
				sessionStorage.setItem('probeCount', String(Number(sessionStorage.getItem('probeCount')) + 1));
				this.addEventListener('ended', () => sessionStorage.setItem('probeEnded', 'true'), { once: true });
			}
			return start.apply(this, args);
		};
	});
}

test('iPad desktop mode uses browser echo cancellation without playing a calibration hiss', async ({ page, browserName }) => {
	test.skip(browserName === 'firefox' && process.platform === 'linux' && !!process.env.CI,
		'Headless Linux Firefox has no audio device to resume the context');
	await seedOnboardedAnonymous(page);
	await countSoundChecks(page);
	await page.addInitScript(() => {
		Object.defineProperties(navigator, {
			userAgent: { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
			platform: { value: 'MacIntel' },
			maxTouchPoints: { value: 5 }
		});
		MediaDevices.prototype.getUserMedia = async constraints => {
			const stream = new AudioContext().createMediaStreamDestination().stream;
			const echoCancellation = typeof constraints?.audio === 'object' && constraints.audio.echoCancellation === true;
			stream.getAudioTracks()[0].getSettings = () => ({ echoCancellation });
			return stream;
		};
	});
	await page.goto('/settings');
	await page.getByRole('switch', { name: 'Speaker bleed reduction' }).click();
	await page.getByRole('button', { name: 'Calibrate speakers' }).click();
	await expect(page.getByTestId('speaker-check-status')).toContainText('Your browser is cancelling echo');
	expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBeNull();
});

test('the Settings sound check reaches the speaker output before any music has played', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Uses the native speaker graph in Chromium');
	test.setTimeout(45_000);
	await seedOnboardedAnonymous(page);
	await page.addInitScript(() => {
		// Stand in for the physical output jack. The microphone hears only connections
		// that actually reach the destination, including their disconnections.
		let speaker: DelayNode | undefined;
		for (const method of ['connect', 'disconnect'] as const) {
			AudioNode.prototype[method] = new Proxy(AudioNode.prototype[method], {
				apply(target, source, args) {
					const context = source.context;
					if (args[0] instanceof AudioDestinationNode && context instanceof AudioContext) {
						speaker ??= context.createDelay();
						if (context === speaker.context) args[0] = speaker;
					}
					return Reflect.apply(target, source, args);
				}
			}) as typeof AudioNode.prototype.connect & typeof AudioNode.prototype.disconnect;
		}
		MediaDevices.prototype.getUserMedia = async () => {
			if (!speaker || !(speaker.context instanceof AudioContext)) throw new Error('Missing speaker output');
			const ctx = speaker.context;
			const mic = ctx.createMediaStreamDestination();
			// A newly opened duplex device adjusts its buffering before latency settles.
			speaker.delayTime.setValueAtTime(0.070, ctx.currentTime);
			speaker.delayTime.setValueAtTime(0.071, ctx.currentTime + 1.2);
			speaker.delayTime.setValueAtTime(0.072, ctx.currentTime + 2.4);
			speaker.connect(mic);
			return mic.stream;
		};
	});
	await countSoundChecks(page);
	await page.goto('/settings');
	await page.getByRole('switch', { name: 'Speaker bleed reduction' }).click();
	const check = page.getByRole('button', { name: 'Calibrate speakers' });
	const master = page.getByRole('slider', { name: 'Master volume' });
	await master.press('Home');
	await check.click();
	await expect(page.getByText(/Master is muted/)).toBeVisible();
	expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBeNull();
	await master.press('End');
	await check.click();
	await expect(page.getByText('Calibration complete.')).toBeVisible({timeout: 20_000});
	const savedProfile = () => page.evaluate(() => localStorage.getItem('mankunku.speaker-room-profile.v1'));
	const profile = await savedProfile();
	expect(profile).toBeTruthy();
	// Simulate a silent playback failure on retry while Master is still up.
	await page.evaluate(() => { AudioBufferSourceNode.prototype.start = () => {}; });
	await check.click();
	await expect(page.getByText(/sound check produced no output/i)).toBeVisible({timeout: 20_000});
	expect(await savedProfile()).toBe(profile);
});

test('Play with backing and no calibration starts the phrase on both attempts without a sound check', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Measures the native speaker graph in Chromium');
	test.setTimeout(90_000);
	await seedStorage(page, {
		settings: { ...SETTINGS_ONBOARDED, backingTrackEnabled: true },
		'tour-state': TOUR_DISMISSED
	});
	await installAudioMock(page, {recordLiveGraph: true});
	await stubCdnInstrumentSamples(page);
	await countSoundChecks(page);
	await page.goto('/ear-training');
	for (let attempt = 0; attempt < 2; attempt++) {
		await page.getByRole('button', {name: 'Start practice'}).click();
		await expect(page.locator('[data-phase="listen"]')).toBeVisible({timeout: 30_000});
		expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBeNull();
		await page.getByRole('button', {name: 'Pause practice'}).click();
	}
});

for (const scenario of ['ear-training', 'lick-practice', 'delayed ear-training'])
	test(`${scenario} subtracts the stereo room return while preserving the played tone`, async ({
		page,
		browserName
	}) => {
		test.skip(
			browserName !== 'chromium',
			'Measures the native recording and scoring branches in Chromium'
		);
		requireRealtimeAudio(page);
		const delayed = scenario === 'delayed ear-training';
		const mode = delayed ? 'ear-training' : scenario;
		test.setTimeout(100_000);
		await seedOnboardedAnonymous(page);
		await countSoundChecks(page);
		if (mode === 'ear-training' && !delayed) {
			await page.addInitScript(() => {
				// Navigation ends this document. Observe the journal commit before
				// leaving so both the timeout and the moved-mic clip can be exported.
				const add = IDBObjectStore.prototype.add;
				IDBObjectStore.prototype.add = function (value, ...args) {
					if (this.name === 'checks' && value.stage === 'listen' && value.result !== 'active' && value.audioExample === 'saved') {
						this.transaction.addEventListener('complete', () => { Object.assign(window, { savedRejection: value.result }); }, { once: true });
					}
					return add.call(this, value, ...args);
				};
				const post = Worker.prototype.postMessage;
				Worker.prototype.postMessage = function (message, options) {
					if (message?.learnOffset !== undefined) {
						this.addEventListener('message', ({ data }) => {
							if (data.session?.correction?.left?.length) sessionStorage.setItem('learnedCues', String(data.session.cues));
						}, { once: true });
					}
					if (message?.filter && message.learnOffset === undefined && message.session) {
						sessionStorage.setItem('verifiedWithEarlierCues', String(message.session.cues));
						// Withhold the reply on this cue to exercise the real scoring deadline
						// and retention of an opted-in, fully captured Listen clip.
						return;
					}
					return Reflect.apply(post, this, [message, options]);
				};
			});
		}
		if (mode === 'lick-practice') {
			// Leave time for two independent Listen windows. The first has no
			// speaker return; the next must recover before this same lick's Play.
			const licks = structuredClone(SAMPLE_USER_LICKS);
			const lick = licks[0] as {
				notes: { pitch: number; duration: number[]; offset: number[] }[];
				difficulty: { lengthBars: number };
			};
			lick.difficulty.lengthBars = 3;
			lick.notes.push({ pitch: 67, duration: [1, 4], offset: [2, 1] });
			await seedUserLicks(page, licks);
			await page.addInitScript(() => {
				const post = Worker.prototype.postMessage;
				Worker.prototype.postMessage = function (message, options) {
					if (message?.filter && message.mic instanceof Float32Array && !sessionStorage.getItem('quietListen')) {
						message.mic.fill(0);
						// A capture arrives in two parts. Silence both.
						if (!message.opening) sessionStorage.setItem('quietListen', 'true');
					}
					return Reflect.apply(post, this, [message, options]);
				};
			});
			const progress = structuredClone(SEEDED_PROGRESS);
			progress['lick-practice-progress']['e2e-user-lick-bebop'].C.currentTempo = 100;
			await seedStorage(page, {
				'user-lick-tags': { 'e2e-user-lick-bebop': ['practice', 'prog:ii-V-I-major'] },
				...progress
			});
		}
		await stubCdnInstrumentSamples(page);
		await page.addInitScript(
			({channels, delayed}) => {
				// A tapped speaker bus drives two different physical paths into the same mic.
				let master: GainNode;
				let physicalMaster: GainNode;
				let speakerPaths: GainNode | undefined;
				const original = AudioNode.prototype.connect;
				AudioNode.prototype.connect = function (
					this: AudioNode,
					to: AudioNode | AudioParam,
					...args: number[]
				) {
					if (!speakerPaths && this instanceof GainNode && to instanceof AudioDestinationNode)
						master = this;
					// Connect the simulated speakers at the explicit stereo reference tap.
					// This is present even when a saved model skips the calibration sound.
					if (speakerPaths && this instanceof GainNode && to instanceof GainNode &&
						to.channelCount === 2 && to.channelCountMode === 'explicit') {
						physicalMaster = this;
						const paths = speakerPaths;
						speakerPaths = undefined;
						physicalMaster.connect(paths);
						Object.assign(window, { speakerGraphReady: true });
					}
					return (original as (...args: unknown[]) => AudioNode).call(this, to, ...args);
				} as typeof original;
				MediaDevices.prototype.getUserMedia = async () => {
					const ctx = master.context as AudioContext;
					const dest = ctx.createMediaStreamDestination();
					const room = ctx.createGain();
					room.connect(dest);
					if (delayed) {
						// The browser adds a few ms between a stream and its source node, and a
						// different few each time one is opened: 76 to 85 ms was read for the
						// 80 ms added below. Take the room straight, so that the delay is known.
						ctx.createMediaStreamSource = (mediaStream) => {
							const source = ctx.createGain();
							room.connect(source);
							return Object.assign(source, { mediaStream });
						};
					}
					const track = dest.stream.getAudioTracks()[0];
					Object.defineProperty(track, 'label', { value: 'Test room mic' });
					const trackSettings = track.getSettings();
					track.getSettings = () => ({...trackSettings, deviceId: sessionStorage.getItem('micId') ?? 'test-mic', groupId: 'test-group'});
					const split = ctx.createChannelSplitter(2);
					speakerPaths = ctx.createGain();
					speakerPaths.channelCountMode = 'explicit';
					speakerPaths.channelCount = 2;
					speakerPaths.connect(split);
					for (const [ch, time] of [0.045, 0.073].entries()) {
						const delay = ctx.createDelay();
						const jump = delayed && location.pathname !== '/settings' ? 0.08 : 0;
						delay.delayTime.value = time + jump + (sessionStorage.getItem('moved') ? 0.15 : 0);
						const gain = ctx.createGain();
						gain.gain.value = 0.35;
						split.connect(delay, ch);
						delay.connect(gain);
						if (channels === 2 && location.pathname !== '/settings') {
							// The bass still matches calibration, but the room now returns
							// quieter attacks. Exercise the corrected native convolver pair.
							const shelf = ctx.createBiquadFilter();
							shelf.type = 'highshelf';
							shelf.frequency.value = 1800;
							shelf.gain.value = -9;
							gain.connect(shelf);
							shelf.connect(room);
						} else gain.connect(room);
					}
					const controls = window as unknown as { startBand: () => void; playNote: () => void };
					function tone(hz: number, destination: AudioNode): void {
						const osc = ctx.createOscillator(),
							gain = ctx.createGain();
						osc.frequency.value = hz;
						gain.gain.value = 0.12;
						osc.connect(gain);
						gain.connect(destination);
						osc.start();
					}
					controls.startBand = () => {
						// Give the Listen check both timing information and a measurable backing pitch.
						const noise = ctx.createBuffer(channels, ctx.sampleRate, ctx.sampleRate);
						let seed = 14893;
						for (let ch = 0; ch < channels; ch++) {
							const samples = noise.getChannelData(ch);
							for (let i = 0; i < samples.length; i++) {
								seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
								samples[i] = (delayed ? 0.22 : 0.075) * (seed / 2147483648 - 1);
							}
						}
						const source = ctx.createBufferSource();
						source.buffer = noise;
						source.loop = true;
						source.connect(physicalMaster);
						source.start();
						tone(173, physicalMaster);
					};
					controls.playNote = () => tone(440, room);
					return dest.stream;
				};
			},
			{channels: mode === 'ear-training' ? 1 : 2, delayed}
		);
		if (mode === 'ear-training' && !delayed) {
			await page.goto('/diagnostics');
			await expect(page.getByText('No Listen audio saved.', { exact: false })).toBeVisible();
			// Enable in a separate tab, as when Settings or practice opens from a chat link.
			const diagnosticsTab = await page.context().newPage();
			await diagnosticsTab.goto('/diagnostics');
			await diagnosticsTab.locator('[data-hydrated="true"]').waitFor({state: 'attached'});
			await diagnosticsTab.getByRole('button', { name: 'Capture Listen audio and open Ear Training' }).click();
			await expect(diagnosticsTab).toHaveURL(/\/ear-training$/);
			await diagnosticsTab.close();
		}
		await page.goto('/settings');
		await page.getByRole('switch', { name: 'Backing track', exact: true }).click();
		const startCheck = page.getByRole('button', { name: 'Calibrate speakers' });
		await expect(startCheck).toHaveAccessibleDescription(/6-second hiss/);
		expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBeNull();
		await startCheck.click();
		await expect(page.getByText('Calibration complete.')).toBeVisible({timeout: 20_000});
		if (mode === 'ear-training') {
			await page.goto('/ear-training');
			await page.locator('[data-tour="play-button"]').click();
		} else {
			await page.goto('/lick-practice');
			await page.getByRole('button', { name: /start daily practice/i }).click();
		}
		await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
		await page.waitForFunction(() => 'speakerGraphReady' in window);
		await page.evaluate(() => (window as unknown as { startBand: () => void }).startBand());
		const lamp = page.getByRole('img', { name: 'Backing cancellation on' });
		await expect(lamp).toBeVisible({timeout: 25_000});
		if (mode === 'lick-practice') {
			const button = await page.getByRole('button', { name: 'End Session' }).boundingBox();
			const light = await lamp.boundingBox();
			if (!button || !light) throw new Error('Missing session control bounds');
			expect(light.width).toBe(6);
			expect(light.y - (button.y + button.height)).toBeCloseTo(12, 0);
			expect(light.x + light.width / 2).toBeCloseTo(button.x + button.width / 2, 0);
		}
		expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('1');
		await expect(
			page
				.locator(mode === 'ear-training' ? '[data-phase="play"]' : '.row.current .chart-wrap.recording')
				.first()
		).toBeVisible({ timeout: 35_000 });
		await page.evaluate(() => (window as unknown as { playNote: () => void }).playNote());
		/**
		 * The saved take: the level of the played 440 Hz note and of the 173 Hz
		 * speaker bleed, in its scoring audio and in its mix. Null until a scored
		 * take is stored.
		 */
		const take = () =>
			page.evaluate(async (mode) => {
				const db = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('mankunku-audio:anon');
					request.onupgradeneeded = () =>
						request.result.createObjectStore('recordings', { keyPath: 'sessionId' });
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				const rows = await new Promise<
					{ bytes: ArrayBuffer; scoringBytes?: ArrayBuffer; metadata?: { scoreSource?: string } }[]
				>((resolve) => {
					const request = db.transaction('recordings').objectStore('recordings').getAll();
					request.onsuccess = () => resolve(request.result);
				});
				db.close();
				const row = rows.find(
					(r) => r.scoringBytes && (mode === 'lick-practice' || r.metadata?.scoreSource === 'replay')
				);
				if (!row) return null;
				const ctx = new AudioContext();
				try {
					const score = await ctx.decodeAudioData(row.scoringBytes!.slice(0));
					const mix = await ctx.decodeAudioData(row.bytes.slice(0));
					function amplitude(buffer: AudioBuffer, hz: number): number {
						const x = buffer.getChannelData(0),
							from = Math.round(0.5 * buffer.sampleRate);
						const to = Math.min(from + buffer.sampleRate, x.length);
						let re = 0,
							im = 0;
						for (let i = from; i < to; i++) {
							const phi = (2 * Math.PI * hz * i) / buffer.sampleRate;
							re += x[i] * Math.cos(phi);
							im += x[i] * Math.sin(phi);
						}
						return (2 * Math.hypot(re, im)) / (to - from);
					}
					return {
						sax: amplitude(score, 440),
						bleed: amplitude(score, 173),
						mixedSax: amplitude(mix, 440),
						mixedBleed: amplitude(mix, 173)
					};
				} finally {
					await ctx.close();
				}
			}, mode);
		await expect.poll(take, { timeout: 55_000 }).not.toBeNull();
		const result = (await take())!;
		expect(result.sax).toBeCloseTo(0.12, 1);
		expect(result.mixedSax).toBeGreaterThan(0.015);
		expect(result.mixedBleed).toBeGreaterThan(0.008);
		expect(result.bleed).toBeLessThan(0.015);
		if (delayed) {
			await page.goto('/diagnostics');
			const [download] = await Promise.all([
				page.waitForEvent('download'), page.getByRole('button', { name: 'Download measurements only' }).click()
			]);
			const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
			const active = report.checks.find((row: { result: string }) => row.result === 'active');
			// Within half a millisecond.
			expect(active.check.recoveredDelaySamples / active.rate).toBeCloseTo(0.08, 3);
			expect(active.check.offset / active.rate).toBeCloseTo(0.08, 3);
			expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('1');
			return;
		}
		if (mode === 'lick-practice') {
			await page.goto('/diagnostics');
			const [download] = await Promise.all([
				page.waitForEvent('download'), page.getByRole('button', { name: 'Download measurements only' }).click()
			]);
			const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
			expect(report.checks).toContainEqual(expect.objectContaining({ stage: 'listen', result: 'active', attempt: 2, audioExample: 'capture-off', check: expect.objectContaining({ initial: expect.objectContaining({ failure: expect.any(String) }) }) }));
			expect(report.examples).toEqual([]);
		}
		if (mode === 'ear-training') {
			await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('learnedCues')))).toBeGreaterThan(0);
			// Restart practice on the same mic to verify the next Listen gets the candidate.
			const pause = page.getByRole('button', {name: 'Pause practice'});
			if (await pause.isVisible()) await pause.click();
			const play = page.locator('[data-tour="play-button"]');
			if (await play.isVisible()) await play.click();
			await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('verifiedWithEarlierCues'))), {timeout: 20_000}).toBeGreaterThan(0);
			await page.waitForFunction(() => (window as Window & { savedRejection?: string }).savedRejection === 'timeout');
			await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
			await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));

			await expect(
				page.getByRole('img', {name: 'Backing cancellation off'})
			).toBeVisible();
			await page.evaluate(() => sessionStorage.setItem('moved', 'true'));
			await page.reload();
			await page.locator('[data-tour="play-button"]').click();
			await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
			const rejected = page.waitForRequest(request => request.url().endsWith('/api/speaker-check') &&
				request.postDataJSON()?.stage === 'listen' && request.postDataJSON()?.result !== 'active');
			await page.waitForFunction(() => 'speakerGraphReady' in window);
			await page.evaluate(() => (window as unknown as { startBand: () => void }).startBand());
			await rejected;
			await page.waitForFunction(() => 'savedRejection' in window, undefined, {timeout: 25_000});
			await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
			expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('1');
			await page.goto('/diagnostics');
			const [download] = await Promise.all([
				page.waitForEvent('download'), page.getByRole('button', { name: 'Download speaker report' }).click()
			]);
			const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
			expect(report.checks).toEqual(expect.arrayContaining([
				expect.objectContaining({ stage: 'sound-check', result: 'saved', calibrationReductionDb: expect.any(Number) }),
				expect.objectContaining({ stage: 'listen', cueNumber: 1, result: 'active', phraseId: expect.any(String),
					graphLeadSeconds: expect.any(Number), learnedCuesAtStart: 0 })
			]));
			expect(report.examples.length).toBeGreaterThanOrEqual(2);
			expect(report.examples).toHaveLength(report.checks.filter((row: {audioIncluded?: boolean}) => row.audioIncluded).length);
			await expect(page.getByText(report.examples.length + ' audio examples ready to download.')).toBeVisible();
			expect(report.examples).toContainEqual(expect.objectContaining({ event: expect.objectContaining({ result: 'timeout', audioExample: 'saved' }) }));
			for (const clip of report.examples) {
				expect(Buffer.from(clip.mic, 'base64').length).toBe(Math.round(clip.rate * clip.event.captureSeconds) * 4);
				expect(clip.left.length).toBe(clip.mic.length);
				expect(clip.right.length).toBe(clip.mic.length);
				expect(clip.filter.left.length).toBeGreaterThan(0);
				expect(clip.event.audioExample).toBe('saved');
				if (clip.event.result === 'timeout') expect(clip.event.check).toBeUndefined();
				else expect(clip.event.check.validationGain).toEqual(expect.any(Number));
			}
			await page.getByRole('button', { name: 'Clear saved Listen audio' }).click();
			await expect(page.getByText('Saved Listen audio cleared.')).toBeVisible();
			const [cleared] = await Promise.all([
				page.waitForEvent('download'), page.getByRole('button', { name: 'Download measurements only' }).click()
			]);
			expect(JSON.parse(readFileSync(await cleared.path(), 'utf8')).examples).toEqual([]);
			await page.goto('/settings');
			await startCheck.click();
			await expect(page.getByText('Calibration complete.')).toBeVisible({timeout: 20_000});
			expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('2');
			await page.evaluate(() => sessionStorage.setItem('micId', 'new-microphone'));
			await page.goto('/ear-training');
			await page.getByRole('button', { name: 'Start practice' }).click();
			await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
			await expect(page.locator('[data-phase="listen"]')).toBeVisible({ timeout: 30_000 });
			expect(await page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('2');
		}
	});

for (const failure of ['unrelated microphone', 'stalled worklet'])
	test(`${failure}: can stop the sound check, retry and score the original microphone`, async ({
		page,
		browserName
	}) => {
		test.setTimeout(90_000);
		test.skip(browserName !== 'chromium', 'Uses native microphone recording in Chromium');
		await seedOnboardedAnonymous(page);
		await installAudioMock(page, { recordLiveGraph: true, trackMicrophoneStreams: true });
		// A synthetic destination gets a new device identity on each page. Model
		// the same physical microphone when checking a stored rejection.
		await page.addInitScript(() => {
			const getSettings = MediaStreamTrack.prototype.getSettings;
			MediaStreamTrack.prototype.getSettings = function () {
				return { ...getSettings.call(this), deviceId: 'practice-room-mic' };
			};
			Object.defineProperty(MediaStreamTrack.prototype, 'label', { get: () => 'Practice room mic' });
		});
		await countSoundChecks(page);
		if (failure === 'stalled worklet') {
			await page.addInitScript(() => {
				const addModule = AudioWorklet.prototype.addModule;
				AudioWorklet.prototype.addModule = function (url, options) {
					const address = String(url);
					const comma = address.indexOf(',');
					const source = address.startsWith('data:')
						? address.slice(0, comma).includes(';base64')
							? atob(address.slice(comma + 1))
							: decodeURIComponent(address.slice(comma + 1))
						: address;
					if (source.includes('room-calibration')) return new Promise<void>(() => {});
					return addModule.call(this, url, options);
				};
			});
		}
		await stubCdnInstrumentSamples(page);
		await page.goto('/settings');
		await page.getByRole('switch', { name: 'Speaker bleed reduction' }).click();
		const startCheck = page.getByRole('button', { name: 'Calibrate speakers' });
		const trackState = () => page.evaluate(() =>
			(window as unknown as { __mockMicTracks: MediaStreamTrack[] }).__mockMicTracks[0]?.readyState);
		await startCheck.click();
		await expect.poll(trackState).toBe('live');
		if (failure === 'unrelated microphone') {
			await expect.poll(() => page.evaluate(() => sessionStorage.getItem('probeCount'))).toBe('1');
		}
		await page.getByRole('button', { name: 'Stop speaker calibration' }).click();
		if (failure === 'unrelated microphone') {
			await expect.poll(() => page.evaluate(() => sessionStorage.getItem('probeEnded')), { timeout: 1500 }).toBe('true');
		}
		await expect.poll(trackState).toBe('ended');
		await expect(page.getByText('Sound check stopped.')).toBeVisible();
		await startCheck.click();
		const stalled = failure === 'stalled worklet';
		await expect(page.getByText(stalled ? 'Calibration unavailable. You can retry here.' :
			'The microphone could not match the test hiss.')).toBeVisible({ timeout: 20_000 });
		await page.goto('/ear-training');
		await page.getByRole('button', { name: 'Start practice' }).click();
		await expect(page.getByRole('img', {name: 'Backing cancellation off'})).toBeVisible();
		await expect(page.getByRole('region', { name: 'Last take score' })).toBeVisible({ timeout: 45_000 });
	});

test('turning backing off releases the calibration microphone; a completed negative check is remembered', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Uses native microphone recording in Chromium');
	test.setTimeout(45_000);
	await seedOnboardedAnonymous(page);
	await installAudioMock(page, {recordLiveGraph: true, trackMicrophoneStreams: true});
	await page.goto('/settings');
	const backing = page.getByRole('switch', {name: 'Backing track', exact: true});
	const tracks = () => page.evaluate(() =>
		(window as unknown as {__mockMicTracks: MediaStreamTrack[]}).__mockMicTracks.map(track => track.readyState));
	await backing.click();
	expect(await tracks()).toEqual([]);
	const startCheck = page.getByRole('button', { name: 'Calibrate speakers' });
	await startCheck.click();
	await expect.poll(tracks).toEqual(['live']);
	await backing.click();
	await expect.poll(tracks).toEqual(['ended']);
	await backing.click();
	await startCheck.click();
	await expect(page.getByText('The microphone could not match the test hiss.')).toBeVisible({timeout: 20_000});
	await expect.poll(tracks).toEqual(['ended', 'ended']);
	await backing.click();
	await backing.click();
	await expect(startCheck).toBeEnabled();
	expect(await tracks()).toEqual(['ended', 'ended']);
});
