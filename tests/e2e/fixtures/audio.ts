import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Mocks the browser audio surfaces that the app's recorder + mic-capture
 * code touch, so E2E specs can exercise the full UI flow without a real
 * microphone.
 *
 * Two surfaces are stubbed:
 *
 *  1. `navigator.mediaDevices.getUserMedia` returns a synthetic MediaStream
 *     built from an OscillatorNode — enough to satisfy MediaStreamSource and
 *     keep AudioContext happy. No real mic permission prompt fires (and on
 *     Firefox + WebKit, where Playwright can't grant 'microphone', this is
 *     the only path that works at all). The REAL API is never called, on any
 *     engine — not even raced against a timeout. It used to be tried first on
 *     Chromium (`--use-fake-device-for-media-stream`). On 2026-09-03 that
 *     call hung for a whole evening of runs because macOS was showing a
 *     microphone-permission prompt for the process hosting Playwright's
 *     Chromium (the desktop app the session ran from) that nobody had seen
 *     or accepted. While it was pending the process's whole audio path was
 *     frozen: every AudioContext reported "running" with a clock stuck at 0
 *     (a context created after the pending request never rendered a frame),
 *     Tone's transport never moved, and ten seconds later Chromium logged
 *     "The AudioContext encountered an error from the audio device or the
 *     WebAudio renderer". Accepting the prompt cleared all of it at once. A
 *     test suite must not depend on an OS dialog every fresh machine shows,
 *     and the synthetic stream is what two of the three engines ran on
 *     already — so Chromium no longer asks the OS for a microphone at all.
 *     The stub lives on `MediaDevices.prototype`, because WebKit can
 *     re-create the `navigator.mediaDevices` wrapper between the init
 *     script and the app's call and an instance-level override dies with
 *     the old wrapper (see the inline note).
 *
 *  2. `window.MediaRecorder` is replaced with a class that, on `.stop()`,
 *     dispatches a `dataavailable` event with a pre-loaded Blob built from
 *     a test fixture WAV. The downstream `replayFromBlob()` pipeline
 *     (src/lib/audio/replay.ts) handles WAV identically to WebM, so the
 *     full scoring pipeline runs deterministically against fixture audio.
 *
 * Call BEFORE page.goto() — these install via addInitScript so they apply
 * to every navigation in the context.
 */

interface AudioMockOptions {
	/** A controllable oscillator for live tuning tests. */
	microphoneHz?: number;
	/** Serve these WAV bytes as the actual microphone signal, looped during capture. */
	microphoneWav?: ArrayBuffer;
	/** Give the synthetic tone repeated attacks for live onset detection. */
	pulsedMicrophone?: boolean;
	/** Keep the native recorder to verify the real playback graph in Linux. */
	recordLiveGraph?: boolean;
	/** Path relative to tests/fixtures/recordings/ */
	fixturePath?: string;
	/**
	 * Count the app's getUserMedia calls in `window.__gumCount`. Lives inside
	 * this init script rather than in a second one that wraps the stub:
	 * Playwright leaves the evaluation order of multiple init scripts
	 * undefined, so a separate wrapper could be installed first and then be
	 * replaced by the stub, leaving the count at zero.
	 */
	countGetUserMediaCalls?: boolean;
	/** Observe real synthetic tracks without wrapping a separate init script. */
	trackMicrophoneStreams?: boolean;
	/** Hold the synthetic permission response until __releaseMockMic is called. */
	delayMicrophonePermission?: boolean;
}

const FIXTURES_DIR = resolve(__dirname, '..', '..', 'fixtures', 'recordings');

async function loadFixtureBytes(fixturePath: string): Promise<Uint8Array> {
	const full = resolve(FIXTURES_DIR, fixturePath);
	const buf = await readFile(full);
	return new Uint8Array(buf);
}

/**
 * Install the audio mock on the given page.
 *
 * If a fixturePath is provided, the mock MediaRecorder will yield a Blob
 * built from that file's bytes. Without a fixture, an empty Blob is yielded.
 */
