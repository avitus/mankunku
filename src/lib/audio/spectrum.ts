import FFT from 'fft.js';
import { PitchDetector } from 'pitchy';
import { INSTRUMENTS } from '$lib/types/instruments';
import { midiToFrequency } from '$lib/music/intervals';
import { CEILING_PEAK } from './input-ceiling';

export type SpectrumHorn = 'soprano-sax' | 'tenor-sax';
export const MAX_HZ = 10000;
const HIGH_HZ = 2500;
const SETTLE_SECONDS = 0.2;
const MEASURE_SECONDS = 1.2;

export interface ToneReading {
	hz: number;
	centroid: number;
	highPercent: number;
	lowPercent: number;
	levelDb: number;
	warmth: number;
}

export interface SpectrumTake extends ToneReading {
	/** Local only. Never include the opaque device ID in a download. */
	inputKey?: string;
	label?: string;
	/** FFT magnitudes relative to the strongest bin in the measured band. */
	db: number[];
	binHz: number;
	samples: Float32Array;
	rate: number;
}

/** Only compare like pitches and similar playing levels. Neither gain matching nor EQ fixes a harder attack. */
export function comparisonWarning(takes: SpectrumTake[]): string {
	if (takes.length < 2) return '';
	const inputs = new Set(takes.map(take => take.inputKey).filter(Boolean));
	if (inputs.size > 1) return 'These takes use different mic inputs. Retake them with the same device and channel.';
	const pitch = takes.map(take => take.hz);
	const levels = takes.map(take => take.levelDb);
	if (1200 * Math.log2(Math.max(...pitch) / Math.min(...pitch)) > 50)
		return 'Pitches differ by over half a semitone. Play the same note on each mouthpiece.';
	if (Math.max(...levels) - Math.min(...levels) > 6)
		return 'Input levels differ by over 6 dB. Match your dynamics, mic gain and distance.';
	return '';
}

/**
 * One reader per take. Use identical windows for files and the live PCM stream,
 * regardless of the chunk size, ignoring lead-in and the first 200 ms of tone.
 */
export class SpectrumReader {
	readonly size: number;
	private readonly detector: PitchDetector<Float32Array>;
	private readonly fft: FFT;
	private readonly frame: Float32Array;
	private readonly window: Float32Array;
	private readonly magnitude: Float64Array;
	private readonly energy: Float64Array;
	private readonly samples: Float32Array;
	private readonly settle: number;
	private used = 0;
	private frames = 0;
	private pitchSum = 0;
	private powerSum = 0;
	private readonly lowHz: number;
	private readonly firstBin: number;
	private readonly needed: number;
	private written = 0;
	private missed = 0;
	private reference = 0;
	private readonly preview: Float64Array;

	feedback = '';
	reason = '';

	peak = 0;
	overload = false;
	hz = 0;
	db: number[] = [];

	constructor(readonly rate: number, readonly horn: SpectrumHorn = 'soprano-sax') {
		if (rate < 2 * MAX_HZ) throw new Error('Use a sample rate of at least 20 kHz.');
		// Allow a flat low B-flat. Tenor sounds a full octave below soprano.
		this.lowHz = midiToFrequency(INSTRUMENTS[horn].concertRangeLow - 1);
		const tenor = horn === 'tenor-sax';
		// A longer window resolves the lowest tenor fundamental without
		// cutting off its lower FFT bins at the soprano's 100 Hz boundary.
		this.size = 2 ** Math.round(Math.log2(rate * (tenor ? 0.09 : 0.045)));
		this.firstBin = Math.ceil((tenor ? 60 : 100) / this.binHz);
		this.detector = PitchDetector.forFloat32Array(this.size);
		this.fft = new FFT(this.size);
		this.frame = new Float32Array(this.size);
		// Blackman-Harris suppresses side lobes, keeping the centroid stable
		// as a partial moves between bins at different sample rates.
		this.window = Float32Array.from(this.frame, (_, i) => {
			const phase = 2 * Math.PI * i / this.size;
			return 0.35875 - 0.48829 * Math.cos(phase) + 0.14128 * Math.cos(2 * phase) - 0.01168 * Math.cos(3 * phase);
		});
		this.magnitude = new Float64Array(Math.floor(MAX_HZ * this.size / rate) + 1);
		this.energy = new Float64Array(this.magnitude.length);
		this.preview = new Float64Array(this.magnitude.length);
		this.needed = Math.ceil(MEASURE_SECONDS * rate / this.size);
		this.samples = new Float32Array((this.needed + Math.ceil(this.needed * 0.15)) * this.size);
		this.settle = Math.ceil(SETTLE_SECONDS * rate / this.size);
	}

	/** Centre spacing of the plotted frequency bins. */
	get binHz(): number {
		return this.rate / this.size;
	}

	/** Fraction of the continuous long tone collected, including settling time. */
	get progress(): number {
		return this.frames / (this.settle + this.needed);
	}

	/** Consume up to the first complete sustained note. */
	push(chunk: Float32Array): SpectrumTake | null {
		for (let i = 0; i < chunk.length;) {
			const n = Math.min(chunk.length - i, this.size - this.used);
			this.frame.set(chunk.subarray(i, i + n), this.used);
			i += n;
			this.used += n;
			if (this.used === this.size) {
				this.used = 0;
				const take = this.readFrame();
				if (take) return take;
			}
		}
		return null;
	}

