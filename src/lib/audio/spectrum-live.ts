import { SpectrumReader, type SpectrumHorn, type ToneReading } from './spectrum';
import { openSpectrumMic, spectrumSource, type SpectrumInput } from './spectrum-mic';

export interface WarmthReading {
	hz: number;
	levelDb: number;
	warmth: number;
}

/** A new note needs its own reference. Allow small pitch movements and vibrato. */
function sameNote(a: WarmthReading, b: WarmthReading): boolean {
	return Math.abs(1200 * Math.log2(a.hz / b.hz)) <= 50;
}

/** Smooth changes over about 250 ms and keep the same reference between breaths. */
export class WarmthTracker {
	private start = 0;
	private last = 0;
	private average: WarmthReading | null = null;
	reference: WarmthReading | null = null;

	/** Time is in milliseconds. Reject attacks and stale readings after a pause. */
	update(tone: ToneReading | null, now: number): WarmthReading | null {
		if (!tone) {
			this.average = null;
			return null;
		}
		const elapsed = now - this.last;
		this.last = now;
		if (!this.average || elapsed > 350 || !sameNote(this.average, tone)) {
			this.start = now;
			this.average = tone;
			return null;
		}
		if (now - this.start < 200) {
			this.average = tone;
			return null;
		}
		const weight = 1 - Math.exp(-elapsed / 250);
		const previous = this.average;
		this.average = {
			hz: previous.hz + weight * (tone.hz - previous.hz),
			levelDb: previous.levelDb + weight * (tone.levelDb - previous.levelDb),
			warmth: previous.warmth + weight * (tone.warmth - previous.warmth)
		};
		if (now - this.start >= 800 && (!this.reference || !sameNote(this.reference, this.average))) {
			this.reference = this.average;
		}
		return this.average;
	}

	/** Withhold a direction when the current note or playing level is different. */
	compare(reading: WarmthReading): string {
		if (!this.reference || !sameNote(this.reference, reading)) return 'Setting reference…';
		if (Math.abs(this.reference.levelDb - reading.levelDb) > 6) return 'Match your starting volume';
		const change = Math.round(reading.warmth) - Math.round(this.reference.warmth);
		if (!change) return 'At reference';
		return Math.abs(change) + (change === 1 || change === -1 ? ' point ' : ' points ') + (change > 0 ? 'warmer' : 'brighter');
	}
}

/** Sample the selected input at display cadence. No playback, worklet recording or take timeout. */
export async function monitorSpectrum(
	input: SpectrumInput,
	horn: SpectrumHorn,
	signal: AbortSignal,
	opened: (settings: MediaTrackSettings) => void,
	update: (reader: SpectrumReader, tone: ToneReading | null, now: number) => void
): Promise<void> {
	const mic = await openSpectrumMic(input.deviceId, signal);
	try {
		signal.throwIfAborted();
		opened(mic.settings);
		spectrumSource(input, mic.settings);
		const splitter = mic.context.createChannelSplitter(input.channel);
		mic.source.connect(splitter);
		const reader = new SpectrumReader(mic.context.sampleRate, horn);
		const analyser = mic.context.createAnalyser();
		analyser.fftSize = reader.size;
		splitter.connect(analyser, input.channel - 1);
		const samples = new Float32Array(reader.size);
		await new Promise<void>((resolve, reject) => {
			let last = -Infinity;
			let frame = requestAnimationFrame(tick);
			/** Never queue past windows when a tab is backgrounded. */
			function tick(now: number): void {
				if (now - last >= 60) {
					last = now;
					analyser.getFloatTimeDomainData(samples);
					update(reader, reader.snapshot(samples), now);
				}
				frame = requestAnimationFrame(tick);
			}
			/** Stop rendering before releasing the selected device. */
			function finish(): void {
				cancelAnimationFrame(frame);
				mic.track.removeEventListener('ended', finish);
				signal.removeEventListener('abort', finish);
				if (signal.aborted) resolve();
				else reject(new Error('Microphone disconnected. Check the input and try again.'));
			}
			signal.addEventListener('abort', finish);
			mic.track.addEventListener('ended', finish);
			if (mic.track.readyState === 'ended') finish();
		});
	} finally {
		mic.source.disconnect();
		mic.close();
	}
}