export async function installAudioMock(
	page: Page,
	options: AudioMockOptions = {}
): Promise<void> {
	const micPath = '/__test_microphone.wav';
	if (options.microphoneWav) {
		const wav = Buffer.from(options.microphoneWav);
		await page.route('**' + micPath, route => route.fulfill({ contentType: 'audio/wav', body: wav }));
	}
	let fixtureBytes: number[] = [];
	let fixtureMime = 'audio/webm';
	if (options.fixturePath) {
		const bytes = await loadFixtureBytes(options.fixturePath);
		// Convert to plain array for serialization across the addInitScript boundary.
		fixtureBytes = Array.from(bytes);
		fixtureMime = options.fixturePath.endsWith('.wav') ? 'audio/wav' : 'audio/webm';
	}

	await page.addInitScript(
		({ fixtureBytes, fixtureMime, options, micUrl }) => {
			const {
				countGetUserMediaCalls: countCalls, recordLiveGraph, trackMicrophoneStreams: trackStreams,
				delayMicrophonePermission: delayPermission, pulsedMicrophone
			} = options;
			const fixtureUint8 = new Uint8Array(fixtureBytes);
			if (countCalls) (window as unknown as { __gumCount: number }).__gumCount = 0;

			const probe = window as unknown as { __mockMicTracks: MediaStreamTrack[]; __mockMicPeakLive: number; __mockMicPending: boolean; __releaseMockMic: () => void };
			if (trackStreams) { probe.__mockMicTracks = []; probe.__mockMicPeakLive = 0; }
			if (delayPermission) probe.__mockMicPending = false;

			// ── getUserMedia stub ───────────────────────────────────────
			// Build a real MediaStream backed by a silent oscillator. Real
			// MediaStream + MediaStreamTrack instances satisfy code that
			// inspects them (track.kind === 'audio', track.stop(), etc.).
			// The browser's own getUserMedia is deliberately NOT called, not
			// even raced against a timeout: it asks the OS for a microphone,
			// and a pending macOS permission prompt froze the process's whole
			// audio path for an evening (see the module comment) — and a
			// rejected race leaves the request pending.
			/** The page's microphone: a synthetic stream, never the machine's. */
			const syntheticGetUserMedia = async (): Promise<MediaStream> => {
				if (countCalls) (window as unknown as { __gumCount: number }).__gumCount++;
				// Build a synthetic stream from an oscillator. This is enough
				// for AudioContext.createMediaStreamSource() to bind to.
				const ctx = new (window.AudioContext ||
					(window as unknown as { webkitAudioContext: typeof AudioContext })
						.webkitAudioContext)();
				let source: AudioBufferSourceNode | OscillatorNode;
				if (micUrl) {
					const sourceBuffer = ctx.createBufferSource();
					const response = await fetch(micUrl);
					sourceBuffer.buffer = await ctx.decodeAudioData(await response.arrayBuffer());
					sourceBuffer.loop = true;
					source = sourceBuffer;
				} else {
					source = ctx.createOscillator();
					if (options.microphoneHz !== undefined) {
						source.frequency.value = options.microphoneHz;
						Object.assign(window, { __mockMicFrequency: source.frequency });
					}
				}
				const dest = ctx.createMediaStreamDestination();
				if (pulsedMicrophone) {
					const envelope = ctx.createGain();
					// Keep pitch present between attacks throughout the take.
					for (let beat = 0; beat < 120; beat++) {
						const attack = ctx.currentTime + beat * 0.5;
						envelope.gain.setValueAtTime(0.8, attack);
						envelope.gain.setValueAtTime(0.08, attack + 0.1);
					}
					source.connect(envelope).connect(dest);
				} else {
					source.connect(dest);
				}
				source.start();
				if (trackStreams) {
					probe.__mockMicTracks.push(...dest.stream.getTracks());
					// How many microphones the page holds at once, at most.
					probe.__mockMicPeakLive = Math.max(probe.__mockMicPeakLive,
						probe.__mockMicTracks.filter((track) => track.readyState === 'live').length);
				}
				if (delayPermission) await new Promise<void>(resolve => {
					probe.__mockMicPending = true;
					probe.__releaseMockMic = resolve;
				});
				return dest.stream;
			};
			// Installed on MediaDevices.prototype, NOT on the navigator.mediaDevices
			// instance. WebKit's JS wrapper for that object is collectable: an
			// override set on the instance here was present right after this
			// script ran and GONE by the time the app called getUserMedia — a GC
			// in between re-creates the wrapper without its expandos (measured
			// 2026-09-07: after twelve rounds of heap churn the instance expando
			// had vanished while ones on MediaDevices.prototype and window
			// survived). The app then reached the native getUserMedia, which in
			// Playwright's WebKit rejects with NotAllowedError, and every WebKit
			// spec that opened a mic failed in CI. The prototype is reachable
			// from the global and lives as long as the page; the instance lookup
			// falls through to it whatever wrapper the page holds. audio-mock
			// .spec.ts pins this on every engine.
			if (typeof MediaDevices !== 'undefined') {
				MediaDevices.prototype.getUserMedia = syntheticGetUserMedia;
			} else if (navigator.mediaDevices) {
				navigator.mediaDevices.getUserMedia = syntheticGetUserMedia;
			}

			if (recordLiveGraph) return;

			// ── MediaRecorder stub ──────────────────────────────────────
			// Replaces the constructor. Inherits from EventTarget so calls
			// to addEventListener / dispatchEvent continue to work as the
			// production code expects.
			class MockMediaRecorder extends EventTarget {
				static isTypeSupported() {
					return true;
				}
				readonly mimeType: string;
				state: 'inactive' | 'recording' | 'paused' = 'inactive';
				ondataavailable: ((ev: BlobEvent) => void) | null = null;
				onstop: ((ev: Event) => void) | null = null;
				onerror: ((ev: Event) => void) | null = null;
				onstart: ((ev: Event) => void) | null = null;
				constructor(_stream: MediaStream, options?: { mimeType?: string }) {
					super();
					this.mimeType = options?.mimeType || fixtureMime;
				}
				start() {
					this.state = 'recording';
					queueMicrotask(() => {
						this.dispatchEvent(new Event('start'));
						this.onstart?.(new Event('start'));
					});
				}
				stop() {
					this.state = 'inactive';
					queueMicrotask(() => {
						const blob = new Blob([fixtureUint8], { type: this.mimeType });
						const ev = new Event('dataavailable') as BlobEvent;
						(ev as unknown as { data: Blob }).data = blob;
						this.dispatchEvent(ev);
						this.ondataavailable?.(ev);
						const stopEv = new Event('stop');
						this.dispatchEvent(stopEv);
						this.onstop?.(stopEv);
					});
				}
				pause() {
					this.state = 'paused';
				}
				resume() {
					this.state = 'recording';
				}
				requestData() {}
			}
			(window as unknown as { MediaRecorder: typeof MediaRecorder }).MediaRecorder =
				MockMediaRecorder as unknown as typeof MediaRecorder;
		},
		{ fixtureBytes, fixtureMime, options: { ...options, microphoneWav: undefined }, micUrl: options.microphoneWav ? micPath : null }
	);
}

