/**
 * Where an Ear Training take's time to score goes (2026-12-21).
 *
 * The score a player sees comes from a replay of the microphone recording,
 * and by December that replay and the steps around it took over a second.
 * Each fix that added to it was costed alone. This is the record that adds
 * them up: every take saves how long each step took, counted from the end
 * of the take, and /diagnostics shows it.
 */

import { decodeWavMono16, wavHeader } from './wav';

/** The steps between the end of a take and its score, in the order they are reached. */
export type ScoreStep = 'livePass' | 'recordersStopped' | 'saved' | 'analysisStarted' | 'analysisDone' | 'scoreShown';

export interface ScoreTiming {
	version: 1;
	/** Milliseconds from the take's end to each step; null when it did not happen. */
	livePass: number | null;
	recordersStopped: number | null;
	saved: number | null;
	analysisStarted: number | null;
	analysisDone: number | null;
	scoreShown: number | null;
	/** Which score reached the screen. */
	shown: 'replay' | 'live' | null;
	/** The live detector's frames over the capture and the seconds they span. */
	liveFrames: number | null;
	liveSeconds: number | null;
	/** What this browser's decoder makes of a 16-bit WAV (`learnBrowserDecode`); null when not tested. */
	browserDecode: BrowserDecode['kind'] | null;
	/** Whether the take was read from the stream (true) or re-read whole (false). */
	streamed?: boolean | null;
	/** The worker's own milliseconds after the take ended: the read that was left, then segmenting and scoring. */
	worker?: { read: number; score: number };
}

export interface ScoreTimer {
	/** Stamp a step now. A step keeps its first stamp. */
	mark(step: ScoreStep): void;
	/** Record what is not a stamp. */
	set(patch: Partial<ScoreTiming>): void;
	/** The record so far, as a copy. */
	timing(): ScoreTiming;
}

/** Start counting: the take has just ended. */
export function createScoreTimer(now: () => number = () => performance.now()): ScoreTimer {
	const start = now();
	const timing: ScoreTiming = {
		version: 1,
		livePass: null,
		recordersStopped: null,
		saved: null,
		analysisStarted: null,
		analysisDone: null,
		scoreShown: null,
		shown: null,
		liveFrames: null,
		liveSeconds: null,
		browserDecode: null
	};
	return {
		/** Stamp `step` with the milliseconds since the timer was made, to a tenth, unless it is stamped already. */
		mark(step) {
			if (timing[step] === null) timing[step] = Math.round((now() - start) * 10) / 10;
		},
		/** Copy the given fields onto the record. */
		set(patch) {
			Object.assign(timing, patch);
		},
		timing: () => ({ ...timing })
	};
}

/** One line for /diagnostics. */
export function describeScoreTiming(t: ScoreTiming): string {
	/** Whole milliseconds, as text. */
	const ms = (value: number) => String(Math.round(value));
	const parts = [`${t.shown ?? 'no'} score after ${t.scoreShown === null ? '—' : ms(t.scoreShown)} ms`];
	if (t.livePass !== null) parts.push(`live pass ${ms(t.livePass)}`);
	if (t.recordersStopped !== null) parts.push(`recorders ${ms(t.recordersStopped)}`);
	if (t.saved !== null) parts.push(`saved ${ms(t.saved)}`);
	if (t.analysisStarted !== null && t.analysisDone !== null) parts.push(`analysis ${ms(t.analysisStarted)}–${ms(t.analysisDone)}`);
	if (t.liveFrames !== null && t.liveSeconds) parts.push(`${(t.liveFrames / t.liveSeconds).toFixed(1)} live frames/s`);
	if (t.browserDecode !== null) parts.push(`browser decode ${t.browserDecode}`);
	if (t.streamed != null) parts.push(t.streamed ? 'read from the stream' : 'read whole');
	if (t.worker) parts.push(`worker read ${ms(t.worker.read)}, score ${ms(t.worker.score)}`);
	return parts.join(' · ');
}

/** Values in a WAV of every 16-bit value. */
const VALUES = 65536;

