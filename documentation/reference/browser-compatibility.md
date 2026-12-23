# Browser Compatibility

Mankunku relies on modern Web APIs. This page documents compatibility requirements and known limitations.

## Browser APIs

| API | Used For | Chrome | Firefox | Safari | Edge |
|---|---|---|---|---|---|
| Web Audio API | All audio processing | 35+ | 25+ | 14.1+ | 79+ |
| `getUserMedia` | Microphone capture | 53+ | 36+ | 14.1+ | 79+ |
| AudioWorklet | Live onset detection (if it can't load, onsets are derived from the pitch readings — see [Algorithm Details](./algorithm-details.md#without-the-worklet)). Also the microphone-only scoring capture (if it can't load, Ear Training keeps its live score) | 66+ | 76+ | 14.1+ | 79+ |
| `MediaRecorder` | Recording each take's listening mix (microphone plus program audio) for playback. Scoring does not read it: the Ear Training score comes from a separate microphone-only capture, taken by an AudioWorklet and saved as a 16-bit WAV (see [WAV Decoding](#wav-decoding)). /diagnostics replays that WAV too, and the listening mix only for a take saved before the capture existed | 49+ | 25+ | 14.1+ | 79+ |
| `Permissions.query` | Mic permission check (optional — falls back to `'prompt'`) | 43+ | 46+ | 16+ | 79+ |
| `localStorage` + IndexedDB | Settings, progress and licks (localStorage); take recordings and stored tune PDFs (IndexedDB) | All | All | All | All |
| `CacheStorage` | Backing-instrument sample cache (optional — falls back to plain `fetch`) | 40+ | 41+ | 11.1+ | 79+ |
| Screen Wake Lock | Keeping the screen on during a session (optional) | 84+ | 126+ | 16.4+ | 84+ |
| `requestAnimationFrame` | Pitch detection loop | 10+ | 23+ | 6.1+ | 12+ |
| Modern CSS + JS baseline | Tailwind CSS 4; Vite 8's default build target | 111+ | 128+ | 16.4+ | 111+ |

## Interface Browser Baseline

| Browser | Minimum Version | Limiting Factor |
|---|---|---|
| Chrome | 111+ | Tailwind CSS 4, Vite build target |
| Firefox | 128+ | Tailwind CSS 4 |
| Safari (macOS and iOS) | 16.4+ | Tailwind CSS 4, Vite build target |
| Edge | 111+ | Chromium-based |

