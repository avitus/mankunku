// @ts-nocheck — loaded as a standalone AudioWorklet module.
/** Capture the mic and post-fader band on the same sample clock. Output stays silent. */
class FreestyleTakeProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.start = null;
		this.used = 0;
		this.sequence = 0;
		this.pending = 0;
		this.chunk = new Int16Array(3 * 8192);
		this.done = false;
		this.port.onmessage = ({ data }) => {
			if (data.type === 'dispose') { this.done = true; return; }
			if (data.type === 'ack') this.pending--;
			if (data.type === 'start') this.start = data.frame;
			if (data.type === 'stop') {
				this.flush();
				this.port.postMessage({ type: 'end' });
				this.done = true;
			}
		};
	}

	flush() {
		if (!this.used) return;
		if (++this.pending > 24) {
			this.port.postMessage({ type: 'overflow' });
			this.done = true;
			return;
		}
		const pcm = this.chunk.subarray(0, this.used);
		this.port.postMessage({ type: 'pcm', sequence: this.sequence++, pcm }, [pcm.buffer]);
		this.chunk = new Int16Array(3 * 8192);
		this.used = 0;
	}

	process(inputs, outputs) {
		if (this.done) return false;
		if (this.start === null) return true;
		if (this.sequence === 0 && this.used === 0 && currentFrame > this.start) {
			this.port.postMessage({ type: 'late' });
			return false;
		}
		const mic = inputs[0][0];
		const left = inputs[1][0];
		const right = inputs[1][1] ?? left;
		for (let i = Math.max(0, this.start - currentFrame); i < outputs[0][0].length; i++) {
			this.put(mic?.[i] ?? 0);
			this.put(left?.[i] ?? 0);
			this.put(right?.[i] ?? 0);
			if (this.used === this.chunk.length) { this.flush(); if (this.done) return false; }
		}
		return true;
	}

	put(sample) {
		this.chunk[this.used++] = Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767));
	}
}

registerProcessor('freestyle-take', FreestyleTakeProcessor);
