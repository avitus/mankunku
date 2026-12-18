/**
 * Pure onset detection algorithm.
 *
 * Shared by the AudioWorklet (live path) and the offline replay harness.
 * Energy + high-frequency-content (HFC) with an EMA-based adaptive
 * threshold, read in blocks of 128 samples.
 *
 * A block is 2.9 ms and one cycle of a tenor's low D is 6.8 ms, so a block
 * holds less than a cycle of most notes and its level swings two- to
 * four-fold on a steady tone. Read at one block placement, the detector's
 * two decisions (is this block three times the recent level; is it
 * silence) fell either way with where the blocks happened to start: across
 * the two recording corpora at five frame phases, 55 of the 371 onsets it
 * found were found at some phases only (2026-12-17). A swell that read 2.8
 * at one placement read 3.0 at the next.
 *
 * So the same detector runs at every placement at once: 128 of them, one
 * starting on each sample of a block, each with its own state. An onset is
 * declared when more than half of them have found an attack within one
 * `MIN_ONSET_INTERVAL`. Every threshold is the single detector's own and
 * nothing in the answer depends on where a block starts. On the same
 * corpora the 316 onsets found at all five phases are all still found, none
 * is added, and none depends on the phase.
 */

/** EMA smoothing factor (higher = slower adaptation) */
export const ENERGY_SMOOTHING = 0.85;

/** HFC must exceed EMA by this factor to register as an onset */
export const ONSET_THRESHOLD = 3.0;

/** Minimum interval between onsets, in seconds */
export const MIN_ONSET_INTERVAL = 0.06;

/** Minimum RMS-squared energy to consider — below is treated as silence */
export const SILENCE_THRESHOLD = 0.001;

/** Frames of EMA warmup before detection starts */
export const SETTLE_FRAMES = 5;

/** Silence-period decay factor applied to smoothedEnergy */
export const SILENCE_DECAY = 0.95;

/** Samples in one block: the AudioWorklet render quantum. */
export const BLOCK_SIZE = 128;

/**
 * The share of the block placements that must find an attack before it is
 * an onset. Half is the value with no preference in it, and the measured
 * one: over both corpora at five phases, a quarter or a third of the
 * placements gave fewer notes hit and more recorder corrections than the
 * single detector did, two thirds fewer notes hit, and a half more notes
 * hit and fewer corrections than any of them.
 */
export const PLACEMENT_MAJORITY = 0.5;

/** The detector's state at one block placement. */
export interface PlacementState {
	smoothedEnergy: number;
	/** The sample its last attack was found on. */
	lastOnsetSample: number;
	frameCount: number;
}

export interface OnsetState {
	sampleRate: number;
	/** The last BLOCK_SIZE samples, in a ring. */
	recent: Float32Array;
	/** Where the next sample goes: the placement whose block that sample ends. */
	position: number;
	/**
	 * Samples taken so far: the detector's clock. Every interval is counted
	 * in samples, since "exactly MIN_ONSET_INTERVAL later" is a whole number
	 * of them and a comparison of rounded seconds fell either way with where
	 * the stream started.
	 */
	seen: number;
	/** MIN_ONSET_INTERVAL in samples. */
	interval: number;
	/** Sum of |s| over the samples held. */
	level: number;
	/** Sum of s² over the samples held. */
	energy: number;
	/** Sum of |s| × its place in the block (1 for the oldest, BLOCK_SIZE for the newest). */
	weighted: number;
	/** One detector for each sample a block can start on. */
	placements: PlacementState[];
	/** The sample each placement last found an attack on. */
	found: Float64Array;
	/** Whether a placement has found an attack since the placements were last counted. */
	uncounted: boolean;
	/** The sample the last onset was declared on. */
	lastOnsetSample: number;
}

/** Start a separate energy history and attack clock for one block alignment. */
export function createPlacementState(): PlacementState {
	return { smoothedEnergy: 0, lastOnsetSample: -Infinity, frameCount: 0 };
}

/** Allocate the shared sample window and the detector for each possible block alignment. */
export function createOnsetState(sampleRate = 44100): OnsetState {
	return {
		sampleRate,
		recent: new Float32Array(BLOCK_SIZE),
		position: 0,
		seen: 0,
		interval: Math.round(MIN_ONSET_INTERVAL * sampleRate),
		level: 0,
		energy: 0,
		weighted: 0,
		placements: Array.from({ length: BLOCK_SIZE }, createPlacementState),
		found: new Float64Array(BLOCK_SIZE).fill(-Infinity),
		uncounted: false,
		lastOnsetSample: -Infinity
	};
}

export interface OnsetEvent {
	onset: true;
	time: number;
}

/**
 * One block at one placement: the detector as it was before it ran at
 * every placement. Mutates `state`. Returns whether this block is an
 * attack at this placement.
 *
 * @param energy The block's mean s²
 * @param hfc The block's mean |s| × place in the block (1 to BLOCK_SIZE)
 * @param state This placement's accumulator
 * @param sample The count of the block's last sample
 * @param interval MIN_ONSET_INTERVAL in samples
 */