// ── CDN instrument-sample stub ──────────────────────────────────────────────

/**
 * Build a tiny valid WAV (10ms of 44.1kHz mono PCM16 silence). Every browser
 * decodes PCM WAV — including Playwright's WebKit, whose media stack rejects
 * the OGG Vorbis the real CDNs serve. `decodeAudioData` sniffs content, not
 * URL extension, so serving these bytes for a `.ogg`/`.m4a` request is fine.
 */
function silentWavBuffer(): Buffer {
	const sampleRate = 44100;
	const numSamples = 441;
	const dataSize = numSamples * 2;
	const buf = Buffer.alloc(44 + dataSize); // zero-filled data = silence
	buf.write('RIFF', 0);
	buf.writeUInt32LE(36 + dataSize, 4);
	buf.write('WAVE', 8);
	buf.write('fmt ', 12);
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20); // PCM
	buf.writeUInt16LE(1, 22); // mono
	buf.writeUInt32LE(sampleRate, 24);
	buf.writeUInt32LE(sampleRate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write('data', 36);
	buf.writeUInt32LE(dataSize, 40);
	return buf;
}

/**
 * Minimal SFZ manifest replacing the Smolken double-bass definition: one
 * region spanning the whole keyboard, pointing at a single sample that the
 * audio route below serves as silence. Keeps smplr's real sfz→preset→fetch
 * path exercised (regions exist, buffers decode) instead of special-casing
 * an empty instrument.
 */
const SFZ_STUB = '<region> sample=stub.wav lokey=0 hikey=127 pitch_keycenter=60\n';

