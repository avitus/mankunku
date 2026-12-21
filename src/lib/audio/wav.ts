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

/** The 16-bit value a sample is stored as: clipped to ±1, the negative side scaled by 32768 and the positive by 32767, cut toward zero. */
function toInt16(sample: number): number {
	const s = Math.max(-1, Math.min(1, sample));
	return (s < 0 ? s * 0x8000 : s * 0x7fff) | 0;
}

/** Encode mono PCM as a 16-bit WAV for scoring, storage and diagnostic fixtures. */
export function encodeWavMono16(samples: Float32Array, sampleRate: number): ArrayBuffer {
	const dataSize = samples.length * 2;
	const buffer = new ArrayBuffer(44 + dataSize);
	new Uint8Array(buffer).set(new Uint8Array(wavHeader(samples.length, sampleRate, 1)));
	const view = new DataView(buffer);
	let offset = 44;
	for (let i = 0; i < samples.length; i++) {
		view.setInt16(offset, toInt16(samples[i]), true);
		offset += 2;
	}
	return buffer;
}

/** The float `decodeWavMono16` gives for each of the 65,536 16-bit values, lowest first. */
export function appDecodeTable(): Float32Array {
	const table = new Float32Array(65536);
	for (let i = 0; i < table.length; i++) table[i] = (i - 32768) / 32768;
	return table;
}

/**
 * Each sample as a decoder reads it back from the WAV `encodeWavMono16`
 * writes, in place: `table` holds that decoder's float for every 16-bit
 * value, lowest first. With `appDecodeTable()` this is
 * `decodeWavMono16(encodeWavMono16(samples))`; with a browser's own table
 * (`learnBrowserDecode`, score-timing.ts) it is that browser's
 * `decodeAudioData` of the same WAV, without the WAV.
 */
export function mapMono16(samples: Float32Array, table: Float32Array): Float32Array {
	for (let i = 0; i < samples.length; i++) samples[i] = table[toInt16(samples[i]) + 32768];
	return samples;
}

/** Read the fixed PCM format written by encodeWavMono16 without device resampling. */
export function decodeWavMono16(buffer: ArrayBuffer): { samples: Float32Array; sampleRate: number } {
	const view = new DataView(buffer);
	// Internal scoring captures use the 44-byte header emitted above.
	/** Read a four-byte RIFF chunk identifier. */
	const tag = (offset: number) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
	if (buffer.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt '
		|| view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1
		|| view.getUint16(22, true) !== 1 || view.getUint16(34, true) !== 16 || tag(36) !== 'data') {
		throw new Error('Invalid microphone PCM WAV header.');
	}
	const sampleRate = view.getUint32(24, true);
	const size = view.getUint32(40, true);
	if (!sampleRate || size % 2 || size > buffer.byteLength - 44) throw new Error('Invalid microphone PCM WAV data.');
	const samples = new Float32Array(size / 2);
	for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
	return { samples, sampleRate };
}
