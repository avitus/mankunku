import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { audibleSample, stubCdnInstrumentSamples } from './fixtures/audio';
import { requireRealtimeAudio } from './fixtures/realtime-audio';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import type { SoloObservationWindow } from '../../src/lib/audio/solo-observer';
import type { RollingBackingBar } from '../../src/lib/audio/backing-rolling';
import type { GeneratedBacking } from '../../src/lib/audio/backing-generation';

/**
 * A real silent stream with explicit ownership counters; never asks the OS for a mic.
 * `level` above zero makes it a held 494 Hz tone instead, a soloist who plays throughout.
 */
async function microphone(page: Page, delayed = false, level = 0) {
	await page.addInitScript(({ delay, level }) => {
		// Keep wrappers reachable: WebKit may otherwise collect per-track method
		// overrides and re-create a native wrapper when getTracks() is called later.
		const state = { calls: 0, stopped: 0, release: () => {}, tracks: [] as MediaStreamTrack[] };
		Object.assign(window, { __soloMic: state });
		MediaDevices.prototype.getUserMedia = async () => {
			state.calls++;
			if (delay) await new Promise<void>((resolve) => { state.release = resolve; });
			const context = new AudioContext();
			await context.resume();
			const source = context.createOscillator();
			const gain = context.createGain();
			gain.gain.value = level;
			source.frequency.value = 494;
			const destination = context.createMediaStreamDestination();
			source.connect(gain).connect(destination);
			source.start();
			for (const track of destination.stream.getTracks()) {
				state.tracks.push(track);
				const stop = track.stop.bind(track);
				track.stop = () => { state.stopped++; stop(); source.stop(); void context.close(); };
			}
			return destination.stream;
		};
	}, { delay: delayed, level });
}

const micState = (page: Page) => page.evaluate(() => {
	const state = (window as unknown as { __soloMic: { calls: number; stopped: number } }).__soloMic;
	return { calls: state.calls, stopped: state.stopped };
});

async function setup(page: Page, delayed = false) {
	// Every pass here starts the transport before it asks for the microphone,
	// and on headless Linux Firefox that resume never settles: main's first
	// hosted run (2026-11-12) left all eleven cases at "Waiting for microphone".
	requireRealtimeAudio(page);
	await seedOnboardedAnonymous(page);
	await microphone(page, delayed);
	await stubCdnInstrumentSamples(page);
	await page.goto('/diagnostics/backing-mixer');
	await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption('swing');
	await page.getByRole('button', { name: '240', exact: true }).click();
}

test('microphone is explicit; a finite take exports causal replay evidence and parameter changes clear it', async ({ page }) => {
	await setup(page);
	// Twelve bars, not the default four. A bar's observation can only steer a
	// bar that starts after it arrives, so a four-bar pass has exactly one bar
	// (the second) that can yield a replayable feature, and Linux WebKit drops
	// input frames through its first two bars: `missing_frames`, nothing to
	// replay, on every attempt of main's first hosted run (2026-11-12).
	await page.getByTestId('lab-preset').selectOption('lab-blues-f');
	expect(await micState(page)).toEqual({ calls: 0, stopped: 0 });
	await expect(page.getByTestId('lab-listen')).toBeVisible();
	await expect(page.getByTestId('lab-replay-observations')).toBeDisabled();
	await page.getByTestId('lab-listen').click();
	await expect(page.getByTestId('lab-observation-status')).toContainText('Pass complete', { timeout: 20_000 });
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
	await expect(page.getByTestId('lab-replay-observations')).toBeEnabled();
	await page.getByTestId('lab-replay-observations').click();
	await expect(page.getByTestId('lab-ensemble-scope')).toContainText('Recorded microphone observations');
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const file = await pending;
	const data = JSON.parse(await readFile((await file.path())!, 'utf8')) as GeneratedBacking & {
		soloScenario: string;
		soloFeatures: { source: string; barIndex: number; observedAtBar: number }[];
		soloObservationTrace: { sessionId: string; phraseId: string; tempo: number; windows: SoloObservationWindow[] };
	};
	expect(data.soloScenario).toBe('microphone-replay');
	expect(data.soloObservationTrace.tempo).toBe(240);
	expect(data.soloObservationTrace.windows).toHaveLength(12);
	expect(data.soloObservationTrace.windows.every((window) => window.sessionId === data.soloObservationTrace.sessionId)).toBe(true);
	expect(data.soloFeatures.length).toBeGreaterThan(0);
	for (const window of data.soloObservationTrace.windows) {
		if (!window.feature) continue;
		expect(window.feature.source).toBe('microphone');
		expect(window.feature.barIndex).toBeGreaterThanOrEqual(Math.ceil(window.availableAtSeconds)); // 240 BPM: one second per bar
		expect(window.feature.barIndex).toBeGreaterThan(window.barIndex);
	}
	expect(data.ensemblePlan?.trace.some((bar) => bar.soloEvidence === 'resting')).toBe(true);
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 }); // replay never reopens input
	await page.getByTestId('lab-seed').fill('3');
	await page.getByTestId('lab-seed').blur();
	await expect(page.getByTestId('lab-replay-observations')).toBeDisabled();
	await expect(page.getByTestId('lab-observation-status')).toContainText('No captured observations');
});

