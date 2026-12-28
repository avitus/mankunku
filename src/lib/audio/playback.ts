import { quarterBeatsPerBar } from '$lib/tunes/meter';
import { setMixerLevels } from './mixer';
import { SAMPLE_OPTIONS, SOUNDFONT_OPTIONS, SAMPLE_CHANNEL_REFERENCE, SOUNDFONT_REFERENCE } from './mixer-policy';
/**
 * Phrase playback engine.
 *
 * Uses Tone.js Transport for scheduling and either custom multi-sampled
 * instruments (via smplr Sampler) or GM SoundFont fallback (via smplr Soundfont).
 * Both share the same AudioContext (via audio-context.ts).
 *
 * Jazz expression features:
 * - Custom sax samples (MTG Solo Sax, CC-BY 4.0) with velocity layers
 * - Per-instrument voice (instrument-voices.ts): sample source, bus warmth
 *   lowpass, and four randomly selected held-note pitch vibrato shapes
 * - Per-note swing pre-shift on off-beat 8ths (triplets are immune)
 * - Humanized velocity and timing for authentic jazz phrasing
 * - Per-note tuning corrections from SFZ mappings
 */

import type { Phrase } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import type { BackingInstrument } from '$lib/types/instruments';
import { addFractions, compareFractions, fractionToFloat } from '$lib/music/intervals';
import { applySwingToBeats } from '$lib/music/swing';
import { initAudio, getMelodyGain, setMasterVolume } from './audio-context';
import {
	queuePracticeCountIn, scheduleMetronome, continueMetronome,
	disposeMetronome, warmUpMetronome, setMetronomeVolume
} from './metronome';
import {
	loadBackingInstruments,
	startBackingTrack,
	scheduleBackingTrack,
	disposeBackingParts,
	disposeBackingTrack,
	isBackingLoaded,
	canPlayDrum,
	muteBackingParts,
	playBackingHitsNow,
	playCountOff,
	prepareBackingSection
} from './backing-track';
import { scheduleBoundaryEvents } from './boundary-events';
import { COUNT_IN_VOICE, drumCountInHits } from './drum-count-in';
import {
	codaPhrase,
	loopBodyPhrase,
	printedBarTicks,
	scheduleFormLoop,
	splitLoopEvents,
	type LoopRegion
} from './phrase-loop';
import { loadConcertInstrument } from './concert-instruments';
import { loadSampleLayer } from './sample-loader';
import { layerToBuffers, getTuneCorrection, type SampleMap } from './sample-maps';
import {
	instrumentVoice,
	melodyGainAdjustment,
	chooseVibratoStyle,
	vibratoDelaySwingSeconds,
	vibratoEnvelope,
	type InstrumentVoice,
	type VibratoProfile,
	type VibratoBreakpoint
} from './instrument-voices';
import { extractSoundingNotes, computeExpression } from '$lib/music/expression';

type ToneModule = typeof import('tone');
type SmplrSoundfont = import('smplr').Soundfont;
type SmplrSampler = import('smplr').Sampler;

export interface PlaybackEvent {
	time: string;
	midi: number;
	duration: number;
	/** Humanized loudness (drives sample gain) */
	velocity: number;
	/** Intended, un-humanized velocity — selects the piano/forte layer deterministically */
	layerVelocity: number;
	/** Amplitude release tail in seconds (smplr `ampRelease`) */
	release: number;
	/** Per-note lowpass cutoff in Hz (smplr `lpfCutoffHz`); 20000 = no per-note filter */
	cutoffHz: number;
	detune: number;
	/** Index into phrase.notes of the sounding note's chain start (rests skipped, ties merged) */
	sourceIndex: number;
	/** Phrase-relative onset in transport ticks — numeric twin of `time`, post-swing/humanize */
	ticks: number;
}

/** Payload for `PhrasePlaybackOpts.onNote` — fired per sounding melody note. */
export interface PlaybackNoteEvent {
	/** Index into phrase.notes of the first note of the (possibly tied) chain */
	sourceIndex: number;
	midi: number;
	/** Phrase-relative onset in transport ticks (excludes the 1-bar count-in / startTick offset) */
	ticks: number;
	/** Sounding duration in seconds (after articulation durationScale) */
	durationSec: number;
}

let tone: ToneModule | null = null;
/** SoundFont instrument (used when no custom samples available) */
let instrument: SmplrSoundfont | null = null;
let concertPlayer: Awaited<ReturnType<typeof loadConcertInstrument>> | null = null;
let loadedInstrumentId: string | undefined;
/** Custom sample layers for velocity switching */
let samplerPiano: SmplrSampler | null = null;
let samplerForte: SmplrSampler | null = null;
let activeSampleMap: SampleMap | null = null;
/** Shared mix node for routing both velocity layers through one effect chain */
let mixNode: GainNode | null = null;
let currentPart: import('tone').Part<PlaybackEvent> | null = null;
/** A looping form's intro and form Parts (see phrase-loop.ts); empty otherwise. */
let formLoopParts: import('tone').Part<PlaybackEvent>[] = [];
let isPlaying = false;
let onStopCallback: (() => void) | null = null;
/** Transport event ID for the end-of-phrase cleanup callback.
 *  Cleared when a new phrase is scheduled so a stale callback from
 *  a previous playPhrase/scheduleNextPhrase can't dispose the new Part. */
let endPhraseEventId: number | null = null;
/** Monotonically increasing generation token.  Bumped at the start of
 *  playPhrase / scheduleNextPhrase / stopPlayback so async setup in a
 *  superseded invocation can detect it was replaced and bail out before
 *  installing stale callbacks or overwriting newer state. */
let currentScheduleId = 0;

/**
 * When the call now playing is over, as a transport tick: a beat after its
 * last sounding note (`getPhraseEndTicks` under `resolveAtMelodyEnd`), with
 * the length of a tick at the tempo it was scheduled at. Null while what
 * plays is no call, and once playback has stopped. See `getSecondsToCallEnd`.
 */
let callEnd: { tick: number; secondsPerTick: number } | null = null;
/** Monotonically increasing ID for cancelling stale loadInstrument calls. */
let currentLoadId = 0;
let transportMelodyId = 0;
// Only a synthetic transport take owns this insert. Ordinary practice and
// recorded guides retain the calibrated Melody path.
let releaseTransportFader: (() => void) | undefined;

/** Web Audio nodes for jazz expression effects */
let vibratoLfo: OscillatorNode | null = null;
/** LFO → delayTime depth; automated per note by `shapeVibrato`. */
let vibratoGain: GainNode | null = null;
/** Modulated delay line: the pitch vibrato. */
let vibratoDelay: DelayNode | null = null;
let warmthFilter: BiquadFilterNode | null = null;
/** Last node of the melody chain; each playPhrase sets its level. */
let melodyTrim: GainNode | null = null;
/** The loaded voice's vibrato, and its full-depth delay swing in seconds. */
let activeVibrato: VibratoProfile | null = null;
let vibratoSwingSeconds = 0;
/** Previous envelope in absolute audio time, for preserving an interrupted ramp. */
let scheduledVibrato: VibratoBreakpoint[] = [];

/**
 * Resting delay of the vibrato line. Must exceed the largest swing any voice
 * asks for (~0.23 ms for 12 cents at 4.8 Hz) so the delay never goes negative;
 * 2 ms of constant latency on the demo is far below anything that is timed.
 */
const VIBRATO_BASE_DELAY_SECONDS = 0.002;

async function getTone(): Promise<ToneModule> {
	if (!tone) tone = await import('tone');
	return tone;
}

