import { openSpectrumMic, spectrumSource, type SpectrumInput } from './spectrum-mic';
import { createMonoCapture, prepareScoringCapture } from './scoring-capture';
import { SpectrumReader, type SpectrumHorn, type SpectrumTake } from './spectrum';
import { concertTarget, READY_MS, writtenNote } from './spectrum-guide';
import { midiToNoteName } from '$lib/music/intervals';
import { encodeWavMono16 } from './wav';

/** Retain the last useful diagnosis through silence at the end of a take. */
function failure(reader: SpectrumReader): string {
	return 'No steady note found. ' + (reader.reason || 'Hold one note for two seconds and check your input level.');
}

/** Keep the selected device open while the player moves through the written notes. */
export interface SpectrumSequence {
	notes: number[];
	completed: (midi: number, take: SpectrumTake) => void;
}

/** One silent capture, with a fresh pitch gate and preparation time for each target. */
export async function recordSpectrum(
	input: SpectrumInput,
	horn: SpectrumHorn,
	signal: AbortSignal,
	opened: (settings: MediaTrackSettings) => void,
	update: (reader: SpectrumReader, elapsedMs: number) => void,
	sequence: SpectrumSequence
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
		let index = 0;
		/** Start measuring time only after permission, device setup and worklet loading. */
		function nextReader(): SpectrumReader {
			const reader = new SpectrumReader(context.sampleRate, horn, concertTarget(sequence.notes[index], horn));
			update(reader, 0);
			return reader;
		}
		let reader = nextReader();
		return await new Promise<SpectrumTake>((resolve, reject) => {
			let elapsed = 0;
			let timeout: ReturnType<typeof setTimeout>;
			/** Keep the previous 15 seconds of listening time after the initial grace period. */
			function arm(): void {
				clearTimeout(timeout);
				timeout = setTimeout(() => finish(null, failure(reader)), 15000 + READY_MS);
			}
			const capture = createMonoCapture(context, splitter, chunk => {
				elapsed += 1000 * chunk.length / reader.rate;
				const take = reader.push(chunk);
				if (!take) {
					if (reader.offTarget) reader.reason = 'Play written ' + midiToNoteName(sequence.notes[index]) + '.';
					update(reader, elapsed);
					return;
				}
				const saved = { ...take, inputKey, label };
				sequence.completed(sequence.notes[index], saved);
				if (++index === sequence.notes.length) return finish(saved);
				elapsed = 0;
				reader = nextReader();
				arm();
			}, input.channel - 1);
			arm();
			/** Discard the partial note on cancellation or device loss. */
			const cancel = () => finish(null, signal.aborted
				? 'Recording stopped.' : 'Microphone disconnected. Check the input and try again.');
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
export async function importSpectrum(file: File, horn: SpectrumHorn, signal: AbortSignal, midi = 0): Promise<SpectrumTake> {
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
		if (take) {
			if (midi && writtenNote(take.hz, horn) !== midiToNoteName(midi)) {
				throw new Error('Heard ' + writtenNote(take.hz, horn) + '. Choose a clip of written ' + midiToNoteName(midi) + '.');
			}
			return take;
		}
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
