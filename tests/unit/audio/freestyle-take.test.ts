import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { guardFreestyleRecorder } from '$lib/audio/freestyle-take';
import { describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { appendTakeChunk, clearFreestyleTakes, deleteTake, finishTake, listTakes, takeWav,
	type FreestyleTake } from '$lib/persistence/freestyle-takes';

const setup: FreestyleTake = {
	id: 'test-take', tuneId: 'blues', title: 'Blues', created: 1,
	tempo: 120, concertKey: 'C', instrument: 'tenor-sax', style: 'swing', swing: 0.6,
	backingInstrument: 'piano', performanceSeed: 0, writtenKey: 'D', transpositionSemitones: 14,
	sampleRate: 48000, barSeconds: 2, bars: ['Count-in 1', 'Solo 1 · Bar 1'],
	phraseId: 'blues', harmony: [], countInBars: 1, startFrame: 96, frames: 2, chunks: 1, status: 'partial'
};

describe('Freestyle two-track takes', () => {
	it('opens both stems at the exact same transport sample, even halfway through a render block', () => {
		const messages: { type: string; pcm?: Int16Array }[] = [];
		const port = { onmessage: (_: { data: object }) => {}, postMessage: (message: typeof messages[number]) => messages.push(message) };
		let processor!: { process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
		const frame = { currentFrame: 0, AudioWorkletProcessor: class { port = port; },
			registerProcessor: (_: string, Class: new () => typeof processor) => { processor = new Class(); } };
		runInNewContext(readFileSync('src/lib/audio/freestyle-take-worklet.js', 'utf8'), frame);
		port.onmessage({ data: { type: 'start', frame: 96 } });
		const mic = new Float32Array(128);
		const left = new Float32Array(128);
		const right = new Float32Array(128);
		mic[95] = 1;
		mic[96] = 0.25;
		left[96] = 0.5;
		right[96] = -1;
		const silent = new Float32Array(128);
		processor.process([[mic], [left, right]], [[silent]]);
		frame.currentFrame += 128;
		processor.process([[mic], [left, right]], [[silent]]);
		port.onmessage({ data: { type: 'stop' } });
		expect(messages.map(m => m.type)).toEqual(['pcm', 'end']);
		const pcm = messages[0].pcm!;
		expect(pcm.length).toBe((256 - 96) * 3);
		expect(Array.from(pcm.slice(0, 3))).toEqual([8192, 16384, -32768]);
		expect(silent.every(sample => sample === 0)).toBe(true);
	});

	it('reopens an interrupted prefix, mixes independent stems, and keeps a deleted take deleted', async () => {
		const pcm = new Int16Array([100, 20, -20, 0, 40, -40]);
		await appendTakeChunk('owner', setup, pcm);
		expect(await listTakes('blues', 'other')).toEqual([]);
		expect(await listTakes('blues', 'owner')).toEqual([setup]);
		await finishTake('owner', { ...setup, status: 'ended' });
		for (const [mix, values] of [
			['Together', [60, 40, 20, -20]], ['Sax', [100, 100, 0, 0]], ['Band', [20, -20, 40, -40]]
		] as const) {
			const wav = await (await takeWav(setup, mix, 'owner')).arrayBuffer();
			expect(Array.from(new Int16Array(wav, 44))).toEqual(values);
			expect(new DataView(wav).getUint32(24, true)).toBe(48000);
		}
		await deleteTake(setup.id, 'owner');
		await expect(appendTakeChunk('owner', { ...setup, chunks: 2, frames: 4 }, pcm)).rejects.toThrow();
		await expect(finishTake('owner', setup)).rejects.toThrow();
		await expect(takeWav(setup, 'Band', 'owner')).rejects.toThrow();
		expect(await listTakes('blues', 'owner')).toEqual([]);

		await appendTakeChunk('other', setup, pcm);
		await clearFreestyleTakes('other');
		await expect(appendTakeChunk('other', setup, pcm)).rejects.toThrow();
		expect(await listTakes('blues', 'other')).toEqual([]);
	});
});

it.each(['preparation', 'transport start'])('prevents recording after verification loss at %s', phase => {
	let verified = phase !== 'preparation';
	const handle = { start: vi.fn(() => true), stop: vi.fn(async () => false) };
	const notice = vi.fn();
	const recorder = guardFreestyleRecorder(handle, () => verified, notice);
	if (phase === 'preparation') expect(recorder).toBeNull();
	else {
		verified = false;
		expect(recorder?.start(2)).toBe(false);
	}
	expect(handle.start).not.toHaveBeenCalled();
	expect(handle.stop).toHaveBeenCalledExactlyOnceWith('partial');
	expect(notice).toHaveBeenCalledOnce();
});
