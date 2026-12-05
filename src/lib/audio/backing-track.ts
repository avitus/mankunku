import { prepareReleasedArrangement } from './backing-arrangement';
import { BACKING_OUTPUT_GAIN, backingOutputGain, connectBackingOutput } from './backing-output';
import { getBackingNativeArming } from './backing-native-arming';
/**
 * Jazz backing track engine.
 *
 * Generates and schedules walking bass, piano/organ comping, and a
 * drum pattern synchronized to phrase harmony via the Tone.js Transport.
 *
 * Instruments:
 * - Upright bass (Smolken "Pizzicato" double-bass sample library)
 * - Piano (Splendid Grand Piano via smplr.SplendidGrandPiano) or
 *   organ (drawbar_organ GM SoundFont, MusyngKite kit)
 * - Drums: sampled kick, ride, hi-hat (Virtuosity Drums, CC0)
 */

import type { Phrase, HarmonicSegment, Note } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import type { GeneratedBacking } from './backing-generation';
import type { BackingInstrument, BackingStyle } from '$lib/types/instruments';
import { fractionToFloat } from '$lib/music/intervals';
import { initAudio, getMasterGain, getAudioContext } from './audio-context';
import { chordSymbol } from '$lib/music/chords';
import { buildSchedule, type BackingTrackSchedule } from './backing-track-schedule';
import { BACKING_STYLES, type DrumVoice } from './backing-styles';
import {
	generateBackingCached,
	resolveBackingSwing,
	type BassEvent,
	type CompEvent,
	type DrumEvent
} from './backing-generation';
import {
	DRUM_ARTICULATIONS,
	DRUM_BUFFERS,
	DRUM_BUFFER_FAMILY,
	DRUM_FAMILY_BY_VOICE,
	drumBufferForVelocity,
	type DrumBufferName
} from './sample-maps';
import type { BackingHit } from './turnaround-bar';
import { scheduleBoundaryEvents } from './boundary-events';
import {
	loadBackingMix,
	saveBackingMix,
	normalizeBackingMix,
	voiceVelocity,
	BACKING_BASE_TRIMS,
	BACKING_PANS,
	BACKING_BUS_COMPRESSOR,
	ROOM_SENDS,
	ROOM_RETURN_GAIN,
	ROOM_IR_URL,
	type BackingMixLevels,
	type DrumFamily
} from './backing-mix';
import { extendHarmonyTail } from '$lib/data/progressions';
import { createBackingSampleLoader } from './backing-sample-loader';
import { backingKeyboardTrim } from './backing-keyboard-level';
import { loadBackingBass } from './backing-bass-instrument';
import { createSignalMonitor, type BackingSignalMonitor } from './backing-signal-monitor';
import {
	createRollingBackingRenderer, type RollingBackingRenderer, type RollingBackingRendererOptions
} from './backing-rolling-renderer';

// ── Diagnostics log ──────────────────────────────────────────

export interface BackingTrackBeat {
	beat: number;
	bassMidi: number;
	compMidi: number[] | null;
	compVelocity: number | null;
	drumParts: string[];
	melodyMidi: number | null;
}

export interface BackingTrackSegmentLog {
	chord: string;
	startBeat: number;
	durationBeats: number;
	beats: BackingTrackBeat[];
}

export interface BackingTrackLog {
	timestamp: number;
	phraseId: string;
	phraseName: string;
	key: string;
	tempo: number;
	timeSignature: [number, number];
	segments: BackingTrackSegmentLog[];
}

// Each entry indexes every beat of a full take; 10 is plenty of history
// for the diagnostics page and caps the sessionStorage/serialization cost.
const MAX_LOG_ENTRIES = 10;
const LOG_STORAGE_KEY = 'backing-track-log';

function loadLog(): BackingTrackLog[] {
	if (typeof sessionStorage === 'undefined') return [];
	try {
		const raw = sessionStorage.getItem(LOG_STORAGE_KEY);
		return raw ? JSON.parse(raw) : [];
	} catch {
		return [];
	}
}

function saveLog(log: BackingTrackLog[]): void {
	if (typeof sessionStorage === 'undefined') return;
	try {
		sessionStorage.setItem(LOG_STORAGE_KEY, JSON.stringify(log));
	} catch { /* quota exceeded — ignore */ }
}

const backingTrackLog: BackingTrackLog[] = loadLog();

/** Get the backing track diagnostics log (newest first). */
export function getBackingTrackLog(count = MAX_LOG_ENTRIES): BackingTrackLog[] {
	// Re-read from storage to handle SSR/hydration boundary
	if (backingTrackLog.length === 0 && typeof sessionStorage !== 'undefined') {
		const fresh = loadLog();
		backingTrackLog.push(...fresh);
	}
	return backingTrackLog.slice(0, count);
}

type ToneModule = typeof import('tone');
type SmplrSoundfont = import('smplr').Soundfont;
type SmplrSplendidPiano = import('smplr').SplendidGrandPiano;
type SmplrSmolken = import('smplr').Smolken;
type SmplrSampler = import('smplr').Sampler;

/** Comping instrument: SplendidGrandPiano (piano) or Soundfont (organ). */
type CompInstrument = SmplrSplendidPiano | SmplrSoundfont;
/** Bass instrument: Smolken upright-bass sample library. */
type BassInstrument = SmplrSmolken;

// ── Module-level state ───────────────────────────────────────

let tone: ToneModule | null = null;

// Pitched instruments (loaded lazily via smplr).  Piano uses the
// Splendid Grand Piano sample library; organ uses the GM SoundFont;
// bass uses the Smolken pizzicato double-bass library.
let compInstrument: CompInstrument | null = null;
let bassInstrument: BassInstrument | null = null;
let currentInstrumentType: BackingInstrument | null = null;
let currentKeyboardStyle: BackingStyle = 'swing';

// The backing bus (increment 9). Everything backing — bass, panned comp,
// the split drum kit and the room return — flows through `backingGain`
// (the backing setting) into a gentle glue compressor, then the session reference
// and band Master fader. Tunes/lab use +6 dB; ordinary practice retains unity.
// The app master stays untouched (it also carries the melody):
//
//   bassGain ──────────────────────► backingGain ─► busCompressor ─► backingOutput ─► app master
//   compGain ─► compPan ───────────►      ▲
//   drum samplers ─► pans ─► drumBus ─────┤
//   sends ─► roomConvolver ─► roomReturn ─┘
//
// Room sends tap post-pan (post-trim for bass/comp) so the wet image and
// balance track the dry signal; drum-family sends are scaled by the kit
// trim in `applyMixGains` because `drumBus` sits downstream of the taps.
let backingGain: GainNode | null = null;
let backingOutput: GainNode | null = null;
/** Borrow the post-fader stereo band signal for a tune recording. */
export function getBackingRecordingOutput(): AudioNode | null {
	return backingOutput;
}

let currentOutputLevel = 1;
let busCompressor: DynamicsCompressorNode | null = null;
let bassGain: GainNode | null = null;
let compGain: GainNode | null = null;
let compPan: StereoPannerNode | null = null;
let currentBackingVolume = 0.5;

// Room ambience. The decoded IR is cached forever (AudioBuffers are
// context-independent); the convolver graph is rebuilt with the rest of
// the bus after a dispose.
let roomIrBuffer: AudioBuffer | null = null;
let roomIrLoadPromise: Promise<void> | null = null;
let roomConvolver: ConvolverNode | null = null;
let roomReturn: GainNode | null = null;
let roomSends: Partial<Record<'bass' | 'comp' | DrumFamily, GainNode>> = {};