Rechecked against [Vite build targets](https://vite.dev/config/build-options.html#build-target) and [Tailwind compatibility](https://tailwindcss.com/docs/compatibility) on November 13, 2026. These are toolchain baselines, not a test result for every feature on each minimum version. Tailwind CSS 4 states Chrome 111, Safari 16.4 and Firefox 128 as the versions its core depends on, and `vite.config.ts` sets no `build.target`, so Vite 8's default `baseline-widely-available` target (Chrome/Edge 111, Firefox 114, Safari/iOS 16.4) decides which syntax gets down-levelled. Every audio API above is supported well below that.

**Not supported:** Internet Explorer, Opera Mini, browsers older than the interface baseline.

### PDF import

Use a current browser for PDF import. The app uses PDF.js's modern build, which upstream targets at current engines; the interface baseline above does not establish PDF support on an old browser. See [PDF.js browser support](https://github.com/mozilla/pdf.js/wiki/Frequently-Asked-Questions#which-browsersenvironments-are-supported). The local `Math.sumPrecise` fallback addresses one missing API, not every possible compatibility difference.

## Mobile Considerations

### iOS Safari

- **AudioContext resume** — iOS Safari suspends the AudioContext until a user gesture. Mankunku handles this via `Tone.start()`, called by `initAudio()` (`audio-context.ts`) from the first tap.
- **getUserMedia** — Requires HTTPS.
- **Screen lock** — Audio may stop when the screen locks. The practice routes (ear training, lick practice, tune practice, record-a-lick) hold a Screen Wake Lock while a session runs (`util/wake-lock.ts`) and re-request it when the tab becomes visible again; where the API is missing or refused (battery saver), keep the screen on yourself.
- **Low-latency mode** — iOS Safari has higher audio latency than desktop browsers. The latency correction in the scorer absorbs most of this.

### Android Chrome

- **AutoPlay policy** — Same as desktop Chrome: user gesture required to start AudioContext.
- **getUserMedia** — Works reliably on Chrome for Android.
- **Performance** — Lower-end devices may struggle with 60fps pitch detection. The `requestAnimationFrame` loop naturally adapts to device capability.

## Installability

Mankunku is an installable web app via a hand-written manifest (`static/manifest.webmanifest`, linked from `app.html`). It is not a PWA in the offline sense:

- **Installable** — Can be added to home screen on mobile and desktop (no service worker required)
- **No service worker, so no offline page loads** — the service-worker setup was removed 2026-07-25 (see [Tech Stack](../architecture/tech-stack.md), "Installable web app"). Data written while offline survives (local-first storage); loading a page does not. `static/sw.js` is a kill-switch that clears the caches of workers registered by older builds, unregisters itself and reloads its tabs — it must stay deployed indefinitely
- **Icons** — App icons in `static/icons/`

Note: Microphone access requires HTTPS in all browsers. Development via `localhost` is exempt.

## Microphone Processing

On **iPhone and iPad**, Mankunku requests browser echo cancellation to keep the backing audible while the microphone is open. This includes iPads browsing in desktop mode. When the microphone reports echo cancellation is active, Mankunku skips its own speaker calibration and leaves saved room profiles intact.

On desktop and other devices, Mankunku requests echo cancellation off. All devices request noise suppression and automatic gain control off. Practice, recording and solo listening share these defaults in `microphone-constraints.ts`.

Microphone processing can affect how the [scoring pipeline](../architecture/audio-pipeline.md) reads changes in level. The capture trim's performance floor (−30 dB) is relative to the take's loudest reading, and the re-articulation rules look for energy dips and step-ups within a note. The scoring pipeline also checks for metronome bleed.

## Known Limitations

### Permissions API

The `navigator.permissions.query({ name: 'microphone' })` API:
- Not supported in all browsers (gracefully falls back to `'prompt'`)
- On macOS, may report `'denied'` even when the user hasn't been prompted (browser-level permission not yet granted). Mankunku treats `'denied'` as `'prompt'` conservatively.

### AudioWorklet Module Loading

The onset detector (`onset-detector.ts`) loads its worklet via:
```typescript
const nativeCtx = await getNativeAudioContext();
const workletUrl = new URL('./onset-worklet.js', import.meta.url);
await nativeCtx.audioWorklet.addModule(workletUrl);
```

Two details matter. Tone.js wraps the AudioContext in `standardized-audio-context`, and the native `AudioWorkletNode` constructor rejects that wrapper, so the module is registered on the unwrapped native context (`getNativeAudioContext()` in `audio-context.ts`) — once per context lifetime. And the worklet is authored as a plain JavaScript file (`onset-worklet.js`) deliberately, so Vite emits it as-is with no TypeScript transpilation on the raw-asset URL; its algorithm is kept in sync with `onset-core.ts` (used by the replay path). A failed registration is caught by the calling route, which logs a warning and continues without worklet onsets.

### WAV Decoding

The microphone capture of a take is saved as a 16-bit WAV, and the engines do not turn such a file back into the same numbers. `tests/e2e/wav-decode.spec.ts` asks each engine in the test sandbox directly, with `decodeAudioData` and no app code (2026-12-21):

| Engine | What a stored 16-bit value `v` decodes to |
|---|---|
| Linux WebKit | `v / 32768` for every value. This is what the app's own `decodeWavMono16`, /diagnostics and the test corpora give |
| Firefox | `v / 32767` for a positive value, `v / 32768` for a negative one |
| Chromium | A positive value times a single-precision `1 / 32767`, `v / 32768` for a negative one |

The differences are in the last places of each sample. Until 2026-12-21 Ear Training scored a take by decoding its saved WAV with the browser. So in Firefox and Chromium the page has always scored samples that differ slightly from the ones /diagnostics replays, and it still does.

Ear Training now scores the capture's own samples without decoding the WAV. To keep every score what it was, the page learns the browser's decoder once per visit (`learnBrowserDecode` in `src/lib/audio/score-timing.ts`). It decodes a WAV that holds all 65,536 values, keeps the result as a table, and decodes a second file with the values in another order to check that a value gives the same number wherever it stands. The scoring worker then reads the capture's samples through that table (`mapMono16` in `src/lib/audio/wav.ts`). A browser whose decoder fails the check keeps decoding the saved WAV, and its takes are read after they end and not while they are played.

Each saved Ear Training take records which kind its browser reported (`exact`, `mapped` or `unmapped`) in its timing record, shown on /diagnostics. Linux WebKit does not establish what native Safari's decoder gives. Whether the page should read the app's own numbers in every browser has not been decided.

### SoundFont Loading

The default sax instruments (tenor/alto/soprano) load from bundled local `/samples/<instrument>/*.ogg` audio files served as static assets — there is no separate download step. (There is no service worker, so the samples are not SW-cached; the browser HTTP cache still serves them on repeat visits.) Instruments without a bundled sample map fall back to smplr's MusyngKite kit, which smplr fetches as remote JavaScript soundfont files (`{name}-{ogg|mp3}.js`) from `gleitz.github.io` using a plain `fetch` (smplr's `HttpStorage`) — the melody path does not enable smplr's optional `CacheStorage` backing. A loading indicator shows while an instrument loads.