/**
 * Set up jazz expression effects for the loaded instrument's voice.
 *
 * The chain is a modulated delay line (pitch vibrato, depth automated per
 * note by `shapeVibrato`) into the voice's warmth lowpass, which rolls off
 * the harsh top of the recordings.
 *
 * For custom samples: effects are inserted between the mix node and Melody input.
 * For SoundFont: effects are added as inserts on the instrument's output channel.
 */
function setupJazzExpression(audioCtx: AudioContext, voice: InstrumentVoice): void {
	cleanupJazzExpression();

	const hasCustomSamples = mixNode !== null;
	if (!hasCustomSamples && !instrument) return;

	warmthFilter = audioCtx.createBiquadFilter();
	warmthFilter.type = 'lowpass';
	warmthFilter.frequency.value = voice.warmthCutoffHz;
	warmthFilter.Q.value = 0.7; // Gentle slope, no resonance peak

	melodyTrim = audioCtx.createGain();
	melodyTrim.gain.value = hasCustomSamples ? SAMPLE_CHANNEL_REFERENCE : SOUNDFONT_REFERENCE;
	warmthFilter.connect(melodyTrim);

	vibratoDelay =audioCtx.createDelay(VIBRATO_BASE_DELAY_SECONDS * 2);
	vibratoDelay.delayTime.value = VIBRATO_BASE_DELAY_SECONDS;
	vibratoDelay.connect(warmthFilter);

	vibratoLfo = audioCtx.createOscillator();
	vibratoLfo.type = 'sine';
	vibratoLfo.frequency.value = voice.vibrato.rateHz;

	// Each note chooses its own shape; silence starts with no modulation.
	vibratoGain = audioCtx.createGain();
	vibratoGain.gain.value = 0;
	vibratoLfo.connect(vibratoGain);
	vibratoGain.connect(vibratoDelay.delayTime);
	vibratoLfo.start();

	activeVibrato = voice.vibrato;
	vibratoSwingSeconds = Math.min(
		vibratoDelaySwingSeconds(voice.vibrato.rateHz, voice.vibrato.depthCents),
		VIBRATO_BASE_DELAY_SECONDS
	);

	if (hasCustomSamples) {
		// Custom samples: insert effects between mix node and Melody input.
		// Both velocity-layer samplers route to mixNode, so one effect
		// chain covers all notes regardless of which layer triggered.
		mixNode!.disconnect();
		mixNode!.connect(vibratoDelay);
		melodyTrim.connect(getMelodyGain());
	} else {
		// SoundFont: add as insert on the instrument's output channel.
		instrument!.output.addInsert({
			input: vibratoDelay,
			output: melodyTrim
		});
	}
}

/**
 * Automate the vibrato depth for one note. The line is monophonic, so the
 * depth is a bus envelope replaced at every attack. Draw once per sounding
 * note (ties have already merged); the widening shape includes its release.
 */
function shapeVibrato(time: number, durationSeconds: number, releaseSeconds: number): void {
	if (!vibratoGain || !activeVibrato) return;
	const depth = vibratoGain.gain;
	depth.cancelScheduledValues(time);
	// Cancelling a future ramp endpoint also erases its earlier, audible
	// portion. Restore that portion up to this attack before replacing it.
	const nextIndex = scheduledVibrato.findIndex((point) => point.at >= time);
	if (nextIndex > 0 && scheduledVibrato[nextIndex].ramp) {
		const previous = scheduledVibrato[nextIndex - 1];
		const next = scheduledVibrato[nextIndex];
		const progress = (time - previous.at) / (next.at - previous.at);
		const heldDepth = previous.depth + progress * (next.depth - previous.depth);
		depth.linearRampToValueAtTime(heldDepth * vibratoSwingSeconds, time);
	}
	scheduledVibrato = vibratoEnvelope(activeVibrato, durationSeconds, chooseVibratoStyle(), releaseSeconds)
		.map((point) => ({ ...point, at: time + point.at }));
	for (const point of scheduledVibrato) {
		const value = point.depth * vibratoSwingSeconds;
		if (point.ramp) depth.linearRampToValueAtTime(value, point.at);
		else depth.setValueAtTime(value, point.at);
	}
}

/**
 * Clean up jazz expression audio nodes.
 */
function cleanupJazzExpression(): void {
	releaseTransportFader?.();
	if (vibratoLfo) {
		vibratoLfo.stop();
		vibratoLfo.disconnect();
		vibratoLfo = null;
	}
	if (vibratoGain) {
		vibratoGain.disconnect();
		vibratoGain = null;
	}
	if (vibratoDelay) {
		vibratoDelay.disconnect();
		vibratoDelay = null;
	}
	activeVibrato = null;
	vibratoSwingSeconds = 0;
	scheduledVibrato = [];
	if (warmthFilter) {
		warmthFilter.disconnect();
		warmthFilter = null;
	}
	if (melodyTrim) {
		melodyTrim.disconnect();
		melodyTrim = null;
	}
}

/**
 * Clean up all instrument state (samplers and SoundFont).
 *
 * Instruments go first. A SoundFont's warmth filter is an insert on smplr's
 * channel, and the channel's teardown disconnects it from the channel's volume
 * node by destination — which throws InvalidAccessError once
 * `cleanupJazzExpression` has already cut that connection (Sentry MANKUNKU-1T:
 * every second trumpet Play rejected). The expression nodes follow with
 * argument-less disconnects, which never throw.
 */
function cleanupInstruments(): void {
	concertPlayer?.disconnect();
	concertPlayer = null;
	loadedInstrumentId = undefined;
	if (samplerPiano) {
		samplerPiano.disconnect();
		samplerPiano = null;
	}
	if (samplerForte) {
		samplerForte.disconnect();
		samplerForte = null;
	}
	if (mixNode) {
		mixNode.disconnect();
		mixNode = null;
	}
	activeSampleMap = null;
	if (instrument) {
		instrument.disconnect();
		instrument = null;
	}
	cleanupJazzExpression();
}

/**
 * Load a custom multi-sampled instrument with velocity layers.
 * Returns true if samples loaded successfully, false to trigger fallback.
 */
async function loadCustomSamples(
	audioCtx: AudioContext,
	sampleMap: SampleMap,
	loadId: number
): Promise<boolean> {
	const { Sampler } = await import('smplr');
	if (loadId !== currentLoadId) return false;

	// Mix node: both velocity layers feed into this, then through effects to Melody input
	const newMixNode = audioCtx.createGain();
	newMixNode.connect(getMelodyGain());

	let newPiano: SmplrSampler | null = null;
	let newForte: SmplrSampler | null = null;

	try {
		// Explicit defaults required — smplr's samplerToSmplrJson puts
		// options.detune/decayTime/lpfCutoffHz into json.defaults, and
		// undefined values clobber PARAM_DEFAULTS via object spread.
		const samplerDefaults = { ...SAMPLE_OPTIONS, detune: 0, decayTime: 0.3, lpfCutoffHz: 20000 };
		newPiano = new Sampler(audioCtx, {
			buffers: loadSampleLayer(layerToBuffers(sampleMap.piano)),
			destination: newMixNode,
			...samplerDefaults
		});
		newForte = new Sampler(audioCtx, {
			buffers: loadSampleLayer(layerToBuffers(sampleMap.forte)),
			destination: newMixNode,
			...samplerDefaults
		});
		await Promise.all([newPiano.load, newForte.load]);

		// A newer load started while we were awaiting — discard our work
		if (loadId !== currentLoadId) {
			newPiano.disconnect();
			newForte.disconnect();
			newMixNode.disconnect();
			return false;
		}

		samplerPiano = newPiano;
		samplerForte = newForte;
		mixNode = newMixNode;
		activeSampleMap = sampleMap;
		return true;
	} catch (err) {
		console.warn('Custom samples failed to load, falling back to SoundFont:', err);
		// Clean up locally-created nodes (never touch globals — a newer load may own them)
		newPiano?.disconnect();
		newForte?.disconnect();
		newMixNode.disconnect();
		return false;
	}
}