// Per-instrument mix levels, persisted per device (see backing-mix.ts).
let mixLevels: BackingMixLevels = loadBackingMix();
const signalMonitors = new Set<BackingSignalMonitor>();

/** Measure actual post-mix instrument PCM; scheduled notes alone are not audio evidence. */
export function createBackingSignalMonitor(): BackingSignalMonitor | null {
	const epoch = graphEpoch;
	const monitor = createSignalMonitor({ bass: bassGain, comp: compGain, drums: drumBus, master: backingOutput }, () => graphEpoch === epoch);
	if (!monitor) return null;
	const owned: BackingSignalMonitor = {
		read: () => monitor.read(),
		dispose() { monitor.dispose(); signalMonitors.delete(owned); }
	};
	signalMonitors.add(owned);
	return owned;
}

/** Push the current volume + base trims + mix levels onto every live gain node. */
function applyMixGains(): void {
	if (backingGain) backingGain.gain.value = currentBackingVolume;
	if (backingOutput) backingOutput.gain.value = backingOutputGain(mixLevels.master, currentOutputLevel);
	if (bassGain) bassGain.gain.value = BACKING_BASE_TRIMS.bass * mixLevels.bass;
	if (compGain) compGain.gain.value = backingKeyboardTrim(currentInstrumentType, currentKeyboardStyle) * mixLevels.comp;
	if (drumBus) drumBus.gain.value = BACKING_BASE_TRIMS.drums * mixLevels.drums;
	if (roomReturn) roomReturn.gain.value = ROOM_RETURN_GAIN * mixLevels.room;
	// Bass/comp taps sit post-trim, so their sends are the raw policy level;
	// the drum taps sit pre-drumBus, so the kit trim applies here instead.
	const kitSend = BACKING_BASE_TRIMS.drums * mixLevels.drums;
	for (const key of ['bass', 'comp', 'kick', 'snare', 'cymbals'] as const) {
		const send = roomSends[key];
		if (!send) continue;
		send.gain.value = ROOM_SENDS[key] * (key === 'bass' || key === 'comp' ? 1 : kitSend);
	}
}

/**
 * Create the shared backing bus (backing volume → glue compressor → band output → app master)
 * and the bass/comp branches, idempotently. Both `loadBackingInstruments`
 * and `ensureDrums` call this, so whichever runs first builds the bus.
 */
function ensureBackingGraph(audioCtx: AudioContext): void {
	if (!backingGain) {
		const compressor = audioCtx.createDynamicsCompressor();
		compressor.threshold.value = BACKING_BUS_COMPRESSOR.threshold;
		compressor.knee.value = BACKING_BUS_COMPRESSOR.knee;
		compressor.ratio.value = BACKING_BUS_COMPRESSOR.ratio;
		compressor.attack.value = BACKING_BUS_COMPRESSOR.attack;
		compressor.release.value = BACKING_BUS_COMPRESSOR.release;
		backingOutput = connectBackingOutput(compressor, getMasterGain(), mixLevels.master);
		const gain = audioCtx.createGain();
		gain.gain.value = currentBackingVolume;
		gain.connect(compressor);
		busCompressor = compressor;
		backingGain = gain;
	}
	if (!bassGain) {
		bassGain = audioCtx.createGain();
		bassGain.connect(backingGain);
	}
	if (!compPan) {
		compPan = audioCtx.createStereoPanner();
		compPan.pan.value = BACKING_PANS.comp;
		compPan.connect(backingGain);
	}
	if (!compGain) {
		compGain = audioCtx.createGain();
		compGain.connect(compPan);
	}
	buildRoomGraph(audioCtx);
}

/**
 * Fetch + decode the room IR once, best-effort: on failure the backing
 * plays dry, and the next `loadBackingInstruments` retries the fetch
 * (the graph works without it either way).
 */
function ensureRoomIr(audioCtx: AudioContext): Promise<void> {
	if (roomIrBuffer) return Promise.resolve();
	if (roomIrLoadPromise) return roomIrLoadPromise;
	roomIrLoadPromise = (async () => {
		try {
			const response = await fetch(ROOM_IR_URL);
			if (!response.ok) return;
			roomIrBuffer = await audioCtx.decodeAudioData(await response.arrayBuffer());
			buildRoomGraph(audioCtx);
		} catch {
			// Undecodable or unreachable IR → dry backing.
		} finally {
			roomIrLoadPromise = null;
		}
	})();
	return roomIrLoadPromise;
}

/**
 * Wire the convolver + return and connect a send from every source branch
 * that exists. Idempotent and incremental: called again as later branches
 * (the drum kit, or the IR itself) come up. A no-op until both the IR and
 * the bus exist — including after a dispose, when `backingGain` is null
 * and a late IR decode must not wire nodes onto a dead graph.
 */
function buildRoomGraph(audioCtx: AudioContext): void {
	if (!roomIrBuffer || !backingGain) return;
	if (!roomConvolver) {
		roomConvolver = audioCtx.createConvolver();
		roomConvolver.buffer = roomIrBuffer;
		roomReturn = audioCtx.createGain();
		roomConvolver.connect(roomReturn);
		roomReturn.connect(backingGain);
	}
	const tap = (source: AudioNode | null, key: 'bass' | 'comp' | DrumFamily): void => {
		if (!source || roomSends[key]) return;
		const send = audioCtx.createGain();
		source.connect(send);
		send.connect(roomConvolver as ConvolverNode);
		roomSends[key] = send;
	};
	tap(bassGain, 'bass');
	tap(compPan, 'comp');
	if (drumPans) {
		tap(drumPans.kick, 'kick');
		tap(drumPans.snare, 'snare');
		tap(drumPans.cymbals, 'cymbals');
	}
	applyMixGains();
}

/** Current per-instrument mix levels (copy). */
export function getBackingMix(): BackingMixLevels {
	return { ...mixLevels };
}

/**
 * Update per-instrument mix levels, apply them to any live gain nodes
 * immediately, and persist them by default. A scoped listening monitor uses
 * persist:false and restores its prior levels when releasing the output.
 * Kick/ride/hihat trims take effect from the next drum trigger.
 */
export function setBackingMix(partial: Partial<BackingMixLevels>, options: { persist?: boolean } = {}): void {
	mixLevels = normalizeBackingMix({ ...mixLevels, ...partial });
	if (options.persist !== false) saveBackingMix(mixLevels);
	applyMixGains();
}

// Drums: the CC0 Virtuosity kit split into three smplr Samplers — kick /
// snare-family / cymbals — each behind its own StereoPanner into the
// shared drum bus, so the kit spreads across the image like a kit.
let drumSamplers: Record<DrumFamily, SmplrSampler> | null = null;
/** The buffers the loaded kit decoded; a sample the browser can't read is missing. */
let drumBuffersDecoded: ReadonlySet<DrumBufferName> = new Set();
let drumPans: Record<DrumFamily, StereoPannerNode> | null = null;
let drumBus: GainNode | null = null;
/** Shared in-flight load promise so concurrent callers don't race and
 *  leak a gain node / sampler graph (single-flight pattern). */
let drumLoadPromise: Promise<void> | null = null;
/** Bumped by `disposeBackingTrack` so async flights that started against
 *  the previous graph refuse to promote their nodes onto the corpse. */
let graphEpoch = 0;