test('cancelled microphone permission cannot start a late pass', async ({ page }) => {
	await setup(page, true);
	await page.getByTestId('lab-listen').click();
	await expect.poll(async () => (await micState(page)).calls).toBe(1);
	await page.getByTestId('lab-listen').click();
	await page.evaluate(() => (window as unknown as { __soloMic: { release(): void } }).__soloMic.release());
	await expect.poll(async () => (await micState(page)).stopped).toBe(1);
	await expect(page.getByRole('button', { name: 'Play loop', exact: true })).toBeEnabled();
	await expect(page.getByTestId('lab-replay-observations')).toBeDisabled();
});

test('navigation releases microphone permission that resolves after teardown', async ({ page }) => {
	await setup(page, true);
	await page.getByTestId('lab-listen').click();
	await expect.poll(async () => (await micState(page)).calls).toBe(1);
	await page.getByRole('link', { name: 'Musicality specification & progress' }).click();
	await expect(page).toHaveURL(/\/musicality$/);
	await page.evaluate(() => (window as unknown as { __soloMic: { release(): void } }).__soloMic.release());
	await expect.poll(async () => (await micState(page)).stopped).toBe(1);
});

test('rolling microphone take changes later decisions and exports the committed playback', async ({ page }) => {
	await setup(page);
	await page.getByTestId('lab-preset').selectOption('lab-blues-f');
	await page.getByTestId('lab-adapt').click({ timeout: 5000 });
	await expect(page.getByTestId('lab-ensemble-scope')).toContainText('upcoming bars');
	await expect(page.getByTestId('lab-observation-status')).toContainText('Adaptive pass complete', { timeout: 30_000 });
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const file = await pending;
	const data = JSON.parse(await readFile((await file.path())!, 'utf8'));
	expect(data.soloScenario).toBe('microphone-rolling');
	expect(data.rollingTake.session.status).toBe('complete');
	expect(data.rollingTake.playback.windows).toHaveLength(12);
	expect(data.rollingTake.session.receipts.length).toBeGreaterThan(0);
	expect(data.ensemblePlan.trace.slice(0, 2).every((bar: { soloEvidence: string }) => bar.soloEvidence === 'unavailable')).toBe(true);
	expect(data.ensemblePlan.trace.slice(2).some((bar: { soloEvidence: string }) => bar.soloEvidence === 'resting')).toBe(true);
	expect(data.bassEvents).toEqual(data.rollingTake.playback.generated.bassEvents);
	expect(data.compEvents).toEqual(data.rollingTake.playback.generated.compEvents);
	expect(data.drumEvents).toEqual(data.rollingTake.playback.generated.drumEvents);
	expect(data.ensembleDevelopment).toBeDefined();
	const windows = data.rollingTake.playback.windows as RollingBackingBar[];
	for (const field of ['pianoMotifs', 'bassTurnarounds', 'drumPhrases', 'bassFeel', 'pianoVoicings', 'pianoFeedback'] as const) {
		expect(data.ensembleDevelopment[field]).toEqual(windows.flatMap<unknown>(window => window.ensembleDevelopment[field] ?? []));
	}
	expect(data.ensembleDevelopment.pianoFeedback).toHaveLength(windows.length);
	for (const window of windows) {
		const feedback = window.ensembleDevelopment.pianoFeedback![0];
		expect(feedback.barIndex).toBe(window.fromBar);
		expect(feedback.acceptedAttacks).toEqual(window.compEvents.map(({ time, absBeat, notes }) => ({ time, absBeat, notes })));
		if (feedback.source) {
			expect(feedback.source.barIndex).toBe(window.fromBar - 1);
			const previous = windows.find(candidate => candidate.fromBar === feedback.source!.barIndex)!;
			for (const hit of feedback.source.hits) expect(previous.drumEvents).toContainEqual(hit);
		}
		if (feedback.action === 'yield') {
			expect(feedback.source).not.toBeNull();
			expect(window.compEvents).toHaveLength(0);
			expect(feedback.effectiveMaxAttacks).toBe(0);
		}
	}
	for (const receipt of data.rollingTake.session.receipts) {
		expect(receipt.receivedAtSeconds).toBeGreaterThanOrEqual(receipt.availableAtSeconds - 0.01);
		expect(receipt.nextBarAtReceipt).toBeGreaterThan(receipt.windowBar);
	}
	await page.getByTestId('lab-seed').fill('4'); await page.getByTestId('lab-seed').blur();
	await expect(page.getByTestId('lab-observation-status')).toContainText('No captured observations');
});

