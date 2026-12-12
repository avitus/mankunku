import { test, expect } from './fixtures/test';
import { seedOnboardedAnonymous } from './fixtures/storage';
import { stubCdnInstrumentSamples } from './fixtures/audio';
import { encodeWavMono16 } from '../../src/lib/audio/wav';
import { writeFile } from 'node:fs/promises';

/** Author the fixed tenor performance from the ordinary sax player, before the melody fader. */
for (const [chart, duration, tempo] of [['blues-drum-space', 24.5, 120], ['rhythm-reply', 12.5, 120], ['fly-snare-variation', 16.5, 120],
	// 36 bars at 132 BPM last 65.5 s; the long final note rings a little past them.
	['blues-solo-arc', 66.5, 132],
	// 64 bars at 168 BPM last 91.4 s.
	['rhythm-solo-setups', 92.5, 168],
	// 64 bars at 120 BPM last 128 s.
	['fly-keys-answer', 129, 120]] as const)
test('capture the sampled ' + chart + ' solo on its audio clock', async ({ page }, info) => {
	test.setTimeout(300_000);
	await seedOnboardedAnonymous(page);
	await stubCdnInstrumentSamples(page);
	await page.goto('/musicality?view=studio');
	await page.getByTestId('listening-tune').selectOption('scenario-' + chart);
	await page.getByTestId('listening-tempo').fill(String(tempo));
	const capture = await page.evaluateHandle(() => {
		const chunks: { frame: number; samples: Float32Array }[] = [];
		let sampleRate = 0;
		const connect = BiquadFilterNode.prototype.connect;
		BiquadFilterNode.prototype.connect = function (this: BiquadFilterNode, ...args: unknown[]) {
			const output = args[0];
			if (this.type === 'lowpass' && this.frequency.value === 4500 && output instanceof GainNode) {
				const ctx = this.context as AudioContext;
				sampleRate = ctx.sampleRate;
				const source = 'registerProcessor("dry-sax", class extends AudioWorkletProcessor { process(inputs) { const samples=inputs[0]?.[0]; if(samples) this.port.postMessage({frame:currentFrame,samples}); return true; } })';
				const url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
				void ctx.audioWorklet.addModule(url).then(() => {
					const node = new AudioWorkletNode(ctx, 'dry-sax');
					node.port.onmessage = event => chunks.push(event.data);
					output.connect(node);
					node.connect(ctx.destination); // The worklet writes silence.
				}).finally(() => URL.revokeObjectURL(url));
			}
			return Reflect.apply(connect, this, args);
		} as typeof connect;
		return { chunks, rate: () => sampleRate };
	});
	await page.getByTestId('listening-play').click();
	await expect(page.getByTestId('listening-status')).toHaveText('Take complete', { timeout: 200_000 });
	const downbeat = Number(await page.getByTestId('listening-position').getAttribute('data-start-audio-time'));
	const audio = await capture.evaluate(({ chunks, rate }, { start, duration }) => {
		const hz = rate();
		const pcm = new Float32Array(Math.round(duration * hz));
		const origin = Math.round(start * hz);
		for (const { frame, samples } of chunks) {
			const offset = frame - origin;
			const from = Math.max(0, -offset), end = Math.min(samples.length, pcm.length - offset);
			if (end > from) pcm.set(samples.subarray(from, end), offset + from);
		}
		const ints = Int16Array.from(pcm, v => Math.round(Math.min(1, Math.max(-1, v)) * 32767));
		const bytes = new Uint8Array(ints.buffer);
		let data = '';
		for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
		return { hz, data: btoa(data) };
	}, { start: downbeat, duration });
	expect(audio.hz).toBeGreaterThan(0);
	const raw = Buffer.from(audio.data, 'base64');
	const pcm = Float32Array.from(new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2), i => i / 32767);
	expect(pcm.some(value => Math.abs(value) > .05)).toBe(true);
	await writeFile(info.outputPath('tenor.wav'), new Uint8Array(encodeWavMono16(pcm, audio.hz)));
});