/** A WAV of the 65,536 16-bit values, the `i`th being `valueAt(i)`. */
function valuesWav(sampleRate: number, valueAt: (i: number) => number): ArrayBuffer {
	const bytes = new ArrayBuffer(44 + VALUES * 2);
	new Uint8Array(bytes).set(new Uint8Array(wavHeader(VALUES, sampleRate, 1)));
	const view = new DataView(bytes);
	for (let i = 0; i < VALUES; i++) view.setInt16(44 + i * 2, valueAt(i), true);
	return bytes;
}

/** Every value once, lowest first. */
const ascending = (i: number): number => i - 32768;
/**
 * Every value once, in another order: an odd multiplier permutes the 16-bit
 * values, and the odd offset moves each to a place of the other parity, so
 * a decoder that treated alternate samples differently would show.
 */
const scattered = (i: number): number => ((i * 40503 + 12345) & 0xffff) - 32768;

/** What a browser's decoder makes of a 16-bit WAV. */
export interface BrowserDecode {
	/**
	 * `exact`: the numbers `decodeWavMono16` gives. `mapped`: another number
	 * for some values, but always the same number for the same value,
	 * wherever it stands in the file. `unmapped`: anything else, a refused
	 * decode included.
	 */
	kind: 'exact' | 'mapped' | 'unmapped';
	/** The float this browser returns for each 16-bit value, lowest first; null when unmapped. */
	table: Float32Array | null;
}

/** The browser's decode of `bytes`, or null when it is not `VALUES` samples long. */
async function decodeValues(context: BaseAudioContext, bytes: ArrayBuffer): Promise<Float32Array | null> {
	// decodeAudioData takes its buffer away: the caller hands over a copy.
	const decoded = await context.decodeAudioData(bytes);
	if (decoded.length !== VALUES) return null;
	const samples = new Float32Array(VALUES);
	decoded.copyFromChannel(samples, 0);
	return samples;
}

const decodeTests = new WeakMap<BaseAudioContext, Promise<BrowserDecode>>();

/**
 * Learn how `context` turns a 16-bit WAV into floats.
 *
 * The microphone capture is saved as such a WAV, and until 2026-12-21 the
 * page scored a take by decoding that WAV with the browser. To score the
 * capture's samples directly, and the same, the page has to know the
 * numbers the browser would have given. They are not the same in every
 * browser. `decodeWavMono16`, /diagnostics and the test corpora divide
 * every value by 32768, and so does Linux WebKit. Firefox divides a
 * positive value by 32767; Chromium multiplies it by a single-precision
 * 1/32767 (found by this test, 2026-12-21; tests/e2e/wav-decode.spec.ts
 * asks each engine).
 *
 * So the test decodes a WAV of every one of the 65,536 values, at the
 * context's own rate so nothing is resampled, and keeps what came back as
 * a table. A second WAV holds the same values in another order: where its
 * decode is the table's, value for value, the decoder gives a value the same
 * float wherever it stands, and `mapMono16` (wav.ts) with the table is that
 * decoder. Asked once per context.
 */
export function learnBrowserDecode(context: BaseAudioContext): Promise<BrowserDecode> {
	let test = decodeTests.get(context);
	if (!test) {
		test = testDecode(context);
		decodeTests.set(context, test);
	}
	return test;
}

/** Run both decodes; any failure is `unmapped`. */
async function testDecode(context: BaseAudioContext): Promise<BrowserDecode> {
	const unmapped: BrowserDecode = { kind: 'unmapped', table: null };
	try {
		const table = await decodeValues(context, valuesWav(context.sampleRate, ascending));
		const again = await decodeValues(context, valuesWav(context.sampleRate, scattered));
		if (!table || !again) return unmapped;
		for (let i = 0; i < VALUES; i++) if (again[i] !== table[scattered(i) + 32768]) return unmapped;
		const app = decodeWavMono16(valuesWav(context.sampleRate, ascending)).samples;
		let exact = true;
		for (let i = 0; exact && i < VALUES; i++) exact = table[i] === app[i];
		return { kind: exact ? 'exact' : 'mapped', table };
	} catch {
		return unmapped;
	}
}