// Scheduled parts
let bassPart: import('tone').Part<BassEvent> | null = null;
let compPart: import('tone').Part<CompEvent> | null = null;
let drumPart: import('tone').Part<DrumEvent> | null = null;
/** A section started later on a running transport (prepareBackingSection); never looped. */
let sectionParts: import('tone').Part<BassEvent | CompEvent | DrumEvent>[] = [];
/** Outgoing Parts stop on the next phrase's downbeat, then are reclaimed on
 * the next schedule (or session stop). Keep them owned during the handoff. */
let retiringParts: { part: import('tone').Part; stopTick: number }[] = [];
let activeSchedule: BackingTrackSchedule | null = null;
let activeRollingPlayback: RollingBackingRenderer | null = null;
let rollingPlaybackId = 0;

/** Monotonically increasing ID for cancelling stale loads. */
let currentLoadId = 0;

// ── Lazy initialisation ──────────────────────────────────────

async function getTone(): Promise<ToneModule> {
	if (!tone) tone = await import('tone');
	return tone;
}

/** Per-sample ceiling on the drum fetch, so one stalled request can't hang the kit. */
const DRUM_FETCH_TIMEOUT_MS = 15_000;

/** Known pedal pre-attack content; the remaining chick starts near 4 ms, like the ride. */
const DRUM_SAMPLE_START_SECONDS: Partial<Record<DrumBufferName, number>> = {
	hihat_pedal: 0.04
};

/** Remove declared recorded pre-attack sound while preserving the remaining channel samples. */
function alignDrumSampleAttack(audioCtx: AudioContext, name: DrumBufferName, buffer: AudioBuffer): AudioBuffer {
	const trimSeconds = DRUM_SAMPLE_START_SECONDS[name];
	if (!trimSeconds) return buffer;
	const frames = Math.round(trimSeconds * buffer.sampleRate);
	// An unexpectedly short or malformed replacement must not become an
	// empty buffer or prevent the remaining kit from loading.
	if (!Number.isSafeInteger(frames) || frames <= 0 || !Number.isSafeInteger(buffer.length) || frames >= buffer.length ||
		!Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1) return buffer;
	const trimmed = audioCtx.createBuffer(buffer.numberOfChannels, buffer.length - frames, buffer.sampleRate);
	for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
		trimmed.copyToChannel(buffer.getChannelData(channel).subarray(frames), channel);
	}
	return trimmed;
}

/**
 * Fetch + decode each drum sample, returning only the ones this browser can
 * actually decode. A failed fetch or an unsupported codec drops that drum
 * rather than throwing: the rest of the kit still plays, and smplr is handed
 * AudioBuffers so it never falls back to fetching `/{name}.{format}`.
 *
 * Each sample is raced against its own timer. Without one a stalled fetch never
 * settles, and since the caller awaits `Promise.all` that would leave
 * `ensureDrums()` — and every `loadBackingInstruments()` behind it — pending
 * forever rather than starting the session without drums.
 */
async function decodeDrumBuffers(
	audioCtx: AudioContext
): Promise<Record<DrumBufferName, AudioBuffer>> {
	const names = Object.keys(DRUM_BUFFERS) as DrumBufferName[];
	const entries = await Promise.all(
		names.map(async (name) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const load = (async () => {
				try {
					const response = await fetch(DRUM_BUFFERS[name]);
					if (!response.ok) return null;
					// decodeAudioData detaches the ArrayBuffer, so each sample needs
					// its own — never share one across drums.
					const decoded = await audioCtx.decodeAudioData(await response.arrayBuffer());
					return [name, alignDrumSampleAttack(audioCtx, name, decoded)] as const;
				} catch {
					// Undecodable codec or a network failure.
					return null;
				}
			})();
			// Stop *waiting* on a stalled sample rather than aborting it. An
			// AbortController would be tidier, but WebKit surfaces the cancelled
			// request as a console error, which is exactly the class of noise
			// this whole function exists to remove — it reintroduced an
			// intermittent failure in the e2e console fixture. Letting the
			// request run on unobserved costs nothing: the buffer is simply
			// dropped, and the kit plays without that drum.
			const timeout = new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), DRUM_FETCH_TIMEOUT_MS);
			});
			try {
				return await Promise.race([load, timeout]);
			} finally {
				clearTimeout(timer);
			}
		})
	);
	return Object.fromEntries(entries.filter((e) => e !== null)) as Record<
		DrumBufferName,
		AudioBuffer
	>;
}

/**
 * Decode the drum kit for an offline bounce (listening lab). Independent of
 * the live sampler: buffers are fetched fresh (HTTP-cached) and handed to an
 * OfflineAudioContext-bound Sampler by the caller. AudioBuffers are
 * context-independent, so decoding against the live context is fine.
 */
export async function getDecodedDrumBuffersForBounce(): Promise<
	Partial<Record<DrumBufferName, AudioBuffer>>
> {
	const audioCtx = await initAudio();
	return decodeDrumBuffers(audioCtx);
}

/**
 * Decoded room IR for an offline bounce, at the bounce's sample rate, or
 * null when it can't be loaded — the bounce then renders dry, matching
 * what the live graph would do without an IR.
 *
 * Decoded on a throwaway OfflineAudioContext pinned to `sampleRate`, NOT
 * the live context (and deliberately not sharing `ensureRoomIr`'s cache):
 * `decodeAudioData` resamples to its own context's rate, and
 * `ConvolverNode.buffer` THROWS on a rate mismatch — a live context at
 * 48 kHz (most modern output devices) would kill a 44.1 kHz render
 * outright. Source-node buffers resample freely, which is why the drum
 * buffers can keep decoding on the live context.
 */
export async function getDecodedRoomIrForBounce(sampleRate: number): Promise<AudioBuffer | null> {
	try {
		const response = await fetch(ROOM_IR_URL);
		if (!response.ok) return null;
		const decodeCtx = new OfflineAudioContext(2, 1, sampleRate);
		return await decodeCtx.decodeAudioData(await response.arrayBuffer());
	} catch {
		return null;
	}
}