export function judgePlacementBlock(
	energy: number,
	hfc: number,
	state: PlacementState,
	sample: number,
	interval: number
): boolean {
	if (energy < SILENCE_THRESHOLD) {
		// Decay during silence so the EMA drops and the next loud frame
		// produces a large ratio — that's how silence → signal is caught
		// as an onset. frameCount advances too, so settle can complete
		// through silence rather than only through sustained signal.
		state.smoothedEnergy *= SILENCE_DECAY;
		state.frameCount++;
		return false;
	}

	if (state.frameCount < SETTLE_FRAMES) {
		state.smoothedEnergy = hfc;
		state.frameCount++;
		return false;
	}

	const ratio = state.smoothedEnergy > 0 ? hfc / state.smoothedEnergy : 0;

	let attack = false;
	if (ratio > ONSET_THRESHOLD && sample - state.lastOnsetSample > interval) {
		state.lastOnsetSample = sample;
		attack = true;
	}

	state.smoothedEnergy = ENERGY_SMOOTHING * state.smoothedEnergy + (1 - ENERGY_SMOOTHING) * hfc;
	state.frameCount++;

	return attack;
}

/**
 * Take the next samples. Mutates `state`. Returns an onset event when
 * they complete one; otherwise null. The event's time is that of the
 * sample at which the majority was reached.
 *
 * Each sample ends one placement's block, and the block's sums are carried
 * from the block one sample before: a sample costs the same handful of
 * operations here as in the single detector, not a block's worth.
 *
 * The rule is one sentence: outside the `MIN_ONSET_INTERVAL` after an
 * onset, an onset is declared when more than half the placements have
 * found an attack within the last `MIN_ONSET_INTERVAL`. The placements that
 * made an onset have aged out of that count by the time the cooldown ends;
 * one that finds an attack DURING the cooldown is counted when it ends,
 * since each placement keeps a cooldown of its own from its own last
 * attack. (Discarding those was tried: on 277 archived practice takes at
 * five phases it cost the whole gain, 6546 corrections against 6482.)
 *
 * @param input The next samples, no longer than `MIN_ONSET_INTERVAL` (a
 *   render quantum of 128 in the worklet and in replay)
 * @param state Accumulator state (created via createOnsetState)
 * @param currentTime Time in seconds at the END of `input` (worklet clock
 *   or replay clock)
 */
export function processOnsetFrame(
	input: Float32Array,
	state: OnsetState,
	currentTime: number
): OnsetEvent | null {
	const n = input.length;
	if (n === 0) return null;

	let event: OnsetEvent | null = null;
	for (let i = 0; i < n; i++) {
		const sample = input[i];
		const leaving = state.recent[state.position];
		state.recent[state.position] = sample;
		state.position = (state.position + 1) % BLOCK_SIZE;
		state.seen++;
		// Every sample held moves one place earlier in the block and weighs one
		// less; the one leaving weighed one; the new one takes the last place.
		state.weighted += BLOCK_SIZE * Math.abs(sample) - state.level;
		state.level += Math.abs(sample) - Math.abs(leaving);
		state.energy += sample * sample - leaving * leaving;
		if (state.position === 0) {
			// Once a block, sum again from the samples so rounding cannot build up.
			let level = 0;
			let energy = 0;
			let weighted = 0;
			for (let k = 0; k < BLOCK_SIZE; k++) {
				const s = state.recent[k];
				level += Math.abs(s);
				energy += s * s;
				weighted += Math.abs(s) * (k + 1);
			}
			state.level = level;
			state.energy = energy;
			state.weighted = weighted;
		}
		if (state.seen < BLOCK_SIZE) continue;

		// The block this sample ends starts at `position`, the oldest sample
		// held, and belongs to the placement of that index.
		const attack = judgePlacementBlock(state.energy / BLOCK_SIZE, state.weighted / BLOCK_SIZE, state.placements[state.position], state.seen, state.interval);
		if (attack) {
			state.found[state.position] = state.seen;
			state.uncounted = true;
		}
		// The count can only rise when a placement finds an attack, so it is
		// taken then, or on the first sample past the cooldown for what was
		// found during it.
		if (!state.uncounted || state.seen - state.lastOnsetSample <= state.interval) continue;

		state.uncounted = false;
		let votes = 0;
		for (let k = 0; k < BLOCK_SIZE; k++) {
			if (state.seen - state.found[k] <= state.interval) votes++;
		}
		if (votes > PLACEMENT_MAJORITY * BLOCK_SIZE) {
			state.lastOnsetSample = state.seen;
			if (!event) event = { onset: true, time: currentTime - (n - 1 - i) / state.sampleRate };
		}
	}

	return event;
}
