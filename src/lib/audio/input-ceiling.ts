/**
 * Notices when the microphone signal is sitting at its limit.
 *
 * 2026-12-14: in Andy's loud takes the signal the browser hands the page sits
 * on a ceiling at full scale. On soprano 87–92% of the loud 4 ms blocks peak
 * within 1 dB of the rail; on tenor 10–22% on 12-12 and 12-13 and none in the
 * 117 takes of 12-14. The crests are rounded and stop at the rail, so the
 * input (a webcam's built-in microphone) is turning itself down, not clipping
 * in the page. Whatever the player does above that level leaves almost
 * nothing in the recording: a tongue that keeps the level over the ceiling
 * shows as a 1 dB dip, and two tongued notes score as one. The page stores
 * the input untouched and asks the browser for no processing, so it can only
 * say so; `MicLimitNotice` does.
 *
 * The measure is the one those takes were surveyed with. A 4 ms block is
 * LOUD when its level is a played note's (`LOUD_RMS`), and ON THE CEILING
 * when its peak is within 1 dB of full scale (`CEILING_PEAK`). Judged one
 * take at a time over 300 tenor takes, 0.3 s on the ceiling and a tenth of
 * the loud time flags 11 of 73 and 33 of 110 on the two affected days and
 * none on the clean day, where no take holds even 50 ms there.
 */

/** A block peaking at or above this is on the ceiling: within 1 dB of full scale. */
export const CEILING_PEAK = 10 ** (-1 / 20);
/** A block at or above this level is playing, not room (about −11 dBFS). */
export const LOUD_RMS = 9000 / 32768;
/** Block length; long enough to hold a crest of any note down to 250 Hz. */
export const CEILING_BLOCK_SECONDS = 0.004;
/**
 * How much loud playing the monitor remembers, as a time constant. Quiet
 * time does not count, so a rest forgets nothing. Backing off clears the
 * notice after roughly three of these.
 */
export const CEILING_MEMORY_SECONDS = 10;
/** The notice needs this long on the ceiling: one loud attack is not it. */
export const CEILING_ON_SECONDS = 0.3;
/** ...and this share of the remembered loud time. */
export const CEILING_ON_SHARE = 0.1;
/** Once on, it stays until the share falls under this. */
export const CEILING_OFF_SHARE = 0.03;
/** How fast the live level falls back once the sound stops, for the meter. */
export const LEVEL_FALL_DB_PER_SECOND = 36;

export interface InputCeiling {
	/** The notice: on at `CEILING_ON_*`, held until `CEILING_OFF_SHARE`. */
	atLimit: boolean;
	/** Share of the remembered loud time spent on the ceiling, 0–1. */
	share: number;
	/** Remembered loud time, seconds (fades with `CEILING_MEMORY_SECONDS`). */
	loudSeconds: number;
	/** Remembered time on the ceiling, seconds. */
	ceilingSeconds: number;
}

export interface CeilingMonitor {
	/** Feed the next samples of the microphone signal, in order, each once. */
	push(samples: Float32Array): void;
	state(): InputCeiling;
	reset(): void;
	/**
	 * The level coming in now, in dB below full scale: the latest block's
	 * peak, falling back at `LEVEL_FALL_DB_PER_SECOND`. −Infinity before
	 * anything has arrived.
	 */
	levelDb(): number;
	/**
	 * Blocks seen so far. A reader that finds this unchanged knows the stream
	 * has stopped, which silence alone does not say.
	 */
	blocks(): number;
}

/**
 * A monitor for one microphone stream. `onChange` fires when `atLimit` turns
 * on or off, never on the frames between.
 */
export function createCeilingMonitor(sampleRate: number, onChange?: (state: InputCeiling) => void): CeilingMonitor {
	const blockSize = Math.max(1, Math.round(CEILING_BLOCK_SECONDS * sampleRate));
	const blockSeconds = blockSize / sampleRate;
	const keep = Math.exp(-blockSeconds / CEILING_MEMORY_SECONDS);
	const fall = 10 ** ((-LEVEL_FALL_DB_PER_SECOND * blockSeconds) / 20);
	let level = 0;
	let seen = 0;
	let loud = 0;
	let ceiling = 0;
	let atLimit = false;
	// The block being filled across calls.
	let filled = 0;
	let sumSquares = 0;
	let peak = 0;

	/** The verdict as it stands, with the loud and at-ceiling time behind it. */
	const state = (): InputCeiling => ({
		atLimit,
		share: loud > 0 ? ceiling / loud : 0,
		loudSeconds: loud,
		ceilingSeconds: ceiling
	});

	/**
	 * Close the filled block: move the level, add the block to the decaying loud
	 * and ceiling totals when it is loud enough, and report a change of verdict.
	 */
	function closeBlock(): void {
		const rms = Math.sqrt(sumSquares / blockSize);
		const blockPeak = peak;
		level = Math.max(blockPeak, level * fall);
		seen++;
		filled = 0;
		sumSquares = 0;
		peak = 0;
		if (rms < LOUD_RMS) return;
		loud = loud * keep + blockSeconds;
		ceiling = ceiling * keep + (blockPeak >= CEILING_PEAK ? blockSeconds : 0);
		const share = ceiling / loud;
		const next = atLimit ? share >= CEILING_OFF_SHARE : ceiling >= CEILING_ON_SECONDS && share >= CEILING_ON_SHARE;
		if (next !== atLimit) {
			atLimit = next;
			onChange?.(state());
		}
	}

	return {
		/** Add samples to the open block, closing each block as it fills. */
		push(samples) {
			for (let i = 0; i < samples.length; i++) {
				const v = samples[i];
				sumSquares += v * v;
				const a = v < 0 ? -v : v;
				if (a > peak) peak = a;
				if (++filled === blockSize) closeBlock();
			}
		},
		state,
		levelDb: () => (level > 0 ? 20 * Math.log10(level) : -Infinity),
		blocks: () => seen,
		/** Forget everything heard. Reports once when that clears the limit. */
		reset() {
			loud = 0;
			ceiling = 0;
			level = 0;
			seen = 0;
			filled = 0;
			sumSquares = 0;
			peak = 0;
			if (atLimit) {
				atLimit = false;
				onChange?.(state());
			}
		}
	};
}

export interface FreshSampleReader {
	/**
	 * The part of an analyser window that arrived since the last call: `window`
	 * is the analyser's newest samples, `now` its context's clock. Null on the
	 * first call, and when no time has passed.
	 */
	(window: Float32Array, now: number): Float32Array | null;
	/** Forget the last call: the next one is a first call again. */
	restart(): void;
}

/**
 * An analyser returns its newest `windowSize` samples on every read and the
 * reads overlap, so a monitor fed whole windows would count each sample many
 * times. The reader hands back only what is new: the tail of the window as
 * long as the clock has moved, the whole window after a stall longer than it.
 */
export function createFreshSampleReader(sampleRate: number, windowSize: number): FreshSampleReader {
	let last: number | null = null;
	const read = ((window: Float32Array, now: number) => {
		const previous = last;
		last = now;
		if (previous === null) return null;
		const fresh = Math.min(windowSize, Math.round((now - previous) * sampleRate));
		return fresh > 0 ? window.subarray(window.length - fresh) : null;
	}) as FreshSampleReader;
	read.restart = () => {
		last = null;
	};
	return read;
}