async function ensureDrums(): Promise<void> {
	if (drumSamplers) return;
	if (drumLoadPromise) return drumLoadPromise;

	// Epoch capture: if `disposeBackingTrack` runs while the samples load,
	// promoting this flight's nodes would resurrect a dead graph (silent
	// drums that block every later `ensureDrums`, or stale pans tapped into
	// a rebuilt room). The flight checks the epoch before promoting.
	const epoch = graphEpoch;
	let flight: Promise<void> | null = null;
	flight = (async () => {
		const audioCtx = await initAudio();
		const { Sampler, Scheduler } = await import('smplr');
		const native = getBackingNativeArming(audioCtx, Scheduler);
		// Disposed while awaiting? Abort BEFORE ensureBackingGraph — a stale
		// flight must not resurrect a fresh bus onto master.
		if (epoch !== graphEpoch) return;

		// Build the graph locally first — only promote to module-level
		// refs on successful load so a rejection or a concurrent winner
		// can't leave an orphaned gain node wired to the bus.
		ensureBackingGraph(audioCtx);
		const bus = audioCtx.createGain();
		bus.gain.value = BACKING_BASE_TRIMS.drums * mixLevels.drums;
		bus.connect(backingGain as GainNode);
		const pans = {} as Record<DrumFamily, StereoPannerNode>;
		for (const family of ['kick', 'snare', 'cymbals'] as const) {
			const pan = audioCtx.createStereoPanner();
			pan.pan.value = BACKING_PANS[family];
			pan.connect(bus);
			pans[family] = pan;
		}

		// Decode the drum samples ourselves rather than handing smplr the URL
		// map. Given URLs, smplr fetches each one and — whenever a decode
		// yields no buffer — silently retries at `${baseUrl}/${name}.${format}`,
		// which for our empty baseUrl is a site-root `/kick.ogg` that 404s.
		// Playwright's WebKit hits exactly that path: it fetches our OGG Vorbis
		// fine (200) but `decodeAudioData` throws `EncodingError`, so every drum
		// fell through to a bogus root request and a console error that failed
		// the e2e console fixture. Pre-decoded AudioBuffers skip smplr's fetch
		// entirely, so a codec the browser can't read leaves the kit silent
		// instead of chasing a missing file.
		//
		// Scope of the codec gap is genuinely uncertain: shipping Safari gained
		// Ogg Vorbis in 18.4, yet the WebKit 26.0 build Playwright ships still
		// fails to decode these files — so this may be a Playwright media-stack
		// limitation rather than a Safari one. Worth measuring on real Safari
		// before deciding whether the 199 OGGs in static/samples need a second
		// encoding; the guard below is correct either way.
		const decoded = await decodeDrumBuffers(audioCtx);

		// Partition the decoded buffers into their sampler families. A family
		// whose buffers all failed to decode still gets an (empty) sampler —
		// its starts become silent no-ops, like the old single-sampler path.
		const byFamily: Record<DrumFamily, Record<string, AudioBuffer>> = {
			kick: {},
			snare: {},
			cymbals: {}
		};
		for (const [name, buffer] of Object.entries(decoded)) {
			byFamily[DRUM_BUFFER_FAMILY[name as DrumBufferName]][name] = buffer;
		}

		// Explicit defaults required — smplr's samplerToSmplrJson puts
		// options.detune/decayTime/lpfCutoffHz into json.defaults, and
		// undefined values clobber PARAM_DEFAULTS via object spread,
		// producing NaN detune at playback and throwing inside Voice.
		const samplers = {} as Record<DrumFamily, SmplrSampler>;
		for (const family of ['kick', 'snare', 'cymbals'] as const) {
			samplers[family] = new Sampler(native.context, {
				scheduler: native.createScheduler(),
				buffers: byFamily[family],
				destination: pans[family],
				detune: 0,
				decayTime: 0.3,
				lpfCutoffHz: 20000
			});
		}

		try {
			await Promise.all(Object.values(samplers).map((s) => s.load));
			if (epoch !== graphEpoch) {
				// Disposed mid-load: tear down this flight's local nodes and let
				// the next ensureDrums build against the live graph.
				for (const s of Object.values(samplers)) s.disconnect();
				for (const p of Object.values(pans)) p.disconnect();
				bus.disconnect();
				return;
			}
			drumBus = bus;
			drumPans = pans;
			drumSamplers = samplers;
			drumBuffersDecoded = new Set(Object.keys(decoded) as DrumBufferName[]);
			// The kit's pans now exist — give them their room sends if the IR
			// beat the kit here (otherwise the IR's own decode completion will).
			buildRoomGraph(audioCtx);
			applyMixGains();
		} catch (error) {
			for (const s of Object.values(samplers)) s.disconnect();
			for (const p of Object.values(pans)) p.disconnect();
			bus.disconnect();
			throw error;
		} finally {
			// Only clear our own registration — a dispose may already have
			// cleared it and a NEWER flight may own the slot by now.
			if (drumLoadPromise === flight) drumLoadPromise = null;
		}
	})();

	drumLoadPromise = flight;
	return flight;
}

/**
 * Load backing track instruments (bass + chord instrument).
 * Idempotent for the same chord instrument type.
 *
 * Bass: Smolken "Pizzicato" double-bass (loaded once, reused across types).
 * Piano: SplendidGrandPiano (five velocity bands; PPP reuses filtered PP samples).
 * Organ: SoundFont drawbar_organ (MusyngKite kit — no better smplr option).
 */
export async function loadBackingInstruments(
	instrumentType: BackingInstrument = 'piano',
	style: BackingStyle = 'swing'
): Promise<void> {
	const loadId = ++currentLoadId;
	const audioCtx = await initAudio();
	if (loadId !== currentLoadId) return;

	ensureBackingGraph(audioCtx);
	applyMixGains();

	// Room IR: best-effort background load, never awaited on the schedule
	// path — the backing simply plays dry until (unless) it decodes.
	void ensureRoomIr(audioCtx);

	const { Soundfont, SplendidGrandPiano, Smolken, CacheStorage, Scheduler } = await import('smplr');
	const native = getBackingNativeArming(audioCtx, Scheduler);
	if (loadId !== currentLoadId) return;

	// Cache the CDN sample libraries in CacheStorage so revisits (and full
	// offline use after a first load) skip the network. Versioned name: bump
	// it if a library swap ever needs to invalidate the cache. The Cache API
	// needs a secure context; elsewhere smplr's default HttpStorage applies.
	//
	// Wrapped: smplr's CacheStorage caches whatever the network returns —
	// the Cache API happily stores a 404/500 — so a single transient CDN
	// error would otherwise serve that error forever. On a not-ok response
	// (StorageResponse exposes status, not ok), retry the network and
	// self-heal the cache: a good retry replaces the poisoned entry, a bad
	// one deletes it so the next load takes a clean path.
	const storage =
		typeof caches !== 'undefined'
			? (() => {
					const CACHE_NAME = 'mankunku-samples-v1';
					const cache = new CacheStorage(CACHE_NAME);
					return {
						fetch: async (url: string) => {
							const response = await cache.fetch(url);
							if (response.status >= 200 && response.status < 300) return response;
							const retried = await fetch(url);
							try {
								const store = await caches.open(CACHE_NAME);
								if (retried.ok) await store.put(url, retried.clone());
								else await store.delete(url);
							} catch {
								// Cache maintenance is best-effort (quota, private mode).
							}
							return retried;
						}
					};
				})()
			: undefined;
	const loader = createBackingSampleLoader(audioCtx, storage);

	// Load bass if not already loaded — pizzicato upright bass samples
	if (!bassInstrument) {
		const bass = await loadBackingBass(native.context, Smolken, {
			scheduler: native.createScheduler(),
			instrument: 'Pizzicato',
			destination: bassGain as GainNode,
			storage,
			loader
		});
		if (loadId !== currentLoadId) {
			bass.disconnect();
			return;
		}
		bassInstrument = bass;
	}

	// Reload comp instrument only when type changes
	if (!compInstrument || currentInstrumentType !== instrumentType) {
		const newComp: CompInstrument = instrumentType === 'piano'
			? new SplendidGrandPiano(native.context, { scheduler: native.createScheduler(), destination: compGain as GainNode, storage, loader })
			: new Soundfont(native.context, {
				scheduler: native.createScheduler(),
				instrument: 'drawbar_organ',
				kit: 'MusyngKite',
				destination: compGain as GainNode,
				storage
			});
		try { await newComp.load; }
		catch (error) { newComp.disconnect(); throw error; }
		if (loadId !== currentLoadId) {
			newComp.disconnect();
			return;
		}
		const oldComp = compInstrument;
		compInstrument = newComp;
		currentInstrumentType = instrumentType;
		currentKeyboardStyle = style;
		// Publish the new bank and its calibration together; a failed or stale
		// load must leave the previous sounding instrument at its own level.
		applyMixGains();
		if (oldComp) {
			oldComp.stop();
			oldComp.disconnect();
		}
	}

	// A reused bank still needs the selected style's output calibration.
	currentKeyboardStyle = style;
	applyMixGains();

	// Preload the drum kit alongside the pitched instruments so
	// `scheduleBackingTrack`'s `ensureDrums()` resolves as a microtask rather
	// than a sample fetch. That await now precedes the first audible commit,
	// so a cold load there would delay bass and comp — possibly past the
	// scheduled `tickOffset` on a running transport.
	//
	// Best-effort, exactly like the pitched preload at the call site: a kit
	// failure must not stop bass and comp loading. `ensureDrums` is
	// single-flight and idempotent, so re-entry on an instrument change is
	// free, and a failure here still surfaces from `scheduleBackingTrack`.
	await ensureDrums().catch((err) => {
		console.warn('Drum kit preload failed (non-blocking):', err);
	});
}