test('a playing microphone reaches the very next bar through an early reading', async ({ page }) => {
	requireRealtimeAudio(page);
	await seedOnboardedAnonymous(page);
	await microphone(page, false, 0.2);
	await stubCdnInstrumentSamples(page);
	await page.goto('/diagnostics/backing-mixer');
	await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption('swing');
	await page.getByRole('button', { name: '160', exact: true }).click();
	await page.getByTestId('lab-preset').selectOption('lab-blues-f');
	await page.getByTestId('lab-adapt').click({ timeout: 5000 });
	await expect(page.getByTestId('lab-observation-status')).toContainText('Adaptive pass complete', { timeout: 60_000 });
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const data = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
	expect(data.rollingTake.session.status).toBe('complete');
	type Receipt = { windowBar: number; nextBarAtReceipt: number; provisional?: true; availableAtSeconds: number;
		feature: { barIndex: number; observedAtBar: number } };
	const receipts = data.rollingTake.session.receipts as Receipt[];
	const early = receipts.filter(receipt => receipt.provisional);
	const barSeconds = 240 / 160;
	console.log(`early readings for bars ${early.map(receipt => receipt.windowBar).join(', ')}; bar-line readings for bars ${receipts.filter(receipt => !receipt.provisional).map(receipt => receipt.windowBar).join(', ')}`);
	// The backing masks the tone in some bars. Where it is heard, it is read while the bar sounds, in time for the bar being decided.
	expect(early.length).toBeGreaterThanOrEqual(3);
	for (const receipt of early) {
		expect(receipt.nextBarAtReceipt).toBe(receipt.windowBar + 1);
		expect(receipt.feature).toMatchObject({ barIndex: receipt.windowBar + 1, observedAtBar: receipt.windowBar });
		expect(receipt.availableAtSeconds).toBeGreaterThanOrEqual((receipt.windowBar + 0.5) * barSeconds);
		expect(receipt.availableAtSeconds).toBeLessThan((receipt.windowBar + 1) * barSeconds);
	}
	// Each bar's own reading still arrives at its bar line, at most once.
	const finished = receipts.filter(receipt => !receipt.provisional).map(receipt => receipt.windowBar);
	expect(new Set(finished).size).toBe(finished.length);
	expect(finished.length).toBeGreaterThanOrEqual(3);
	expect(data.ensemblePlan.trace.some((bar: { soloEvidence: string }) => bar.soloEvidence === 'active')).toBe(true);
});