/**
 * Load a SoundFont instrument (fallback when no custom samples available).
 */
async function loadSoundfont(audioCtx: AudioContext, voice: InstrumentVoice, loadId: number): Promise<void> {
	const { Soundfont } = await import('smplr');
	if (loadId !== currentLoadId) return;

	const newInstrument = new Soundfont(audioCtx, {
		...SOUNDFONT_OPTIONS,
		instrument: voice.soundfont,
		loopDataUrl: voice.soundfontLoopUrl,
		kit: 'MusyngKite',
		loadLoopData: true,
		destination: getMelodyGain()
	});
	await newInstrument.load;

	if (loadId !== currentLoadId) {
		newInstrument.disconnect();
		return;
	}

	instrument = newInstrument;
}

/**
 * Load the selected melody voice for practice, auditions and session replays.
 * Horns use their expression chain, with a SoundFont fallback for sax samples.
 */
export async function loadInstrument(
	instrumentId: string = 'tenor-sax',
	masterVolume?: number,
	backingInstrument?: BackingInstrument
): Promise<void> {
	const loadId = ++currentLoadId;
	const audioCtx = await initAudio();
	if (loadId !== currentLoadId) return;

	if (masterVolume !== undefined) {
		setMasterVolume(masterVolume);
	}

	cleanupInstruments();

	const voice = instrumentVoice(instrumentId);
	if (typeof voice === 'string') {
		const player = await loadConcertInstrument(audioCtx, getMelodyGain(), voice);
		if (loadId !== currentLoadId) {
			player.disconnect();
			return;
		}
		const trim = audioCtx.createGain();
		trim.gain.value = melodyGainAdjustment(instrumentId, false);
		player.output.addInsert(trim);
		concertPlayer = player;
	} else {
		const sampled = voice.samples && await loadCustomSamples(audioCtx, voice.samples, loadId);
		if (loadId !== currentLoadId) return;
		if (!sampled) {
			await loadSoundfont(audioCtx, voice, loadId);
			if (loadId !== currentLoadId) return;
		}
		setupJazzExpression(audioCtx, voice);
		if (melodyTrim) {
			melodyTrim.gain.value *= melodyGainAdjustment(instrumentId, !!voice.samples && !sampled);
		}
	}
	loadedInstrumentId = instrumentId;

	// Load backing track instruments in parallel with metronome warmup
	// Backing track load is best-effort — failures must not block playback
	await Promise.all([
		warmUpMetronome(),
		...(backingInstrument
			? [loadBackingInstruments(backingInstrument).catch(err => {
				console.warn('Backing track preload failed (non-blocking):', err);
			})]
			: [])
	]);
}

/**
 * Check if an instrument is loaded and ready.
 */
export function isInstrumentLoaded(instrumentId?: string): boolean {
	if (instrumentId !== undefined && instrumentId !== loadedInstrumentId) return false;
	return concertPlayer !== null || instrument !== null || (samplerPiano !== null && samplerForte !== null);
}

/**
 * Trigger a note on the active instrument.
 * Routes to the correct velocity layer when using custom samples,
 * and applies per-note tuning corrections from the SFZ mapping.
 */
function startNote(event: Omit<PlaybackEvent, 'time'> & { time: number }, stopId?: string) {
	if (concertPlayer) {
		return concertPlayer.start({ stopId, note: event.midi, velocity: event.velocity, time: event.time, duration: event.duration });
	}
	shapeVibrato(event.time, event.duration, event.release);
	if (activeSampleMap && samplerPiano && samplerForte) {
		// Layer + tuning are chosen from the intended (un-humanized) velocity so
		// timbre tracks musical intent and never flickers with gain jitter.
		const sampler = event.layerVelocity > activeSampleMap.velocitySplit ? samplerForte : samplerPiano;
		const tuneCorrection = getTuneCorrection(activeSampleMap, event.midi, event.layerVelocity);
		return sampler.start({
			stopId,
			note: event.midi,
			velocity: event.velocity,
			duration: event.duration,
			time: event.time,
			detune: event.detune + tuneCorrection,
			ampRelease: event.release,
			lpfCutoffHz: event.cutoffHz
		});
	} else if (instrument) {
		return instrument.start({
			stopId,
			note: event.midi,
			velocity: event.velocity,
			duration: event.duration,
			time: event.time,
			detune: event.detune,
			ampRelease: event.release,
			lpfCutoffHz: event.cutoffHz
		});
	}
}

/** A written melody on a transport owned by another player. Stop only this part and its voices. */
export function prepareTransportMelody(
	Tone: ToneModule, phrase: Phrase, tempo: number, swing: number, isCurrent: () => boolean, random = Math.random, initialGain = 1
) {
	const transport = Tone.getTransport();
	const events = phraseToEvents(phrase, tempo, swing, transport.PPQ, {
		tongueRepeats: loadedInstrumentId?.endsWith('-sax')
	}, random);
	const voiceGeneration = currentLoadId;
	const takeId = ++transportMelodyId;
	const voices: Array<() => void> = [];
	let part: import('tone').Part<PlaybackEvent> | null = null;
	let fader: GainNode | undefined;
	let release: (() => void) | undefined;
	return {
		/**
		 * Glide this take's sax fader to a linear gain between 0 and 3 with a 5 ms
		 * time constant. Returns false, changing nothing, when no fader is
		 * inserted, the take is no longer current, another voice has been loaded
		 * since, or the gain is out of range.
		 */
		setSaxGain(gain: number): boolean {
			if (!fader || !isCurrent() || voiceGeneration !== currentLoadId || !(gain >= 0 && gain <= 3)) return false;
			fader.gain.cancelScheduledValues(0);
			fader.gain.setTargetAtTime(gain, fader.context.currentTime, .005);
			return true;
		},
		/**
		 * Build the melody Part and start it at transport position 0, giving each
		 * note a stop id unique to this take, with the transport's own swing set
		 * to 0. Any earlier take's sax fader is removed first; for a saxophone
		 * voice a gain node set to the initial gain is then inserted between the
		 * warmth filter and the melody trim. Does nothing when the take is no
		 * longer current or another voice has been loaded.
		 */
		start(): void {
			if (!isCurrent() || voiceGeneration !== currentLoadId) return;
			releaseTransportFader?.();
			const filter = warmthFilter, trim = melodyTrim;
			if (filter && trim && loadedInstrumentId?.endsWith('-sax')) {
				const node = filter.context.createGain();
				node.gain.value = initialGain >= 0 && initialGain <= 3 ? initialGain : 1;
				filter.connect(node);
				node.connect(trim);
				filter.disconnect(trim);
				fader = node;
				release = releaseTransportFader = () => {
					if (!fader) return;
					filter.connect(trim);
					filter.disconnect(node);
					node.disconnect();
					fader = undefined;
					releaseTransportFader = undefined;
				};
			}
			// The melody and backing each swing their own events.
			transport.swing = 0;
			part = new Tone.Part((time, event: PlaybackEvent) => {
				if (!isCurrent() || voiceGeneration !== currentLoadId) return;
				// smplr otherwise groups stop handles by MIDI pitch across takes.
				const stop = startNote({ ...event, time }, `melody-${takeId}-${event.sourceIndex}`);
				if (stop) voices.push(stop);
			}, events);
			part.start(0);
		},
		/**
		 * Dispose this take's melody Part, stop the voices it started and remove
		 * its sax fader, reconnecting the warmth filter straight to the melody trim.
		 */
		stop(): void {
			part?.dispose();
			part = null;
			for (const stop of voices.splice(0)) stop();
			release?.();
		}
	};
}

