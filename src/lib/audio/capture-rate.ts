import FFT from 'fft.js';

/** Duration ratios of WebKit's high, regular and low buffer converters. */
const scales = [0.95, 1, 1.05] as const;
const minStrength = 11;
type Scale = typeof scales[number];
export interface RateReading {
	/** Null means no independent evidence (for example headphones). */
	scale: Scale | null;
	delayMs?: number;
	strength?: number;
	/** Normal speed supported by a cluster of weaker speaker returns. */
	grouped?: true;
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
 * Runs in a worker with a rolling history of possible speaker delays.
 */
export class CaptureRate {
	readonly frames: number;
	private readonly stride: number;
	private readonly hz: number;
	private readonly history: Float32Array;
	private readonly wide: RateSearch;
	private readonly local: RateSearch;
	private time = 0;

	/** Reduce every rate to at most 16 kHz, with 200 ms non-overlapping observations. */
	constructor(rate: number) {
		this.stride = Math.ceil(rate / 16000);
		this.hz = rate / this.stride;
		this.frames = Math.round(this.hz / 5) * this.stride;
		this.wide = new RateSearch(this.hz, this.stride, false);
		this.local = new RateSearch(this.hz, this.stride, true);
		this.history = new Float32Array(this.wide.fft.size);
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
		if (!power && !this.history.some(x => x !== 0)) return { scale: null };
		const wide = this.wide.search(this.history, mic, this.time);
		if (wide.scale) return wide;
		const local = this.local.search(this.history, mic, this.time);
		return local.scale || !wide.strength ? local : wide;
	}
}

/** Keep separate evidence for the full history and the weak-return fallback.
 * Two analyses of one render block must never confirm each other. */
class RateSearch {
	readonly fft: FFT;
	private readonly segment: Float32Array;
	private readonly reference: Float64Array;
	private readonly spectra: Float64Array[];
	private readonly bins: Float64Array;
	private readonly correlation: Float64Array;
	private peaks: Peak[] = [];
	private recentNormal: Peak[] = [];

	/** Reuse scratch space across observations and candidate delays. */
	constructor(private hz: number, private stride: number, private local: boolean) {
		this.fft = new FFT(2 ** Math.ceil(Math.log2((local ? 0.5 : 2) * hz)));
		this.segment = new Float32Array(this.fft.size);
		this.reference = new Float64Array(2 * this.fft.size);
		this.spectra = scales.map(() => new Float64Array(2 * this.fft.size));
		this.bins = new Float64Array(2 * this.fft.size);
		this.correlation = new Float64Array(2 * this.fft.size);
	}

	/** Compare the same three rates over the full delay range in either search. */
	search(history: Float32Array, mic: Float32Array, time: number): RateReading {
		this.peaks = this.peaks.filter(p => time - p.time < 1.6);
		const n = mic.length / this.stride;
		const limit = Math.floor(1.65 * this.hz);
		const candidates = scales.map((scale, index) => {
			this.transformMic(mic, scale, this.spectra[index]);
			return { scale, time, delay: 0, strength: 0 };
		});
		const offset = history.length - n;
		if (this.local) {
			// Whitening two seconds of unrelated output buries a weak 200 ms
			// return. Overlap by the longest resampled block to avoid wrapping.
			const width = Math.ceil(this.hz * 0.33);
			const span = width - Math.ceil(n / scales[0]);
			for (let high = limit; high >= 0; high -= span) {
				const start = offset - high;
				this.segment.fill(0);
				this.segment.set(history.subarray(start, start + width));
				this.compare(this.segment, candidates, high, 0, Math.min(span, high + 1));
			}
		} else {
			this.compare(history, candidates, offset, offset - limit, offset + 1);
		}
		const [best, second] = candidates.sort((a, b) => b.strength - a.strength);
		// Peak relative to the local RMS of the correlation. Require it to
		// stand out both above the background and above the next best rate.
		if (best.strength < second.strength * 1.08) return { scale: null };
		const steady = this.local && this.steadyReturn(best);
		const strong = best.strength >= minStrength;
		if (!strong && !steady) return { scale: null };
		const confirmed = strong && this.confirm(best);
		const reading: RateReading = {
			scale: confirmed ? best.scale : null,
			delayMs: Math.round(1000 * best.delay),
			strength: Math.round(best.strength * 10) / 10
		};
		return steady && !confirmed ? { ...reading, scale: 1, grouped: true } : reading;
	}

