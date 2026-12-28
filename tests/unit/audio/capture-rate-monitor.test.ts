import { afterEach, expect, it, vi } from 'vitest';
import { monitorCaptureRate, type Observation } from '$lib/audio/capture-rate-monitor';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** Deliver messages manually so the two queues can stall independently. */
function monitor(): {
	drain: (since?: number) => Promise<boolean>;
	sent: unknown[];
	forwarded: unknown[];
	fromTap: (data: unknown) => void;
	fromWorker: (data: unknown) => void;
	reports: Observation[];
	abort: () => void;
	fail: () => void;
	failure: () => void;
} {
	const sent: unknown[] = [];
	const forwarded: unknown[] = [];
	const reports: Observation[] = [];
	const life = new AbortController();
	const audio = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode;
	const port = {
		close: vi.fn(), postMessage: (data: unknown): number => sent.push(data),
		onmessage: vi.fn()
	};
	const failure = vi.fn();
	const worker = {
		onerror: vi.fn(),
		terminate: vi.fn(), postMessage: (data: unknown): number => forwarded.push(data),
		onmessage: vi.fn()
	};
	vi.stubGlobal('AudioWorkletNode', class {
		port = port;
		connect = vi.fn();
		disconnect = vi.fn();
	});
	vi.stubGlobal('Worker', class {
		constructor() { return worker; }
	});
	const drain = monitorCaptureRate({ sampleRate: 48000 } as AudioContext, audio, audio, row => reports.push(row), life.signal, undefined, failure);
	return {
		drain, sent, forwarded, reports,
		fromTap: data => port.onmessage({ data }),
		fromWorker: data => worker.onmessage({ data }),
		abort: () => life.abort(), fail: () => worker.onerror(), failure
	};
}

it('keeps the fault callback active for blocks in flight on both ports', async () => {
	const graph = monitor();
	const block = { mic: new Float32Array(2), output: new Float32Array(2) };
	graph.fromTap(block);
	const complete = graph.drain();
	const [marker] = graph.sent;
	expect(typeof marker).toBe('number');
	graph.fromTap(block);
	graph.fromTap(marker);
	expect(graph.forwarded).toEqual([block, block, marker]);
	const committed = vi.fn();
	void complete.then(committed);
	graph.fromWorker({ end: 1, scale: null });
	graph.fromWorker({ end: 1.2, scale: 0.95 });
	await Promise.resolve();
	expect(committed).not.toHaveBeenCalled();
	expect(graph.reports.at(-1)).toEqual({ end: 1.2, scale: 0.95 });
	graph.fromWorker(marker);
	expect(await complete).toBe(true);
	graph.abort();
});

it('discards an unfinished check on teardown and ignores a late worker message', async () => {
	const graph = monitor();
	const complete = graph.drain();
	graph.abort();
	expect(graph.failure).not.toHaveBeenCalled();
	graph.fromWorker({ end: 2, scale: 0.95 });
	expect(await complete).toBe(false);
	expect(graph.reports).toEqual([]);
});

it('reports monitor loss before the active take requests a boundary', async () => {
	const graph = monitor();
	graph.fail();
	expect(graph.failure).toHaveBeenCalledOnce();
	expect(await graph.drain()).toBe(false);
	graph.abort();
	expect(graph.failure).toHaveBeenCalledOnce();
});

it('bounds a stalled check and retires the unavailable monitor', async () => {
	vi.useFakeTimers();
	const graph = monitor();
	const complete = graph.drain();
	await vi.advanceTimersByTimeAsync(750);
	expect(await complete).toBe(false);
	expect(graph.sent).toEqual([1, 'stop']);
	expect(graph.failure).toHaveBeenCalledOnce();
	expect(await graph.drain()).toBe(false);
});

it.each([3, 6])('checks every retained block and flags losses among %i blocks', async (count: number): Promise<void> => {
	const graph = monitor();
	for (let i = 0; i < count; i++) {
		graph.fromTap({ mic: new Float32Array(2), output: new Float32Array(2), end: i + 1 });
	}
	const first = graph.drain();
	graph.fromTap(graph.sent[0]);
	expect(graph.forwarded).toHaveLength(4);
	for (let i = 0; i < 3; i++) graph.fromWorker({ end: i + 1, scale: 1 });
	graph.fromWorker(graph.sent[0]);
	expect(await first).toBe(count === 3);
	const next = graph.drain();
	graph.fromTap(graph.sent[1]);
	graph.fromWorker(graph.sent[1]);
	expect(await next).toBe(true);
	graph.abort();
});

it('keeps drops after a tap marker in the next pass and ignores pre-start drops', async (): Promise<void> => {
	const graph = monitor();
	const block = { mic: new Float32Array(2), output: new Float32Array(2), end: 1 };
	for (let i = 0; i < 4; i++) graph.fromTap(block);
	const first = graph.drain(1);
	graph.fromTap(graph.sent[0]);
	graph.fromTap({ ...block, end: 2 });
	const next = graph.drain(1);
	graph.fromTap(graph.sent[1]);
	for (let i = 0; i < 3; i++) graph.fromWorker({ end: 1, scale: 1 });
	graph.fromWorker(graph.sent[0]);
	graph.fromWorker(graph.sent[1]);
	expect(await first).toBe(true);
	expect(await next).toBe(false);
	graph.abort();
});