/** Check if backing instruments are loaded and ready. */
export function isBackingLoaded(): boolean {
	return bassInstrument !== null && compInstrument !== null;
}

/**
 * Check if the loaded kit can sound `voice`: every buffer of the voice
 * decoded. Not part of `isBackingLoaded`: a kit preload failure leaves bass
 * and comp usable and `scheduleBackingTrack` retries the kit, and a kit
 * missing a sample still plays the rest — but a drum count-in sounds on one
 * voice alone, from a kit already here.
 */
export function canPlayDrum(voice: DrumVoice): boolean {
	return drumSamplers !== null
		&& DRUM_ARTICULATIONS[voice].every((layer) => drumBuffersDecoded.has(layer.buffer));
}

// ── Harmony fallback ─────────────────────────────────────────

/**
 * When phrase.harmony is empty, infer a tonic chord spanning the full phrase.
 */
function inferTonicChord(phrase: Phrase): HarmonicSegment[] {
	let maxEndBeat = 0;
	for (const note of phrase.notes) {
		const start = fractionToFloat(note.offset) * 4;
		const dur = fractionToFloat(note.duration) * 4;
		maxEndBeat = Math.max(maxEndBeat, start + dur);
	}
	// Express exact beat count as a whole-note fraction [beats, 4]
	const beats = Math.max(1, Math.ceil(maxEndBeat));
	return [
		{
			chord: { root: phrase.key, quality: 'maj7' },
			scaleId: 'major.ionian',
			startOffset: [0, 1],
			duration: [beats, 4]
		}
	];
}

/** Get total harmony duration in quarter-note beats. */
function getHarmonyDurationBeats(harmony: HarmonicSegment[]): number {
	let maxEnd = 0;
	for (const seg of harmony) {
		const start = fractionToFloat(seg.startOffset) * 4;
		const dur = fractionToFloat(seg.duration) * 4;
		maxEnd = Math.max(maxEnd, start + dur);
	}
	return maxEnd;
}

/** Beat at which the last note of the melody ends. */
function getMelodyDurationBeats(notes: Note[]): number {
	let maxEnd = 0;
	for (const note of notes) {
		const start = fractionToFloat(note.offset) * 4;
		const dur = fractionToFloat(note.duration) * 4;
		maxEnd = Math.max(maxEnd, start + dur);
	}
	return maxEnd;
}

/**
 * Hold the final chord for as many extra bars as the melody needs.
 *
 * Bass, comp and drum lengths are all derived from the harmony, so a phrase
 * whose melody outruns its harmony had its last bar play dry — `ballad-005`
 * (melody 12 beats over 8 of harmony) and `ballad-006` (8.5 over 8) in the
 * curated catalog. Lick practice never hit this because it already extends the
 * tail before scheduling; the ear-training path did not.
 *
 * Extending the harmony rather than patching each length separately keeps one
 * source of truth: bass and comp events are GENERATED from harmony, so padding
 * a length without extending the chords would have produced longer silence
 * rather than a covered final bar.
 *
 * Returns the harmony untouched when it already covers the melody.
 */
function extendHarmonyToCoverMelody(
	harmony: HarmonicSegment[],
	notes: Note[],
	beatsPerBar: number
): HarmonicSegment[] {
	const harmonyDuration = getHarmonyDurationBeats(harmony);
	const melodyDuration = getMelodyDurationBeats(notes);
	if (melodyDuration <= harmonyDuration) return harmony;

	return extendHarmonyTail(
		harmony,
		Math.ceil((melodyDuration - harmonyDuration) / beatsPerBar)
	);
}

// ── Log capture ──────────────────────────────────────────────

function captureLog(
	phrase: Phrase,
	harmony: HarmonicSegment[],
	bassEvents: BassEvent[],
	compEvents: CompEvent[],
	drumEvents: DrumEvent[],
	tempo: number
): void {
	// Index bass events by their beat position (quarters only — swung
	// pickups and ghosts belong to the beat they decorate).
	const bassByBeat = new Map<number, BassEvent>();
	for (const e of bassEvents) {
		if (e.absBeat % 1 !== 0) continue;
		bassByBeat.set(e.absBeat, e);
	}

	// Index comp events by their beat position
	const compByBeat = new Map<number, CompEvent>();
	for (const e of compEvents) {
		compByBeat.set(Math.floor(e.absBeat), e);
	}

	// Index drum hits by the beat they fall in (swung eighths included).
	const DRUM_LABELS: Record<DrumEvent['drum'], string> = {
		kick: 'Kick',
		ride: 'Ride',
		hihat: 'HH',
		'hihat-pedal': 'HH-Pedal',
		snare: 'Snare',
		crossstick: 'X-Stick',
		'ride-bell': 'Bell',
		crash: 'Crash'
	};
	const drumsByBeat = new Map<number, Set<string>>();
	for (const e of drumEvents) {
		const beat = Math.floor(e.absBeat);
		const set = drumsByBeat.get(beat) ?? new Set<string>();
		set.add(DRUM_LABELS[e.drum]);
		drumsByBeat.set(beat, set);
	}

	// Index melody notes by beat position
	const melodyByBeat = new Map<number, number>();
	for (const note of phrase.notes) {
		if (note.pitch === null) continue;
		const beat = Math.round(fractionToFloat(note.offset) * 4);
		melodyByBeat.set(beat, note.pitch);
	}

	const segments: BackingTrackSegmentLog[] = [];
	for (const seg of harmony) {
		const startBeat = Math.round(fractionToFloat(seg.startOffset) * 4);
		const durationBeats = Math.round(fractionToFloat(seg.duration) * 4);
		const beats: BackingTrackBeat[] = [];

		for (let b = 0; b < durationBeats; b++) {
			const globalBeat = startBeat + b;

			const bassEvent = bassByBeat.get(globalBeat);
			const compEvent = compByBeat.get(globalBeat);

			beats.push({
				beat: globalBeat + 1, // 1-based for display
				bassMidi: bassEvent?.midi ?? -1,
				compMidi: compEvent?.notes ?? null,
				compVelocity: compEvent?.velocity ?? null,
				drumParts: [...(drumsByBeat.get(globalBeat) ?? [])],
				melodyMidi: melodyByBeat.get(globalBeat) ?? null
			});
		}

		segments.push({
			chord: chordSymbol(seg.chord.root, seg.chord.quality),
			startBeat: startBeat + 1,
			durationBeats,
			beats
		});
	}

	backingTrackLog.unshift({
		timestamp: Date.now(),
		phraseId: phrase.id,
		phraseName: phrase.name ?? phrase.id,
		key: phrase.key,
		tempo,
		timeSignature: phrase.timeSignature,
		segments
	});

	// Trim and persist
	if (backingTrackLog.length > MAX_LOG_ENTRIES) {
		backingTrackLog.length = MAX_LOG_ENTRIES;
	}
	saveLog(backingTrackLog);
}

