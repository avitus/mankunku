import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Main-thread side of the onset worklet: module registration, the onset
 * message contract with the processor, and the clear/reset distinction the
 * practice routes rely on (clear keeps the clock, reset re-origins it).
 */

let nativeCtx: {
	audioWorklet: { addModule: ReturnType<typeof vi.fn> };
	createMediaStreamSource: ReturnType<typeof vi.fn>;
};

vi.mock('$lib/audio/audio-context', () => ({
	getNativeAudioContext: async () => nativeCtx
}));

interface FakePort {
	onmessage: ((e: { data: { type: string; time: number } }) => void) | null;
	close: ReturnType<typeof vi.fn>;
	postMessage: ReturnType<typeof vi.fn>;
}

const nodes: Array<{ port: FakePort; disconnect: ReturnType<typeof vi.fn>; ctx: unknown; name: string }> = [];

class FakeWorkletNode {
	port: FakePort = { onmessage: null, close: vi.fn(), postMessage: vi.fn() };
	disconnect = vi.fn();
	constructor(ctx: unknown, name: string) {
		nodes.push({ port: this.port, disconnect: this.disconnect, ctx, name });
	}
}

/** A fake MediaStreamAudioSourceNode; the tests read back what it was connected to. */
function source() {
	return { mediaStream: {}, connect: vi.fn(), disconnect: vi.fn() } as unknown as MediaStreamAudioSourceNode;
}

const context = {} as AudioContext;

type Mod = typeof import('$lib/audio/onset-detector');
let mod: Mod;

beforeEach(async () => {
	vi.resetModules();
	nodes.length = 0;
	nativeCtx = { audioWorklet: { addModule: vi.fn(async () => {}) }, createMediaStreamSource: vi.fn(source) };
	vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
	mod = await import('$lib/audio/onset-detector');
});

afterEach(() => vi.unstubAllGlobals());

describe('createOnsetDetector', () => {
	it('registers the worklet module once and builds every node on the NATIVE context', async () => {
		const src = source();
		const handle = await mod.createOnsetDetector(context, src);
		await mod.createOnsetDetector(context, source());

		expect(nativeCtx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
		expect(String(nativeCtx.audioWorklet.addModule.mock.calls[0][0])).toMatch(/onset-worklet\.js$/);
		expect(nodes).toHaveLength(2);
		expect(nodes[0].ctx).toBe(nativeCtx);
		expect(nodes[0].name).toBe('onset-detector');
		const input = nativeCtx.createMediaStreamSource.mock.results[0].value;
		expect(nativeCtx.createMediaStreamSource).toHaveBeenCalledWith(src.mediaStream);
		expect(src.connect).not.toHaveBeenCalled();
		expect(input.connect).toHaveBeenCalledWith(expect.objectContaining({ port: nodes[0].port }));
		handle.dispose();
		expect(input.disconnect).toHaveBeenCalledWith(expect.objectContaining({ port: nodes[0].port }));
	});

	it('releases the worklet when the input connection fails', async () => {
		const input = source();
		const error = new DOMException('Connection refused', 'InvalidAccessError');
		vi.mocked(input.connect).mockImplementation(() => { throw error; });
		nativeCtx.createMediaStreamSource.mockReturnValue(input);
		await expect(mod.createOnsetDetector(context, source())).rejects.toBe(error);
		expect(nodes[0].port.postMessage).toHaveBeenCalledWith('dispose');
		expect(nodes[0].port.close).toHaveBeenCalledOnce();
	});

	it('abandons a stalled registration and installs only the retried detector', async () => {
		const controller = new AbortController();
		nativeCtx.audioWorklet.addModule.mockImplementationOnce(() => new Promise<void>(() => {}));
		const first = mod.createOnsetDetector(context, source(), undefined, controller.signal);
		await vi.waitFor(() => expect(nativeCtx.audioWorklet.addModule).toHaveBeenCalledTimes(1));
		controller.abort();
		await expect(first).rejects.toMatchObject({ name: 'AbortError' });
		expect(nodes).toHaveLength(0);
		await mod.createOnsetDetector(context, source());
		expect(nativeCtx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
		expect(nodes).toHaveLength(1);
	});

	it('collects onset messages relative to the reset start time and ignores other messages', async () => {
		const seen: number[] = [];
		const handle = await mod.createOnsetDetector(context, source(), (t) => seen.push(t));
		const port = nodes[0].port;

		handle.reset(10);
		port.onmessage!({ data: { type: 'onset', time: 10.5 } });
		port.onmessage!({ data: { type: 'level', time: 11 } });
		port.onmessage!({ data: { type: 'onset', time: 12 } });

		expect(handle.getOnsets()).toEqual([0.5, 2]);
		expect(seen).toEqual([0.5, 2]);
	});

	it('getOnsets hands out a copy', async () => {
		const handle = await mod.createOnsetDetector(context, source());
		nodes[0].port.onmessage!({ data: { type: 'onset', time: 1 } });
		const first = handle.getOnsets();
		first.push(99);
		expect(handle.getOnsets()).toEqual([1]);
	});

	it('clear keeps the start time; reset moves it', async () => {
		const handle = await mod.createOnsetDetector(context, source());
		const port = nodes[0].port;

		handle.reset(10);
		port.onmessage!({ data: { type: 'onset', time: 11 } });
		handle.clear();
		expect(handle.getOnsets()).toEqual([]);
		port.onmessage!({ data: { type: 'onset', time: 12 } });
		expect(handle.getOnsets()).toEqual([2]);

		handle.reset(12);
		port.onmessage!({ data: { type: 'onset', time: 12.25 } });
		expect(handle.getOnsets()).toEqual([0.25]);
	});

	it('uses the room-corrected input when present and tolerates its earlier disconnection', async () => {
		const { roomInputs } = await import('$lib/audio/room-scoring-state.svelte');
		const src = source();
		const corrected = source();
		roomInputs.set(src, corrected);
		(corrected.disconnect as ReturnType<typeof vi.fn>).mockImplementation(() => {
			throw new Error('not connected');
		});
		const handle = await mod.createOnsetDetector(context, src);

		expect(corrected.connect).toHaveBeenCalledWith(expect.objectContaining({ port: nodes[0].port }));
		expect(nativeCtx.createMediaStreamSource).not.toHaveBeenCalled();
		expect(() => handle.dispose()).not.toThrow();
		expect(nodes[0].port.postMessage).toHaveBeenCalledWith('dispose');
		expect(nodes[0].port.close).toHaveBeenCalled();
	});
});