test('cross-loop adaptation keeps the microphone, chronology, replay and full bounce across three loops', async ({ page }) => {
	test.setTimeout(60_000);
	await setup(page);
	await page.getByTestId('lab-adaptive-loops').selectOption('3', { timeout: 3000 });
	await page.getByTestId('lab-adapt-loops').click();
	await expect(page.getByTestId('lab-observation-status')).toContainText('Loop 2 of 3', { timeout: 15_000 });
	expect(await micState(page)).toEqual({ calls: 1, stopped: 0 });
	await expect(page.getByTestId('lab-observation-status')).toContainText('Adaptive loops complete', { timeout: 20_000 });
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
	const exported = async () => {
		const pending = page.waitForEvent('download');
		await page.getByRole('button', { name: 'Export events JSON' }).click();
		return JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
	};
	const data = await exported();
	expect(data.soloScenario).toBe('microphone-rolling-loops');
	expect(data.rollingTake.definition.loopCount).toBe(3);
	expect(data.performanceForm.totalBars).toBe(12);
	expect(data.soloObservationTrace.windows).toHaveLength(12);
	expect(data.rollingTake.playback.windows).toHaveLength(12);
	for (let bar = 0; bar < 12; bar++) {
		const window = data.rollingTake.playback.windows[bar];
		expect(window.fromBar).toBe(bar);
		expect(window.loopIndex).toBe(Math.floor(bar / 4));
		expect(window.sourceBarIndex).toBe(bar % 4);
		if (bar) expect(window.previousCheckpointId).toBe(data.rollingTake.playback.windows[bar - 1].checkpoint.checkpointId);
	}
	expect(data.ensemblePlan.trace.slice(4).some((bar: { soloEvidence: string }) => bar.soloEvidence === 'resting')).toBe(true);
	expect(data.rollingTake.playback.dispatches.every((entry: { status: string }) => entry.status === 'played')).toBe(true);
	expect(data.bassEvents).toEqual(data.rollingTake.playback.generated.bassEvents);
	await page.getByTestId('lab-bounce').click();
	const wav = page.getByRole('link', { name: /^Download .*\.wav$/ });
	await expect(wav).toBeVisible({ timeout: 20_000 });
	const duration = await wav.evaluate(async (link: HTMLAnchorElement) => {
		const bytes = new DataView(await (await fetch(link.href)).arrayBuffer());
		return bytes.getUint32(40, true) / bytes.getUint32(28, true);
	});
	expect(duration).toBeCloseTo(14.5, 1); // all twelve one-second bars plus the room tail
	await page.getByTestId('lab-replay-observations').click();
	const replay = await exported();
	expect(replay.soloScenario).toBe('microphone-replay');
	expect(replay.performanceForm.totalBars).toBe(12);
	expect(replay.ensemblePlan.bars).toHaveLength(12);
	expect(replay.bassEvents.some((event: { absBeat: number }) => event.absBeat >= 32)).toBe(true);
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
});