// ── Scheduling ───────────────────────────────────────────────

/** Dispose only the scheduled parts (not the instruments). */
export function disposeBackingParts(): void {
	const rolling = activeRollingPlayback;
	activeRollingPlayback = null;
	rolling?.stop();
	for (const { part } of retiringParts) part.dispose();
	retiringParts = [];
	if (bassPart) {
		bassPart.dispose();
		bassPart = null;
	}
	if (compPart) {
		compPart.dispose();
		compPart = null;
	}
	if (drumPart) {
		drumPart.dispose();
		drumPart = null;
	}
	for (const part of sectionParts) part.dispose();
	sectionParts = [];
	bassInstrument?.stop();
	compInstrument?.stop();
	if (drumSamplers) {
		for (const sampler of Object.values(drumSamplers)) sampler.stop();
	}
	activeSchedule = null;
}

/** Hand the band over at a future tick without cutting the outgoing bar or
 * its ringing samples. Part.stop excludes attacks AT the new downbeat. */
function retireBackingParts(tickOffset: number, currentTicks: number): void {
	retiringParts = retiringParts.filter(({ part, stopTick }) => {
		if (stopTick > currentTicks) return true;
		part.dispose();
		return false;
	});
	for (const part of [bassPart, compPart, drumPart, ...sectionParts]) {
		if (part) retiringParts.push({ part, stopTick: tickOffset });
	}
	for (const retiring of retiringParts) {
		// A replacement queued before another handoff may bring the boundary
		// forward, but must never extend an earlier band's scheduled lifetime.
		retiring.stopTick = Math.min(retiring.stopTick, tickOffset);
		retiring.part.stop(`${retiring.stopTick}i`);
	}
	bassPart = null;
	compPart = null;
	drumPart = null;
	sectionParts = [];
}

/**
 * Silence the scheduled (main) parts from now on without cutting what is
 * already sounding — a looping form handing over to its last pass. A
 * section started after it (prepareBackingSection) keeps playing.
 */
export function muteBackingParts(): void {
	for (const part of [bassPart, compPart, drumPart]) {
		if (part) part.mute = true;
	}
}

/** Return the backing track schedule built during the last scheduleBackingTrack() call. */
export function getActiveSchedule(): BackingTrackSchedule | null {
	return activeSchedule;
}

/**
 * Trigger one-off chord stabs on the comp instrument, outside any
 * Tone.Part — used for the inter-lick ii-V transition cue. Times are
 * absolute AudioContext seconds and must be NEAR-NOW (within smplr's
 * ~200ms lookahead): that creates the voices immediately, so a later
 * compInstrument.stop() (disposeBackingParts, session teardown) can
 * always cut them. Far-future times would sit in smplr's internal
 * scheduler queue, which .stop() does not clear — the stab would sound
 * after the session ends. Schedule distant stabs as transport events
 * that call this at fire time instead.
 */
export function playTransitionChords(
	stabs: Array<{ notes: number[]; time: number; duration: number }>,
	velocity = 65
): void {
	if (!compInstrument) return;
	for (const stab of stabs) {
		for (const note of stab.notes) {
			compInstrument.start({ note, velocity, duration: stab.duration, time: stab.time });
		}
	}
}

/**
 * Trigger a batch of full-rhythm-section hits (bass/comp/drums) outside any
 * Tone.Part — the deep-practice turnaround bar. Same near-now contract as
 * playTransitionChords: `time` must be within smplr's lookahead so the
 * voices exist immediately and teardown's instrument .stop() can always cut
 * them. Callers schedule each batch as a transport event and pass the
 * callback's `time` through. Lives here because the drum velocity-layer and
 * trim mapping (drumBufferForVelocity, BACKING_BASE_TRIMS, mixLevels) is
 * module-private — this mirrors the backing Parts' trigger callbacks.
 * The rolling renderer additionally calls this inside an explicit native-arming
 * scope after committing a bar. That scope bypasses smplr's timer queue and
 * owns native cancellation, so those already-known hits may be farther ahead.
 */
export function playBackingHitsNow(hits: readonly BackingHit[], time: number, ownershipPrefix?: string): () => void {
	const stops: (() => void)[] = [];
	let stopped = false;
	let voiceIndex = 0;
	const ownership = () => ownershipPrefix === undefined ? {} : { stopId: `${ownershipPrefix}:${voiceIndex++}` };
	const keep = (stop: (() => void) | undefined) => { if (stop) stops.push(stop); };
	const release = () => {
		if (stopped) return;
		stopped = true;
		for (const stop of stops) { try { stop(); } catch { /* Release remaining owned voices. */ } }
	};
	try { for (const hit of hits) {
		switch (hit.kind) {
			case 'bass':
				keep(bassInstrument?.start({
					note: hit.midi,
					velocity: hit.velocity,
					duration: hit.duration,
					time, ...ownership()
				}));
				break;
			case 'comp':
				for (const note of hit.notes) {
					keep(compInstrument?.start({
						note,
						velocity: hit.velocity,
						duration: hit.duration,
						time, ...ownership()
					}));
				}
				break;
			case 'drum':
				// Mirrors the drum Part callback: buffer picked by generated
				// velocity, level shaped through velocity, hit routed to its
				// family's sampler (kick / snare / cymbals).
				keep(drumSamplers?.[DRUM_FAMILY_BY_VOICE[hit.drum]].start({
					note: drumBufferForVelocity(hit.drum, hit.velocity),
					velocity: Math.round(
						voiceVelocity(hit.velocity * BACKING_BASE_TRIMS[hit.drum], mixLevels[hit.drum]) * 127
					),
					time, ...ownership()
				}));
				break;
		}
	} } catch (error) { release(); throw error; }
	return release;
}

export interface RollingBackingPlaybackOptions extends Omit<RollingBackingRendererOptions, 'startAudioTime'> {
	/** Omit to anchor after all asynchronous sample readiness checks. */
	startAudioTime?: number;
	isCurrent(): boolean;
}

export interface RollingBackingPlayback extends RollingBackingRenderer {
	/** Physical graph ownership, retained through stop until replaced; independent of request cancellation. */
	ownsOutput(): boolean;
}

/**
 * Claim the backing output once, then append complete rolling bars. Existing
 * playback remains untouched on stale async setup; normal bar commits neither
 * dispose Parts nor stop ringing voices. Stop handles use unique run/voice IDs.
 */