	/** Only full-strength peaks enter the delay-slope check for speed faults. */
	private confirm(best: Peak): boolean {
		const consistent = this.peaks.filter(p => {
			// For a duration ratio s, one second of mic spans 1/s seconds of output.
			const drift = (best.time - p.time) * (1 - 1 / best.scale);
			const movement = best.delay - p.delay;
			return p.scale === best.scale &&
				(best.scale === 1 || Math.abs(movement) >= 0.018) &&
				Math.abs(movement - drift) < 0.0015;
		});
		this.peaks.push(best);
		return consistent.length >= (this.local ? 2 : 1);
	}

	/** Reflections can swap which path wins, even at a constant rate. Require
	 * three independent normal-rate peaks, each with at least half the usual
	 * peak power, in a single 3.5 ms delay range. Both changed rates move
	 * over 9 ms per block. Never add this evidence to the fault history. */
	private steadyReturn(best: Peak): boolean {
		if (best.scale !== 1 || best.strength < minStrength / Math.SQRT2) return false;
		// Five 200 ms observations including the current block, allowing
		// for rounding to whole input frames at unusual sample rates.
		this.recentNormal = this.recentNormal.filter(p => best.time - p.time <= 0.81);
		this.recentNormal.push(best);
		return this.recentNormal.some(p => {
			const low = Math.min(p.delay, best.delay);
			const high = low + 0.0035;
			return best.delay <= high &&
				this.recentNormal.filter(q => q.delay >= low && q.delay <= high).length >= 3;
		});
	}

	/** Undo each candidate rate once for all reference windows. */
	private transformMic(mic: Float32Array, scale: Scale, spectrum: Float64Array): void {
		const { stride, fft, segment } = this;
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
		fft.realTransform(spectrum, segment);
	}

	/** Compare all rates against one reference FFT. Only [first, last) contains valid delays. */
	private compare(samples: Float32Array, candidates: Peak[], offset: number, first: number, last: number): void {
		this.fft.realTransform(this.reference, samples);
		for (let i = 0; i < candidates.length; i++) {
			this.match(this.spectra[i], candidates[i], offset, first, last);
		}
	}

	/** Keep the strongest normalized peak across all possible delays. */
	private match(spectrum: Float64Array, candidate: Peak, offset: number, first: number, last: number): void {
		const { fft, bins, reference, correlation, hz } = this;
		// Whiten to keep the sax fundamental and the bass from owning the match.
		for (let j = 0; j <= fft.size; j += 2) {
			const frequency = j * hz / (2 * fft.size);
			const re = reference[j] * spectrum[j] + reference[j + 1] * spectrum[j + 1];
			const im = reference[j + 1] * spectrum[j] - reference[j] * spectrum[j + 1];
			const norm = frequency < 900 || frequency > hz * 0.43
				? Infinity : Math.max(1e-6, Math.sqrt(re * re + im * im));
			bins[j] = re / norm;
			bins[j + 1] = im / norm;
		}
		fft.completeSpectrum(bins);
		fft.inverseTransform(correlation, bins);
		let sum = 0, peak = 0, lag = 0;
		// A local slice may have only a few valid delays at the boundary.
		// Use its whole correlation for a stable background estimate.
		const end = this.local ? fft.size : last;
		for (let i = first; i < end; i++) {
			const value = Math.abs(correlation[i * 2]);
			sum += value * value;
			if (i < last && value > peak) { peak = value; lag = offset - i; }
		}
		const strength = sum ? peak / Math.sqrt(sum / (end - first)) : 0;
		if (strength > candidate.strength) {
			candidate.strength = strength;
			candidate.delay = lag / hz;
		}
	}
}