test('stopping in the second adaptive loop releases input and retains an honest partial export', async ({ page }) => {
	await setup(page);
	await page.getByTestId('lab-adapt-loops').click();
	await expect(page.getByTestId('lab-observation-status')).toContainText('Loop 2 of 2', { timeout: 15_000 });
	await page.getByTestId('lab-adapt-loops').click();
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
	await expect(page.getByTestId('lab-bounce')).toBeDisabled();
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const data = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
	expect(data.rollingTake.session.status).toBe('stopped');
	expect(data.rollingTake.session.nextBar).toBeGreaterThan(4);
	expect(data.rollingTake.session.nextBar).toBeLessThan(8);
	await page.getByRole('button', { name: 'Play loop', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
});

for (const loopCount of [1, 2]) test(`cancelled rolling permission (${loopCount} loops) cannot resume after a new loop starts`, async ({ page }) => {
	await setup(page, true);
	const button = page.getByTestId(loopCount === 1 ? 'lab-adapt' : 'lab-adapt-loops');
	await button.click();
	await expect.poll(async () => (await micState(page)).calls).toBe(1);
	await button.click();
	await page.getByRole('button', { name: 'Play loop', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await page.evaluate(() => (window as unknown as { __soloMic: { release(): void } }).__soloMic.release());
	await expect.poll(async () => (await micState(page)).stopped).toBe(1);
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await expect(page.getByTestId('lab-replay-observations')).toBeDisabled();
});

for (const loopCount of [1, 3]) test(`rolling adaptive playback (${loopCount} loops) produces live audio throughout its committed form`, async ({ page, browserName }) => {
	requireRealtimeAudio(page);
	test.setTimeout(180_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page, audibleSample());
	await microphone(page);
	await page.addInitScript(() => {
		const readings: { time: number; rms: number }[] = [];
		const taps: { context: BaseAudioContext; analyser: AnalyserNode; buffer: Float32Array<ArrayBuffer> }[] = [];
		Object.assign(window, { __rollingAudio: { readings, taps } });
		const connect = AudioNode.prototype.connect;
		AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode | AudioParam, output?: number, input?: number) {
			if (destination instanceof AudioDestinationNode) {
				const analyser = this.context.createAnalyser(); analyser.fftSize = 1024;
				Reflect.apply(connect, this, [analyser, 0, 0]);
				taps.push({ context: this.context, analyser, buffer: new Float32Array(1024) });
			}
			if (destination instanceof AudioParam) return Reflect.apply(connect, this, [destination, output ?? 0]);
			return Reflect.apply(connect, this, [destination, output ?? 0, input ?? 0]);
		} as typeof AudioNode.prototype.connect;
		setInterval(() => {
			for (const { context, analyser, buffer } of taps) {
				analyser.getFloatTimeDomainData(buffer);
				readings.push({ time: context.currentTime, rms: Math.sqrt(buffer.reduce((sum, value) => sum + value * value, 0) / buffer.length) });
			}
		}, 40);
	});
	await page.goto('/diagnostics/backing-mixer');
	await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption('swing');
	await page.getByRole('button', { name: '160', exact: true }).click();
	if (loopCount > 1) await page.getByTestId('lab-adaptive-loops').selectOption(String(loopCount));
	await page.getByTestId(loopCount === 1 ? 'lab-adapt' : 'lab-adapt-loops').click();
	await expect(page.getByTestId('lab-observation-status')).toContainText(loopCount === 1 ? 'Adaptive pass complete' : 'Adaptive loops complete', { timeout: 120_000 });
	const pending = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Export events JSON' }).click();
	const file = await pending;
	const data = JSON.parse(await readFile((await file.path())!, 'utf8'));
	const signal = await page.evaluate(({ start, duration }) => {
		const readings = (window as unknown as { __rollingAudio: { readings: { time: number; rms: number }[] } }).__rollingAudio.readings;
		return Array.from({ length: Math.floor(duration / 0.5) }, (_, bucket) => Math.max(0, ...readings
			.filter((item) => item.time >= start + bucket * 0.5 && item.time < start + (bucket + 1) * 0.5).map((item) => item.rms)));
	}, { start: data.rollingTake.startAudioTime, duration: 6 * loopCount });
	expect(data.rollingTake.playback.dispatches.every((entry: { status: string }) => entry.status === 'played')).toBe(true);
	expect(signal.filter((rms) => rms > 0.001).length / signal.length, `live output RMS buckets: ${signal}`).toBeGreaterThan(0.8);
	expect(signal.slice(-3).every((rms) => rms > 0.001)).toBe(true);
	for (let loop = 1; loop < loopCount; loop++) {
		expect(signal.slice(loop * 12 - 1, loop * 12 + 2).every((rms) => rms > 0.001), `audio around loop seam ${loop}`).toBe(true);
	}
	console.log(`${browserName} rolling live RMS (${loopCount} loops): ${signal.map((rms) => rms.toFixed(4)).join(', ')}`);
});

for (const style of ['bossa-nova', 'ballad', 'straight']) {
	test(`${style} adapts across loops with native events and a single microphone lifetime`, async ({ page }) => {
		await setup(page);
		await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption(style);
		await page.getByTestId('lab-adaptive-loops').selectOption('2');
		await page.getByTestId('lab-adapt-loops').click();
		await expect(page.getByTestId('lab-observation-status')).toContainText('Adaptive loops complete', { timeout: 20_000 });
		expect(await micState(page)).toEqual({ calls: 1, stopped: 1 });
		const pending = page.waitForEvent('download');
		await page.getByRole('button', { name: 'Export events JSON' }).click();
		const data = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
		expect(data.rollingTake.definition.style).toBe(style);
		expect(data.rollingTake.playback.windows).toHaveLength(8);
		expect(data.rollingTake.session.status).toBe('complete');
		expect(data.rollingTake.playback.dispatches.every((entry: { status: string }) => entry.status === 'played')).toBe(true);
		expect(data.ensemblePlan.trace.some((bar: { soloEvidence: string }) => bar.soloEvidence === 'resting')).toBe(true);
		if (style === 'ballad') expect(data.bassEvents.every((event: { absBeat: number }) => event.absBeat % 2 === 0)).toBe(true);
		if (style === 'bossa-nova') expect(data.drumEvents.filter((event: { drum: string }) => event.drum === 'hihat')).toHaveLength(8 * 8);
	});
}

/**
 * A horn that plays the first beat and a bit of every bar on one note and then stops: a phrase end in every
 * bar, early enough to be answered. The lab's status line starts the horn, so its bars line up with the band's.
 */
async function phrasingHorn(page: Page, midi: number) {
	await page.addInitScript(({ frequency }) => {
		const state = { calls: 0, stopped: 0, start: (_barSeconds: number, _bars: number, _leadSeconds: number) => {} };
		Object.assign(window, { __soloMic: state });
		MediaDevices.prototype.getUserMedia = async () => {
			state.calls++;
			const context = new AudioContext();
			await context.resume();
			const source = context.createOscillator();
			const gain = context.createGain();
			gain.gain.value = 0;
			source.frequency.value = frequency;
			const destination = context.createMediaStreamDestination();
			source.connect(gain).connect(destination);
			source.start();
			state.start = (barSeconds, bars, leadSeconds) => {
				const first = context.currentTime + leadSeconds;
				for (let bar = 0; bar < bars; bar++) {
					gain.gain.setValueAtTime(0.2, first + bar * barSeconds + 0.05);
					gain.gain.setValueAtTime(0, first + bar * barSeconds + 0.6);
				}
			};
			for (const track of destination.stream.getTracks()) {
				const stop = track.stop.bind(track);
				track.stop = () => { state.stopped++; stop(); source.stop(); void context.close(); };
			}
			return destination.stream;
		};
	}, { frequency: 440 * 2 ** ((midi - 69) / 12) });
}

test('the piano answers a live horn that ends its phrases early, and plays the released band when asked not to', async ({ page }) => {
	requireRealtimeAudio(page);
	test.setTimeout(240_000);
	const horn = 73; // The C sharp above the treble staff's middle line.
	await seedOnboardedAnonymous(page);
	await phrasingHorn(page, horn);
	await stubCdnInstrumentSamples(page);
	await page.goto('/diagnostics/backing-mixer');
	await page.getByRole('combobox', { name: 'Style', exact: true }).selectOption('swing');
	await page.getByRole('slider').first().fill('120');
	await page.getByTestId('lab-preset').selectOption('lab-blues-f');
	await expect(page.getByTestId('lab-answering')).toBeChecked();
	await expect(page.getByTestId('lab-answering-scope')).toContainText('by about beat 3 at this tempo');
	await page.getByTestId('lab-answer-lift').selectOption('16');

	type Receipt = { windowBar: number; provisional?: true; feature: { barIndex: number; release?: { beat: number; midi: number } } };
	type Chord = { absBeat: number; velocity: number; soloistAnswer?: { fromBar: number; heardMidi: number; topMidi: number; exact: boolean } };
	/** Start the horn the moment the band starts, play a take through and export it. */
	async function take(button: 'lab-adapt' | 'lab-adapt-loops', bars: number) {
		await page.evaluate((bars) => {
			const status = document.querySelector('[data-testid="lab-observation-status"]')!;
			const observer = new MutationObserver(() => {
				if (!status.textContent?.includes('Listening and adapting')) return;
				observer.disconnect();
				// The status changes about three tenths of a second before the first bar sounds.
				(window as unknown as { __soloMic: { start(barSeconds: number, bars: number, leadSeconds: number): void } }).__soloMic.start(2, bars, 0.3);
			});
			observer.observe(status, { childList: true, characterData: true, subtree: true });
		}, bars);
		await page.getByTestId(button).click({ timeout: 5000 });
		await expect(page.getByTestId('lab-observation-status')).toContainText(/Adaptive (pass|loops) complete/, { timeout: 90_000 });
		const pending = page.waitForEvent('download');
		await page.getByRole('button', { name: 'Export events JSON' }).click();
		const data = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
		expect(data.rollingTake.session.status).toBe('complete');
		return { definition: data.rollingTake.definition as { soloistKeysVersion?: 1; soloistAnswerLift?: number; totalBars: number },
			ends: (data.rollingTake.session.receipts as Receipt[]).filter(receipt => receipt.feature.release),
			chords: data.compEvents as Chord[] };
	}

	// Two times through the blues: twenty-four bars, a phrase end in each.
	await page.getByTestId('lab-adaptive-loops').selectOption('2');
	const answering = await take('lab-adapt-loops', 24);
	expect(answering.definition).toMatchObject({ soloistKeysVersion: 1, soloistAnswerLift: 16, totalBars: 24 });
	console.log(`phrase ends heard in bars ${answering.ends.map(end => end.windowBar + 1).join(', ')}; answered in bars ${[...new Set(answering.chords.flatMap(chord => chord.soloistAnswer ? [Math.floor(chord.absBeat / 4) + 1] : []))].join(', ')}`);
	// The band's own notes hide the horn in some bars. Most phrase ends are still heard while their bar sounds.
	expect(answering.ends.length).toBeGreaterThanOrEqual(8);
	for (const end of answering.ends) {
		expect(end.provisional).toBe(true);
		expect(end.feature.barIndex).toBe(end.windowBar + 1);
		expect(end.feature.release!.midi).toBe(horn);
		// The horn stops about a beat and a fifth into the bar.
		expect(end.feature.release!.beat).toBeGreaterThan(0.6);
		expect(end.feature.release!.beat).toBeLessThan(2.4);
	}
	const answers = answering.chords.filter(chord => chord.soloistAnswer);
	expect(answers.length).toBeGreaterThanOrEqual(1);
	for (const chord of answers) {
		const bar = Math.floor(chord.absBeat / 4);
		expect(chord.absBeat - bar * 4).toBeLessThan(2.5);
		expect(chord.soloistAnswer).toMatchObject({ fromBar: bar - 1, heardMidi: horn });
		expect(answering.ends.map(end => end.windowBar)).toContain(bar - 1);
	}
	const answeredBars = new Set(answers.map(chord => Math.floor(chord.absBeat / 4)));
	await expect(page.getByTestId('lab-phrase-ends')).toContainText(
		`${answering.ends.length} phrase ends heard in time · ${answeredBars.size} answered`);
	await expect(page.getByTestId('lab-phrase-ends')).toContainText('on your ');
	await expect(page.getByTestId('lab-ensemble-scope')).toContainText('answers the end of a phrase');

	// The same horn with the box cleared: the released band, told nothing about where a phrase ended.
	await page.getByTestId('lab-answering').uncheck();
	await expect(page.getByTestId('lab-answer-lift')).toBeDisabled();
	const released = await take('lab-adapt', 12);
	expect(released.definition.soloistKeysVersion).toBeUndefined();
	expect(released.definition.soloistAnswerLift).toBeUndefined();
	expect(released.ends).toEqual([]);
	expect(released.chords.filter(chord => chord.soloistAnswer)).toEqual([]);
	await expect(page.getByTestId('lab-phrase-ends')).toHaveCount(0);
});
