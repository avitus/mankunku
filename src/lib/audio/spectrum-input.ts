import { openMicrophone, closeMicrophone } from './capture';
import { createScoringCapture, prepareScoringCapture } from './scoring-capture';
import { SpectrumReader, type SpectrumTake } from './spectrum';
import { encodeWavMono16 } from './wav';

const noTone = 'No steady note found. Hold one note for two seconds without vibrato.';
const tooLoud = 'Input near clipping. Lower the mic gain or move back and try again.';

/** Capture only until a sustained note is found. No monitor, backing mix or storage. */
export async function recordSpectrum(
	signal: AbortSignal,
	update: (reader: SpectrumReader) => void
): Promise<SpectrumTake> {
	if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone unavailable. Use HTTPS or localhost, or import a clip.');
	const mic = await openMicrophone(signal).catch(() => {
		throw new Error('Could not open the microphone. Check access in your browser or import a clip.');
	});
	try {
		signal.throwIfAborted();
		const track = mic.stream.getAudioTracks()[0];
		// Practice favours echo cancellation on iOS to protect speaker output.
		// There is no accompaniment here, so request an unprocessed input instead.
		if (track.getSettings().echoCancellation) {
			await track.applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
		}
		await prepareScoringCapture(mic.context, signal);
		signal.throwIfAborted();
		const reader = new SpectrumReader(mic.context.sampleRate);
		update(reader);
		return await new Promise<SpectrumTake>((resolve, reject) => {
			let hot = false;
			const capture = createScoringCapture(mic.source, mic.context, (chunk) => {
				const take = reader.push(chunk);
				hot ||= reader.overload;
				if (take) finish(take);
				else update(reader);
			});
			if (!capture) throw new Error('Recording unavailable. Try importing a clip.');
			const timeout = setTimeout(() => finish(null, hot ? tooLoud : noTone), 15000);
			/** Discard the partial note on cancellation or device loss. */
			const cancel = () => finish(null, 'Recording stopped.');
			/** Disconnect the silent worklet before resolving or rejecting the take. */
			function finish(take: SpectrumTake | null, error?: string): void {
				clearTimeout(timeout);
				capture?.dispose();
				signal.removeEventListener('abort', cancel);
				track.removeEventListener('ended', cancel);
				if (take) resolve(take);
				else reject(new Error(error));
			}
			signal.addEventListener('abort', cancel);
			track.addEventListener('ended', cancel);
			capture.start(mic.context.currentTime);
		});
	} finally {
		closeMicrophone(mic);
	}
}

/** Read one short browser-decodable clip locally, with no output device or mic permission. */
export async function importSpectrum(file: File, signal: AbortSignal): Promise<SpectrumTake> {
	const limit = 'Choose a short audio clip up to 30 seconds and 10 MB.';
	if (file.size > 10_000_000) throw new Error(limit);
	const context = new OfflineAudioContext(1, 1, 48000);
	const buffer = await context.decodeAudioData(await file.arrayBuffer()).catch(() => {
		throw new Error('Could not read that audio. Try a WAV file.');
	});
	signal.throwIfAborted();
	if (buffer.duration > 30) throw new Error(limit);
	const reader = new SpectrumReader(buffer.sampleRate);
	const samples = buffer.getChannelData(0);
	let hot = false;
	for (let i = 0; i < samples.length; i += 2048) {
		const take = reader.push(samples.subarray(i, i + 2048));
		if (take) return take;
		hot ||= reader.overload;
	}
	throw new Error(hot ? tooLoud : noTone);
}

/** Match replay RMS, with peak headroom and a short ramp at both cut points. */
export function audition(take: SpectrumTake): Blob {
	const { rate, samples, levelDb } = take;
	const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
	const gain = Math.min(0.85 / peak, 10 ** ((-21 - levelDb) / 20));
	const pcm = samples.map((x, i) => x * gain * Math.min(1, i / (rate * 0.01), (samples.length - i - 1) / (rate * 0.01)));
	return new Blob([encodeWavMono16(pcm, rate)], { type: 'audio/wav' });
}
