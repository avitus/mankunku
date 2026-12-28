// @ts-nocheck — loaded by AudioWorkletGlobalScope. No microphone audio reaches the output.
class CaptureRateTap extends AudioWorkletProcessor {
	constructor({ processorOptions: { frames } }) {
		super();
		this.frames = frames;
		this.used = 0;
		this.mic = new Float32Array(frames);
		this.output = new Float32Array(frames);
		// Echo each score boundary behind all blocks already posted on this port.
		this.port.onmessage = ({ data }) => {
			if (data === 'stop') this.closed = true;
			else this.port.postMessage(data);
		};
	}
	/** Take both signals from the same render quantum. */
	process(inputs, outputs) {
		if (this.closed) return false;
		const mic = inputs[0][0], master = inputs[1][0];
		for (let i = 0; i < outputs[0][0].length; i++) {
			this.mic[this.used] = mic?.[i] ?? 0;
			this.output[this.used++] = master?.[i] ?? 0;
			if (this.used === this.frames) {
				this.port.postMessage({ end: (currentFrame + i + 1) / sampleRate, rate: sampleRate,
					mic: this.mic, output: this.output }, [this.mic.buffer, this.output.buffer]);
				this.mic = new Float32Array(this.frames);
				this.output = new Float32Array(this.frames);
				this.used = 0;
			}
		}
		return true;
	}
}
registerProcessor('capture-rate', CaptureRateTap);
