import FFT from 'fft.js';

/** Duration ratios of WebKit's high, regular and low buffer converters. */
const scales = [0.95, 1, 1.05] as const;
type Scale = typeof scales[number];
export interface RateReading {
	/** Null means no independent evidence (for example headphones). */
	scale: Scale | null;
	delayMs?: number;
	strength?: number;
}
interface Peak {
	scale: Scale;
	time: number;
	delay: number;
	strength: number;
}

/**
 * Match the raw microphone to the actual output, before room cancellation.
 * A pitch offset or a single matching attack is never grounds to reject a take.
 * Two independent windows must match the same waveform AND agree on how fast
 * the delay is changing. A fixed latency, however large, is a normal rate.
 * Runs in a worker. Output history is bounded to one FFT buffer.
 */
export class CaptureRate {
	readonly frames: number;
	private readonly stride: number;
	private readonly hz: number;
	private readonly fft: FFT;
	private readonly history: Float32Array;
	private readonly segment: Float32Array;
	private readonly reference: Float64Array;
	private readonly bins: Float64Array;
	private readonly correlation: Float64Array;
	private time = 0;
	private peaks: Peak[] = [];

	/** Reduce every rate to at most 16 kHz, with 200 ms non-overlapping observations. */
	constructor(rate: number) {
		this.stride = Math.ceil(rate / 16000);
		this.hz = rate / this.stride;
		this.frames = Math.round(this.hz / 5) * this.stride;
		this.fft = new FFT(2 ** Math.ceil(Math.log2(2 * this.hz)));
		this.history = new Float32Array(this.fft.size);
		this.segment = new Float32Array(this.fft.size);
		this.reference = new Float64Array(2 * this.fft.size);
		this.bins = new Float64Array(2 * this.fft.size);
		this.correlation = new Float64Array(2 * this.fft.size);
	}

	/** Match one block. A silent or unrelated return is inconclusive. */
	push(output: Float32Array, mic: Float32Array): RateReading {
		const n = this.frames / this.stride;
		const offset = this.history.length - n;
		this.history.copyWithin(0, n);
		let power = 0;
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let j = 0; j < this.stride; j++) sum += output[i * this.stride + j];
			this.history[offset + i] = sum / this.stride;
			power += sum * sum;
		}
		this.time += n / this.hz;
		this.peaks = this.peaks.filter(p => this.time - p.time < 1.6);
		if (!power && !this.history.some(x => x !== 0)) return { scale: null };
		this.fft.realTransform(this.reference, this.history);
		const [best, second] = scales.map(scale => this.match(mic, scale)).sort((a, b) => b.strength - a.strength);
		// Peak relative to the RMS of all candidate delays. Require it to
		// stand out both above the background and above the next best rate.
		if (best.strength < 11 || best.strength < second.strength * 1.08) return { scale: null };
		const consistent = this.peaks.some(p => {
			// For a duration ratio s, one second of mic spans 1/s seconds of output.
			const drift = (this.time - p.time) * (1 - 1 / best.scale);
			const movement = best.delay - p.delay;
			return p.scale === best.scale &&
				(best.scale === 1 || Math.abs(movement) >= 0.018) &&
				Math.abs(movement - drift) < 0.0015;
		});
		this.peaks.push(best);
		return {
			scale: consistent ? best.scale : null,
			delayMs: Math.round(1000 * best.delay),
			strength: Math.round(best.strength * 10) / 10
		};
	}

	/** Undo a candidate rate and find the direct path by phase correlation. */
	private match(mic: Float32Array, scale: Scale): Peak {
		const { stride, fft, segment, bins, reference, correlation, hz } = this;
		const length = Math.floor((mic.length - 2) / (scale * stride));
		segment.fill(0);
		for (let i = 0; i < length; i++) {
			let sum = 0;
			for (let j = 0; j < stride; j++) {
				const at = (i * stride + j) * scale;
				const k = Math.floor(at);
				sum += mic[k] + (mic[k + 1] - mic[k]) * (at - k);
			}
			// Taper both edges. A hard cut through a loud note can otherwise
			// match a completely unrelated transient in the reference.
			segment[i] = sum / stride * Math.min(1, i / 180, (length - 1 - i) / 180);
		}
		fft.realTransform(bins, segment);
		// Whiten to keep the sax fundamental and the bass from owning the match.
		for (let j = 0; j <= fft.size; j += 2) {
			const frequency = j * hz / (2 * fft.size);
			const re = reference[j] * bins[j] + reference[j + 1] * bins[j + 1];
			const im = reference[j + 1] * bins[j] - reference[j] * bins[j + 1];
			const norm = frequency < 900 || frequency > hz * 0.43
				? Infinity : Math.max(1e-6, Math.sqrt(re * re + im * im));
			bins[j] = re / norm;
			bins[j + 1] = im / norm;
		}
		fft.completeSpectrum(bins);
		fft.inverseTransform(correlation, bins);
		const start = fft.size - this.frames / stride;
		const limit = Math.floor(1.65 * hz);
		let sum = 0, peak = 0, lag = 0;
		for (let i = 0; i <= limit; i++) {
			const value = Math.abs(correlation[(start - i) * 2]);
			sum += value * value;
			if (value > peak) { peak = value; lag = i; }
		}
		return { scale, time: this.time, delay: lag / hz, strength: sum ? peak / Math.sqrt(sum / limit) : 0 };
	}
}
