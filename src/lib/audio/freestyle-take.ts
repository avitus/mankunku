import type { MicCapture } from './capture';
import { appendTakeChunk, finishTake, type FreestyleTake } from '$lib/persistence/freestyle-takes';
import { getScopeGeneration } from '$lib/persistence/user-scope';
import { getActiveUid } from '$lib/persistence/namespace';

type Setup = Omit<FreestyleTake, 'id' | 'created' | 'sampleRate' | 'frames' | 'chunks' | 'status' | 'startFrame'>;
const modules = new WeakMap<AudioContext, Promise<void>>();

export interface FreestyleRecorder {
	start(time: number): boolean;
	stop(status: FreestyleTake['status']): Promise<boolean>;
}

// Preparation and the transport start callback cross separate async boundaries.
export function guardFreestyleRecorder(handle: FreestyleRecorder, verified: () => boolean,
	onDenied: () => void): FreestyleRecorder | null {
	function allowed(): boolean {
		if (verified()) return true;
		void handle.stop('partial');
		onDenied();
		return false;
	}
	if (!allowed()) return null;
	return {
		start: time => allowed() && handle.start(time),
		stop: status => handle.stop(status)
	};
}

/** Borrow tune practice's mic and band bus. The worklet's only output is silence. */
export async function prepareFreestyleTake(mic: MicCapture, band: AudioNode, setup: Setup,
	onFailure: () => void): Promise<FreestyleRecorder> {
	const uid = getActiveUid();
	const generation = getScopeGeneration();
	const tracks = mic.stream.getAudioTracks();
	const { getContext } = await import('tone');
	const ctx = mic.context;
	let module = modules.get(ctx);
	if (!module) {
		module = ctx.audioWorklet.addModule(new URL('./freestyle-take-worklet.js', import.meta.url).href);
		modules.set(ctx, module);
	}
	try { await module; } catch (error) { modules.delete(ctx); throw error; }
	const node = getContext().createAudioWorkletNode('freestyle-take', {
		numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1]
	});
	let disconnected = false;
	function disconnect(): void {
		if (disconnected) return;
		disconnected = true;
		node.port.postMessage({ type: 'dispose' });
		for (const track of tracks) {
			track.removeEventListener('ended', fail);
			track.removeEventListener('mute', fail);
		}
		try { mic.source.disconnect(node); } catch { /* The session can also disconnect its mic. */ }
		try { band.disconnect(node); } catch { /* The graph may already have been disposed. */ }
		node.disconnect();
		node.port.close();
	}
	try {
		mic.source.connect(node, 0, 0);
		band.connect(node, 0, 1);
		node.connect(ctx.destination);
	} catch (error) { disconnect(); throw error; }

	let take: FreestyleTake = { ...setup, id: crypto.randomUUID(), created: Date.now(), sampleRate: ctx.sampleRate,
		startFrame: -1, frames: 0, chunks: 0, status: 'partial' };
	let writes = Promise.resolve();
	let failed = false;
	let stopped = false;
	let status: FreestyleTake['status'] = 'partial';
	let timeout: ReturnType<typeof setTimeout>;
	let settle!: () => void;
	const finished = new Promise<void>(resolve => { settle = resolve; });

	function fail(): void {
		if (failed) return;
		failed = true;
		stopped = true;
		clearTimeout(timeout);
		disconnect();
		onFailure();
		void writes.finally(settle);
	}
	for (const track of tracks) {
		track.addEventListener('ended', fail);
		track.addEventListener('mute', fail);
	}
	node.onprocessorerror = fail;
	node.port.onmessage = ({ data }) => {
		if (failed) return;
		if (data.type === 'pcm') {
			if (data.sequence !== take.chunks) { fail(); return; }
			const pcm: Int16Array<ArrayBuffer> = data.pcm;
			take = { ...take, chunks: take.chunks + 1, frames: take.frames + pcm.length / 3 };
			const next = take;
			writes = writes.then(async () => {
				if (failed) return;
				if (generation !== getScopeGeneration() || uid !== getActiveUid()) { fail(); return; }
				await appendTakeChunk(uid, next, pcm);
				if (!stopped) node.port.postMessage({ type: 'ack' });
			}).catch(fail);
		} else if (data.type === 'end') {
			clearTimeout(timeout);
			disconnect();
			void writes.then(async () => {
				if (take.frames && !failed) await finishTake(uid, { ...take, status });
			}).catch(fail).finally(settle);
		} else { fail(); }
	};
	return {
		start(time) {
			if (stopped) return false;
			take.startFrame = Math.round(time * ctx.sampleRate);
			node.port.postMessage({ type: 'start', frame: take.startFrame });
			return true;
		},
		stop(reason) {
			if (!stopped) {
				stopped = true;
				status = reason;
				node.port.postMessage({ type: 'stop' });
				timeout = setTimeout(fail, 1500);
			}
			return finished.then(() => !failed && take.frames > 0);
		}
	};
}