/** Stop all ringing notes on the active instrument. */
function stopNotes(): void {
	concertPlayer?.stop();
	samplerPiano?.stop();
	samplerForte?.stop();
	instrument?.stop();
}

/**
 * Apply subtle humanization to velocity values.
 * Jazz musicians naturally vary their dynamics — this adds small random
 * fluctuations to avoid the "machine gun" effect of identical velocities.
 *
 * @param baseVelocity - The original velocity (0-127)
 * @param random - Jitter stream, held fixed across matched listening passes.
 * @returns Humanized velocity clamped to 1-127
 */
function humanizeVelocity(baseVelocity: number, random: () => number): number {
	const deviation = (random() - 0.5) * 16;
	return Math.max(1, Math.min(127, Math.round(baseVelocity + deviation)));
}

/**
 * Apply subtle timing humanization in ticks.
 * Real players don't land exactly on the grid — this adds micro-timing
 * variations that give the phrase a more organic, "in the pocket" feel.
 *
 * @param ticks - Exact grid position in ticks
 * @param ppq - Pulses per quarter note (for scaling)
 * @param tempo - Current tempo in BPM (jitter scales inversely with tempo)
 * @returns Humanized tick value (never negative)
 */
function humanizeTiming(ticks: number, ppq: number, tempo: number, random: () => number): number {
	// Base jitter of ~7ms, scaled by tempo: less jitter at fast tempos,
	// more room at slow tempos. Reference tempo is 120 BPM.
	const baseMs = 6;
	const tempoScale = 120 / tempo; // 1.0 at 120, 0.5 at 240, 2.0 at 60
	const maxDeviationMs = baseMs * tempoScale;
	// Convert ms to ticks: at `tempo` BPM, one beat = 60/tempo seconds = ppq ticks
	const msPerTick = (60 / tempo / ppq) * 1000;
	const maxDeviationTicks = Math.round(maxDeviationMs / msPerTick);
	const deviation = (random() - 0.5) * 2 * maxDeviationTicks;
	return Math.max(0, Math.round(ticks + deviation));
}

/**
 * Compute a breath-like attack envelope for a note.
 * Saxophone notes don't all start the same way — lower notes and softer
 * dynamics tend to have a slightly softer, more gradual onset.
 *
 * Returns a detune offset (in cents) to simulate the slight pitch scoop
 * that saxophonists naturally produce at the start of a phrase.
 */
function getBreathDetune(midi: number, isFirstNote: boolean): number {
	// First note of a phrase often has a slight upward scoop
	if (isFirstNote) return -15;
	// Lower notes get a subtle scoop; higher notes are more precise
	if (midi < 60) return -8;
	return 0;
}

/**
 * Convert phrase note offsets to Tone.js tick-based times.
 * Uses PPQ (Pulses Per Quarter note) for exact subdivision timing.
 * Applies swing pre-shift (off-beat 8ths only — triplets are immune)
 * and timing humanization for authentic jazz feel.
 *
 * A `performed` phrase already carries a player's measured timing (the lick
 * browser's Weimar performance): its onsets are not humanized and its lengths
 * are not scaled by articulation. Dynamics and timbre still apply.
 */
export function phraseToEvents(
	phrase: Phrase,
	tempo: number,
	swing: number,
	ppq: number,
	{ performed = false, tongueRepeats = false }: Pick<PhrasePlaybackOpts, 'performed' | 'tongueRepeats'> = {},
	random = Math.random
): PlaybackEvent[] {
	// Rest-skip + tie-merge into sounding notes, then compute per-note musical
	// expression (dynamics + articulation). The expression pass NEVER touches
	// timing — onset ticks below are derived exactly as before so the swung grid
	// stays identical to the scorer's (scoring/alignment.ts shares the model).
	const sounding = extractSoundingNotes(phrase.notes);
	const expression = computeExpression(sounding, phrase, { intensity: 'moderate' });

	const events: PlaybackEvent[] = [];
	for (let k = 0; k < sounding.length; k++) {
		const s = sounding[k];
		const e = expression[k];

		const rawBeats = fractionToFloat(s.offset) * 4;
		const swungBeats = applySwingToBeats(rawBeats, swing);
		const gridTicks = Math.round(swungBeats * ppq);
		const ticks = performed ? gridTicks : humanizeTiming(gridTicks, ppq, tempo, random);
		const notatedSeconds = fractionToFloat(s.duration) * 4 * (60 / tempo);

		const prev = sounding[k - 1];
		if (tongueRepeats && !performed && prev?.pitch === s.pitch &&
			compareFractions(addFractions(prev.offset, prev.duration), s.offset) === 0) {
			// Fade the preceding sample into the new reed attack. Use the actual
			// swung, humanized interval: a short upbeat can otherwise ring right
			// across the downbeat. Tied continuations already form one event.
			const prior = events[k - 1];
			const interval = (ticks - prior.ticks) * 60 / (ppq * tempo);
			if (interval > 0) {
				const lead = Math.min(0.022, interval * 0.12);
				prior.duration = Math.min(prior.duration, interval - lead);
				// Let some tone carry through the attack, even on a fast upbeat.
				const fadeBeforeAttack = interval - prior.duration;
				prior.release = Math.min(prior.release, fadeBeforeAttack * 1.5 + lead / 2);
			}
		}

		events.push({
			time: `${ticks}i`,
			midi: s.pitch,
			duration: notatedSeconds * (performed ? 1 : e.durationScale),
			velocity: humanizeVelocity(e.velocity, random), // gain jitter only — layer is fixed by layerVelocity
			layerVelocity: e.layerVelocity,
			release: e.release,
			cutoffHz: e.cutoffHz,
			detune: getBreathDetune(s.pitch, k === 0),
			sourceIndex: s.sourceIndex,
			ticks
		});
	}
	return events;
}

/**
 * Calculate total phrase duration in seconds.
 */
export function getPhraseDuration(phrase: Phrase, tempo: number): number {
	let maxEndBeat = 0;
	for (const note of phrase.notes) {
		const startBeat = fractionToFloat(note.offset) * 4;
		const durationBeat = fractionToFloat(note.duration) * 4;
		maxEndBeat = Math.max(maxEndBeat, startBeat + durationBeat);
	}
	return maxEndBeat * (60 / tempo);
}

/**
 * Ticks from phrase start to the end-of-phrase notification (includes a
 * 1-beat margin for the last note's decay). Callers add their own start
 * offset (count-in bar / next-bar downbeat).
 *
 * Default: whole-bar semantics — the max of melody and harmony extents,
 * rounded up to a full bar. Needed for super phrases (continuous
 * lick-practice) whose harmony outlives the demo melody, and musically
 * right for previews that stop the backing at a bar boundary.
 *
 * `resolveAtMelodyEnd`: end 1 beat after the melody's last note instead.
 * This is when the call's notes are cleaned up; the handoff to the
 * microphone is `getHandoffTicks`, which can come sooner.
 * Call-and-response flows (ear training) hand off to the mic when the
 * *call* finishes; waiting out a harmony vamp that extends past the last
 * note (e.g. a 1.25-bar lick over a 2-bar blues vamp) opens the listening
 * window after the user has already started echoing the phrase. Falls
 * back to whole-bar semantics when the phrase has no sounding melody
 * notes (rests don't count).
 */