export async function createRollingBackingPlayback(options: RollingBackingPlaybackOptions): Promise<RollingBackingPlayback> {
	const Tone = await getTone();
	const assertCurrent = () => {
		if (!options.isCurrent()) throw new DOMException('Rolling playback was cancelled.', 'AbortError');
	};
	assertCurrent();
	if (!isBackingLoaded()) throw new Error('Load backing instruments before rolling playback.');
	await ensureDrums();
	assertCurrent();
	const context = Tone.getContext();
	const transport = Tone.getTransport();
	if (transport.PPQ !== options.ppq) throw new Error('Rolling playback PPQ must match the transport.');
	const updateInterval = () => {
		if (!('updateInterval' in context) || typeof context.updateInterval !== 'number' ||
			!Number.isFinite(context.updateInterval) || context.updateInterval < 0) {
			throw new Error('Rolling playback requires the audio scheduler update interval.');
		}
		return context.updateInterval;
	};
	const audioNow = () => {
		if (context.rawContext.state !== 'running') throw new Error('Rolling playback requires a running audio context.');
		return context.rawContext.currentTime;
	};
	const { Scheduler } = await import('smplr');
	assertCurrent();
	const native = getBackingNativeArming(context.rawContext as AudioContext, Scheduler);
	const readyAt = audioNow();
	const startAudioTime = options.startAudioTime ?? readyAt + context.lookAhead + updateInterval() + 0.2;
	const epoch = graphEpoch;
	const playbackId = ++rollingPlaybackId;
	let renderer: RollingBackingRenderer;
	const ownsOutput = () => activeRollingPlayback === renderer && epoch === graphEpoch;
	const isCurrentOwner = () => ownsOutput() && options.isCurrent();
	// Validate configuration before replacing the previous session.
	renderer = createRollingBackingRenderer({ ...options, startAudioTime }, {
		audioNow, lookAhead: () => context.lookAhead, updateInterval,
		isCurrent: isCurrentOwner,
		scheduleOnce: (callback, ticks) => transport.scheduleOnce(callback, ticks),
		clear: (id) => { transport.clear(id); },
		play: (hits, time, eventKey) => playBackingHitsNow(hits, time, `rolling:${playbackId}:${eventKey}`),
		arm: (hits, time, eventKey, onEnded) => native.arm(() => playBackingHitsNow(hits, time, `rolling:${playbackId}:${eventKey}`), onEnded),
		publishSchedule: (schedule) => { if (isCurrentOwner()) activeSchedule = schedule; }
	});
	if (startAudioTime <= renderer.horizon().renderSafeFrom) throw new Error('Rolling playback start is inside the scheduling horizon.');
	disposeBackingParts();
	activeRollingPlayback = renderer;
	currentOutputLevel = BACKING_OUTPUT_GAIN;
	applyMixGains();
	const stop = renderer.stop;
	return Object.assign(renderer, { ownsOutput, stop() {
		stop();
		// A request can be cancelled before its stop handler runs. Releasing
		// this physical owner may clear its index even then, never a successor's.
		if (ownsOutput()) activeSchedule = null;
	} });
}

/** Trigger one bass hit at its audio-clock time, including a joined downbeat. */
function playBass(time: number, event: BassEvent): void {
	bassInstrument?.start({
		note: event.midi,
		velocity: event.velocity,
		duration: event.duration,
		time
	});
}

/** Trigger every voice in a comping hit on the same audio-clock time. */
function playComp(time: number, event: CompEvent): void {
	for (const midi of event.notes) {
		compInstrument?.start({
			note: midi,
			velocity: event.velocity,
			duration: event.duration,
			time
		});
	}
}

/** Play the selected drum sample with the current voice and mix trims. */
function playDrum(time: number, event: DrumEvent): void {
	// Style velocities are 0-1; smplr Sampler takes MIDI 0-127. The
	// per-voice base trim and mix trim apply here because voice balance
	// within a family sampler can only be shaped through velocity. The
	// buffer is picked from the voice's velocity layers by the GENERATED
	// velocity (musical intent), before trims touch the level, and the
	// hit routes to its family's sampler (kick / snare / cymbals — each
	// with its own pan). A buffer the browser failed to decode makes the
	// start a silent no-op, exactly like the old single-buffer path.
	drumSamplers?.[DRUM_FAMILY_BY_VOICE[event.drum]].start({
		note: drumBufferForVelocity(event.drum, event.velocity),
		velocity: Math.round(
			voiceVelocity(event.velocity * BACKING_BASE_TRIMS[event.drum], mixLevels[event.drum]) * 127
		),
		time
	});
}

/** The harmony a phrase's backing follows and the bass, comp and drum events over it. */
function generateFor(phrase: Phrase, options: PlaybackOptions, ppq: number) {
	const beatsPerBar = phrase.timeSignature[0];
	const baseHarmony = phrase.harmony.length > 0 ? phrase.harmony : inferTonicChord(phrase);
	// Every backing length is derived from the harmony, so it has to reach the
	// end of the melody or the phrase's last bar plays dry.
	const harmony = extendHarmonyToCoverMelody(baseHarmony, phrase.notes, beatsPerBar);
	const style = BACKING_STYLES[options.backingStyle ?? 'swing'];
	const swing = resolveBackingSwing(options.swing, style, options.tempo);
	const orchestration = options.backingOrchestration ?? 'coordinated';
	if (orchestration === 'coordinated' && !options.backingSoloFeatures?.length) {
		const generated = prepareReleasedArrangement(harmony, style, {
			phraseId: phrase.id, tempo: options.tempo, ppq, beatsPerBar, swing,
			sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm
		}, options.backingInstrument ?? currentInstrumentType ?? 'piano', phrase.timeSignature[1], options.backingPerformanceSeed ?? 0);
		if (generated) return { harmony, generated };
	}
	// Cached: lick-practice loops and per-key restarts reschedule the same
	// (phrase, tempo, style) many times — the LRU returns the identical
	// events without re-running the planners.
	return {
		harmony,
		generated: generateBackingCached(harmony, style, {
			phraseId: phrase.id,
			tempo: options.tempo,
			ppq,
			beatsPerBar,
			swing,
			sectionMap: phrase.sectionMap,
			// Form coordinates are bars; the legacy generator counts numerator beats.
			// Do not misapply bar metadata in denominator-based meters until that path is migrated.
			performanceForm: phrase.timeSignature[1] === 4 ? phrase.performanceForm : undefined,
			ensemble: orchestration === 'coordinated' && !!options.backingSoloFeatures?.length && phrase.timeSignature[1] === 4
				? { soloFeatures: options.backingSoloFeatures } : undefined
		})
	};
}

/**
 * Get a backing section ready to start LATER, synchronously, beside the
 * backing already playing — a looping form's out-chorus, whose start is only
 * decided one tick before its downbeat, inside Tone's tick dispatch, where an
 * await would land after the downbeat had gone by. Every await happens here;
 * the returned starter only creates and starts (non-looping) Parts.
 * Null without a loaded backing, or when the setup was superseded.
 */
export async function prepareBackingSection(
	phrase: Phrase,
	options: PlaybackOptions,
	isStillCurrent: () => boolean = () => true
): Promise<((tickOffset: number) => void) | null> {
	if (!isBackingLoaded()) return null;
	const Tone = await getTone();
	if (!isStillCurrent()) return null;
	await ensureDrums();
	if (!isStillCurrent()) return null;
	const { generated: { bassEvents, compEvents, drumEvents } } = generateFor(phrase, options, Tone.getTransport().PPQ);
	return (tickOffset) => {
		const parts = [
			new Tone.Part(playBass, bassEvents),
			new Tone.Part(playComp, compEvents),
			new Tone.Part(playDrum, drumEvents)
		];
		for (const part of parts) {
			part.start(`${tickOffset}i`);
			sectionParts.push(part as import('tone').Part<BassEvent | CompEvent | DrumEvent>);
		}
	};
}

/**
 * Schedule the backing track on the Tone.js Transport.
 *
 * @param phrase - The phrase whose harmony drives the backing track
 * @param options - Playback options (tempo, backing track settings)
 * @param tickOffset - Transport tick offset (e.g. count-in bar)
 * @param loop - If true, backing track loops for recording phase
 * @param isStillCurrent - Optional predicate called after each internal
 *   await.  Returning false short-circuits setup so a superseded
 *   invocation can't install stale `activeSchedule` / Tone.Parts over
 *   a newer phrase's backing.
 * @param boundaryTime - Audio time of an already-dispatched downbeat;
 *   non-looping continuations only.
 * @param loopTicks - Exact loop length when looping. Defaults to the harmony
 *   rounded up to whole `numerator`-beat bars, which overshoots a compound-meter
 *   form of odd bars; a looping tune form passes the melody's own length.
 */
