// @ts-nocheck — plain JS asset loaded into AudioWorkletGlobalScope.
/** Microphone PCM on the shared audio clock; never outputs audible audio. */
class ScoringCaptureProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.start = null;
		this.end = null;
		this.chunks = [];
		this.stopped = false;
		this.limit = sampleRate * 180;
		// Samples in each chunk posted while the capture runs; 0 posts none.
		this.chunk = 0;
		// Samples of the recording already posted as chunks.
		this.posted = 0;
		this.port.onmessage = ({ data }) => {
			if (data.type === 'start') {
				this.start = data.frame;
				this.chunk = data.chunk > 0 ? data.chunk : 0;
			}
			if (data.type === 'stop') this.end = data.frame;
			if (data.type === 'dispose') { this.chunks = []; this.stopped = true; }
		};
	}

	/** A copy of the recording's samples from `from` up to `to`; what was never written is silence. */
	slice(from, to) {
		const out = new Float32Array(Math.max(0, to - from));
		for (let index = Math.floor(from / sampleRate); index * sampleRate < to; index++) {
			const chunk = this.chunks[index];
			if (!chunk) continue;
			const first = Math.max(from, index * sampleRate);
			const last = Math.min(to, (index + 1) * sampleRate);
			out.set(chunk.subarray(first - index * sampleRate, last - index * sampleRate), first - from);
		}
		return out;
	}

	/**
	 * One render quantum: store its samples at their place in the recording,
	 * post each chunk that has filled when chunks were asked for, and at the
	 * stop frame post the whole recording and end.
	 */
	process(inputs, outputs) {
		if (this.stopped) return false;
		if (this.start === null) return true;
		const input = inputs[0]?.[0];
		const frames = outputs[0][0].length;
		const end = Math.min(currentFrame + frames, this.end ?? Infinity);
		if (end - this.start > this.limit) {
			this.port.postMessage({ failed: true });
			this.chunks = [];
			return false;
		}
		// Store by absolute sample position, preserving silence and any delay
		// delivering the start message. Sample zero stays at the arm instant.
		for (let frame = Math.max(currentFrame, this.start); frame < end; frame++) {
			const offset = frame - this.start;
			const index = Math.floor(offset / sampleRate);
			const chunk = this.chunks[index] ??= new Float32Array(sampleRate);
			chunk[offset % sampleRate] = input?.[frame - currentFrame] ?? 0;
		}
		if (this.end !== null && currentFrame + frames >= this.end) {
			const samples = this.slice(0, this.end - this.start);
			this.port.postMessage({ samples }, [samples.buffer]);
			this.chunks = [];
			return false;
		}
		// While the capture runs, hand on each chunk as it fills, for a reader
		// that follows the take (take-reader.ts). The whole recording posted
		// above stays the capture's answer: a chunk can hold samples past a
		// stop that had not yet arrived.
		if (this.chunk && this.end === null) {
			while (this.posted + this.chunk <= end - this.start) {
				const chunk = this.slice(this.posted, this.posted + this.chunk);
				this.port.postMessage({ chunk, offset: this.posted }, [chunk.buffer]);
				this.posted += this.chunk;
			}
		}
		return true;
	}
}
registerProcessor('scoring-capture', ScoringCaptureProcessor);