	/** Discard an interrupted note, preserving the current meter reading. */
	private reset(): void {
		this.frames = this.pitchSum = this.powerSum = 0;
		this.reference = this.written = this.missed = 0;
		this.magnitude.fill(0);
		this.energy.fill(0);
		this.db = [];
	}

	/** Use the same level, clarity and pitch gates for takes and continuous practice. */
	private detect(): number {
		this.peak = 0;
		let power = 0;
		for (const sample of this.frame) {
			this.peak = Math.max(this.peak, Math.abs(sample));
			power += sample * sample;
		}
		this.overload = this.peak >= CEILING_PEAK;
		const [hz, clarity] = this.detector.findPitch(this.frame, this.rate);
		// A quiet interface can still provide a very clear periodic signal.
		const quiet = power / this.size < 1e-6;
		const pitched = !quiet && clarity >= 0.65;
		this.hz = pitched && hz >= this.lowHz && hz <= 1500 ? hz : 0;
		this.feedback = this.overload ? 'Too loud. Lower the input gain.'
			: quiet ? 'Very quiet. Check the input and gain.'
			: !pitched ? 'Signal present. Play one clear note.'
			: !this.hz ? Math.round(hz) + ' Hz · ' + (this.horn === 'soprano-sax' && hz < this.lowHz
				? 'Below soprano range. Try Tenor.' : 'Outside the sax range.')
			: '';
		if (!quiet) this.reason = this.feedback;
		return quiet ? 0 : power;
	}

	/** Analyse just the most recent window. No take or audio history is accumulated. */
	snapshot(samples: Float32Array): ToneReading | null {
		this.frame.set(samples);
		const power = this.detect();
		if (!power) {
			this.db = [];
			return null;
		}
		this.transform(false);
		return this.feedback ? null : this.metrics(this.hz, power / this.size, this.preview);
	}

	/** Gate on pitch and level before adding a frame to the running spectrum. */
	private readFrame(): SpectrumTake | null {
		const power = this.detect();
		const hz = this.hz;
		// Compare to the centre of the note, not its two most extreme
		// readings. One uncertain frame may pause progress. Never splice
		// two notes or remove samples from the middle of the replay.
		const changed = this.hz && this.reference && Math.abs(1200 * Math.log2(hz / this.reference)) > 55;
		const valid = this.hz > 0 && !this.overload && !changed;
		if (!valid) {
			if (!power || this.overload || ++this.missed > 1 || this.written >= this.samples.length) this.reset();
		} else {
			this.missed = 0;
			this.frames++;
			this.reference += (hz - this.reference) / this.frames;
		}
		const measuring = this.frames > this.settle;
		if (measuring) {
			this.samples.set(this.frame, this.written);
			this.written += this.size;
			this.powerSum += power;
			if (valid) this.pitchSum += hz;
		}

		// Show what the microphone hears even before pitch lock. Only
		// accepted frames contribute to the saved spectrum and centroid.
		if (!power) return null;
		this.transform(measuring && valid);
		if (this.progress < 1) {
			if (this.written >= this.samples.length) this.reset();
			return null;
		}

		return {
			...this.metrics(this.pitchSum / this.needed, this.powerSum / this.written, this.magnitude),
			db: this.db, binHz: this.binHz, samples: this.samples.subarray(0, this.written), rate: this.rate
		};
	}

	/** Window the frame after any replay samples have been copied. */
	private transform(accumulate: boolean): void {
		const bins = this.fft.createComplexArray();
		for (let i = 0; i < this.size; i++) this.frame[i] *= this.window[i];
		this.fft.realTransform(bins, this.frame);
		const display = accumulate ? this.magnitude : this.preview;
		for (let i = this.firstBin; i < display.length; i++) {
			const amplitude = Math.hypot(bins[2 * i], bins[2 * i + 1]);
			if (display === this.preview) display[i] = amplitude;
			else {
				this.magnitude[i] += amplitude;
				this.energy[i] += amplitude * amplitude;
			}
		}
		const peak = Math.max(...display);
		this.db = Array.from(display, m => peak ? Math.max(-60, 20 * Math.log10(m / peak)) : -60);
	}

	/** Shared 0–100 timbre heuristic for a single window or the full steady take. */
	private metrics(hz: number, meanPower: number, spectrum: Float64Array): ToneReading {
		let mass = 0, weighted = 0, total = 0, high = 0, low = 0;
		for (let i = this.firstBin; i < spectrum.length; i++) {
			if (this.db[i] <= -60) continue;
			const frequency = i * this.binHz;
			const m = spectrum[i];
			const energy = spectrum === this.preview ? m * m : this.energy[i];
			mass += m;
			weighted += m * frequency;
			total += energy;
			if (frequency >= HIGH_HZ) high += energy;
			// Group bins by nearest harmonic, excluding sub-fundamental rumble.
			if (frequency >= 0.5 * hz && frequency < 3.5 * hz) low += energy;
		}
		const centroid = weighted / mass;
		// Scale centroid over the first three octaves above the fundamental.
		// Root power gives small amounts of high-frequency energy some weight.
		const spread = Math.min(1, Math.max(0, Math.log2(centroid / hz) / 3));
		const warmth = 45 * (1 - spread) + 30 * (1 - Math.sqrt(high / total)) + 25 * low / total;
		return {
			hz, centroid, warmth, levelDb: 10 * Math.log10(meanPower),
			highPercent: 100 * high / total, lowPercent: 100 * low / total
		};
	}
}
