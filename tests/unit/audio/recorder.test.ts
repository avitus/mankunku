import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRecorder } from '$lib/audio/recorder';

/**
 * The mic + monitor mix that every saved recording is made of. The mic trim
 * sets the mic-to-monitor ratio the bleed analysis then sees, so it is pinned
 * alongside the container negotiation and the stop/dispose contracts.
 */

type DataListener = ((e: { data: Blob }) => void) | null;

interface FakeRecorderInstance {
	stream: unknown;
	options: { mimeType?: string } | undefined;
	state: string;
	mimeType: string;
	ondataavailable: DataListener;
	onstop: (() => void) | null;
	onstart: (() => void) | null;
	stop: ReturnType<typeof vi.fn>;
}

const instances: FakeRecorderInstance[] = [];
let supported: string[] = [];

class FakeMediaRecorder {
	state = 'inactive';
	mimeType: string;
	ondataavailable: DataListener = null;
	onstop: (() => void) | null = null;
	onstart: (() => void) | null = null;
	start = vi.fn(() => {
		this.state = 'recording';
	});
	stop = vi.fn(() => {
		this.state = 'inactive';
		this.onstop?.();
	});
	constructor(
		public stream: unknown,
		public options?: { mimeType?: string }
	) {
		this.mimeType = options?.mimeType ?? 'audio/webm';
		instances.push(this as unknown as FakeRecorderInstance);
	}
	/** Whether `type` is in the test's `supported` list — the container negotiation's only input. */
	static isTypeSupported(type: string): boolean {
		return supported.includes(type);
	}
}

/**
 * The audio graph createRecorder wires: a context handing out one stream
 * destination and one mic gain, plus a mic source and a master gain, each a
 * spy so the connections and the trim can be asserted on.
 */
function graph() {
	const dest = { stream: { id: 'mixed' } };
	const micGain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
	const ctx = {
		currentTime: 7.5,
		createMediaStreamDestination: vi.fn(() => dest),
		createGain: vi.fn(() => micGain)
	} as unknown as AudioContext;
	const mic = { connect: vi.fn(), disconnect: vi.fn() } as unknown as MediaStreamAudioSourceNode;
	const master = { connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode;
	return { dest, micGain, ctx, mic, master };
}

beforeEach(() => {
	instances.length = 0;
	supported = ['audio/webm;codecs=opus'];
	vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
});

afterEach(() => vi.unstubAllGlobals());

describe('createRecorder', () => {
	it('mixes the mic through a −8 dB trim and the master at unity into one destination', () => {
		const g = graph();
		createRecorder(g.mic, g.master, g.ctx);
		expect(g.micGain.gain.value).toBeCloseTo(0.4, 10);
		expect(g.mic.connect).toHaveBeenCalledWith(g.micGain);
		expect(g.micGain.connect).toHaveBeenCalledWith(g.dest);
		expect(g.master.connect).toHaveBeenCalledWith(g.dest);
	});

	it('negotiates the container: Opus in WebM, else MP4, else the browser default', () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.start();
		expect(instances[0].options).toEqual({ mimeType: 'audio/webm;codecs=opus' });
		expect(instances[0].stream).toBe(g.dest.stream);
		supported = ['audio/mp4'];
		createRecorder(g.mic, g.master, g.ctx).start();
		expect(instances[1].options).toEqual({ mimeType: 'audio/mp4' });
		supported = [];
		createRecorder(g.mic, g.master, g.ctx).start();
		expect(instances[2].options).toBeUndefined();
	});

	it('rejects a second start while recording and after stopping so scoring audio cannot be reused', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.start();
		expect(() => rec.start()).toThrow('single-use');
		await rec.stop();
		expect(() => rec.start()).toThrow('single-use');
		expect(instances).toHaveLength(1);
		rec.dispose();
	});

	it('stop with nothing recording resolves an empty blob', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		const { blob } = await rec.stop();
		expect(blob.size).toBe(0);
		expect(blob.type).toBe('audio/webm');
	});

	it('stop after start resolves the non-empty chunks under the negotiated type, then is empty again', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.start();
		const r = instances[0];
		r.ondataavailable!({ data: new Blob(['abc']) });
		r.ondataavailable!({ data: new Blob([]) });
		r.ondataavailable!({ data: new Blob(['de']) });

		const { blob } = await rec.stop();
		expect(r.stop).toHaveBeenCalled();
		expect(blob.type).toBe('audio/webm;codecs=opus');
		expect(blob.size).toBe(5);

		const { blob: again } = await rec.stop();
		expect(again.size).toBe(0);
	});

	it('times the start call and the recorder\'s start event on both clocks (capture-timing.ts)', () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		expect(rec.timing()).toBeNull();
		rec.start();
		const started = rec.timing();
		expect(started?.mimeType).toBe('audio/webm;codecs=opus');
		expect(started?.startCall.contextTime).toBe(7.5);
		expect(started?.startCall.performanceNowMs).toBeGreaterThan(0);
		expect(started?.startEvent).toBeNull();

		// The browser fires `start` once recording has actually begun.
		(g.ctx as unknown as { currentTime: number }).currentTime = 7.9;
		instances[0].onstart!();
		const fired = rec.timing();
		expect(fired?.startEvent?.contextTime).toBe(7.9);
		expect(fired!.startEvent!.performanceNowMs).toBeGreaterThanOrEqual(fired!.startCall.performanceNowMs);
	});

	it('start after dispose is a no-op, and dispose is idempotent even when a disconnect throws', () => {
		const g = graph();
		(g.mic.disconnect as ReturnType<typeof vi.fn>).mockImplementation(() => {
			throw new Error('already disconnected');
		});
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.dispose();
		rec.dispose();
		rec.start();
		expect(instances).toHaveLength(0);
		expect(g.micGain.disconnect).toHaveBeenCalledTimes(1);
		expect(g.master.disconnect).toHaveBeenCalledTimes(1);
	});
});

