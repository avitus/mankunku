import { openSpectrumMic, spectrumSource, type SpectrumInput } from './spectrum-mic';
import { createMonoCapture, prepareScoringCapture } from './scoring-capture';
import { SpectrumReader, type SpectrumHorn, type SpectrumTake } from './spectrum';
import { encodeWavMono16 } from './wav';

/** Retain the last useful diagnosis through silence at the end of a take. */
function failure(reader: SpectrumReader): string {
	return 'No steady note found. ' + (reader.reason || 'Hold one note for two seconds and check your input level.');
}

/** Capture only until a sustained note is found. No monitor, backing mix or storage. */
export async function recordSpectrum(
	input: SpectrumInput,
	horn: SpectrumHorn,
	signal: AbortSignal,
	opened: (settings: MediaTrackSettings) => void,
	update: (reader: SpectrumReader) => void
): Promise<SpectrumTake> {
	const mic = await openSpectrumMic(input.deviceId, signal);
	try {
		signal.throwIfAborted();
		const { track, context, source, settings } = mic;
		opened(settings);
		const inputKey = spectrumSource(input, settings);
		const label = (track.label || 'Microphone') + ' · Ch ' + input.channel;
		await prepareScoringCapture(mic.context, signal);
		signal.throwIfAborted();
		const splitter = context.createChannelSplitter(input.channel);
		source.connect(splitter);
		const reader = new SpectrumReader(context.sampleRate, horn);
		update(reader);
		return await new Promise<SpectrumTake>((resolve, reject) => {
			const capture = createMonoCapture(context, splitter, (chunk) => {
				const take = reader.push(chunk);
				if (take) finish(take);
				else update(reader);
			}, input.channel - 1);
			const timeout = setTimeout(() => finish(null, failure(reader)), 15000);
			/** Discard the partial note on cancellation or device loss. */
			const cancel = () => finish(null, signal.aborted
				? 'Recording stopped.' : 'Microphone disconnected. Check the input and try again.');
			/** Disconnect the silent worklet before resolving or rejecting the take. */
			function finish(take: SpectrumTake | null, error?: string): void {
				clearTimeout(timeout);
				capture?.dispose();
				signal.removeEventListener('abort', cancel);
				track.removeEventListener('ended', cancel);
				if (take) resolve({ ...take, inputKey, label });
				else reject(new Error(error));
			}
			signal.addEventListener('abort', cancel);
			track.addEventListener('ended', cancel);
			// The device may have disappeared while the worklet loaded.
			if (track.readyState === 'ended') return cancel();
			capture.start(mic.context.currentTime);
		});
	} finally {
		mic.source.disconnect();
		mic.close();
	}
}

/** Read one short browser-decodable clip locally, with no output device or mic permission. */
export async function importSpectrum(file: File, horn: SpectrumHorn, signal: AbortSignal): Promise<SpectrumTake> {
	const limit = 'Choose a short audio clip up to 30 seconds and 10 MB.';
	if (file.size > 10_000_000) throw new Error(limit);
	const context = new OfflineAudioContext(1, 1, 48000);
	const buffer = await context.decodeAudioData(await file.arrayBuffer()).catch(() => {
		throw new Error('Could not read that audio. Try a WAV file.');
	});
	signal.throwIfAborted();
	if (buffer.duration > 30) throw new Error(limit);
	const reader = new SpectrumReader(buffer.sampleRate, horn);
	const samples = buffer.getChannelData(0);
	for (let i = 0; i < samples.length; i += 2048) {
		const take = reader.push(samples.subarray(i, i + 2048));
		if (take) return take;
	}
	throw new Error(failure(reader));
}

/** Match replay RMS, with peak headroom and a short ramp at both cut points. */
export function audition(take: SpectrumTake): Blob {
	const { rate, samples, levelDb } = take;
	const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
	const gain = Math.min(0.85 / peak, 10 ** ((-21 - levelDb) / 20));
	const pcm = samples.map((x, i) => x * gain * Math.min(1, i / (rate * 0.01), (samples.length - i - 1) / (rate * 0.01)));
	return new Blob([encodeWavMono16(pcm, rate)], { type: 'audio/wav' });
}
