import { loadWorklet } from './load-worklet';
import type { RateReading } from './capture-rate';

export type Observation = RateReading & { end: number };

/** Preload before asking for the mic so its first samples have a consumer. */
export function prepareRateMonitor(context: AudioContext, signal?: AbortSignal): Promise<void> {
	return loadWorklet(context, new URL('./capture-rate-worklet.js', import.meta.url), signal);
}

/** Pull the raw source continuously. The output is silence, never the microphone. */
export function monitorCaptureRate(
	context: AudioContext,
	mic: AudioNode,
	master: AudioNode,
	report: (reading: Observation) => void,
	signal: AbortSignal,
	// The standalone, opt-in Mac test compares the same samples with a
	// direct track recording. Practice never retains these blocks.
	observeBlock?: (samples: Float32Array, end: number, output: Float32Array) => void,
	onFailure?: () => void
): (since?: number) => Promise<boolean> {
	signal.throwIfAborted();
	const stride = Math.ceil(context.sampleRate / 16000);
	const node = new AudioWorkletNode(context, 'capture-rate', {
		numberOfInputs: 2,
		channelCount: 1,
		channelCountMode: 'explicit',
		outputChannelCount: [1],
		processorOptions: { frames: Math.round(context.sampleRate / stride / 5) * stride }
	});
	let worker: Worker | undefined;
	let pending = 0;
	let sequence = 0;
	let droppedEnd = -Infinity;
	const boundaries = new Map<number, {
		since: number;
		complete: boolean;
		settle: (complete: boolean) => void;
	}>();
	/** Release only this tap, including after partial setup or worker failure. */
	function close(): void {
		for (const boundary of boundaries.values()) boundary.settle(false);
		signal.removeEventListener('abort', close);
		try { mic.disconnect(node); } catch { /* already disconnected */ }
		try { master.disconnect(node); } catch { /* already disconnected */ }
		node.port.postMessage('stop');
		node.port.close();
		node.disconnect();
		worker?.terminate();
		worker = undefined;
	}
	/** Notify the active take even when it has not requested its marker yet.
	 * Ordinary teardown and failure to install the optional tap are separate. */
	function fail(): void {
		if (!worker) return;
		close();
		onFailure?.();
	}
	try {
		worker = new Worker(new URL('./capture-rate-worker.ts', import.meta.url), { type: 'module' });
		worker.onerror = worker.onmessageerror = node.onprocessorerror = node.port.onmessageerror = fail;
		worker.onmessage = ({ data }: MessageEvent<Observation | number>) => {
			if (!worker) return;
			if (typeof data === 'number') {
				const boundary = boundaries.get(data);
				boundary?.settle(boundary.complete);
				return;
			}
			pending--;
			if (!signal.aborted) report(data);
		};
		node.port.onmessage = ({ data }) => {
			if (!worker) return;
			if (typeof data === 'number') {
				// Partition drops at the tap marker, not its later worker
				// reply. A stalled successor must not spoil the previous pass.
				const boundary = boundaries.get(data);
				if (!boundary) return;
				boundary.complete = droppedEnd <= boundary.since;
				droppedEnd = -Infinity;
				worker.postMessage(data);
				return;
			}
			observeBlock?.(data.mic, data.end, data.output);
			// Don't accumulate microphone data behind a stalled worker. The
			// audio clock in each message lets it discard discontinuous history.
			if (pending >= 3) {
				droppedEnd = data.end ?? Infinity;
				return;
			}
			pending++;
			worker.postMessage(data, [data.mic.buffer, data.output.buffer]);
		};
		mic.connect(node);
		master.connect(node, 0, 1);
		node.connect(context.destination);
		signal.addEventListener('abort', close, { once: true });
	} catch (error) {
		close();
		throw error;
	}

	// Send a marker through both FIFO queues. A worker-only marker could
	// overtake a completed block still on its way from the audio thread.
	// If the tap stalls, discard this take and retire the broken monitor.
	// Future takes retain the usual optional-monitor fallback.
	return (since: number = -Infinity): Promise<boolean> => new Promise(resolve => {
		if (!worker) return resolve(false);
		const id = ++sequence;
		const timeout = setTimeout(fail, 750);
		boundaries.set(id, {
			since,
			complete: false,
			settle(complete: boolean): void {
				clearTimeout(timeout);
				boundaries.delete(id);
				resolve(complete);
			}
		});
		node.port.postMessage(id);
	});
}