export function getPhraseEndTicks(
	phrase: Phrase,
	ppq: number,
	resolveAtMelodyEnd = false
): number {
	if (resolveAtMelodyEnd) {
		// Measure the same notes playback schedules (rests excluded) so a
		// trailing rest can't push the handoff past the audible ending.
		const soundingNotes = extractSoundingNotes(phrase.notes);
		if (soundingNotes.length > 0) {
			let melodyEndBeats = 0;
			for (const note of soundingNotes) {
				const endBeat = (fractionToFloat(note.offset) + fractionToFloat(note.duration)) * 4;
				melodyEndBeats = Math.max(melodyEndBeats, endBeat);
			}
			return Math.round(melodyEndBeats * ppq) + ppq;
		}
	}
	const barTicks = printedBarTicks(phrase.timeSignature, ppq);
	return getPhraseBars(phrase) * barTicks + ppq;
}

/**
 * Ticks from phrase start to the moment a call-and-response flow opens the
 * microphone: a beat after the call's last sounding note, and never later
 * than half a beat before the bar line that note ends on or before.
 *
 * The player answers on the next downbeat. A call whose last note runs to
 * within a beat and a half of its bar line used to hand off on or after that
 * downbeat: 2026-12-19 Triplet Blues Up holds its last note to the bar line,
 * the window opened on beat 2 of the answer bar, and the take lost its
 * opening triplet. The call is not shortened for this; its notes are cleaned
 * up at `getPhraseEndTicks`, so the window can open while the last note still
 * sounds.
 */
export function getHandoffTicks(phrase: Phrase, ppq: number): number {
	const endTicks = getPhraseEndTicks(phrase, ppq, true);
	const soundingNotes = extractSoundingNotes(phrase.notes);
	if (soundingNotes.length === 0) return endTicks;
	const melodyEndTicks = endTicks - ppq;
	const barTicks = printedBarTicks(phrase.timeSignature, ppq);
	const barLine = Math.ceil(melodyEndTicks / barTicks) * barTicks;
	return Math.min(endTicks, barLine - Math.round(ppq * HANDOFF_BEATS_BEFORE_BAR));
}

/** How far ahead of the answer's downbeat the listening window opens, in beats. */
const HANDOFF_BEATS_BEFORE_BAR = 0.5;

/**
 * Calculate total phrase length in bars.
 * Considers both the melody notes and the harmony segments — a phrase
 * intended for `skipMelody` playback may carry only harmony, so we can't
 * rely on note durations alone.
 */
function getPhraseBars(phrase: Phrase): number {
	const beatsPerBar = quarterBeatsPerBar(phrase.timeSignature);
	let maxEndBeat = 0;
	for (const note of phrase.notes) {
		const startBeat = fractionToFloat(note.offset) * 4;
		const durationBeat = fractionToFloat(note.duration) * 4;
		maxEndBeat = Math.max(maxEndBeat, startBeat + durationBeat);
	}
	for (const seg of phrase.harmony) {
		const startBeat = fractionToFloat(seg.startOffset) * 4;
		const durationBeat = fractionToFloat(seg.duration) * 4;
		maxEndBeat = Math.max(maxEndBeat, startBeat + durationBeat);
	}
	return Math.ceil(maxEndBeat / beatsPerBar);
}

/**
 * Options for fine-grained control of phrase scheduling.
 *
 * `skipMelody` — Skip creating the melody Tone.Part. Use when only the
 * backing track and metronome should sound (e.g. continuous lick-practice
 * mode where the app never plays the melody). Count-in, metronome, and
 * backing are still scheduled normally.
 *
 * `loopBacking` — Override whether the backing track's bass/comp/drums
 * loop after the phrase ends. Defaults to the caller's sensible default
 * (keepMetronome for playPhrase, true for scheduleNextPhrase). Pass
 * `false` when the caller plans to manually reschedule the next key's
 * backing at the next bar downbeat.
 *
 * `onStarted` — Fired synchronously after `transport.start()` is called.
 * Use this hook to register additional `transport.scheduleOnce` callbacks
 * that must survive `playPhrase`'s internal `stopPlayback()` (which cancels
 * any events queued before its setup runs). Anything scheduled inside
 * `onStarted` is added to the freshly-started transport and will fire.
 */
export interface PhrasePlaybackOpts {
	/** Give adjacent untied unisons a soft re-attack in a sax ear-training call. */
	tongueRepeats?: boolean;
	skipMelody?: boolean;
	/** The phrase is a recorded performance: play its timing as written (see `phraseToEvents`). */
	performed?: boolean;
	loopBacking?: boolean;
	/** Resolve the returned promise 1 beat after the melody's last note
	 *  instead of after the harmony extent rounded up to whole bars. Use
	 *  for call-and-response handoffs (see getPhraseEndTicks). Ignored
	 *  when skipMelody is set or the phrase has no melody notes. */
	resolveAtMelodyEnd?: boolean;
	/** After initial transport start, or after a continuation installs its backing schedule. */
	onStarted?: () => void;
	/**
	 * Audio-clock bounds of the demonstration: from the end of its count-in to
	 * the call's end (`getPhraseEndTicks`). With `resolveAtMelodyEnd` the
	 * promise can resolve sooner, at the handoff (`getHandoffTicks`); the
	 * demonstration is not shortened for that.
	 */
	onDemonstration?: (start: number, duration: number) => void;
	/** Override the computed start tick for scheduleNextPhrase (ensures
	 *  caller and playback agree on the exact bar boundary). */
	startTick?: number;
	/** Audio time of a joined downbeat whose transport tick has already fired. */
	boundaryTime?: number;
	/**
	 * Fired once per sounding melody note, on the UI thread at the audible
	 * moment (Tone.Draw), for driving a notation cursor. Scheduled from the
	 * same tick-anchored melody Part the audio uses, so cursor and sound
	 * share one clock; a stale callback surviving stopPlayback is suppressed
	 * by the schedule-generation guard. Never fires when skipMelody is set.
	 */
	onNote?: (event: PlaybackNoteEvent) => void;
	/**
	 * Loop the form (playPhrase only): everything before `startBar` — a
	 * pickup — plays once, then bars `startBar`..`endBar` repeat on the same
	 * transport with no gap, the backing looping over the form alone, until
	 * `shouldContinue` answers no just before a return to the top. Then the
	 * `coda` (the way out, if any) plays from that top, the last notes ring
	 * a beat and playback stops. `resolveAtMelodyEnd` does not apply.
	 */
	loop?: LoopRegion & { shouldContinue: () => boolean };
	/**
	 * The lead-in (playPhrase only): `bars` of transport before the phrase's
	 * first bar in place of the default PHRASE_LEAD_IN_BARS, and with `drums`
	 * the drummer counts them off (drum-count-in.ts) whenever the kit is
	 * loaded — the click then gives up its count-in-only bars when a band
	 * plays, since the kit already counts them. With `pickup` the phrase
	 * opens on a pickup bar, silent until its pickup notes: the count runs on
	 * through it as its last bar, and the band still enters after it.
	 */
	countIn?: { bars: number; drums: boolean; pickup?: boolean };
}

/**
 * Bars of transport `playPhrase` runs before the phrase's first bar unless
 * the caller asks for its own count-in (`PhrasePlaybackOpts.countIn` — tunes
 * count in by tempo, drum-count-in.ts); silent when no click or drummer is
 * asked for. A chart cursor reading the transport clock subtracts the
 * lead-in, or it marks the bar after the music.
 * The lead-in follows printed bars: 6/8 lasts three quarter notes on the BPM clock.
 */
export const PHRASE_LEAD_IN_BARS = 1;

let backingPerformanceSeed = 0;
export function newBackingPerformanceSeed(): number {
 return globalThis.crypto?.getRandomValues(new Uint32Array(1))[0] ?? Math.floor(Math.random() * 0x100000000);
}