it('coalesces concurrent stop requests so teardown cannot orphan the saved take', async () => {
	const g = graph();
	const rec = createRecorder(g.mic, g.master, g.ctx);
	rec.start();
	const media = instances[0];
	media.stop.mockImplementation(() => { media.state = 'inactive'; });
	const first = rec.stop();
	const teardown = rec.stop();
	expect(teardown).toBe(first);
	media.ondataavailable!({ data: new Blob(['take']) });
	media.onstop!();
	expect(await (await first).blob.text()).toBe('take');
	expect(await (await teardown).blob.text()).toBe('take');
	rec.dispose();
});

describe('stopParts', () => {
	it('hands back the listening mix when the MediaRecorder has stopped, and not before', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.start();
		const media = instances[0];
		media.stop.mockImplementation(() => { media.state = 'inactive'; });
		const parts = rec.stopParts();
		// The microphone capture is its own promise: nothing ties it to the MediaRecorder.
		expect(await parts.scoring).toBeNull();
		let mixed = false;
		void parts.playback.then(() => { mixed = true; });
		await Promise.resolve();
		expect(mixed).toBe(false);
		media.ondataavailable!({ data: new Blob(['mix']) });
		media.onstop!();
		expect(await (await parts.playback).text()).toBe('mix');
		rec.dispose();
	});

	it('is the same stop as stop(): asked twice, or both ways, the captures are told once', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		rec.start();
		const media = instances[0];
		media.stop.mockImplementation(() => { media.state = 'inactive'; });
		const parts = rec.stopParts();
		expect(rec.stopParts()).toBe(parts);
		const both = rec.stop();
		expect(media.stop).toHaveBeenCalledOnce();
		media.ondataavailable!({ data: new Blob(['take']) });
		media.onstop!();
		const audio = await both;
		expect(await audio.blob.text()).toBe('take');
		expect(audio.scoringBlob).toBeNull();
		expect(audio.scoring).toBeNull();
		rec.dispose();
	});

	it('before a start there is nothing to stop', async () => {
		const g = graph();
		const rec = createRecorder(g.mic, g.master, g.ctx);
		const parts = rec.stopParts();
		expect((await parts.playback).size).toBe(0);
		expect(await parts.scoring).toBeNull();
		rec.dispose();
	});
});
