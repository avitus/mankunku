import { microphoneConstraints } from '../../src/lib/audio/microphone-constraints';
import { monitorCaptureRate, prepareRateMonitor, type Observation } from '../../src/lib/audio/capture-rate-monitor';
import { CaptureRate } from '../../src/lib/audio/capture-rate';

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
async function waitForRoute(signal: AbortSignal) {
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
function fillNoise(output: Float32Array) {
	let seed = 1481;
	for (let i = 0; i < output.length; i++) {
		seed = Math.imul(seed, 1664525) + 1013904223 | 0;
		output[i] = seed * 2e-11 * Math.min(1, i / 2048, (output.length - i) / 2048);
	}
}

/** Require useful coverage even at startup. Never pass silent input or a missing worker. */
function verdict(readings: Observation[]) {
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
	return covered ? 'Normal speed observed' : 'Inconclusive';
}

/** Compare two independent captures. Pad for recorder startup skew. */
function compareSignals(input: Float32Array, reference: Float32Array, rate: number) {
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

/** A fresh graph per run, with no site settings, storage, credentials or audio uploads. */
async function measure() {
	const ctx = new AudioContext();
	const life = new AbortController();
	const { signal } = life;
	const readings: Observation[] = [];
	const started = new Date().toISOString();
	const marks: { event: string; wall: number; audio: number }[] = [];
	const wall = performance.now();
	/** Keep both clocks so a delayed callback alone cannot look like mic drift. */
	const mark = (event: string) => marks.push({ event, wall: (performance.now() - wall) / 1000, audio: ctx.currentTime });
	/** Stop the monitor and outstanding sample requests together. */
	const cancel = () => life.abort();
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
		/** Use the same local decoding workload for all three startup orders. */
		const load = async () => {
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
		const preload = mode.value === 'prepared' || mode.value === 'settled';
		if (preload) await load();
		signal.throwIfAborted();
		mark('request mic');
		stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints());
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
		if (track.readyState !== 'live') throw new Error('Microphone disconnected before the test began.');
		const startupLagMs = Math.round(performance.now() - micWall - 1000 * (ctx.currentTime - micAudio));
		mark('attach input');
		const source = ctx.createMediaStreamSource(stream);
		const analyser = ctx.createAnalyser();
		source.connect(analyser);
		const input = mode.value === 'dual' ? ctx.createMediaStreamSource(stream) : source;
		const webAudio = compare.checked ? new Float32Array(ref.length) : undefined;
		let start = ctx.currentTime;
		monitorCaptureRate(ctx, input, output, row => {
			const end = row.end - start;
			if (end > 0 && end <= seconds + 0.2) readings.push({ ...row, end });
		}, signal, webAudio && ((samples, end) => {
			const index = Math.round((end - start) * ctx.sampleRate) - samples.length;
			if (index >= 0 && index + samples.length <= webAudio.length) webAudio.set(samples, index);
		}));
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
		const clockStart = performance.now();
		let maxLagMs = 0;
		timer = window.setInterval(() => {
			const elapsed = ctx.currentTime - start;
			progress.value = Math.max(0, elapsed);
			maxLagMs = Math.max(maxLagMs, Math.round(performance.now() - clockStart - (elapsed + 0.1) * 1000));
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
		signal.throwIfAborted();
		const summary = verdict(readings) + (direct && relative ?
			' · Direct track — ' + verdict(direct) + ' · Web Audio relative to track — ' + verdict(relative) :
			webAudio ? ' · Direct track unavailable' : '');
		results.push({ started, mode: mode.value, browser: navigator.userAgent, contextRate: ctx.sampleRate, clock, startupLagMs,
			mic: { sampleRate, echoCancellation, noiseSuppression, autoGainControl }, summary, marks, maxLagMs, readings, direct, relative });
		status.textContent = summary;
		const item = document.createElement('li');
		item.textContent = mode.selectedOptions[0].text[0] + ' · ' + summary +
			' · Clock lag before connection ' + startupLagMs + ' ms, during playback ' + maxLagMs + ' ms';
		document.querySelector('ol')!.append(item);
		save.disabled = false;
	} catch (error) {
		status.textContent = signal.aborted ? 'Stopped' : 'Test incomplete';
		detail.textContent = signal.aborted ? 'No result saved.' : String(error);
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
function selfTest() {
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
	return rows.some(r => r.end <= 2 && r.scale === 0.95) && rows.at(-1)?.scale === 1;
}

const verified = selfTest();
document.querySelector('#control')!.textContent = verified
	? 'Synthetic check passed. The detector caught a fast input returning to normal.'
	: 'Synthetic check failed. Results on this browser are unreliable.';
run.disabled = !verified;
