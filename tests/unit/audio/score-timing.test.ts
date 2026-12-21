import { describe, expect, it, vi } from 'vitest';
import { createScoreTimer, describeScoreTiming, learnBrowserDecode } from '$lib/audio/score-timing';

/**
 * A decoder that turns the 16-bit value `v` at place `i` of a WAV into
 * `convert(v, i)`, and returns `extra` samples more than the file holds.
 * `decoded` keeps the files it was given.
 */
function fakeContext(convert: (value: number, index: number) => number, extra = 0) {
	const decoded: ArrayBuffer[] = [];
	const decodeAudioData = vi.fn(async (bytes: ArrayBuffer) => {
		decoded.push(bytes);
		const view = new DataView(bytes);
		const count = view.getUint32(40, true) / 2;
		const samples = new Float32Array(count + extra);
		for (let i = 0; i < count; i++) samples[i] = convert(view.getInt16(44 + i * 2, true), i);
		return {
			length: samples.length,
			copyFromChannel: (into: Float32Array) => into.set(samples.subarray(0, into.length))
		};
	});
	return { sampleRate: 44100, decodeAudioData, decoded } as unknown as BaseAudioContext & { decodeAudioData: typeof decodeAudioData; decoded: ArrayBuffer[] };
}

describe('createScoreTimer', () => {
	it('stamps each step in milliseconds from the moment it was made and leaves the rest null', () => {
		let clock = 1000;
		const timer = createScoreTimer(() => clock);
		clock = 1004.26;
		timer.mark('livePass');
		clock = 1950;
		timer.mark('scoreShown');
		expect(timer.timing()).toEqual({
			version: 1,
			livePass: 4.3,
			recordersStopped: null,
			saved: null,
			analysisStarted: null,
			analysisDone: null,
			scoreShown: 950,
			shown: null,
			liveFrames: null,
			liveSeconds: null,
			browserDecode: null
		});
	});

	it('keeps the first stamp of a step and takes facts beside the stamps', () => {
		let clock = 0;
		const timer = createScoreTimer(() => clock);
		clock = 10;
		timer.mark('saved');
		clock = 99;
		timer.mark('saved');
		timer.set({ shown: 'replay', liveFrames: 301, liveSeconds: 5.02, browserDecode: 'exact' });
		expect(timer.timing()).toMatchObject({ saved: 10, shown: 'replay', liveFrames: 301, liveSeconds: 5.02, browserDecode: 'exact' });
	});

	it('hands out a copy: a later mark does not change a timing already taken', () => {
		let clock = 0;
		const timer = createScoreTimer(() => clock);
		const before = timer.timing();
		clock = 5;
		timer.mark('livePass');
		expect(before.livePass).toBeNull();
	});
});

describe('learnBrowserDecode', () => {
	it('exact: a decoder that divides every value by 32768, as the app does', async () => {
		const context = fakeContext((v) => v / 32768);
		const decode = await learnBrowserDecode(context);
		expect(decode.kind).toBe('exact');
		expect(decode.table).toHaveLength(65536);
		expect(decode.table![0]).toBe(-1);
		expect(decode.table![32768]).toBe(0);
		expect(decode.table![65535]).toBe(32767 / 32768);
		// Every value, at the context's rate, lowest first in the first file.
		const view = new DataView(context.decoded[0]);
		expect(view.getUint32(24, true)).toBe(44100);
		expect(view.getUint32(40, true)).toBe(65536 * 2);
		expect(view.getInt16(44, true)).toBe(-32768);
		expect(view.getInt16(44 + 65535 * 2, true)).toBe(32767);
	});

	it('mapped: Chromium\'s decoder, positive values over 32767 and negative over 32768', async () => {
		const decode = await learnBrowserDecode(fakeContext((v) => (v < 0 ? v / 32768 : v / 32767)));
		expect(decode.kind).toBe('mapped');
		expect(decode.table![65535]).toBe(1);
		expect(decode.table![32769]).toBe(Math.fround(1 / 32767));
		expect(decode.table![0]).toBe(-1);
	});

	it('unmapped: a decoder whose answer depends on where a value stands', async () => {
		const decode = await learnBrowserDecode(fakeContext((v, i) => v / 32768 + (i % 2) * 1e-6));
		expect(decode).toEqual({ kind: 'unmapped', table: null });
	});

	it('unmapped: a decoder that returns another length', async () => {
		expect((await learnBrowserDecode(fakeContext((v) => v / 32768, 1))).kind).toBe('unmapped');
	});

	it('unmapped: a decode that is refused', async () => {
		const context = { sampleRate: 48000, decodeAudioData: vi.fn().mockRejectedValue(new Error('no')) } as unknown as BaseAudioContext;
		expect(await learnBrowserDecode(context)).toEqual({ kind: 'unmapped', table: null });
	});

	it('asks a context once: two files, however often it is asked', async () => {
		const context = fakeContext((v) => v / 32768);
		await Promise.all([learnBrowserDecode(context), learnBrowserDecode(context)]);
		await learnBrowserDecode(context);
		expect(context.decodeAudioData).toHaveBeenCalledTimes(2);
	});

	it('the second file holds every value once, in another order than the first', async () => {
		const context = fakeContext((v) => v / 32768);
		await learnBrowserDecode(context);
		const second = new Int16Array(context.decoded[1].slice(44));
		expect(new Set(second).size).toBe(65536);
		expect(second[1]).not.toBe(-32767);
	});
});

describe('describeScoreTiming', () => {
	it('says which score was shown, when, and how the take was read', () => {
		expect(describeScoreTiming({
			version: 1, livePass: 6.1, recordersStopped: 31, saved: 58.4, analysisStarted: 70, analysisDone: 1012.6,
			scoreShown: 1019, shown: 'replay', liveFrames: 300, liveSeconds: 5, browserDecode: 'exact'
		})).toBe('replay score after 1019 ms · live pass 6 · recorders 31 · saved 58 · analysis 70–1013 · 60.0 live frames/s · browser decode exact');
	});

	it('leaves out what did not happen and names a stream or a whole read', () => {
		expect(describeScoreTiming({
			version: 1, livePass: 5, recordersStopped: null, saved: null, analysisStarted: null, analysisDone: null,
			scoreShown: 40, shown: 'live', liveFrames: null, liveSeconds: null, browserDecode: 'mapped'
		})).toBe('live score after 40 ms · live pass 5 · browser decode mapped');
		expect(describeScoreTiming({
			version: 1, livePass: 5, recordersStopped: 9, saved: 80, analysisStarted: 10, analysisDone: 61,
			scoreShown: 62, shown: 'replay', liveFrames: 120, liveSeconds: 4, browserDecode: null,
			streamed: true, worker: { read: 11.2, scans: 30.6, score: 8 }
		})).toBe('replay score after 62 ms · live pass 5 · recorders 9 · saved 80 · analysis 10–61 · 30.0 live frames/s · read from the stream · worker read 11, scans 31, score 8');
	});
});