/**
 * Play a phrase through the loaded instrument.
 * Returns a promise that resolves when phrase playback finishes.
 *
 * Swing is applied per-note inside `phraseToEvents` (off-beat 8ths only —
 * triplets are immune by construction). `Tone.Transport.swing` is left at
 * its default 0 so it cannot blindly shift triplet 8ths whose ticks land in
 * an odd 8n subdivision slot.
 *
 * If keepMetronome is true, the transport and metronome keep running
 * after the phrase ends (for the recording phase). Call stopPlayback()
 * to stop everything.
 */
export async function playPhrase(
	phrase: Phrase,
	options: PlaybackOptions,
	keepMetronome = false,
	opts: PhrasePlaybackOpts = {}
): Promise<void> {
	if (!isInstrumentLoaded()) {
		throw new Error('Instrument not loaded. Call loadInstrument() first.');
	}

	// Claim setup before yielding so a teardown or newer play cancels even
	// the initial Tone lookup and AudioContext activation.
	const scheduleId = ++currentScheduleId;
	backingPerformanceSeed = options.backingPerformanceSeed ?? newBackingPerformanceSeed();
	options = { ...options, backingPerformanceSeed };
	// The one cancellation boundary, shared with the helpers awaited below:
	// they yield before they allocate, and must allocate nothing once a
	// stopPlayback() or a newer phrase has bumped the generation.
	const isStillCurrent = () => scheduleId === currentScheduleId;
	const Tone = await getTone();
	if (scheduleId !== currentScheduleId) return;
	const transport = Tone.getTransport();

	// Ensure AudioContext is active — the browser may have suspended it
	// between loadInstrument() and this call if no audio was playing.
	await Tone.start();
	if (scheduleId !== currentScheduleId) return;

	// Release the prior playback without yielding or replacing our token.
	// Calling public stopPlayback here would invalidate this invocation too.
	stopPlaybackResources(Tone);

	const backingWillPlay = (options.backingTrackEnabled ?? false) && isBackingLoaded();

	// Configure transport
	transport.bpm.value = options.tempo;
	transport.timeSignature = quarterBeatsPerBar(phrase.timeSignature);

	// Swing is applied per-note in `phraseToEvents` so triplets stay
	// immune. Keep Transport.swing at 0 so Tone.js does not double-shift
	// any event whose tick happens to fall in an odd 8n subdivision slot.
	transport.swing = 0;

	const ppq = transport.PPQ;
	const beatsPerBar = quarterBeatsPerBar(phrase.timeSignature);
	const barTicks = beatsPerBar * ppq;
	const skipMelody = opts.skipMelody ?? false;
	const loopBacking = opts.loopBacking ?? keepMetronome;
	const leadInBars = opts.countIn?.bars ?? PHRASE_LEAD_IN_BARS;
	const formStartTicks = leadInBars * barTicks;
	/** Bars the count sounds: the lead-in, and a pickup bar the band sits out. */
	const countBars = leadInBars + (opts.countIn?.pickup ? 1 : 0);
	const loop = opts.loop && opts.loop.endBar > opts.loop.startBar ? opts.loop : undefined;
	const loopStartTicks = loop ? formStartTicks + loop.startBar * printedBarTicks(phrase.timeSignature, ppq) : 0;
	/** Starts the way-out pass's band at a top (set once the backing is ready). */
	let startCodaBacking: ((tickOffset: number) => void) | null = null;

	// Schedule phrase notes with jazz expression.
	// Offset by 1 bar so the metronome plays a count-in first — this lets
	// the Transport's audio scheduling stabilise before the melody starts,
	// preventing the perceived tempo glitch on the first phrase.
	const events = skipMelody ? [] : phraseToEvents(phrase, options.tempo, options.swing, ppq, opts);
	const onNote = opts.onNote;
	/** Sound one melody note and, at its audible moment, report it to the cursor. */
	const playMelodyEvent = (time: number, event: PlaybackEvent): void => {
		startNote({ ...event, time });
		if (onNote) {
			const info: PlaybackNoteEvent = {
				sourceIndex: event.sourceIndex,
				midi: event.midi,
				ticks: event.ticks,
				durationSec: event.duration
			};
			Tone.getDraw().schedule(() => {
				if (scheduleId === currentScheduleId) onNote(info);
			}, time);
		}
	};
	if (loop) {
		const { intro, body, coda } = splitLoopEvents(events, phrase, loop, ppq);
		const barTicksPrinted = printedBarTicks(phrase.timeSignature, ppq);
		formLoopParts = scheduleFormLoop({
			Tone,
			transport,
			intro,
			body,
			coda,
			introStartTick: formStartTicks,
			bodyStartTick: loopStartTicks,
			loopTicks: (loop.endBar - loop.startBar) * barTicksPrinted,
			codaTicks: loop.coda ? (loop.coda.endBar - loop.coda.startBar) * barTicksPrinted : 0,
			play: playMelodyEvent,
			// A superseded loop decides nothing: its Parts are gone, and a "no"
			// would mute the newer phrase's backing.
			shouldContinue: () => scheduleId !== currentScheduleId || loop.shouldContinue(),
			onLastPass: ({ codaStartTick, endTick }) => {
				// The form Part is already muted from the top (and the way-out
				// pass's melody started there); the band hands over the same way.
				// The click runs to the end, then the last notes ring a beat.
				muteBackingParts();
				startCodaBacking?.(codaStartTick);
				transport.scheduleOnce(() => {
					if (scheduleId === currentScheduleId) disposeMetronome();
				}, `${endTick - 1}i`);
				endPhraseEventId = transport.scheduleOnce(() => {
					if (scheduleId !== currentScheduleId) return;
					endPhraseEventId = null;
					stopPlayback();
				}, `${endTick + ppq}i`);
			}
		}).parts;
	} else if (!skipMelody) {
		currentPart = new Tone.Part(playMelodyEvent, events);
		currentPart.start(`${formStartTicks}i`);
	}

	// Schedule metronome if enabled. When the backing track plays, the
	// sampled kit is the timekeeper from bar 1 and the synth metronome only
	// counts in — layering both was the loudest "machine" tell in the mix.
	// The segmenter's bleed evidence follows the same rule (see
	// bleed-evidence.ts): backing onsets replace the click grid, which
	// would otherwise claim clicks on beats where none sounded.
	// The count-off triggers the kit near-now, so a kit that failed to preload,
	// or could not decode the count's voice, counts in silence; the click keeps
	// the count then.
	setMixerLevels({ click: options.metronomeVolume });
	const drumsCountIn = (opts.countIn?.drums ?? false) && isBackingLoaded()
		&& canPlayDrum(COUNT_IN_VOICE);
	// The default opening bar goes straight to Web Audio at launch. Only
	// the music after it needs a transport click. Tunes own their count-off.
	const practiceCountIn = options.metronomeEnabled && !opts.countIn && !loop;
	if (options.metronomeEnabled && !(backingWillPlay && drumsCountIn)) {
		await setMetronomeVolume(options.metronomeVolume);
		if (scheduleId !== currentScheduleId) return;
		let bars: number | null = null; // loop through recording or to the end of a form
		if (backingWillPlay) bars = practiceCountIn ? 0 : countBars;
		else if (!keepMetronome && !loop) bars = getPhraseBars(phrase) + (practiceCountIn ? 0 : leadInBars);
		if (bars !== 0) {
			const startAt = practiceCountIn ? `${formStartTicks}i` : 0;
			await scheduleMetronome(phrase.timeSignature[0], bars, startAt, isStillCurrent, phrase.timeSignature[1]);
			if (scheduleId !== currentScheduleId) return;
		}
	}

	// Schedule backing track if enabled
	if (options.backingTrackEnabled && isBackingLoaded()) {
		// A looping form's band enters on bar 1 and loops on the form alone —
		// the pickup is the melody's, played once over the count.
		// Finite jams have the same entrance. Slice their silent pickup out of
		// the band's score, including form metadata, and keep its transport delay.
		const finitePickup = !loop && opts.countIn?.pickup;
		const backingPhrase = finitePickup
			? loopBodyPhrase(phrase, { startBar: 1, endBar: getPhraseBars(phrase) }) : phrase;
		await (loop
			? scheduleBackingTrack(loopBodyPhrase(phrase, loop), options, loopStartTicks, true, isStillCurrent, undefined,
				(loop.endBar - loop.startBar) * printedBarTicks(phrase.timeSignature, ppq))
			: scheduleBackingTrack(backingPhrase, options, formStartTicks + (finitePickup ? barTicks : 0), loopBacking, isStillCurrent));
		if (scheduleId !== currentScheduleId) return;
		// The way out is decided inside Tone's tick dispatch, where an await
		// would miss its downbeat, so its band is generated now.
		const way = loop && codaPhrase(phrase, loop);
		if (way) {
			startCodaBacking = await prepareBackingSection(way, options, isStillCurrent);
			if (scheduleId !== currentScheduleId) return;
		}
	}

	// The drummer's count-off: each hit a transport event that triggers the
	// kit near-now (playBackingHitsNow's contract), so a stop cancels the
	// rest of the count with the transport.
	if (drumsCountIn) {
		for (const hit of drumCountInHits(countBars, phrase.timeSignature[0], ppq, phrase.timeSignature[1])) {
			transport.scheduleOnce((time) => {
				if (scheduleId !== currentScheduleId) return;
				playCountOff(hit.velocity, time);
			}, `${hit.tick}i`);
		}
	}

	// Schedule end-of-phrase notification — see getPhraseEndTicks for the
	// whole-bar vs melody-end semantics.
	const resolveAtMelodyEnd = (opts.resolveAtMelodyEnd ?? false) && !skipMelody;
	const endTick = formStartTicks + getPhraseEndTicks(phrase, ppq, resolveAtMelodyEnd);
	// A call hands off to the microphone at its handoff tick, which can come
	// before its notes are cleaned up.
	const handoffTick = resolveAtMelodyEnd ? formStartTicks + getHandoffTicks(phrase, ppq) : endTick;
	callEnd = resolveAtMelodyEnd ? { tick: endTick, secondsPerTick: 60 / (ppq * options.tempo) } : null;
	if (opts.onDemonstration && !skipMelody) {
		// The demonstration runs to the call's end, not to its handoff: the
		// speaker check listens to the room for that long. Told the handoff
		// (which can come a beat and a half sooner), it stopped verifying a
		// room whose delay had moved: the real-time speaker-room test failed
		// on every run (2026-12-20).
		transport.scheduleOnce(time => {
			if (scheduleId === currentScheduleId) opts.onDemonstration?.(time, (endTick - formStartTicks) * 60 / (ppq * options.tempo));
		}, `${formStartTicks}i`);
	}

	return new Promise<void>((resolve) => {
		if (scheduleId !== currentScheduleId) {
			resolve();
			return;
		}
		isPlaying = true;

		if (loop) {
			// The last pass schedules the stop (scheduleFormLoop's onLastPass).
		} else if (keepMetronome) {
			// Resolve when phrase ends but keep transport + metronome alive
			endPhraseEventId = transport.scheduleOnce(() => {
				if (scheduleId !== currentScheduleId) return;
				endPhraseEventId = null;
				if (currentPart) {
					currentPart.dispose();
					currentPart = null;
				}
				stopNotes();
				resolve();
			}, `${endTick}i`);
			if (handoffTick < endTick) {
				transport.scheduleOnce(() => {
					if (scheduleId === currentScheduleId) resolve();
				}, `${handoffTick}i`);
			}
		} else {
			// Full stop after phrase ends
			endPhraseEventId = transport.scheduleOnce(() => {
				if (scheduleId !== currentScheduleId) return;
				endPhraseEventId = null;
				stopPlayback();
				resolve();
			}, `${endTick}i`);
			// The handoff resolves the call here too; playback still stops at its end.
			if (handoffTick < endTick) {
				transport.scheduleOnce(() => {
					if (scheduleId === currentScheduleId) resolve();
				}, `${handoffTick}i`);
			}
		}

		onStopCallback = resolve;

		// Start with a small lookahead so the Web Audio scheduler has time
		// to buffer the first events. Without this, the first few beats
		// can jitter — especially on the very first play when the audio
		// system is still settling after mic capture opens full-duplex mode.
		if (practiceCountIn) {
			// Read the clock once, after every await. Resolving '+0.1' again
			// after building the noise buffers would move the music off the count.
			const start = Tone.now() + 0.1;
			queuePracticeCountIn(start, phrase.timeSignature, options.tempo);
			transport.start(start);
		} else {
			transport.start('+0.1');
		}

		// Fire onStarted hook now that transport is running and the
		// internal stopPlayback() (which calls transport.cancel()) is
		// behind us. Callers can safely schedule additional events here.
		opts.onStarted?.();
	});
}