Upright bass and grand piano share a pitched-sample loader. It admits up to six transfers at a time. Each transfer gets 15 seconds to fetch and decode its sample before trying the next encoding. A cold bank can take longer than 15 seconds in total. Musicality loads the 91 recorded bass attacks covering its generated E1–G3 range. Ordinary playback and WAV rendering retain the full bank. Stopping a listening take cancels its pending sample work. A replacement bank takes over only after it loads successfully.

Backing instruments use smplr’s `CacheStorage` with the cache name `mankunku-samples-v1`. Browsers without the secure-context Cache API fetch directly. A cached HTTP error triggers a network retry that replaces or deletes the bad entry. The drum kit fetches and decodes each bundled drum separately with a 15-second timeout. A drum that fails to load drops out of the kit.

### Pitch Detection Accuracy

- **Polyphonic signals** — The McLeod Pitch Method is designed for monophonic instruments. Background noise, multiple instruments, or harmonics from certain embouchures may cause detection errors.
- **Low notes** — Notes below ~80Hz require longer analysis windows and may have lower clarity scores.
- **Very high notes** — Above ~1200Hz, harmonics and overtones can cause octave errors.

### Audio Latency

Total system latency (mic → detection → display) is typically 50–150ms, depending on:
- Analyser window (4096 samples ≈ 93 ms at 44.1 kHz, 85 ms at 48 kHz)
- `requestAnimationFrame` interval (~16ms)
- Browser audio pipeline latency

The scoring system's latency correction absorbs constant delays, so latency primarily affects real-time visual feedback rather than scoring accuracy.

## Testing Across Engines

The Playwright suite targets Chromium, Firefox and WebKit (`playwright.config.ts`) in a Linux sandbox. The installed Playwright versions are tested, not all historical browser versions. Audio-dependent cases are conditionally skipped on headless Linux Firefox without an output device. Linux WebKit does not establish native Safari or real-microphone parity; those require a manual device check. See the [Testing Guide](../contributing/testing-guide.md). Each engine needs a different route to a microphone:

- **Chromium** — `permissions: ['microphone']` plus `--use-fake-ui-for-media-stream`, `--use-fake-device-for-media-stream` and `--autoplay-policy=no-user-gesture-required`; `--disable-audio-output` renders Web Audio into a fake sink so the suite is silent while the AudioContext clock still runs in real time.
- **Firefox** — rejects the `'microphone'` permission name at the Playwright API level, so it uses prefs instead: `media.navigator.permission.disabled`, `media.navigator.streams.fake`, and autoplay unblocked.
- **WebKit** — ignores fake-media flags entirely; audio specs rely on the in-page `getUserMedia`/`MediaRecorder` mock in `tests/e2e/fixtures/audio.ts`. That mock is installed on `MediaDevices.prototype`, not on the `navigator.mediaDevices` instance, because WebKit can drop instance properties on that object and fall through to the real `getUserMedia` (`NotAllowedError`).

For engine-specific exceptions and the nine opt-in native audio and import diagnostics, see the [December browser inventory](https://github.com/avitus/mankunku/blob/dev/docs/maintenance/2026-12-10-browser-exclusions.md).

## HTTPS Requirement

Microphone access (`getUserMedia`) requires a secure context:
- `https://` in production
- `http://localhost` in development (exempt)
- `http://127.0.0.1` in development (exempt)

Deploy behind HTTPS for production use.