export async function scheduleBackingTrack(
	phrase: Phrase,
	options: PlaybackOptions,
	tickOffset: number,
	loop: boolean = false,
	isStillCurrent: () => boolean = () => true,
	boundaryTime?: number,
	loopTicks?: number
): Promise<GeneratedBacking | undefined> {
	if (!isBackingLoaded()) return;

	const Tone = await getTone();
	if (!isStillCurrent()) return;
	const transport = Tone.getTransport();
	const ppq = transport.PPQ;
	const beatsPerBar = phrase.timeSignature[0];

	// Load the kit BEFORE touching any state. This is the last await in the
	// function, so every bailout happens while nothing has been disposed and
	// nothing has been started — the supersession check is atomic with respect
	// to audible output. It used to sit after the bass and comp Parts were
	// already started, so being superseded mid-load left them playing with no
	// drums. Everything from here down is synchronous.
	//
	// `loadBackingInstruments` preloads the kit, so this is a no-op microtask
	// on every normal path rather than a sample fetch that could push the start
	// past `tickOffset`.
	await ensureDrums();
	if (!isStillCurrent()) return;

	const { harmony, generated } = generateFor(phrase, options, ppq);
	const { bassEvents, compEvents, drumEvents } = generated;
	if (transport.state === 'started' && tickOffset > transport.ticks) {
		retireBackingParts(tickOffset, transport.ticks);
	} else {
		disposeBackingParts();
	}

	const harmonyDurationBeats = getHarmonyDurationBeats(harmony);
	const harmonyTicks = loopTicks ?? Math.ceil(harmonyDurationBeats / beatsPerBar) * beatsPerBar * ppq;

	// ── Capture diagnostics log ─────────────────────────────
	captureLog(phrase, harmony, bassEvents, compEvents, drumEvents, options.tempo);

	// ── Build queryable schedule for bleed filter + segmenter ──
	// Drums enter the transient-onset evidence only (unpitched — never the
	// pitch list); loop mode makes the schedule wrap with the Parts.
	activeSchedule = buildSchedule(
		bassEvents,
		compEvents,
		drumEvents,
		tickOffset,
		ppq,
		options.tempo,
		loop ? harmonyTicks : null
	);

	const boundary = boundaryTime !== undefined && !loop
		? {
			audioTime: boundaryTime,
			startTick: tickOffset,
			throughTick: transport.ticks,
			secondsPerTick: 60 / options.tempo / ppq
		}
		: undefined;

	// Schedule bass — Part starts at tickOffset with relative event times.
	// This matches the melody Part pattern (start at offset, events
	// relative) and avoids the fragile start(0)-with-absolute-events
	// pattern on a running transport.
	bassPart = new Tone.Part(playBass, scheduleBoundaryEvents(bassEvents, playBass, boundary));
	bassPart.start(`${tickOffset}i`);
	bassPart.loop = loop;
	if (loop) {
		bassPart.loopStart = 0;
		bassPart.loopEnd = `${harmonyTicks}i`;
	}

	// Schedule comp — same pattern as bass: relative events, start at offset
	compPart = new Tone.Part(playComp, scheduleBoundaryEvents(compEvents, playComp, boundary));
	compPart.start(`${tickOffset}i`);
	compPart.loop = loop;
	if (loop) {
		compPart.loopStart = 0;
		compPart.loopEnd = `${harmonyTicks}i`;
	}

	// ── Drums ───────────────────────────────────────────────
	// The kit is already loaded and the supersession check already passed
	// above, before any state was touched — see the comment there.
	// Drums are a Part like bass and comp (not a per-beat Sequence): the
	// swung ride eighths and section-final setups are tick-placed events,
	// generated up front so the whole kit shares the swing grid.
	currentKeyboardStyle = options.backingStyle ?? 'swing';
	applyMixGains();
	setBackingTrackVolume(options.backingTrackVolume ?? 0.5);
	currentOutputLevel = options.backingOutputLevel ?? 1;
	applyMixGains();

	drumPart = new Tone.Part(playDrum, scheduleBoundaryEvents(drumEvents, playDrum, boundary));
	drumPart.start(`${tickOffset}i`);
	drumPart.loop = loop;
	if (loop) {
		drumPart.loopStart = 0;
		drumPart.loopEnd = `${harmonyTicks}i`;
	}
	return generated;
}

// ── Exported API ─────────────────────────────────────────────

/**
 * Load instruments, schedule patterns, and prepare for playback.
 * Call before Transport.start().
 */
export async function startBackingTrack(
	phrase: Phrase,
	options: PlaybackOptions,
	keepLooping: boolean
): Promise<void> {
	const Tone = await getTone();
	const transport = Tone.getTransport();
	const ppq = transport.PPQ;
	const beatsPerBar = phrase.timeSignature[0];
	const barTicks = beatsPerBar * ppq;

	await loadBackingInstruments(options.backingInstrument, options.backingStyle);
	await scheduleBackingTrack(phrase, options, barTicks, keepLooping);
}

/** Full cleanup: dispose parts and instruments. */
export function disposeBackingTrack(): void {
	for (const monitor of signalMonitors) monitor.dispose();
	// Invalidate in-flight async loads (kit, IR) so they tear their local
	// nodes down instead of promoting onto the disposed graph.
	graphEpoch++;
	// Pitched loads use a separate token from the kit/room graph flights.
	// A completed decode must not publish a bass/piano onto this dead graph.
	currentLoadId++;
	drumLoadPromise = null;
	disposeBackingParts();
	if (bassInstrument) {
		bassInstrument.disconnect();
		bassInstrument = null;
	}
	if (compInstrument) {
		compInstrument.disconnect();
		compInstrument = null;
		currentInstrumentType = null;
		currentKeyboardStyle = 'swing';
	}
	if (drumSamplers) {
		for (const sampler of Object.values(drumSamplers)) sampler.disconnect();
		drumSamplers = null;
		drumBuffersDecoded = new Set();
	}
	if (drumPans) {
		for (const pan of Object.values(drumPans)) pan.disconnect();
		drumPans = null;
	}
	if (drumBus) {
		drumBus.disconnect();
		drumBus = null;
	}
	for (const send of Object.values(roomSends)) send?.disconnect();
	roomSends = {};
	if (roomConvolver) {
		roomConvolver.disconnect();
		roomConvolver = null;
	}
	if (roomReturn) {
		roomReturn.disconnect();
		roomReturn = null;
	}
	// `roomIrBuffer` deliberately survives — the decoded IR is
	// context-independent and the next graph rebuild reuses it for free.
	if (bassGain) {
		bassGain.disconnect();
		bassGain = null;
	}
	if (compGain) {
		compGain.disconnect();
		compGain = null;
	}
	if (compPan) {
		compPan.disconnect();
		compPan = null;
	}
	if (backingGain) {
		backingGain.disconnect();
		backingGain = null;
	}
	if (backingOutput) { backingOutput.disconnect(); backingOutput = null; }
	if (busCompressor) {
		busCompressor.disconnect();
		busCompressor = null;
	}
}

/** Adjust backing track volume at runtime (per-instrument trims ride on top). */
export function setBackingTrackVolume(volume: number): void {
	currentBackingVolume = Math.max(0, Math.min(1, volume));
	applyMixGains();
}
