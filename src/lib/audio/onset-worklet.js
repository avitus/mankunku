// @ts-nocheck — runs in AudioWorkletGlobalScope (different globals: AudioWorkletProcessor, registerProcessor, currentTime, sampleRate). Not worth wiring a separate tsconfig for.

/**
 * AudioWorklet processor for onset detection.
 *
 * This file is loaded via `new URL('./onset-worklet.js', import.meta.url)`
 * and passed to `audioContext.audioWorklet.addModule(url)`. Vite treats
 * that URL as a raw asset — it does NOT bundle imports or transpile TS —
 * so this file must be plain JavaScript with no external imports. The
 * algorithm is kept in sync with `onset-core.ts` (which the offline
 * replay path imports normally).
 */

const ENERGY_SMOOTHING = 0.85;
const ONSET_THRESHOLD = 3.0;
const MIN_ONSET_INTERVAL = 0.06;
const SILENCE_THRESHOLD = 0.001;
const SETTLE_FRAMES = 5;
const SILENCE_DECAY = 0.95;
const BLOCK_SIZE = 128;
const PLACEMENT_MAJORITY = 0.5;

/** Start a separate energy history and attack clock for one block alignment. */
function createPlacementState() {
	return { smoothedEnergy: 0, lastOnsetSample: -Infinity, frameCount: 0 };
}

/** Allocate the shared sample window and the detector for each possible block alignment. */
function createOnsetState(sampleRate = 44100) {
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

/** Update one alignment’s energy history and return its vote for an attack. */
function judgePlacementBlock(energy, hfc, state, sample, interval) {
	if (energy < SILENCE_THRESHOLD) {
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

/** Advance all alignments and timestamp the first majority onset relative to the frame end. */
function processOnsetFrame(input, state, currentTime) {
	const n = input.length;
	if (n === 0) return null;

	let event = null;
	for (let i = 0; i < n; i++) {
		const sample = input[i];
		const leaving = state.recent[state.position];
		state.recent[state.position] = sample;
		state.position = (state.position + 1) % BLOCK_SIZE;
		state.seen++;
		state.weighted += BLOCK_SIZE * Math.abs(sample) - state.level;
		state.level += Math.abs(sample) - Math.abs(leaving);
		state.energy += sample * sample - leaving * leaving;
		if (state.position === 0) {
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

		const attack = judgePlacementBlock(state.energy / BLOCK_SIZE, state.weighted / BLOCK_SIZE, state.placements[state.position], state.seen, state.interval);
		if (attack) {
			state.found[state.position] = state.seen;
			state.uncounted = true;
		}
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

class OnsetDetectorProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this.state = createOnsetState(sampleRate);
		this.active = true;
		this.port.onmessage = ({ data }) => {
			if (data === 'dispose') this.active = false;
		};
	}

	/** Post onsets from the first input channel until the processor is disposed. */
	process(inputs) {
		if (!this.active) return false;
		const input = inputs[0] && inputs[0][0];
		if (!input || input.length === 0) return true;

		// `currentTime` is the block's first sample; the detector is handed the
		// time at its end and stamps an onset on the sample that completes it.
		const event = processOnsetFrame(input, this.state, currentTime + input.length / sampleRate);
		if (event) {
			this.port.postMessage({ type: 'onset', time: event.time });
		}
		return true;
	}
}

registerProcessor('onset-detector', OnsetDetectorProcessor);
