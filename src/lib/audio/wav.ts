/** RIFF header for interleaved 16-bit PCM, including streamed recordings. */
export function wavHeader(frames: number, sampleRate: number, channels: number): ArrayBuffer {
	const dataSize = frames * channels * 2;
	const buffer = new ArrayBuffer(44);
	const view = new DataView(buffer);

	/** Write a RIFF chunk identifier into the WAV header. */
	const writeAscii = (offset: number, s: string) => {
		for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
	};

	writeAscii(0, 'RIFF');
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, 'WAVE');
	writeAscii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channels * 2, true); // byte rate
	view.setUint16(32, channels * 2, true); // block align
	view.setUint16(34, 16, true); // bits per sample
	writeAscii(36, 'data');
	view.setUint32(40, dataSize, true);

	return buffer;
}

/** Encode mono PCM as a 16-bit WAV for scoring, storage and diagnostic fixtures. */
export function encodeWavMono16(samples: Float32Array, sampleRate: number): ArrayBuffer {
	const dataSize = samples.length * 2;
	const buffer = new ArrayBuffer(44 + dataSize);
	new Uint8Array(buffer).set(new Uint8Array(wavHeader(samples.length, sampleRate, 1)));
	const view = new DataView(buffer);
	let offset = 44;
	for (let i = 0; i < samples.length; i++) {
		const s = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
		offset += 2;
	}
	return buffer;
}
