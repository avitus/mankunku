// @ts-nocheck — loaded directly by AudioWorkletGlobalScope.
class RoomCalibrationCapture extends AudioWorkletProcessor {
	/** One message of three channels for the whole capture, or two when an `opening` is wanted early. */
	constructor({ processorOptions: { start, frames, opening = 0 } }) {
		super();
		this.parts = [];
		for (const length of opening ? [opening, frames - opening] : [frames]) {
			this.parts.push({ start, length, channels: Array.from({ length: 3 }, () => new Float32Array(length)) });
			start += length;
		}
	}
	/** Copy this render block into the part being captured, and post each part once it is full. */
	process(inputs, outputs) {
		const n = outputs[0][0].length;
		const sources = [inputs[0][0], inputs[1][0], inputs[1][1]];
		while (this.parts.length > 0) {
			const { start, length, channels } = this.parts[0];
			const from = Math.max(0, start - currentFrame);
			const to = Math.min(n, start + length - currentFrame);
			if (to > from) {
				for (let i = 0; i < 3; i++) {
					if (sources[i]) channels[i].set(sources[i].subarray(from, to), currentFrame + from - start);
				}
			}
			if (currentFrame + n < start + length) return true;
			this.port.postMessage(channels, channels.map((x) => x.buffer));
			this.parts.shift();
		}
		return false;
	}
}
registerProcessor('room-calibration-capture', RoomCalibrationCapture);