/** Release a looping form's melody Parts; its pass decision dies with transport.cancel(). */
function disposeFormLoopParts(): void {
	for (const part of formLoopParts) part.dispose();
	formLoopParts = [];
}

/**
 * Stop current playback immediately (transport, metronome, everything).
 */
export async function stopPlayback(): Promise<void> {
	// Invalidate pending setup synchronously, including its earliest awaits.
	const scheduleId = ++currentScheduleId;
	const Tone = await getTone();
	if (scheduleId !== currentScheduleId) return;
	stopPlaybackResources(Tone);
}

/** Release scheduled playback synchronously without changing setup ownership. */
function stopPlaybackResources(Tone: ToneModule): void {
	const transport = Tone.getTransport();

	transport.stop();
	transport.position = 0;
	transport.cancel();

	endPhraseEventId = null; // transport.cancel() already removed it
	callEnd = null; // the transport's ticks start over
	if (currentPart) {
		currentPart.dispose();
		currentPart = null;
	}
	disposeFormLoopParts();

	disposeMetronome();
	disposeBackingParts();

	// Stop all ringing notes
	stopNotes();

	if (isPlaying && onStopCallback) {
		onStopCallback();
		onStopCallback = null;
	}
	isPlaying = false;
}

/**
 * Schedule a phrase on an already-running transport (metronome keeps ticking).
 * Aligns to the next bar downbeat so the phrase starts on a natural boundary.
 * Returns a promise that resolves when the phrase finishes playing.
 *
 * Pass `opts.skipMelody` to reschedule only the backing track for a new
 * phrase's harmony (used by continuous lick-practice mode so the app never
 * plays the melody). Pass `opts.loopBacking: false` when the caller plans
 * to reschedule again before the backing would run out.
 */
