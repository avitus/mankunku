import { writeFile } from 'node:fs/promises';
import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { encodeWavMono16 } from '../../src/lib/audio/wav';

/** Capture the real mixer and check snare attacks against the recorded tenor's downbeat. */
for (const guide of ['blues-drum-space', 'rhythm-reply'] as const)
test('compare the sounding ' + guide + ' passage at the master output', async ({ page }, info) => {
	test.setTimeout(240_000);
	await seedOnboardedAnonymous(page);
	await page.goto('/musicality#guide-' + guide);
	const timing = guide === 'rhythm-reply';
	const capture = await page.evaluateHandle(({ captureFrom, hitsFrom, hitsUntil }) => {
		const encoded = new WeakMap<ArrayBuffer, string>();
		const decoded = new WeakMap<AudioBuffer, string>();
		const read = Response.prototype.arrayBuffer;
		Response.prototype.arrayBuffer = async function () {
			const bytes = await read.call(this);
			if (this.url.endsWith('/tenor.wav') || this.url.endsWith('/snare_med.ogg')) encoded.set(bytes, this.url);
			return bytes;
		};
		const decode = BaseAudioContext.prototype.decodeAudioData;
		BaseAudioContext.prototype.decodeAudioData = function (bytes, ...callbacks) {
			const result = decode.call(this, bytes, ...callbacks);
			const url = encoded.get(bytes);
			if (url) void result.then(buffer => decoded.set(buffer, url), () => {});
			return result;
		};
		const chunks: { frame: number; samples: Float32Array }[] = [];
		const snareTimes: number[] = [];
		let downbeat = 0, rate = 0;
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			const url = this.buffer && decoded.get(this.buffer);
			const time = args[0] ?? this.context.currentTime;
			if (url?.endsWith('/tenor.wav')) {
				downbeat = time;
				snareTimes.length = chunks.length = 0;
			}
			if (url?.endsWith('/snare_med.ogg')) snareTimes.push(time);
			return start.apply(this, args);
		};
		const connect = WaveShaperNode.prototype.connect;
		WaveShaperNode.prototype.connect = function (this: WaveShaperNode, ...args: unknown[]) {
			const master = args[0];
			if (this.curve?.length === 65537 && master instanceof GainNode) {
				const ctx = this.context as AudioContext;
				rate = ctx.sampleRate;
				const code = `registerProcessor('blues-output', class extends AudioWorkletProcessor {
					process(inputs) {
						const channels = inputs[0];
						if (channels.length) {
							const mono = channels[0].map((_, i) => channels.reduce((sum, ch) => sum + ch[i], 0) / channels.length);
							this.port.postMessage({ frame: currentFrame, samples: mono }, [mono.buffer]);
						}
						return true;
					}
				})`;
				const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
				void ctx.audioWorklet.addModule(url).then(() => {
					const node = new AudioWorkletNode(ctx, 'blues-output');
					node.port.onmessage = ({ data }) => {
						const relativeTime = data.frame / rate - downbeat;
						if (downbeat && relativeTime >= captureFrom - .01 && relativeTime < captureFrom + 6) chunks.push(data);
					};
					master.connect(node);
					node.connect(ctx.destination); // The worklet writes silence.
				}).finally(() => URL.revokeObjectURL(url));
			}
			return Reflect.apply(connect, this, args);
		} as typeof connect;
		return () => {
			const pcm = new Int16Array(rate * 6);
			const origin = Math.round((downbeat + captureFrom) * rate);
			for (const { frame, samples } of chunks) {
				const offset = frame - origin;
				for (let i = Math.max(0, -offset); i < Math.min(samples.length, pcm.length - offset); i++) {
					pcm[offset + i] = Math.round(32767 * Math.max(-1, Math.min(1, samples[i])));
				}
			}
			const bytes = new Uint8Array(pcm.buffer);
			let data = '';
			for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
			return { bytes: btoa(data), rate, hits: snareTimes.map(t => t - downbeat).filter(t => t >= hitsFrom && t < hitsUntil) };
		};
	}, timing ? { captureFrom: 2, hitsFrom: 4, hitsUntil: 8 } : { captureFrom: 6, hitsFrom: 8, hitsUntil: 10 });
	const trial = page.getByRole('region', { name: 'Blind drum listening trial' });
	const takes = [];
	for (const pass of ['A', 'B']) {
		await trial.getByRole('button', { name: 'Listen to ' + pass }).click();
		await expect(trial.getByRole('status')).toHaveText(pass === 'A' ? 'Pass A heard' : 'Both passes heard', { timeout: 100_000 });
		const recording = await capture.evaluate(read => read());
		const raw = Buffer.from(recording.bytes, 'base64');
		const pcm = Float32Array.from(new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2), v => v / 32767);
		expect(pcm.some(v => Math.abs(v) > .01)).toBe(true);
		takes.push({ ...recording, pass, pcm });
	}
	await trial.getByRole('combobox').selectOption('Unsure');
	await trial.getByRole('button', { name: 'Save verdict and reveal' }).click();
	const reveal = page.getByTestId('drum-space-reveal');
	await expect(reveal).toContainText(timing ? 'answered in the first breath' : 'left out 2 strokes in bar 5');
	await expect(reveal).toContainText('Saved in listening feedback.');
	for (const { pass, pcm, rate, hits } of takes) {
		const primary = (await reveal.innerText()).includes('Pass ' + pass + (timing ? ' answered' : ' used sax cues.'));
		const expected = timing ? (primary ? [4.81, 5.5] : [6.81, 7.5]) : (primary ? [] : [9, 9.81]);
		expect(hits).toHaveLength(expected.length);
		expected.forEach((seconds, i) => expect(Math.abs(hits[i] - seconds)).toBeLessThan(.05));
		const name = timing ? (primary ? 'first-breath' : 'one-bar-later') : (primary ? 'space' : 'snare');
		await writeFile(info.outputPath(name + '.wav'), new Uint8Array(encodeWavMono16(pcm, rate)));
	}
});