/**
 * Fake midi-js soundfont file (the gleitz.github.io format smplr parses in
 * `midiJsToJson`): full chromatic range, every note the same silent WAV data
 * URI. The trailing comma after the last entry is REQUIRED — the parser
 * slices to `lastIndexOf(",")` and appends `}` itself.
 */
function soundfontJsStub(wavBase64: string): string {
	const PCS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
	const entries: string[] = [];
	for (let oct = 0; oct <= 7; oct++) {
		for (const pc of PCS) {
			entries.push(`"${pc}${oct}": "data:audio/wav;base64,${wavBase64}",`);
		}
	}
	return `MIDI.Soundfont.stub = {\n${entries.join('\n')}\n}`;
}

/**
 * Intercept the external sample CDNs and serve tiny silent WAVs instead.
 *
 * Three hosts, all load-bearing for wall-clock time in CI:
 *  - smpldsnds.github.io — SplendidGrandPiano fetches ~250 sample files (16
 *    velocity layers, no note filtering) and the Smolken bass fetches an
 *    .sfz manifest + samples. This is the cold-start cost that pushed WebKit
 *    past 45s of sample loading per test (PR #205).
 *  - gleitz.github.io — WebKit can't decode the local OGG tenor-sax samples,
 *    so playback.ts falls back to a multi-MB base64-mp3 MusyngKite soundfont
 *    from here on EVERY WebKit test that plays melody.
 *  - goldst.dev — soundfont loop metadata (loadLoopData: true).
 *
 * Defaults to silence for flow tests. An audio-routing test may supply a
 * deterministic WAV to exercise the real sampler and audio graph without
 * depending on external CDNs. Sample fidelity/codec tests keep real samples.
 *
 * Call BEFORE page.goto().
 */
export async function stubCdnInstrumentSamples(
	page: Page, wav = silentWavBuffer(), bass = wav, organ = wav
): Promise<void> {
	const soundfontJs = soundfontJsStub(wav.toString('base64'));
	const organJs = organ === wav ? soundfontJs : soundfontJsStub(organ.toString('base64'));
	// Fulfilled cross-origin fetches still go through CORS checks.
	const CORS = { 'access-control-allow-origin': '*' };

	await page.route('https://smpldsnds.github.io/**', (route) => {
		const url = route.request().url();
		if (url.endsWith('.sfz')) {
			return route.fulfill({ headers: CORS, contentType: 'text/plain', body: SFZ_STUB });
		}
		const body = url.includes('/sfzinstruments-dsmolken-double-bass/') ? bass : wav;
		return route.fulfill({ headers: CORS, contentType: 'audio/wav', body });
	});

	await page.route('https://gleitz.github.io/**', (route) =>
		route.fulfill({
			headers: CORS,
			contentType: 'application/javascript',
			body: route.request().url().includes('/drawbar_organ-') ? organJs : soundfontJs
		})
	);

	await page.route('https://goldst.dev/**', (route) =>
		route.fulfill({ headers: CORS, contentType: 'application/json', body: '{}' })
	);
}

/** A pitched tone for the external libraries, with real decoding and synthesis. */
export function audibleSample(seconds = 1, frequency = 440): Buffer {
	const sampleRate = 44100;
	const frames = Math.round(sampleRate * seconds);
	const wav = Buffer.alloc(44 + frames * 2);
	wav.write('RIFF');
	wav.writeUInt32LE(36 + frames * 2, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(sampleRate, 24);
	wav.writeUInt32LE(sampleRate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(frames * 2, 40);
	for (let i = 0; i < frames; i++) {
		wav.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * frequency * i / sampleRate)), 44 + i * 2);
	}
	return wav;
}


/** Unique durations let a native buffer start identify the instrument that dispatched it. */
export const backingSampleSeconds = { piano: 1, bass: .75, organ: 1.25 } as const;

/** Substitute three identifiable tones for remote banks while leaving the shipped drum kit and native scheduler active. */
export function stubAudibleBackingSamples(page: Page): Promise<void> {
	return stubCdnInstrumentSamples(page, audibleSample(backingSampleSeconds.piano),
		audibleSample(backingSampleSeconds.bass, 110), audibleSample(backingSampleSeconds.organ, 330));
}