export async function scheduleNextPhrase(
	phrase: Phrase,
	options: PlaybackOptions,
	opts: PhrasePlaybackOpts = {}
): Promise<void> {
	if (!isInstrumentLoaded()) {
		throw new Error('Instrument not loaded. Call loadInstrument() first.');
	}

	// Bump the generation token before any await.  If a newer invocation
	// supersedes us, our `scheduleId` will no longer match and we bail
	// out before installing stale callbacks.
	const scheduleId = ++currentScheduleId;
	options = { ...options, backingPerformanceSeed: options.backingPerformanceSeed ?? backingPerformanceSeed };

	const Tone = await getTone();
	if (scheduleId !== currentScheduleId) return;
	const transport = Tone.getTransport();
	const ppq = transport.PPQ;
	const skipMelody = opts.skipMelody ?? false;
	const loopBacking = opts.loopBacking ?? true;

	// Change tempo on the actual downbeat for seamless continuations.
	if (opts.boundaryTime !== undefined) {
		transport.bpm.setValueAtTime(options.tempo, opts.boundaryTime);
	} else {
		transport.bpm.value = options.tempo;
	}
	// Re-assert the triplet-safe invariant: swing is handled per-note in
	// phraseToEvents, so Tone.Transport must stay at 0 even if some other
	// code path mutated it between scheduling calls.
	transport.swing = 0;

	// Cancel the stale end-of-phrase callback from the previous
	// playPhrase / scheduleNextPhrase so it can't dispose the new Part
	// we're about to create.  Also settle the previous promise — its
	// only resolver was the callback we just cleared, so without this
	// the earlier playPhrase/scheduleNextPhrase would stay pending
	// forever once a new phrase is queued.
	if (endPhraseEventId != null) {
		transport.clear(endPhraseEventId);
		endPhraseEventId = null;
		onStopCallback?.();
		onStopCallback = null;
	}

	// Dispose the previous phrase part. The click keeps playing through the handoff.
	if (currentPart) {
		currentPart.dispose();
		currentPart = null;
	}
	disposeFormLoopParts();
	stopNotes();

	// Find the next bar downbeat with at least 1 beat of lead time.
	// When the caller supplies startTick, use it directly so the backing
	// track lands on the exact same bar boundary the caller computed
	// synchronously (before the await introduced by this async function).
	const beatsPerBar = quarterBeatsPerBar(phrase.timeSignature);
	const ticksPerBar = beatsPerBar * ppq;
	let nextBarTicks: number;
	if (opts.startTick != null) {
		nextBarTicks = opts.startTick;
	} else {
		const currentTicks = transport.ticks;
		nextBarTicks = Math.ceil(currentTicks / ticksPerBar) * ticksPerBar;
		if (nextBarTicks - currentTicks < ppq) {
			nextBarTicks += ticksPerBar;
		}
	}

	if (options.metronomeEnabled) continueMetronome(phrase.timeSignature, nextBarTicks);

	// Swing is applied per-note inside phraseToEvents (triplet-safe).
	if (!skipMelody) {
		const events = phraseToEvents(phrase, options.tempo, options.swing, ppq, opts);
		const onNote = opts.onNote;
		const playMelody = (time: number, event: PlaybackEvent) => {
			startNote({ ...event, time });
			if (onNote) {
				const info: PlaybackNoteEvent = {
					sourceIndex: event.sourceIndex,
					midi: event.midi,
					ticks: event.ticks,
					durationSec: event.duration
				};
				Tone.getDraw().schedule(() => {
					if (scheduleId === currentScheduleId) onNote(info);
				}, time);
			}
		};
		const boundary = opts.boundaryTime === undefined ? undefined : {
			audioTime: opts.boundaryTime, startTick: nextBarTicks, throughTick: transport.ticks,
			secondsPerTick: 60 / options.tempo / ppq
		};
		currentPart = new Tone.Part(playMelody, scheduleBoundaryEvents(events, playMelody, boundary));
		currentPart.start(`${nextBarTicks}i`);
	}

	// Schedule backing track for the new phrase
	if (options.backingTrackEnabled && isBackingLoaded()) {
		await scheduleBackingTrack(
			phrase,
			options,
			nextBarTicks,
			loopBacking,
			() => scheduleId === currentScheduleId,
			opts.boundaryTime
		);
		if (scheduleId !== currentScheduleId) return;
	} else {
		// The scheduler owns the outgoing band's handoff when backing is on.
		// Only an explicitly silent continuation should remove it immediately.
		disposeBackingParts();
	}

	// The continuation opens its recording windows only once the new backing
	// schedule exists, so bleed filtering uses this cycle rather than the last.
	opts.onStarted?.();

	// Schedule end-of-phrase notification — see getPhraseEndTicks for the
	// whole-bar vs melody-end semantics.
	const resolveAtMelodyEnd = (opts.resolveAtMelodyEnd ?? false) && !skipMelody;
	const endTicks = nextBarTicks + getPhraseEndTicks(phrase, ppq, resolveAtMelodyEnd);
	const handoffTicks = resolveAtMelodyEnd ? nextBarTicks + getHandoffTicks(phrase, ppq) : endTicks;
	callEnd = resolveAtMelodyEnd ? { tick: endTicks, secondsPerTick: 60 / (ppq * options.tempo) } : null;
	if (opts.onDemonstration && !skipMelody) {
		// To the call's end, which can lie past its handoff: see playPhrase.
		const duration = (endTicks - nextBarTicks) * 60 / (ppq * options.tempo);
		const notify = (time: number) => {
			if (scheduleId === currentScheduleId) opts.onDemonstration?.(time, duration);
		};
		if (opts.boundaryTime !== undefined && nextBarTicks <= transport.ticks) {
			notify(opts.boundaryTime);
		} else {
			transport.scheduleOnce(notify, `${nextBarTicks}i`);
		}
	}

	return new Promise<void>((resolve) => {
		if (scheduleId !== currentScheduleId) {
			resolve();
			return;
		}
		endPhraseEventId = transport.scheduleOnce(() => {
			// If a newer phrase has been queued since we scheduled this
			// callback, bail out so we don't dispose its Part.
			if (scheduleId !== currentScheduleId) return;
			endPhraseEventId = null;
			if (currentPart) {
				currentPart.dispose();
				currentPart = null;
			}
			stopNotes();
			resolve();
		}, `${endTicks}i`);
		if (handoffTicks < endTicks) {
			transport.scheduleOnce(() => {
				if (scheduleId === currentScheduleId) resolve();
			}, `${handoffTicks}i`);
		}
		onStopCallback = resolve;
	});
}

/** Whether playback is currently active */
export function getIsPlaying(): boolean {
	return isPlaying;
}

/**
 * Get the Transport's current position in seconds.
 * Returns 0 if Tone hasn't been loaded yet.
 */
export function getTransportSeconds(): number {
	if (!tone) return 0;
	return tone.getTransport().seconds;
}

/** Current audible position for chart cursors, without the scheduler's lookahead. */
export function getAudibleTransportSeconds(): number {
	if (!tone) return 0;
	return tone.getTransport().getSecondsAtTime(tone.getContext().rawContext.currentTime);
}

/**
 * The transport position AT audio-clock time `contextTime`, and Tone's
 * lookahead. `getTransportSeconds()` reads the position at `now()`, which is
 * `currentTime + lookAhead`; this reading carries no lookahead, so a capture
 * can record how far its stamp ran ahead (capture-timing.ts). Diagnostic
 * only. Null before Tone loads.
 */
export function getTransportClockAt(
	contextTime: number
): { secondsAtContextTime: number; lookAhead: number } | null {
	if (!tone) return null;
	return {
		secondsAtContextTime: tone.getTransport().getSecondsAtTime(contextTime),
		lookAhead: tone.getContext().lookAhead
	};
}

/**
 * Seconds from audio-clock time `contextTime` until the call now playing is
 * over: a beat after its last sounding note, which is when its notes are
 * cleaned up and, until 2026-12-19, when the microphone opened. Negative once
 * that has passed. Null when no call is playing (a preview, a backing-only
 * continuation, or after a stop).
 *
 * A call-and-response flow opens its capture at the handoff
 * (`getHandoffTicks`), which can come a beat and a half before this, so the
 * call's last note can still be coming out of the speakers when the capture
 * opens. The flow asks here how long that lasts: until then what the
 * microphone hears may be the call and not the player
 * (`entranceListeningStart` in capture-window.ts).
 */
export function getSecondsToCallEnd(contextTime: number): number | null {
	if (!tone || !callEnd) return null;
	return (callEnd.tick - tone.getTransport().getTicksAtTime(contextTime)) * callEnd.secondsPerTick;
}
