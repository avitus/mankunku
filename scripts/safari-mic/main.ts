import { microphoneConstraints } from '../../src/lib/audio/microphone-constraints';
import { monitorCaptureRate, prepareRateMonitor, type Observation } from '../../src/lib/audio/capture-rate-monitor';
import { CaptureRate } from '../../src/lib/audio/capture-rate';
import { MicStartupError, stabilizeMicrophone } from '../../src/lib/audio/mic-stabilization';

const run = document.querySelector<HTMLButtonElement>('#run')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const save = document.querySelector<HTMLButtonElement>('#save')!;
const mode = document.querySelector<HTMLSelectElement>('#mode')!;
const compare = document.querySelector<HTMLInputElement>('#compare')!;
const canRecord = typeof MediaRecorder !== 'undefined';
if (!canRecord) {
	compare.disabled = true;
	compare.parentElement?.append(' (unavailable in this browser)');
}
const status = document.querySelector<HTMLElement>('#status')!;
const detail = document.querySelector<HTMLElement>('#detail')!;
const progress = document.querySelector('progress')!;
const results: object[] = [];
const seconds = 32;

/** Leave the actual input node uncreated while Core Audio changes routes.
 * Sleeping after creating the node would still let its input queue fill. */
async function waitForRoute(signal: AbortSignal): Promise<void> {
	status.textContent = 'Mic open · waiting six seconds to connect…';
	detail.textContent = 'The test sound will start after this silent interval.';
	await new Promise<void>(resolve => {
		const timer = window.setTimeout(resolve, 6000);
		signal.addEventListener('abort', () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
	});
	signal.throwIfAborted();
}

/** Non-repeating, deterministic broadband reference, gently faded at each end. */
function fillNoise(output: Float32Array): void {
	let seed = 1481;
	for (let i = 0; i < output.length; i++) {
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		output[i] = seed * 2e-11 * Math.min(1, i / 2048, (output.length - i) / 2048);
	}
}

/** Require useful coverage even at startup. Never pass silent input or a missing worker. */
function verdict(readings: Observation[]): string {
	const matched = readings.filter(r => r.scale !== null);
	const changes = matched.filter(r => r.scale !== 1);
	if (changes.length) {
		const first = changes[0];
		const recovery = matched.find(r => r.scale === 1 && r.end > changes.at(-1)!.end);
		return (first.scale === 0.95 ? 'Fast' : 'Slow') + ' at ' + first.end.toFixed(1) + ' s' +
			(recovery ? ', normal again at ' + recovery.end.toFixed(1) + ' s' : '');
	}
	const covered = matched.length >= seconds * 3 && matched[0].end < 1.5 &&
		matched.at(-1)!.end > seconds - 1 && matched.every((r, i) => !i || r.end - matched[i - 1].end < 1);
	if (covered) return 'Normal speed observed';
	if (!readings.length) return 'Inconclusive · no observations';
	if (!matched.length) return 'Inconclusive · no consistent return';
	return 'Inconclusive · gaps in the return';
}

/** Report the timing of useful evidence, including missed startup and late dropouts. */
function coverage(rows: Observation[]): {
	matches: number; blocks: number; grouped: number;
	first: number | undefined; last: number | undefined; longestGap: number;
} {
	const matches = rows.filter(r => r.scale !== null);
	const edges = [0, ...matches.map(r => r.end), seconds];
	return {
		matches: matches.length, blocks: rows.length,
		grouped: matches.filter(r => r.grouped).length,
		first: matches[0]?.end, last: matches.at(-1)?.end,
		longestGap: Math.max(...edges.slice(1).map((end, i) => end - edges[i]))
	};
}

/** Measure both sides of the tap before the worker takes ownership of the buffers. */
function rms(samples: Float32Array): number {
	let energy = 0;
	for (const sample of samples) energy += sample * sample;
	return Math.sqrt(energy / samples.length);
}

/** Retain only summary data. Even a startup timeout needs an exportable clock trace. */
function saveRun(result: object, label: string): void {
	results.push(result);
	const item = document.createElement('li');
	item.textContent = mode.selectedOptions[0].text[0] + ' · ' + label;
	document.querySelector('ol')!.append(item);
	save.disabled = false;
}

/** Compare two independent captures. Pad for recorder startup skew. */
function compareSignals(input: Float32Array, reference: Float32Array, rate: number): Observation[] {
	const detector = new CaptureRate(rate);
	const n = detector.frames;
	const output = new Float32Array(Math.max(reference.length, input.length + 2 * n));
	output.set(reference);
	const rows: Observation[] = [];
	for (let i = 0; i + n <= input.length; i += n) {
		const start = i + 2 * n;
		rows.push({ ...detector.push(output.subarray(start, start + n), input.subarray(i, i + n)), end: (i + n) / rate });
	}
	return rows;
}

/** Permission prompts cannot be dismissed by the page. Release late grants after Stop. */
function requestInput(signal: AbortSignal): Promise<MediaStream> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const abort = (): void => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		navigator.mediaDevices.getUserMedia(microphoneConstraints()).then(stream => {
			if (signal.aborted) stream.getTracks().forEach(track => track.stop());
			else resolve(stream);
		}, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

/** A fresh graph per run, with no site settings, storage, credentials or audio uploads. */
async function measure(): Promise<void> {
	const ctx = new AudioContext();
	const life = new AbortController();
	const { signal } = life;
	const readings: Observation[] = [];
	const levels: { end: number; rms: number; outputRms: number }[] = [];
	const started = new Date().toISOString();
	const marks: { event: string; wall: number; audio: number }[] = [];
	const wall = performance.now();
	/** Keep both clocks so a delayed callback alone cannot look like mic drift. */
	const mark = (event: string): number => marks.push({ event, wall: (performance.now() - wall) / 1000, audio: ctx.currentTime });
	/** Stop the monitor and outstanding sample requests together. */
	const cancel = (): void => life.abort();
	let stream: MediaStream | undefined;
	let recorder: MediaRecorder | undefined;
	let timer: number | undefined;
	let clockTimer: number | undefined;
	const clock: { wallMs: number; audioMs: number }[] = [];
	run.disabled = mode.disabled = compare.disabled = true;
	stop.disabled = false;
	stop.onclick = cancel;
	window.addEventListener('pagehide', cancel);
	progress.value = 0;
	status.textContent = 'Preparing audio…';
	detail.textContent = 'Allow microphone access if prompted.';
	try {
		await ctx.resume();
		await prepareRateMonitor(ctx, signal);
		const list: string[] = await (await fetch('/samples.json', { signal })).json();
		/** Use the same local decoding workload for all startup orders. */
		const load = async (): Promise<void> => {
			mark('decode start');
			await Promise.all(list.map(async url => {
				const response = await fetch(url, { signal });
				await ctx.decodeAudioData(await response.arrayBuffer());
			}));
			mark('decode complete');
		};
		const ref = ctx.createBuffer(1, seconds * ctx.sampleRate, ctx.sampleRate);
		fillNoise(ref.getChannelData(0));
		const output = ctx.createGain();
		output.connect(ctx.destination);
		const automatic = mode.value === 'automatic';
		const preload = automatic || mode.value === 'prepared' || mode.value === 'settled';
		if (preload) await load();
		signal.throwIfAborted();
		mark('request mic');
		stream = await requestInput(signal);
		signal.throwIfAborted();
		mark('mic ready');
		// A single maximum cannot distinguish a pause during route setup
		// from a sustained difference in recording speed. Keep both clocks.
		const micWall = performance.now();
		const micAudio = ctx.currentTime;
		clockTimer = window.setInterval(() => {
			clock.push({
				wallMs: Math.round(performance.now() - micWall),
				audioMs: Math.round((ctx.currentTime - micAudio) * 1000)
			});
		}, 100);
		const track = stream.getAudioTracks()[0];
		const { sampleRate, echoCancellation, noiseSuppression, autoGainControl } = track.getSettings();
		if (mode.value === 'settled') await waitForRoute(signal);
		const waitMs = automatic ? await stabilizeMicrophone(ctx, track, signal, () => {
			status.textContent = 'Preparing microphone…';
			detail.textContent = 'Checking the Safari audio clock before connecting the input.';
		}) : 0;
		signal.throwIfAborted();
		if (track.readyState !== 'live') throw new Error('Microphone disconnected before the test began.');
		const startupLagMs = Math.round(performance.now() - micWall - 1000 * (ctx.currentTime - micAudio));
		const startup = !automatic ? '' : waitMs ? 'Clock settled after ' + (waitMs / 1000).toFixed(1) + ' s' :
			'Automatic wait skipped · use Safari on a Mac';
		mark('attach input');
		const clockStart = performance.now();
		const audioStart = ctx.currentTime;
		const source = ctx.createMediaStreamSource(stream);
		const analyser = ctx.createAnalyser();
		source.connect(analyser);
		const input = mode.value === 'dual' ? ctx.createMediaStreamSource(stream) : source;
		const webAudio = compare.checked ? new Float32Array(ref.length) : undefined;
		let start = ctx.currentTime;
		const drain = monitorCaptureRate(ctx, input, output, row => {
			const end = row.end - start;
			if (end > 0 && end <= seconds + 0.2) readings.push({ ...row, end });
		}, signal, (samples, end, outputSamples) => {
			levels.push({ end: end - start, rms: rms(samples), outputRms: rms(outputSamples) });
			if (!webAudio) return;
			const index = Math.round((end - start) * ctx.sampleRate) - samples.length;
			if (index >= 0 && index + samples.length <= webAudio.length) webAudio.set(samples, index);
		});
		const chunks: Blob[] = [];
		let stopped: Promise<void> | undefined;
		if (webAudio && canRecord) {
			try {
				recorder = new MediaRecorder(stream);
				recorder.ondataavailable = event => chunks.push(event.data);
				stopped = new Promise(resolve => { recorder!.onstop = () => resolve(); });
				recorder.start();
			} catch {
				recorder = undefined;
			}
		}
		const sound = ctx.createBufferSource();
		sound.buffer = ref;
		sound.connect(output);
		start = ctx.currentTime + 0.1;
		sound.start(start);
		mark('reference scheduled');
		status.textContent = 'Listening for the reference…';
		let maxLagMs = 0;
		timer = window.setInterval(() => {
			const elapsed = ctx.currentTime - start;
			progress.value = Math.max(0, elapsed);
			maxLagMs = Math.max(maxLagMs, Math.round(performance.now() - clockStart - (ctx.currentTime - audioStart) * 1000));
			detail.textContent = Math.floor(progress.value) + ' / 32 s · ' + readings.filter(r => r.scale).length +
				' matches · peak audio clock lag ' + maxLagMs + ' ms';
		}, 200);
		const done = new Promise<void>(resolve => {
			sound.onended = () => window.setTimeout(resolve, 400);
			signal.addEventListener('abort', () => resolve(), { once: true });
		});
		await Promise.all([done, preload ? Promise.resolve() : load()]);
		signal.throwIfAborted();
		mark('end');
		const settled = drain(start);
		clearInterval(timer);
		clearInterval(clockTimer);
		if (recorder?.state === 'recording') recorder.stop();
		stream.getTracks().forEach(t => t.stop());
		let direct: Observation[] | undefined;
		let relative: Observation[] | undefined;
		if (recorder && webAudio) {
			status.textContent = 'Comparing the direct microphone track…';
			await Promise.race([stopped, new Promise(resolve => setTimeout(resolve, 2500))]);
			try {
				const decoded = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
				const raw = decoded.getChannelData(0);
				direct = compareSignals(raw, ref.getChannelData(0), ctx.sampleRate);
				relative = compareSignals(webAudio, raw, ctx.sampleRate);
			} catch { direct = relative = []; }
		}
		const complete = await settled;
		signal.throwIfAborted();
		const stats = coverage(readings);
		const acoustic = !complete ? 'Inconclusive · incomplete microphone check'
			: readings.length && levels.length && levels.every(r => !r.rms)
			? 'Inconclusive · silent microphone' : verdict(readings);
		const summary = (startup ? startup + ' · ' : '') + acoustic +
			' · ' + stats.matches + '/' + stats.blocks + ' matches' + (direct && relative ?
			' · Direct track — ' + verdict(direct) + ' · Web Audio relative to track — ' + verdict(relative) :
			webAudio ? ' · Direct track unavailable' : '');
		const timing = 'Clock lag before connection ' + startupLagMs + ' ms, after connection ' + maxLagMs + ' ms';
		saveRun({ started, mode: mode.value, browser: navigator.userAgent, contextRate: ctx.sampleRate, clock, startupLagMs,
			mic: { sampleRate, echoCancellation, noiseSuppression, autoGainControl }, summary, marks, maxLagMs, readings, direct, relative,
			startup, waitMs: automatic ? waitMs : undefined, acoustic, coverage: stats, levels }, summary + ' · ' + timing);
		status.textContent = summary;
		detail.textContent = timing + ' · Longest gap ' + stats.longestGap.toFixed(1) + ' s' +
			' · ' + stats.grouped + ' matches from repeated weak returns';
	} catch (error) {
		status.textContent = signal.aborted ? 'Stopped' : 'Test incomplete';
		detail.textContent = signal.aborted ? 'No result saved.' : String(error);
		if (!signal.aborted && error instanceof MicStartupError) {
			mark('startup failed');
			saveRun({ started, mode: mode.value, browser: navigator.userAgent, contextRate: ctx.sampleRate,
				clock, marks, startup: 'failed', summary: error.message }, error.message);
		}
	} finally {
		cancel();
		clearInterval(timer);
		clearInterval(clockTimer);
		window.removeEventListener('pagehide', cancel);
		if (recorder?.state === 'recording') recorder.stop();
		stream?.getTracks().forEach(t => t.stop());
		await ctx.close();
		stop.disabled = true;
		run.disabled = mode.disabled = false;
		compare.disabled = !canRecord;
	}
}

run.onclick = measure;
save.onclick = () => {
	const link = document.createElement('a');
	link.download = 'mankunku-mic-check.json';
	link.href = URL.createObjectURL(new Blob([JSON.stringify(results, null, 2)], { type: 'application/json' }));
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};

/** A repeatable positive control even when the Mac never develops a backlog. */
function selfTest(): boolean {
	const rate = 44100;
	const source = new Float32Array(4 * rate);
	fillNoise(source);
	const input = new Float32Array(source.length);
	let pos = -0.4 * rate;
	for (let i = 0; i < input.length; i++) {
		input[i] = source[Math.floor(pos)] ?? 0;
		pos += i < rate * 2 ? 1 / 0.95 : 1;
	}
	const rows = compareSignals(input, source, rate);
	if (!rows.some(r => r.end <= 2 && r.scale === 0.95) || rows.at(-1)?.scale !== 1) return false;

	// The first few matches can pass even if the return vanishes as the
	// playback history fills. Check reflections after a drop in return level.
	const detector = new CaptureRate(rate);
	const delay = Math.round(rate * 0.089);
	let seed = 1957;
	for (let i = 0; i < input.length; i++) {
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		input[i] = (seed * 2e-11 * 2.9 + (source[i - delay] ?? 0) +
			0.98 * (source[i - delay - 93] ?? 0)) * (i < 2 * rate ? 0.09 : 0.03);
	}
	let matches = 0;
	let grouped = 0;
	const n = detector.frames;
	for (let i = 0; i + n <= source.length; i += n) {
		const reading = detector.push(source.subarray(i, i + n), input.subarray(i, i + n));
		if (reading.scale && reading.scale !== 1) return false;
		if (i >= 2 * rate && reading.scale === 1) matches++;
		if (reading.grouped) grouped++;
	}
	return matches >= 8 && grouped > 0;
}

const verified = selfTest();
document.querySelector('#control')!.textContent = verified
	? 'Synthetic check passed. The detector caught a fast input returning to normal and tracked weak reflections.'
	: 'Synthetic check failed. Results on this browser are unreliable.';
run.disabled = !verified;
