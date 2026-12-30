# API Reference: Audio

Audio modules handle playback, capture, pitch detection, onset detection, note segmentation, the metronome, and the full backing-track pipeline (piano + bass + drums).

**Source:** `src/lib/audio/`

---

## audio-context.ts

Shared `AudioContext` singleton for Tone.js and smplr, with one mixer for generated audio and recording replay. Concurrent initialization shares one graph.

### `initAudio(): Promise<AudioContext>`

Initialize the audio engine. Must be called from a user gesture (click/tap). Idempotent — safe to call multiple times. Returns the raw `AudioContext` (not Tone.js's wrapper). Installs `guardTickRedelivery` on the transport (see `tick-redelivery.ts` below); nothing can sound earlier, because every voice uses a named mixer input, which throws until this has run.

### `getAudioContext(): Promise<AudioContext>`

Returns the raw `AudioContext` Tone.js holds (for passing to smplr). It does **not** check `initAudio()` — Tone creates its context lazily, so before init this is a suspended context with no master gain; `getMasterGain()` is the accessor that throws when audio isn't initialized.

### `getNativeAudioContext(): Promise<AudioContext>`

Variant that unwraps standardized-audio-context's wrapper (`_nativeAudioContext`) — needed by APIs that check `instanceof BaseAudioContext`, e.g. the native `AudioWorkletNode` constructor the onset detector uses.

### `isAudioInitialized(): boolean`

Returns `true` if audio has been initialized.

### `getMasterGain(): GainNode`

Returns the final listening gain connected to `context.destination`. Sources use `getMelodyGain()` (melody), `getClickGain()` (metronome and count-off), `getProgramGain()` (calibrated backing), or `getReplayGain()` (recorded media). Recording taps Program before listening Master. All accessors throw before initialization.

### `setMasterVolume(volume: number): void`

Set the listening amplitude (0–1), including before initialization. It affects melody, click, backing and replay, but not the recorded microphone/accompaniment balance. `mixer-policy.ts` owns defaults and the shared 60 dB control taper; settings store amplitudes, not knob positions. `media-playback.ts` routes native media through output protection and Master. Browser media controls can still attenuate their own element locally.

---

## mixer-policy.ts and mixer.ts

`mixer-policy.ts` is the source of truth for reference levels and the common fader law. `MIXER_DEFAULTS` contains linear amplitudes: `{ master: 0.8, melody: 1, click: 0.5, backing: 0.6 }`. Sample channels explicitly use smplr volume 127 and Soundfonts use `extraGain: 1`; their former implicit factors are included in named calibration instead.

- `faderToGain(position, max = 1)` maps normalized control travel to mute at zero and to −60, −24, −12, −6 and 0 dB relative to maximum at positions 0.01, 0.25, 0.50, 0.75 and 1.00, interpolating linearly in dB between those marks. `gainToFader(gain, max = 1)` is the inverse. Advanced controls pass `max = 3`.
- `gainLabel(gain)` displays amplitude dB, or `Muted` for zero. `clampGain(value, max = 1, fallback = 0)` bounds untrusted amplitudes and rejects non-finite values.
- `createMixer(context, destination, levels?)` creates Melody and Click feeding Program; Program feeds the listening output, then output protection and Master. Initial levels are immediate; live positive changes are smoothed with a 5 ms time constant and mute is immediate. The returned `dispose()` disconnects its owned nodes.
- `getMixerLevels()`, `setMixerLevels(partial)` and `subscribeMixer(listener)` share levels before or after initialization without creating an AudioContext. Subscribers receive the current levels immediately; subscription returns an unsubscribe function.
- Backing owns its compressor and post-compression gain in `backing-track.ts` / `backing-output.ts`, feeds Program, and subscribes to the same levels. `backingOutputGain(volume)` is `4 × clampGain(volume) / 0.6`; compressor drive remains fixed at 0.6.

Use the named inputs from `audio-context.ts`. Do not connect a new source directly to Master or destination: doing so bypasses output protection or the recording/listening separation. Replay uses the listening output, never Program. See [Audio routing and reference levels](../architecture/audio-pipeline.md#audio-routing-and-reference-levels) for the complete graph and recording behavior.

---

## media-playback.ts

`connectMediaPlayback(element)` routes a media element through Replay and the
shared listening Master, reusing its source node. `mixAudio` is the native-controls
Svelte action; it preserves the element's volume across routing and remounts.
Call `pauseMediaPlayback(element)` when switching to synthesized playback: unlike
native `pause()`, it also cancels pending Play intent while routing already has
the element paused. `disconnectMediaPlayback(element)` cancels intent, pauses,
and detaches the source. Destroying the action prevents late routing allocations.

---

## tick-redelivery.ts

### `guardTickRedelivery(transport: object): void`

Makes Tone's transport clock deliver each tick once. Tone's clock covers `[previous end, currentTime + lookAhead)` per pass and walks it by adding tick durations, so when a pass ends exactly on a tick the tick can fall inside that pass and, recomputed from the next pass's start, inside the next one too (found 2026-10-01). The repeat carries the same tick number at a time 0 to ~1e-14 s later.

Any transport event that is not a once-event fires twice on that tick, meaning a non-looping `Tone.Part` or `Sequence`, or `transport.schedule`:

- the melody Part, where smplr plays the attack twice (+6 dB);
- the backing Parts, when they are not looping;
- the finite metronome and count-in Sequences, where a Tone synth throws;
- record-a-lick's entrance callback. A second `beginActiveRecording` orphans the first 2 s silence timer, which then cuts the take 2 s after the downbeat.

`scheduleOnce`, `scheduleRepeat` and looping Parts are immune, because every occurrence is a once-event that removes itself when it fires. That covers the turnaround bar, the lick-practice windows and tune practice's freestyle scan.

The guard wraps `transport._clock.callback`, the one point where the clock hands ticks to the transport. It drops a tick whose number repeats the previous tick's within 1 ms. It drops a repeated tick, never a repeated time inside one tick, so simultaneous events such as chord tones or kick + ride all still fire. Both halves of the key are needed:

- **The number alone** would drop real ticks, because tick numbers restart after a stop.
- **The time alone** would also drop a real tick. Tone's `stop()` and `start()` both default to `now()`, which is the end of the last pass. If that pass ended on a tick, the restart's tick 0 lands on the same instant as the tick just played.

The cost of keying on the number is a transport **loop**. The loop wrap renumbers a re-delivered loop-end tick to loopStart, so the guard lets it through, and at the clock that is the same `(time, ticks)` pair as the restart. The app never loops the transport (looping Parts are immune), and the gap is pinned as an `it.fails` test.

`_clock` is private to Tone, so a transport without it is left alone rather than breaking audio. The real-Tone tests in `tests/unit/audio/tick-redelivery.test.ts`, run headless through `tests/helpers/headless-tone.ts`, pin both Tone's re-delivery and the shape the guard relies on, so an upgrade that changes either one fails there. `initAudio` installs it.

---

## part-handoff.ts

Ends a looping Part at a bar line still to come, on a running transport, without losing a hit.

Tone's `part.stop(tick)` loses one (found 2026-12-21, as a stutter in the bar before an Ear Training call). Setting a stop makes every looping event of the Part rebuild its schedule from the transport's position at `now()`. The clock has delivered ticks only up to its last pass, which a browser runs every 25 ms and later when the page is busy. A hit due between that pass and `now()` is neither delivered nor rebuilt, so it is never played. A non-looping Part does not have the fault: its events are re-added at their own ticks.

So a Part is never told to stop while the transport runs. Its callback is wrapped once, when the Part is made, and ending it is writing a tick:

### `openEnd(): PartEnd`

The end of a Part nobody has ended yet (`{ tick: Infinity }`).

### `playBefore(transport, end, play)`

Returns a Part or Sequence callback that calls `play` only for hits whose transport tick is before `end.tick`. With an open end it asks the transport nothing.

### `endBefore(end: PartEnd, tick: number): void`

Ends the Part at `tick`, or sooner if it already ends sooner. An end never moves later.

The band's bass, comp and drum Parts share one `PartEnd` (`scheduleBackingTrack`, `prepareBackingSection`), and `retireBackingParts` ends them at the next phrase's downbeat. The metronome's kit Sequence has one of its own, ended by `continueMetronome` when the meter changes. An ended Part loops on in silence until its owner disposes it.

Only Ear Training hands a looping band over mid-flight: Lick Practice and Tune Practice schedule non-looping Parts. `tests/unit/audio/part-handoff.test.ts` pins Tone's loss on the real clock, and `playback-backing-continuity.test.ts` queues a retry across each hit of the outgoing bar and compares the band with one left running.

---

## playback.ts

Phrase playback using Tone.js Transport plus either custom multi-sampled instruments or smplr SoundFont fallbacks.

### `loadInstrument(instrumentId?, masterVolume?, backingInstrument?): Promise<void>`

Load the selected melody instrument for Ear Training, Progress session replays, lick and trick auditions, and tune playback and practice. The saxes use their own multi-samples with matching SoundFont fallback. Trumpet uses its looped SoundFont. Piano and generic Concert Pitch use grand piano, bass uses pizzicato upright, and the other concert instruments use their matching GM voices. The player applies the same per-instrument Melody calibration across all these surfaces. Each load replaces the previous player. Teardown disposes the instruments before the expression nodes: on a SoundFont the warmth filter is an insert that smplr's channel disconnects by destination, and Web Audio throws `InvalidAccessError` for a connection already cut (Sentry MANKUNKU-1T: every second trumpet Play failed). Pinned for both instrument paths by `tests/unit/audio/playback-soundfont-reload.test.ts`.

| Parameter | Type | Description |
|---|---|---|
| `instrumentId` | `string` | Any selected instrument ID (default `'tenor-sax'`) |
| `masterVolume` | `number?` | When provided, applied via `setMasterVolume` during load |
| `backingInstrument` | `BackingInstrument?` | If provided, backing-track samples are loaded in parallel (best-effort — failures are logged and non-blocking) |

Horns use two jazz expression effects.

- **Vibrato**: a delay line whose time an LFO modulates, which bends PITCH (`vibratoDelaySwingSeconds` turns the voice's rate + cents into the delay swing). Every sounding note independently draws one of four equally likely shapes; ties count as one note, and notes shorter than 0.6 s always play straight. The shapes are entirely straight; straight for two seconds followed by narrow vibrato (40% of the voice's depth); straight for the first quarter of the note (at least 0.18 s), then gradually widening through its amplitude release; and immediate, narrower vibrato (50%), removed by 65% of the note's duration. A delayed-shape note of two seconds or less stays straight; a slightly longer note only introduces as much of the narrow bloom as fits, without speeding it up. Only the widening shape approaches the previous maximum (saxes 12 cents, trumpet 6, all at 4.8 Hz); its cap accounts for the pitch bend caused by the rising delay-depth envelope itself. Every new attack replaces the preceding shape, preserving any interrupted ramp up to that attack. Until 2026-10-11 the LFO drove the warmth filter's detune, so it wobbled tone colour rather than pitch.
- **Warmth filter**: low-pass `BiquadFilterNode`, Q 0.7, with a per-voice ceiling that follows the sax register so each horn keeps the same number of harmonics: tenor 4500 Hz, alto 6000 Hz (a 4th higher), soprano 9000 Hz (an octave higher), trumpet 6000 Hz. The saxes used to share 4500 Hz, which dulled the soprano most.

### `instrument-voices.ts`

- **`INSTRUMENT_VOICES`** maps every `InstrumentId` to a horn configuration or concert instrument preset. `HORN_VOICES` supplies the custom samples, fallback SoundFont, warmth filter and vibrato for each horn.
- **`instrumentVoice(id)`** returns the voice, or the tenor's for an unknown id.
- **`chooseVibratoStyle(random?)`** draws one of `VIBRATO_STYLES` once per sounding attack. Its random source is injectable for tests; playback draws again on a replay.
- **`vibratoDelaySwingSeconds(rateHz, depthCents)`** and **`vibratoEnvelope(profile, durationSeconds, style, releaseSeconds?)`** are pure and pinned in `tests/unit/audio/instrument-voices.test.ts`. Release is the sampler's amplitude-fade duration, not extra sustain. `tests/unit/audio/playback-vibrato.test.ts` covers selection, ties, release timing and interruption on the custom-sample and SoundFont paths.

### `isInstrumentLoaded(instrumentId?): boolean`

Returns `true` when a melody player is ready and matches the requested instrument ID, if supplied.

### `PhrasePlaybackOpts` interface

```typescript
interface PhrasePlaybackOpts {
  skipMelody?: boolean;          // Don't schedule melody notes (backing-only rescheduling)
  loopBacking?: boolean;         // Loop the backing track at phrase end
  resolveAtMelodyEnd?: boolean;  // Resolve the promise at the call's handoff (getHandoffTicks: 1 beat after the melody's last note, never later than half a beat before its bar line); ignored when skipMelody is set or the phrase has no melody
  onStarted?: () => void;        // Callback fired after Transport start
  startTick?: number;            // Explicit start tick for bar-aligned scheduling
  onNote?: (event: PlaybackNoteEvent) => void;  // Per sounding melody note, at the audible moment
  countIn?: { bars: number; drums: boolean; pickup?: boolean };  // Tunes: lead-in bars, drummer's count-off (drum-count-in.ts); `pickup` counts on through an opening pickup bar the band sits out, as the count's last bar
}

interface PlaybackNoteEvent {
  sourceIndex: number;           // phrase.notes index of the first note of a (possibly tied) chain
  midi: number;
  ticks: number;                 // phrase-relative onset (excludes the count-in / startTick offset)
  durationSec: number;           // sounding duration after the articulation durationScale
}
```

`onNote` fires on the UI thread via `Tone.Draw`, scheduled from the same tick-anchored melody Part the audio uses, so a notation cursor and the sound share one clock; the schedule-generation guard suppresses a stale callback that survives `stopPlayback`, and it never fires under `skipMelody`. Tune practice drives its chart cursor with it.

### `playPhrase(phrase, options, keepMetronome?, opts?): Promise<void>`

Play a phrase through the loaded instrument.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `phrase` | `Phrase` | — | The phrase to play |
| `options` | `PlaybackOptions` | — | `{ tempo, metronomeEnabled, swing?, backingStyle?, ... }` |
| `keepMetronome` | `boolean` | `false` | If `true`, Transport + metronome keep running after phrase ends (for recording phase) |
| `opts` | `PhrasePlaybackOpts` | `{}` | Advanced scheduling hooks (see above) |

Returns a promise that resolves when the phrase finishes. If `keepMetronome` is `true`, call `stopPlayback()` to stop everything.

**Metronome scope:** when the backing track will actually play (`backingTrackEnabled` *and* the instruments are loaded), the synthesized metronome is scheduled for the **count-in bar only** — one real kit plus one synthesized kit is a worse click, not a louder one. Otherwise it runs infinitely under `keepMetronome`, or for the phrase plus its count-in. The count-in bar is also what `tickOffset` shifts the backing track by.

**Note conversion:** Phrase note offsets (fractions of a whole note) are converted to quarter-note beats (`* 4`), then to Tone.js ticks (`* PPQ`), and scheduled as `"${ticks}i"` time strings.

**Expression per note:** Each note gets breath-scoop detune (first note: −15 cents, low notes: −8 cents), humanized velocity (±8), and humanized timing (~±6 ms jitter at the 120 BPM reference, scaling inversely with tempo — e.g. ~±12 ms at 60 BPM).

**Swing:** Applied per-note inside `phraseToEvents` via `applySwingToBeats(rawBeats, swing)` (from `$lib/music/swing`), which shifts only off-beat eighths; triplets are immune by construction. `Tone.Transport.swing` is left at its default `0` (never mapped from `options.swing`) so Tone.js cannot double-shift triplet eighths whose ticks fall in an odd `8n` subdivision slot. There is no `swingSubdivision` mapping.

### `scheduleNextPhrase(phrase, options, opts?): Promise<void>`

Schedule a follow-on phrase onto the already-running Transport without stopping playback. Used by lick-practice to switch phrases at bar boundaries. Pass `opts.skipMelody` to reschedule only the backing track, or `opts.loopBacking: false` when another phrase will be scheduled before the backing would run out.

### `stopPlayback(): Promise<void>`

Stop current playback immediately — transport, metronome, backing track, and all ringing notes.

Pending phrase setup is invalidated before this function yields. A `playPhrase()` still waiting for Tone or audio-context activation exits without scheduling playback, even if the caller does not await `stopPlayback()` during page teardown. A newer play request also supersedes an older activation; the older request cannot stop or replace the newer phrase.

The same guard reaches the helpers `playPhrase` awaits: `scheduleMetronome` and `scheduleBackingTrack` take it as `isStillCurrent` and allocate nothing once it is false, so a stop landing inside the metronome setup or the backing kit load releases what the phrase had already scheduled and starts nothing after it. A stale continuation never touches the slot either way — a newer phrase may own it by then. Pinned by `tests/unit/audio/playback-cancellation.test.ts` (the Tone lookup and activation holds) and `playback-cancel.test.ts` (the helper holds).

### `phraseToEvents(phrase, tempo, swing, ppq): PlaybackEvent[]`

The pure note → event conversion behind `playPhrase`: `extractSoundingNotes` (rest-skip + tie-merge), then `computeExpression` at `'moderate'` intensity, then tick placement with the swing pre-shift and humanization described above. The expression pass never touches timing, so the swung onset grid stays identical to the scorer's. Each `PlaybackEvent` carries `{ time, midi, duration, velocity, layerVelocity, release, cutoffHz, detune }` — `velocity` is the humanized loudness, `layerVelocity` the intended, un-humanized value that picks the piano/forte sample layer, so timbre tracks intent and never flickers with gain jitter.

### `getPhraseDuration(phrase, tempo): number`

Calculate total phrase duration in seconds.

### `getPhraseEndTicks(phrase, ppq, resolveAtMelodyEnd?): number`

Ticks from phrase start to the end-of-phrase notification, including a 1-beat margin for the last note's decay; callers add their own start offset. Default is whole-bar semantics — the max of melody and harmony extents, rounded up to a full bar (super phrases whose harmony outlives the demo melody need it). `resolveAtMelodyEnd` (default `false`) ends 1 beat after the last **sounding** note instead, so a call-and-response handoff isn't held back by a harmony vamp that outlasts the call; it falls back to whole-bar semantics when the phrase has no sounding notes.

### `getHandoffTicks(phrase, ppq): number`

Ticks from phrase start to the moment a call-and-response flow opens the microphone, which is when `playPhrase` and `scheduleNextPhrase` resolve under `resolveAtMelodyEnd`: one beat after the last sounding note, and never later than half a beat before the bar line that note ends on or before. The player answers on the next downbeat, so a call held to its bar line hands off while its last note still sounds; the call's notes are cleaned up at `getPhraseEndTicks`, as before, and the call is not shortened. With no sounding notes it equals `getPhraseEndTicks(phrase, ppq, true)`. `onDemonstration` reports the call to `getPhraseEndTicks`, not to the handoff: the speaker check listens to the room for that long, and told the shorter span it stopped verifying a room whose delay had moved (2026-12-20). The promise resolves at the handoff whether or not the metronome is kept; without it playback still stops at the call's end.

### `getIsPlaying(): boolean`

Whether playback is currently active.

### `getTransportSeconds(): number`

Get the Transport's current position in seconds. Returns `0` if Tone.js hasn't been loaded. This is `Transport.seconds`, which Tone reads at `now()` = `currentTime + lookAhead` (0.1 s), and which counts elapsed running time since the transport last started, not musical position. A capture stamped with it therefore predicts each metronome click ~0.1 s before it sounds; the segmenter's bleed windows (50–200 ms after a predicted click) are sized for exactly that.

### `getTransportClockAt(contextTime): { secondsAtContextTime, lookAhead } | null`

Diagnostic only. The transport position AT audio-clock time `contextTime` (`transport.getSecondsAtTime`, so no lookahead), beside Tone's lookahead. Captures record it next to their `getTransportSeconds()` stamp so the lookahead's share of the click-grid error is measured rather than assumed (see capture-timing.ts). Null before Tone loads.

### `getSecondsToCallEnd(contextTime): number | null`

Seconds from audio-clock time `contextTime` until the call now playing is over: a beat after its last sounding note (`getPhraseEndTicks` under `resolveAtMelodyEnd`), which is when its notes are cleaned up and, until 2026-12-19, when the microphone opened. Negative once that has passed. Null when what plays is no call (a preview, a backing-only continuation) and after a stop. Ear Training asks it at the instant it arms a capture: the handoff can come a beat and a half sooner, so the call's last note can still be coming out of the speakers, and `entranceListeningStart` (capture-window.ts) turns the answer into the time from which a reading can be the player.

---

## capture.ts

Microphone capture setup with processing-optimized constraints.

### `MicCapture` interface

```typescript
interface MicCapture {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  context: AudioContext;
}
```

### `checkMicPermission(): Promise<MicPermissionState>`

Check current microphone permission without prompting the user.

Returns `'granted'`, `'prompt'`, or `'unavailable'`. Conservatively returns `'prompt'` when the browser reports `'denied'` — this avoids misreporting on macOS where browser-level permissions may not have been requested yet.

### `openMicrophone(signal?: AbortSignal): Promise<MicCapture>`

Each call opens a microphone graph owned by its caller. Aborting while permission is pending releases the stream when the browser returns it.

**Microphone preferences** (shared with the solo listener)

- `echoCancellation` — true on iPhone and iPad to keep backing audible, false elsewhere
- `noiseSuppression: false` — preserve harmonics
- `autoGainControl: false` — consistent levels

The `MediaStreamSource` connects to an `AnalyserNode` (fftSize=4096) but is **not** connected to the audio destination (prevents feedback loops).

### `closeMicrophone(capture: MicCapture): void`

Stops the tracks belonging to this capture, releases its speaker-correction graph and disconnects its source. A late permission response can be closed independently of the next practice session.

---

## segment-performance.ts

`segmentPerformance` takes a window of pitch readings, attack times, bleed evidence and duration on a common clock. Practice, transcription and diagnostic replay share onset resolution, re-articulation detection and note segmentation. Record-a-lick uses the reed-reset callback and applies its tempo-dependent ghost-note rule after segmentation. Each practice mode retains its own window and score policy. If the backing filter keeps every note, the scoring pipeline reuses the checked score for both diagnostic fields.

After segmentation `segmentPerformance` applies two note-level drops, in this order, and returns what each removed beside `detected`:

- `unplayable` — `dropUnplayableNotes(detected, instrument)` (`playable-range.ts`): a note under `concertRangeLow` on an instrument with `mechanicalFloor` (the three saxophones). Only when the caller passes `instrument`, which the scoring paths do and transcription and the diagnostics replay do not.
- `releaseTail` — `dropReleaseTailNotes(detected, readings)` (`release-tail.ts`): a non-ghost note that begins within `TAIL_WINDOW_SECONDS` (0.5) of the last frame of the note kept before it (a note the first drop removed is never that reference), peaks more than `TAIL_NOTE_DB` (−20 dB) under that note, and never rises more than `TAIL_RISE_DB` (1 dB) above its own first frame. Always on. `tailEvidence(detected, readings)` gives each note's `{ relativeDb, gapSeconds, riseDb }`, null for the first note, a ghost, or frames with no level. A release-tail note under the horn is reported as `unplayable` when the caller passes `instrument`.

Between segmentation and those drops it reads the fine pitch track the readings carry (`fine-pitch.ts`): `settleShortNotePitches` gives a note under 0.2 s the pitch the track holds through it where the frames read it a semitone off, and `findBriefNotes` adds the notes shorter than the detector's window that the frames did not read at all, carved in with `insertGhostNotes` and marked `brief: true`. `settleShortNotes: false` skips the first and `briefNotes: false` the second; the recorder passes `settleShortNotes: false` and nothing passes the other. Readings with no fine track (a diagnostic export from before 2026-12-19) yield nothing.

`notches` is the one input only a replay has: the sample-level notches of `level-notch.ts` (`ReplayResult.notches`, on the readings' clock, trimmed or rebased with the onsets). The Ear Training rescore, the recorder and the diagnostics replay pass them; the live Ear Training pass, Lick Practice and Tune Practice have none and keep the frame tiers alone.

Since 2026-12-21 Ear Training (its live pass and the worker's replay) and /diagnostics call `segmentPerformance` through `readTake` (`take-score.ts`), which frames the capture and finds its bleed evidence first. Lick Practice, Tune Practice and the recorder call it directly.

The scorer uses the `onsetTime`, `duration`, `clarity` and `ghost` fields of `detected` to check for a late entrance. Short fragments can be excluded from that delay estimate while remaining available for [note alignment](./scoring.md#alignmentts).

## capture-window.ts

Pure trims for pre-armed captures. Both flows arm the detectors *before* the user's entrance — a capture triggered by its own first note can never hold that note's attack, because the trigger (a confident pitch reading) needs most of an analyser window (~93 ms) of the note first — and then discard the lead-in afterwards. Two counterparts, one per entrance style:

### `trimToPerformance(readings, workletOnsets, duration, preroll?, weakReadings?, notches?, alternates?): TrimmedCapture`

`notches` (the replay's `ReplayResult.notches`) are rebased with the onsets, `time` and `stretchEnd` both, and those in the discarded lead-in dropped; `TrimmedCapture.notches` is undefined when none were passed, which is the live capture.

For **reacted** entrances (ear training — the user comes in on their own reaction time). Drops the runs of readings that never reach performance level (see `dropSubFloorRuns` below), then everything more than `preroll` ahead of the first surviving reading, and rebases what is left to the new origin. `PERFORMANCE_PREROLL_SECONDS` (0.35) is bounded on both sides: it must exceed the ~190 ms detection lag it undoes, and stay under the ~250 ms where DTW alignment starts to flip (`rhythmDistance` saturates at one beat; 12 of the 21 scored diagnostic fixtures change grade between a 0.25 s and 0.5 s lead-in). Deliberately a **pure function of the capture** — gate, then first surviving reading minus a constant — so the live path, the authoritative replay rescore and /diagnostics (for ear-training recordings — see `diagnosticsReplayFrame`) all derive the same offset without persisting one. Returns `{ readings, weakReadings, workletOnsets, duration, offset }`; `offset` is the seconds removed from the front (add it to `recordingTransportSeconds` to keep bleed evidence on the beat grid). `weakReadings` (the detector's sub-threshold frames, default none) ride the same offset with the lead-in dropped and are not floor-gated — they are only read inside the holes of `readings` (`findGhostNotes`); pass them whenever the result is segmented. Captures with no readings come back untouched.

The completed Ear Training capture gets an extra check on each frame phase. If the first run begins within 100 ms of capture, ends within 350 ms, and leaves at least 350 ms before the next run, its peak must reach `CALL_TAIL_FLOOR_DB` (−21 dB relative to the loudest reading). This removes a last demo note picked up through speakers while preserving a connected entrance. Before the first retained run, a trace below the normal −30 dB floor ends at a gap of **at least** 100 ms, with 1 µs tolerance for rounding. Later runs keep the original gap rule. Neither check changes the listening timer or the saved audio.

### `dropSubFloorRuns(readings, floorDb?, gapSeconds?): PitchReading[]`

The ordinary level gate shared by the listening timer and `trimToPerformance`. "Confident" is not "performance": McLeod clarity is amplitude-invariant, so a pure tone at the noise floor reads as a confident pitch. The metronome's ringing tail — a single ~271 Hz line at −58 dBFS decaying for ~400 ms after each click on the 2026-09-03 tonic-turn take — produced 1.2 s of clarity-0.9 readings before the player came in, 35–40 dB under the notes that followed; the trim anchored on it, the segmenter cut three phantom notes out of the ring, and DTW matched them against the expected line (a correct take saved as try-again). Splits the readings into runs at holes longer than `READING_RUN_GAP_SECONDS` (0.1 — six frames, so a decaying tail's clarity dropouts don't detach it) and drops every run whose peak never comes within `PERFORMANCE_FLOOR_DB` (−30) of the take's loudest reading, wherever it sits: leading, in a mid-phrase rest, or after the last note. The unit is the **run**, not the reading: a run that reached performance level keeps every reading, decay tail included, so the re-articulation tiers see exactly the evidence they were tuned on (the corpus tracks real decays to −46 dB) and the fixture corpus is byte-identical. Relative, not absolute, because the mic runs with auto-gain off — absolute levels track the user's gain, while a bleed artefact scales with the monitor and the played notes do not (measured margins: phantoms peak at −41 dB, the corpus's softest real note ~15 dB under its take's loudest). Returns the input array itself when nothing is dropped; an all-quiet capture keeps its loudest run and scores as it always did.

### `entranceListeningStart(secondsToCallEnd): number`

When, on a capture's clock (0 is the arm instant), a reading can first be the player coming in: `secondsToCallEnd` (from `getSecondsToCallEnd`) plus `ENTRANCE_AFTER_CALL_SECONDS` (0.07), never under 0, and 0 with no call. Opening the capture and listening for the entrance were one event until 2026-12-19, a beat after the call's last note. The capture has opened earlier since (`getHandoffTicks`), and through speakers the call's last note is then the first thing the detector reads. On the 2026-12-22 Pent 1-3-5 Up take that reading began the take, the tail faded 0.3 s later, the 2 s silence limit ended the take at 2.3 s, and the player, who came in a bar later (2.4 s at 100 BPM), was not in the recording; it was saved 1 of 3, the note "hit" being the call's own. In the 650 takes before the change the player answers a bar later after 237 of the 524 calls that run to within a beat and a half of their bar line. The capture keeps its early start; the entrance is listened for from the instant it was before. 0.07 s is the median time the window took to open after the call was over in the 651 takes saved before 2026-12-19 (0.051–0.127 s). A player already playing at that instant begins the take with the next reading and loses nothing from the recording; the take's time is then counted from up to a beat after the entrance. The same instant is `listenFrom` in `listeningDeadline(readings, allowedSeconds, listenFrom)` and in `startListeningTimer(firstTime, allowedSeconds, finish, { listenFrom, silenceSeconds })` (listening-timer.ts; `silenceSeconds` comes from `silenceLimitSeconds(barSeconds)`: two seconds, or one bar where a bar is longer, since 2026-12-21, so that after a call that runs to its bar line a bar's rest after a faint trace of the band does not end the take; after a call that ends a beat or more before its bar line the entrance is listened for sooner, and a trace at that first instant can still leave an answer a bar later a tenth of a second or more late): readings before it take no part in timing the take, because the call's tail is the capture's first reading and sits inside the 30 dB floor on a quieter take, where it would anchor the count at the arm instant. An answer that starts and stops before the instant begins no take; the page goes on waiting, and the fragment is in the take that begins when the player plays again.

### `diagnosticsReplayFrame(source, raw): TrimmedCapture`

The frame /diagnostics replays a saved recording in — the one its own scoring path segmented. `source` is the recording's `metadata.source`; `raw` is a `ReplayResult`. Since 2026-12-21 its one caller is `readTake` (`take-score.ts`), so the Ear Training live pass, the worker's replay and /diagnostics all frame a take here.

`lib/diagnostics/recording-export.ts` is the one builder of the corpus pair every investigation starts from: `replayRecording(full, ctx?, selectedInstrumentId?)` (replay in this frame, bleed-matched as the take was scored and under the take's own instrument's harmonic-lock bands, `RecordingReplay`; it still replays on the page with `replaySamples`, and since 2026-12-21 it frames, bleed-matches and segments the result through `readTake`; it passes no `instrument`, as before, so a note under the horn stays in the list as evidence), `recordingInstrument(metadata, selectedId)` (the instrument stored with the take, `source: 'recording'`, else the selected one, `source: 'selected'`, else null), `buildDiagnosticsPayload(rec, replay, { instrument, phrase?, flag? })` (the JSON — it names the instrument the replay used, `replay.instrument`, with `context.instrumentSource` saying whether the take stored it or the selection supplied it; the `instrument` option is a label for a replay that knew none; `phrase` is the Phrase the session played and `flag` the admin's `{ note, flaggedAt }`, both null from /diagnostics; `scoreTiming` is the take's saved time-to-score record from `score-timing.ts`, null on takes before 2026-12-21), `replay.toWav()` (original microphone WAV bytes, or the same decoded legacy channel used for replay), `fixtureBaseName(timestamp, phraseName)` (`<date>-<slug>`) and `triggerDownload`. /diagnostics' two download buttons and /progress' admin **Flag Scoring Error** button both call it.

| `source` | Trim + gate | Duration | Why |
|---|---|---|---|
| `'ear-training'` | `trimToPerformance`, weak readings included | `raw.duration` (the recording's, for a replay), less the trim | what the authoritative replay of the microphone capture segments |
| `'lick-practice'` | none, `offset` 0, no `notches` | `durationThroughLastReading(readings)` | the close path segments its window untrimmed and ungated, scores its live frames and never held the samples, and has no rescore |
| none (no metadata) | none, `offset` 0 | the blob's | such a record predates pre-arming, so it is an ear-training take the trim would not move |

Trimming a lick-practice take on the panel moved every time and let the gate and pre-roll change its segmentation whenever the first note landed more than `PERFORMANCE_PREROLL_SECONDS` into the window; the blob's length stretched its last note's segment to wherever the recorder stopped. The panel adds `offset` to the stored `transportSeconds` to rebuild the click grid, and the diagnostic JSON export stamps `offset` as `audio.captureTrimSeconds` and the duration as `audio.duration`. The export's `context.transportSeconds` is that sum already (stored stamp + `offset`): a test replaying the export hands it to `getMetronomeBleedOnsets` as it is and must NOT add the trim again (doing so shifts the grid by trim mod beat — the 2026-09/10 "grid drift"). For a lick-practice take they are 0 and the through-last-reading duration, so a fixture test replays that take's WAV untrimmed over that duration.

### `durationThroughLastReading(readings): number`

The duration a live capture is segmented over: the last reading's time plus `LAST_READING_TAIL_SECONDS` (0.1), or 0 with no readings. Not the phrase length — the player comes in late by their reaction time, so the final note can land after the phrase end — and not the blob's length, which runs to wherever the window closed. Ear training's live path and lick practice's close path both use it, and so does `diagnosticsReplayFrame` for lick-practice recordings.

### `rebaseToAnchor(readings, workletOnsets, anchorOffset, tolerance?): RebasedCapture`

For **scheduled** entrances (record-a-lick — the entrance is the bar-3 downbeat, known in advance). The detectors run from the top of the count-in; once the take ends, this discards the count-in and re-origins everything on the anchor. No reaction time means no preroll — instead `ANCHOR_EARLY_TOLERANCE_SECONDS` (0.15) keeps events slightly **before** the anchor, because an attack played exactly on the downbeat starts sounding before either detector can report it. The tolerance sits above attack-transient scale (~50–80 ms) and below one beat at 240 BPM (250 ms), so the previous count-in click never survives. Events inside the tolerance come out at slightly negative times on purpose; the quantizer clamps them to beat 0. `anchorOffset` is the entrance in the capture's own timebase — the context time Tone hands the bar-3 `transport.schedule` callback (the audible downbeat, not the ~0.1 s-early callback time) minus the detectors' shared epoch. Returns `{ readings, workletOnsets }`.

---

## capture-timing.ts

Diagnostic instrumentation for where a recording starts on the audio clock, and therefore how far the click grid built from the capture's transport stamp sits from the recorded clicks. It settled a month-long question (2026-10-03): the recording starts at the arm instant, give or take the MediaRecorder's start delay (0–26 ms measured), and the grid runs early by Tone's 0.1 s lookahead less that delay. An earlier "0.25–0.40 s drift" was a measurement error — the capture trim added twice to the exported stamp. Nothing in scoring reads this module.

Each saved take carries a `CaptureTiming` block in `RecordingMetadata.captureTiming` (ear training and lick practice, recordings from 2026-09-17 on):

- `arm`: the arm instant on every clock — `AudioContext.currentTime` (the live detectors' t=0), `performance.now()`, the stamped `transportSeconds` and the lookahead-free `transportSecondsAtContextTime`, `lookAhead`, sample rate, the live analyser window, `baseLatency` / `outputLatency` and `getOutputTimestamp()` where the browser exposes them (read through Tone's context wrapper to the native context).
- `entrance` (Ear Training takes from 2026-12-22): `listenFrom`, from when a reading could begin the take (`entranceListeningStart`), and `heardAt`, the time of the reading that did, both in seconds from the arm instant. A take with `heardAt` equal to the first live reading's time and readings at a fraction of the later level began on something that was not the player.
- `recorder`: the MediaRecorder's `start()` call and its `start` event, each on both clocks (`RecorderHandle.timing()`).
- `liveOnsets` / `liveReadings`: the live worklet onsets and the live pitch readings as `[time, midiFloat, rms]`, seconds from the arm instant, stamped at the analyser window's END.

### `snapshotArmTiming(ctx, transportSeconds, transportClock, analyserFftSize, performanceNowMs): ArmTiming`

Call in the same synchronous block that stamps `transportSeconds` and resets the live detectors. Fields a browser does not expose are recorded as `null`.

### `buildCaptureTiming({ arm, entrance?, recorder, liveOnsets, liveReadings }): CaptureTiming`

Assembles the saved block, compacting live readings.

### `estimateBlobStartOffset(liveReadings, liveWindowSeconds, replayReadings, replayWindowSeconds): BlobStartEstimate | null`

Where the recording's first sample sits relative to the arm instant, measured by sliding the live readings over the recording's UNTRIMMED replay (1 ms steps, ±1 s). A live frame and a replayed frame analysed the same audio when their window centres coincide; the replayed pitch is interpolated between adjacent frames on one pitch class, and the score is the octave-blind pitch distance. A pitch contour is not periodic, so unlike the clicks this has no one-beat ambiguity. Returns `null` with fewer than 20 frames, fewer than two pitch classes held ≥ 5 frames (a held note matches at any lag), or no lag where the streams agree (mean error > 0.5 st). Accurate to a few milliseconds on real audio (pinned on the 2026-09-18 take replayed from two starting samples).

### `predictedGridError(arm, blobStartOffset, tempo)` · `describeCaptureAlignment(timing, replayReadings, replayWindowSeconds, tempo): CaptureAlignment`

The grid error the measured offset implies, observed − predicted: `transportSeconds − transportSecondsAtContextTime − blobStartOffset`, plus the same folded into one beat (`modBeat`, the figure a click survey measures). `describeCaptureAlignment` bundles it with the stamp lead and the recorder's start-call and start-event delays from the arm instant; /diagnostics shows it on the replay panel ("Capture timing") and exports it as `captureAlignment` beside the raw `captureTiming`.

---

## record-transcription.ts

The record-a-lick transcription tail, extracted from `/licks/record` so the whole pipeline is one pure, Node-testable function. The page owns audio plumbing and UI state; this owns everything from raw capture to `Phrase`.

### `transcribeTake({ readings, weakReadings?, workletOnsets, notches?, anchorOffset, tempo }): Phrase | null`

`notches` are the replay's sample-level notches (`level-notch.ts`); the recorder's worker passes them, rebased onto the entrance with the readings. Those marked `upper` are dropped here: the recorder reads the level's notches alone.

Rebases the raw capture onto the scheduled entrance (`rebaseToAnchor`), computes the take duration (guarded to ≥ 0 — the rebase keeps readings down to −tolerance), then runs the SAME segmentation pipeline as ear training: `resolveOnsets` → `findReArticulations` → `segmentNotes`, with `getMetronomeBleedOnsets` over the take as bleed evidence at a transport offset of `RECORD_COUNT_IN_BEATS` (8 — the two woodblock bars). The kit clicks through the whole take, so dropping that grid restores phantom splits. It then quantizes in 4/4 and normalizes to concert C (`inferRecorderKey` → shift, `key: 'C'`) with `calculateDifficulty` stamped. Returns `null` when no readings survive the anchor or nothing survives segmentation — the page returns to idle. The phrase comes back with an empty `name` and `id`; the page assigns the name, and the id is stamped when the lick is saved (`saveUserLick`).

---

## Recorder capture and review

The recorder captures mono microphone PCM on the native audio clock. Its capture window includes 250 ms of pre-roll and is capped at eight bars plus an analysis tail. When recording stops, a worker replays those samples through the pitch and onset detectors. If continuous capture or replay is unavailable, the page transcribes the live readings. Original audio is available locally for review when PCM capture succeeds.

`transcribeTakeWithKey` returns the performed notes, inferred key, recovered passing notes, and omitted-boundary times and reasons. The review chart and notation playback use the performed register. A musician can choose the written key, place the first attack on a beat or offbeat, and change the ending length. Each adjustment is used for staff review, playback, editor and save. “Review in editor” passes the performed concert pitches and selected key unchanged; the editor displays them in instrument pitch and saves that register. “Save to Book” on the recorder converts the reviewed notes to concert C.

The automatic tonic guess scores each candidate against the phrase’s pitch classes and ending. A leading-tone resolution with a minor third and lowered sixth also allows a harmonic-minor reading. An isolated high note is lowered by an octave only when its lower fundamental and odd harmonics persist across multiple pitched PCM windows.

## pitch-detector.ts

Pitch detection using [Pitchy](https://github.com/ianprime0509/pitchy) (McLeod Pitch Method).

### `PitchReading` interface

```typescript
interface PitchReading {
  midiFloat: number;     // Fractional MIDI note number
  midi: number;          // Nearest integer MIDI note
  cents: number;         // Deviation from nearest note (-50 to +50)
  clarity: number;       // Detection confidence (0-1)
  time: number;          // Seconds from recording start
  frequency: number;     // Raw Hz
  rms: number;           // RMS amplitude of the whole analysis window
  hfRms?: number;        // RMS of the first-difference high-pass; high-frequency-energy proxy
  rmsMin?: number;       // Minimum short-window RMS (~11.6 ms sub-windows) inside the window
  bandRmsMin?: number;   // rmsMin on a 250-5000 Hz band-passed copy — the INSTRUMENT band
  upperRms?: number;     // RMS of the window's 1.5-5 kHz band — the level of the upper partials
  shapeBreak?: number;   // Lowest short-time period-to-period waveform similarity (0-1)
  shapeBreakAt?: number; // Offset from `time` to the shapeBreak minimum (~3 ms precision)
  brightness?: number;   // dB share of the harmonic energy under 2 kHz carried from 600 Hz up
  brightnessLift?: number;   // Largest brightness rise (dB) across ~40 ms over a span whose level dips
  brightnessLiftAt?: number; // Offset from `time` to that span's midpoint
  analysisWindowSeconds?: number; // Actual buffer length / sample rate; legacy exports omit it
  warmup?: boolean;      // Captured during the octave-stabilizer warmup window
  octaveUp?: boolean;    // Frame's spectrum looks like a 2nd-harmonic (octave-up) lock
  maskedOddRank?: number; // (3f + 5f) / (2f + 4f) magnitudes for an ambiguous octave-low pick
  twelfthUp?: boolean;   // Frame's spectrum looks like a 3rd-harmonic (twelfth-up) lock
  weak?: true;           // Sub-threshold frame (clarity in [WEAK_CLARITY_FLOOR, threshold)) — side channel only
  finePitch?: number[];  // Fractional MIDI of the window's newest 23 ms sub-windows, oldest first; 0 = unclear
  fineLevel?: number[];  // RMS of each of those sub-windows
  fineStep?: number;     // Seconds between two sub-window centres
}
```

> The `PitchReading` interface is defined in `pitch-frame.ts` (shared by the live rAF path and the offline replay path) and re-exported from `pitch-detector.ts`.

A **weak** reading is a frame whose clarity sits in [`WEAK_CLARITY_FLOOR` (0.5), threshold). Detectors never mix them into the confident stream: they come back on a side channel (`getWeakReadings()`, `ReplayResult.weakReadings`) whose only consumer is the ghost-note pass (`findGhostNotes`). A weak reading bypasses the octave stabilizer — `midi`/`midiFloat` are the raw pick after subharmonic correction — and carries only `rms`, `hfRms`, `rmsMin` and the fine track (`finePitch`, `fineLevel`, `fineStep`) of the optional fields.

Every optional field is optional **for replay compatibility**: readings restored from diagnostic JSON written before the field existed simply skip the segmenter pass that consumes it (`hfRms` pre-2026-06-25, `rmsMin` pre-2026-07-25, `shapeBreak`/`shapeBreakAt` pre-2026-07-30, `bandRmsMin` pre-2026-08-01, `brightness`/`brightnessLift`/`brightnessLiftAt` pre-2026-10-17, `upperRms` pre-2026-12-12, `finePitch`/`fineLevel`/`fineStep` pre-2026-12-19). Never make one required without a migration.

The envelope/timbre fields exist because the re-articulation tiers each need a *different* kind of evidence — see [note-segmenter.ts](#note-segmenterts) below:

| Field | Measures | Sees |
|---|---|---|
| `rms` | Whole ~93 ms window | Gross envelope motion |
| `rmsMin` | Sliding ~11.6 ms sub-windows | A 20–30 ms tongue stop the window average smooths away |
| `bandRmsMin` | Same, on 250–5000 Hz only | An envelope dip a metronome click would otherwise fill in — the ride is high-passed at 8 kHz, the hi-hat at 6 kHz, and the kick's body sits under 250 Hz, so a bare cymbal measures ~25 dB down against a horn |
| `hfRms` | First-difference high-pass | A brightness burst from a light tongue that never dips the envelope |
| `shapeBreak` | Period-to-period waveform similarity | A legato tongue that produces *no* energy evidence at all — only a reed reset |
| `brightness` / `brightnessLift` | The harmonic series under 2 kHz split at 600 Hz, on the whole window and on ~23 ms sub-windows | A legato tongue whose reset is too gradual for period-to-period shape: the tone comes back brighter across a small level notch and stays brighter |
| `upperRms` | The whole window's 1.5–5 kHz band, with no reference to the pitch pick | A tongue that rests on the reed without stopping the note: the upper partials fall away and come back while the fundamental, which carries every level measure above, holds |
| `finePitch` / `fineLevel` | The window's newest 2944 samples, as seven 23 ms sub-windows 7 ms apart, each read for pitch by itself (fine-pitch.ts) | A note shorter than the 93 ms window, which every frame blends with its neighbours: where the sub-windows stand still on a pitch the frames found no note for, the note is added |

`FrameOptions.windowAnchor` (`'start' | 'end'`, default `'start'`) exists for the in-window offsets `shapeBreakAt` and `brightnessLiftAt`: replay timestamps a reading at its window start, the live rAF path at its end, and both are emitted such that `time + offset` is the event in either path's own time base (negative under the end anchor).

`detectFrame` also records `analysisWindowSeconds` from the buffer length and sample rate. The timbre persistence gate uses that duration to select windows wholly before and after a switch in either time base, including 48 kHz captures. Saved readings without it retain the legacy `4096 / 44100` second fallback.

### `PitchDetectorHandle` interface

```typescript
interface PitchDetectorHandle {
  start: () => void;
  stop: () => void;
  getReadings: () => PitchReading[];
  getWeakReadings: () => PitchReading[];  // Sub-threshold frames, in time order — never mixed into getReadings()
  clear: () => void;                      // Empties both streams (start() does too)
  getFrameStats: () => { frames: number; seconds: number };  // Frames read since start(), with or without a pitch, and the capture time of the last one
  resetOctaveStateAt: (time: number) => void;  // Queue an octave-stabilizer reset for the next rAF tick (onset plumbing warms up each note independently)
}
```

### `createPitchDetector(analyser, onPitch): Promise<PitchDetectorHandle>`

Create a pitch detector bound to an `AnalyserNode`.

| Parameter | Type | Description |
|---|---|---|
| `analyser` | `AnalyserNode` | From mic capture |
| `onPitch` | `(reading: PitchReading \| null, rawClarity: number) => void` | Callback on each frame |

**Detection parameters:**
- Runs at ~60fps via `requestAnimationFrame`; the per-frame math is `detectFrame` in `pitch-frame.ts` (below), shared with the offline replay path
- Clarity threshold: `DEFAULT_CLARITY_THRESHOLD = 0.80`; frames from `WEAK_CLARITY_FLOOR` (0.5) up to it are kept as weak readings
- Frequency range: `DEFAULT_MIN_FREQUENCY`–`DEFAULT_MAX_FREQUENCY`, `80–1200 Hz`
- MIDI conversion: `12 * log2(freq / 440) + 69`

These constants live in `pitch-frame.ts`; `pitch-detector.ts` no longer re-exports them, so import them from there.

### `OCTAVE_CONFIRM_FRAMES: 3`

Exported from `pitch-frame.ts`: number of consecutive frames required before the detector commits to an octave change. Prevents flicker when the pitch is midway between octaves.

---

## pitch-frame.ts

The per-frame pitch math, shared by the live rAF loop (`pitch-detector.ts`) and the offline replay harness (`replay.ts`) so both produce identical readings from identical audio. Defines `PitchReading` (above).

### `detectFrame(buffer, time, detector, stabilizer, opts: FrameOptions): FrameResult`

One analyser window → `{ reading: PitchReading | null, rawClarity, weakReading? }` (`rawClarity` is always present, for UI meters; `reading` is null below the clarity threshold or out of range; `weakReading` is set, without touching the stabilizer, when an in-range frame's clarity is at least `WEAK_CLARITY_FLOOR` (0.5) but under the threshold — the 2026-09-16 ghosted Cs read 0.54–0.76, the same take's click bursts and breath noise 0.35–0.49). Runs Pitchy, lifts an octave-down subharmonic pick with `correctSubharmonic` before the frequency enters the MIDI stream, measures the envelope/timbre fields (`rms`, `rmsMin`, `bandRmsMin`, `hfRms`, `shapeBreak`), applies the octave stabilizer, measures `brightness`/`brightnessLift` on the partials of the pitch the frame reports after it (pass `null` to skip it), and flags `twelfthUp` only on a frame neither the subharmonic correction nor the stabilizer moved, `octaveUp` only on a frame the stabilizer did not move — a pick the subharmonic correction doubled may carry it, because the correction doubles on weak 3rd/5th partials alone and the octave-up series test is the fuller evidence (2026-10-24 Slow Climb to the Third: 12 of the E3's frames picked at 164.5 Hz and doubled to E4). `FrameOptions` is `{ sampleRate, clarityThreshold?, minFrequency?, maxFrequency?, windowAnchor? }`; the thresholds default to `DEFAULT_CLARITY_THRESHOLD` (0.80), `DEFAULT_MIN_FREQUENCY` (80) and `DEFAULT_MAX_FREQUENCY` (1200).

### `createOctaveStabilizer(confirmFrames?, warmupFrames?): OctaveStabilizer`

Suppresses McLeod subharmonic glitches. **Warmup:** the first `warmupFrames` (`WARMUP_FRAMES`, 5 — ~80 ms) confident readings pass through raw, flagged `warmup`, and the clarity-weighted mode (ties → most recent) seeds the stable MIDI — the old first-frame lock latched onto the inharmonic partials of a reed attack. **Steady state:** an octave-only jump (±12/±24) must persist `confirmFrames` (`OCTAVE_CONFIRM_FRAMES`, 3) frames before it is accepted; any other change is accepted at once. `OctaveStabilizer` is `{ process(rawMidi, clarity): StabilizerResult; reset() }`, with `StabilizerResult = { midi, warmup }`. The confirm inertia means a reported octave change lands a frame or two late — the segmenter's octave-respell rule accounts for it.

### Spectral predicates — `goertzelMagnitude`, `correctSubharmonic`, `isOctaveUpLock`, `isTwelfthUpLock`, `measureShapeBreak`, `measureTimbre`, `measureUpperBandRms`

| Function | Purpose |
|---|---|
| `goertzelMagnitude(buffer, frequency, sampleRate)` | Magnitude at one frequency over a Hann-windowed buffer — O(n), allocation-free, far cheaper than an FFT when only a few bins are needed |
| `correctSubharmonic(buffer, frequency, sampleRate)` | Doubles the frequency when it is an octave-down subharmonic: the fundamental bin is empty against the octave above AND the odd harmonics (3f, 5f) are weak — a genuine low note that masks its own fundamental still has full-rank odd harmonics. A correction, applied in place |
| `isOctaveUpLock(buffer, frequency, sampleRate, band?)` | Whether the frame looks like a 2nd-harmonic lock of g = f/2, inside `band` (default `DEFAULT_HARMONIC_LOCK_BANDS.octaveUp`, 160–1020 Hz; `detectFrame` passes `FrameOptions.lockBands`, which every scoring path fills from `harmonicLockBandsFor(instrument)` in `audio/harmonic-lock-bands.ts`: a saxophone's octave band is twice its lower register, 202–508 Hz on tenor, 269–679 Hz on alto, 403–1017 Hz on soprano, and its twelfth band starts at three times its lowest note; an instrument with no `mechanicalFloor` keeps the defaults): energy at the odd half-multiples 1.5f / 2.5f (g's 3rd/5th harmonics) ≥ 0.12 of f + 2f up to 500 Hz and ≥ 0.08 above it — the ceiling was 370 Hz until 2026-11-02, when the Root–Flat Third Ab3 locked onto its 416 Hz partial, and 500 Hz, the 2nd harmonic of the tenor's lower-register top, until 2026-12-16, when a soprano Ab4 was saved as Ab5 on two takes (Reach for the High Cry); 1020 Hz is the 2nd harmonic of the soprano's lower-register top, concert B4, half a semitone sharp. Across the corpus's 405 genuine frames reported in 370–587 Hz the 0.12 test passes no note on more than one uncorrected frame in three; above 500 Hz genuine frames read 0.068 at most (372 corpus frames and about 7000 of the soprano demo samples, to 1340 Hz) and the two locked Ab4s 0.087 and over on 63 of 66 — OR, below 370 Hz only, when those partials fade while the fundamental holds (2026-10-24 Slow Climb to the Third): g's odd series g + 3g + 5g ≥ 0.05 of f + 2f AND its mean ≥ 4× the mean of the half-series bins between them (1.5g … 4.5g), so broadband energy cannot fake it. The second test passed 51 of that take's 52 lock frames and all 84 of the Sixth–Octave Lift's, and never more than 26% of a genuine corpus note's frames; it stays under 370 Hz because an octave-key note leaks its fingering's first mode an octave down with no series of its own (the 2026-05-19 Octave–Flat-Seven Drop's genuine C5 at 526 Hz carries 0.13–0.16 of its partials at 263 Hz and would pass on 28 of 34 frames). Since 2026-12-19 a band may say how far up the series test reads, `band.seriesMaxFrequency`: `harmonicLockBandsFor` sets it to a saxophone's band ceiling, never over 510 Hz (`OCTAVE_UP_SERIES_MEASURED_MAX`, the tenor's), and with none the 370 Hz ceiling stands. Above 370 Hz the test asks more: the 3rd partial alone ≥ 0.02 of f + 2f, and the series ≥ 6× the half-series bins. A leaked first mode has no 3rd partial, and neither has the lower octave a tenor's written A5 carries at a soft attack, which a rank of 4 folded in two takes. Concert Ab3 on tenor reads at 415 Hz with its odd pair under 0.12 on most frames; on a private archive of 1,778 takes the vote folded 173 of 435 such stretches before and 378 after, with no genuine stretch newly folded among 1,482. Both tests first ask the note an octave down for a fundamental (since 2026-12-16): mag(g) ≥ 0.0135 of mag(2g) + mag(4g). A sound in the room at 1.5f over an empty f/2 flagged three frames of the Honeysuckle Rose Db4 and folded it to Db3; on every flagged frame of a run the vote folds, both corpora at five frame phases, the three runs with nothing under them read ≤ 0.0110 (15 frames) and the rest ≥ 0.0169 (1480 frames). A **predicate, not a correction** — an attack transient can fake it for a frame, so the decision is deferred to the segmenter, which acts only on a strong majority of a sub-segment's (`foldOctaveUpLocks`) or a note's (`mergeWholeNoteOctaveUpLocks`) frames |
| `isTwelfthUpLock(buffer, frequency, sampleRate, band?)` | Whether the frame looks like a 3rd-harmonic lock of a fundamental g = f/3, for 240–600 Hz only: g's other partials (g, 2g, 4g, 5g — non-harmonic bins for a real note at f) carry ≥ 0.2 of the f + 2f energy, AND at least 5× the half-series bins between them (1.5g … 4.5g), which no harmonic of g reaches — so broadband attack energy, which lifts both sets alike, cannot fake it. Measured on the 2026-10-17 Third Walks Back to Root lock (0.35–0.47 and 11–37×) against every corpus frame over the first ratio (≤ 3.2×). A predicate like `isOctaveUpLock`; the segmenter's `foldTwelfthUpLocks` acts on a strong majority of a sub-segment's frames |
| `measureShapeBreak(buffer, frequency, sampleRate)` | `{ value, offsetSeconds } \| null` — the lowest period-to-period waveform similarity inside the window ("did the reed restart?"), best lag searched within a tolerance so bends and vibrato can't fake a break. ~0.99 on a steady tone. `null` when the pitch is too low for enough scan positions |
| `measureTimbre(buffer, frequency, sampleRate)` | `{ brightness, lift, liftOffsetSeconds } \| null` — "did the reed restart brighter?": the window's `brightness` (dB share of the harmonic energy up to 2 kHz carried by the partials from 600 Hz, Hann-windowed Goertzel per partial), and `lift`, the largest brightness rise across 7 hops (~41 ms) of 1024-sample sub-windows among the spans whose harmonic level falls ≥ 0.5 dB below where it began (`null` when none does). `null` overall without a pitch, on silence, or from ~600 Hz up, where no partial sits on the lower side. Allocation-free; ~0.3 ms per frame at D3, ~0.5 ms at the 80 Hz floor — the cost of the shape scan |
| `measureUpperBandRms(buffer, sampleRate)` | `number \| null` — the RMS of the window's 1.5–5 kHz band (three cascaded 2-pole high-passes at 1.5 kHz, then `bandRmsMin`'s four low-passes at 5 kHz), with the first 128 samples dropped while the filters settle. A fundamental two octaves under the corner reads 80 dB down, so the level is the upper partials' alone, and it needs no pitch: a frame on a harmonic lock reads the same band. The cascades' skirts meet mid-band, so a partial there reads about 3 dB under its own RMS; the segmenter only compares the level with itself. `null` when the window is no longer than the settling block |

---

## onset-detector.ts

Main-thread coordinator for the AudioWorklet-based onset detector.

### `OnsetDetectorHandle` interface

```typescript
interface OnsetDetectorHandle {
  getOnsets: () => number[];   // Timestamps relative to recording start (seconds)
  clear: () => void;
  reset: (recordingStartTime: number) => void;
  dispose: () => void;
}
```

### `createOnsetDetector(context, source, onOnset?): Promise<OnsetDetectorHandle>`

Create and connect the onset detector worklet. The worklet is registered once per `AudioContext` lifetime.

| Parameter | Type | Description |
|---|---|---|
| `context` | `AudioContext` | Must be running |
| `source` | `MediaStreamAudioSourceNode` | From mic |
| `onOnset` | `(time: number) => void` | Optional callback on each onset |

### `handle.reset(recordingStartTime)`

Clear collected onsets and synchronize the timestamp reference with the pitch detector's recording start time. Must be called before each recording pass.

---

## onset-worklet.js

`AudioWorkletProcessor` running on the audio thread for low-latency onset detection. Deliberately plain JavaScript (not TypeScript): Vite loads it as a raw asset via `new URL('./onset-worklet.js', import.meta.url)` and does not transpile it, so it keeps its algorithm in sync with `onset-core.ts` without a build step.

**Algorithm (energy-based with HFC), at one block placement:**
1. Compute **High-Frequency Content**: `sum(|sample[i]| * (i + 1)) / N`
2. Maintain **EMA** with smoothing factor `0.85`
3. If `HFC / EMA > 3.0` and >= 60ms since that placement's last attack, it is an attack
4. Skip frames with energy below `0.001`
5. Allow EMA to settle for 5 frames

It runs at all 128 block placements at once, and an onset is posted when more than half of them have found an attack within 60 ms (see `onset-core.ts`). The processor builds its state with the context's `sampleRate` and hands the detector the time at the END of each render quantum (`currentTime + input.length / sampleRate`), so the posted time is that of the sample that completed the onset.

---

## onset-core.ts

The same algorithm as a pure TypeScript module, used by the offline replay harness (and mirrored by hand in the worklet; `onset-worklet.test.ts` compares the four functions token for token). Constants: `ENERGY_SMOOTHING` (0.85), `ONSET_THRESHOLD` (3.0), `MIN_ONSET_INTERVAL` (0.06 s), `SILENCE_THRESHOLD` (0.001), `SETTLE_FRAMES` (5), `SILENCE_DECAY` (0.95 — the EMA decays through silence so the next loud frame produces a large ratio; that is how silence → signal registers, and settling can complete through silence), `BLOCK_SIZE` (128) and `PLACEMENT_MAJORITY` (0.5).

### `createOnsetState(sampleRate): OnsetState` · `processOnsetFrame(input, state, currentTime): OnsetEvent | null`

`processOnsetFrame` takes the next samples (a render quantum of 128 in the worklet and in replay; any length up to 60 ms gives the same onsets), mutates `state`, and returns `{ onset: true, time }` when they complete an onset. `currentTime` is the time at the END of `input`, and the event's time is that of the sample at which the onset was completed.

Since 2026-12-17 the detector runs at every block placement at once. A block is shorter than a cycle of most notes, so one placement's level swings on a steady tone, and whether a swell reached the threshold depended on where the blocks started (55 of 371 onsets in the recording corpora were found at some frame phases only). `OnsetState` holds the last 128 samples with their running sums, 128 `PlacementState`s (`{ smoothedEnergy, lastOnsetSample, frameCount }`, the single detector's whole state), the sample each placement last found an attack on, and the sample of the last onset. Outside the `MIN_ONSET_INTERVAL` after an onset, an onset is declared when more than `PLACEMENT_MAJORITY` of the placements have found an attack within the last `MIN_ONSET_INTERVAL`. The detector's clock is its count of samples (`seen`), so no comparison depends on rounding.

### `createPlacementState(): PlacementState` · `judgePlacementBlock(energy, hfc, state, sample, interval): boolean`

One block at one placement, from the block's mean s² and its HFC: the detector as it stood before it ran at every placement. `sample` is the count of the block's last sample and `interval` the cooldown in samples. Returns whether the block is an attack at that placement.

---

## note-segmenter.ts

Combines pitch readings and onset timestamps into `DetectedNote[]`.

### `validateOnsets(onsets, readings, window?): number[]`

Filter raw onset timestamps to only those confirmed by a pitch reading within a short window.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `onsets` | `number[]` | — | Raw onset timestamps (seconds, relative to recording start) |
| `readings` | `PitchReading[]` | — | Pitch readings, sorted by time |
| `window` | `number` | `0.15` | Max time after onset to look for a pitch reading (seconds) |

An onset is dropped if no pitch reading falls within `[onset, onset + window]`. This rejects false positives from metronome bleed and other percussive environmental noise that don't produce pitched content.

**The reading must be the onset's own.** A reading vouches for an onset only if its whole analyser window ends before the NEXT onset — the scan stops at `min(onset + window, nextOnset − ANALYSER_WINDOW_SECONDS)`, where `ANALYSER_WINDOW_SECONDS` (module-internal) is `4096 / 44100` ≈ 0.093 s, the longer of the two sample rates so a reading is never credited to an onset it could not have heard. Reference: the 2026-09-09 blue-note-drop take — a pre-armed capture holds the downbeat click the player enters on, the worklet fired on that click 135 ms ahead of the A3, and the A3's own first reading validated it, cutting a 177 ms phantom head off the note (a correct take saved as 2 of 3). A click produces no pitched window of its own; only borrowing the note's could keep it.

### `segmentNotes(readings, onsets, recordingDuration, minNoteDuration?, onsetGuard?, minReadings?, workletOnsets?, bleedOnsets?, articulationOnsets?, weakReadings?): DetectedNote[]`

All parameters are positional (there is no `options` bag).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `readings` | `PitchReading[]` | — | Pitch readings, sorted by time |
| `onsets` | `number[]` | — | Resolved onset timestamps (seconds, sorted). Pass `resolveOnsets(...)` output, not raw worklet onsets. |
| `recordingDuration` | `number` | — | Total recording duration (seconds) |
| `minNoteDuration` | `number` | `0.05` | Minimum note duration to keep |
| `onsetGuard` | `number` | `0.08` | Seconds after a segment start during which FFT-tainted readings from the previous note (frames still reading its MIDI) are skipped |
| `minReadings` | `number` | `3` | Readings needed for the full pitch vote; a segment with fewer (but ≥ 2) falls back to its clearest reading |
| `workletOnsets` | `number[]?` | — | Raw AudioWorklet onset times. Used by the same-pitch consolidation pass to tell artifact splits apart from real re-articulations. |
| `bleedOnsets` | `number[]?` | — | Timestamps of scheduled audible events. The scored surfaces (ear training, lick practice, tune-practice windows) supply `resolveBleedEvidence(...)` (see `bleed-evidence.ts`): backing-track transient onsets when backing is enabled and a schedule exists (the metronome is count-in only under backing), else the metronome click grid via `getMetronomeBleedOnsets(...)` when the metronome is enabled, else `undefined`. Record-a-lick always passes the metronome grid (the kit clicks through the whole take); /diagnostics re-derives it from the stored recording metadata; tune practice's live freestyle scan passes none (pitch-derived onsets only). **No call site passes demo- or melody-playback events**. Worklet onsets landing inside the 50–200 ms speaker→mic bleed window after one of these are not counted as attack evidence during `mergeSamePitchWithoutAttack`, so an artifact split a click or backing hit caused gets collapsed back into one note. These timestamps don't drop any onsets pre-segmentation — segmentation uses `onsets` as given. |
| `articulationOnsets` | `number[]?` | — | Articulation onset times used by the re-articulation detector. |
| `weakReadings` | `PitchReading[]?` | — | The capture's sub-threshold frames, same time base as `readings`. When supplied, ghosted notes recovered from them (`findGhostNotes`) are carved into the result as the last step. Ear training (live and rescore), lick practice, tune-practice scored windows and /diagnostics pass them; record-a-lick recovers recorder-length ghost notes separately after segmentation. The tune-practice freestyle scan omits weak readings. |

**Algorithm:**
1. Use the resolved `onsets` as segment boundaries (no pre-segmentation drop; bleed-window suppression happens in the cleanup phase below). If there are no onsets, all readings form one note.
2. For each segment, skip readings inside `onsetGuard` — but only when the boundary IS an amplitude onset (worklet or articulation); a pitch-derived boundary already starts where the readings show the new pitch, and guarding it ate the frames that define the note (2026-07-25 root-frame). Even then only frames reading the PREVIOUS note's MIDI are skipped — a frame on another pitch is the new note, and may be all of it (the 2026-09-16 A3: five frames, all inside the window, before the downbeat kick blanked tracking). Split on durable pitch changes (legato): `PITCH_CHANGE_MIN_HOLD` (3) frames in a row on one MIDI that stay within `PITCH_HOLD_SPAN` (0.4 st) of each other (`holdsPitch`, since 2026-12-16). A slur crosses the semitone between its notes in about three frames, moving 0.57–0.93 st, and used to become a 50 ms note of that semitone at some frame phases; a run that moves more is tested again as each frame arrives, so a note that scoops in still starts where its run started and a fall establishes nothing until it stops. A reading gap inside a sub-segment splits it only when the pitch comes back after the hole (the reading after the first one is on it too): the first window after a hole in a slur can still read the note being left. Before that, `settleBoundaryRuns` gives a pitch held ON a rounding boundary one MIDI (since 2026-12-16): three or more confident frames in a row, no step over 0.05 s, each within 0.15 st of one boundary, that hold both MIDI numbers with no frame in a three-in-a-row streak that runs on past the run's ends (since 2026-12-19 a streak wholly inside a run shorter than `MIN_DURABLE_SUB_DURATION` is rounding, not a pitch held: the Sharp 9 Flat 9 Dom C between a D and a B read 60.39–60.58 on every frame, 61 · 61 · 60 · 60 · 61 · 61 · 61 · 60 at two frame phases of five, and was saved as a C# from its fifth frame), after an established note that is neither of the two semitones nor an octave, a twelfth or two octaves from either. The run takes the semitone farther from the note it left; only `midi` and `cents` move. Reference: the Honeysuckle Rose Db4, slurred from an Eb4 and as long as the analyser window, read 62 · 61 · 61 · 62 · 62 live and was never a note (3 of 5, 0.671); the same WAV lost it at 10 of 21 frame phases. First fold a sub-segment that is a **twelfth-up (3rd-harmonic) lock** — ≥ 60% of at least 3 confident frames flagged `twelfthUp` — a twelfth down onto its fundamental (`foldTwelfthUpLocks`, only the frames on the locked pitch move; raw `frequency` is kept), so a mid-note lock reads its neighbours' pitch and the same-MIDI merge below reunites the three: the 2026-10-17 Third Walks Back to Root final D3, whose 440 Hz partial took the pick for 19 frames as the note swelled and came out D3 · A4 · D3 with two charged extras (0.657 "fair"); no octave pass reaches a 19-semitone neighbour. Fold an **octave-up (2nd-harmonic) lock** sub-segment the same way (`foldOctaveUpLocks`, ≥ 60% of at least 3 confident frames flagged `octaveUp`, since 2026-11-02): the Root–Flat Third Ab3 read its 416 Hz partial for its first 0.2 s and its whole decay and its own fundamental, at clarity 1.00, between, so the subs were Ab4 · Ab3 · Ab4 — the lock held half the note, under pass 8's majority, and the sandwich rule took the two outer locks as the note (saved 1 of 2, 0.675). Neither fold takes a note's release for a second lock (`isLockRelease`, since 2026-12-19, in `foldLockSubs` and in the stream's `foldLockRuns`): frames that follow a folded piece within 0.05 s, report the pitch it was folded onto, hold fewer flagged frames than it did and never rise more than `TAIL_RISE_DB` over their first frame are that note read on its fundamental. The Sharp 9 Flat 9 Dom G#3 read 416 Hz and folded, then its last three or four frames read 208 Hz with two or three flagged, folded again, and as the segment's last piece stood as a G#2 for 0.6 s. Then fold a sub-segment one or two octaves from its neighbour (`isOctaveArtifactInterval`; two since 2026-12-16, for a pick at a quarter of the pitch) into it when it is shorter than 150 ms or ≥ 25% of its raw picks read the neighbour's pitch (both only into a neighbour longer in span, and never into a PRECEDING neighbour whose octave the stabilizer did not confirm: that sub is a crack and what follows it is the note), or — the **octave-cracked attack** — when the neighbour follows it, the stabilizer never confirmed its octave (fewer than `OCTAVE_CONFIRM_FRAMES`, 3, frames past warmup whose raw pick is its pitch; warmup frames are raw passthrough and the frames the confirm inertia holds after the raw pick has moved are not audio) and the raw pick sat in the neighbour's octave on more frames than in its own. Reference: the 2026-09-16 sharp-9-flat-9-dom first D, a tenor D4 whose attack spoke as D3 for ~110 ms before the octave vent took over, with no attack at the switch — 190 ms from the downbeat click's onset to the reported switch (past the 150 ms rule), two upper frames in nine (under 25%); replay emitted D3 @0.093 then D4 @0.283. The 25% rule folds the same crack when the head confirms at most one frame, which is how the 2026-08-11 curl-to-the-floor and blue-note-climb attacks were already folded. A slurred leap from a real lower note confirms it (a straight eighth at 129 BPM, ~9 frames past warmup). The crack rule counts frames, not span: a span credits the crack with the click lead-in and the inertia frames, and the live detector's window-end stamps lengthen a head sub by a whole analyser window. Warmup frames exist only after a stabilizer reset — at every worklet onset in replay, lick practice, record-a-lick and tune-practice windows, but only at the capture start in live ear training (whose authoritative rescore is a replay). Then pick the pitch by a clarity-weighted pitch-class vote with a nearest-octave tie-break (warmup frames down-weighted), median cents, average clarity. Drop segments shorter than `minNoteDuration` or made only of warmup frames — unless they hold a completed warmup window (`WARMUP_FRAMES`, 5) all on one MIDI, where the stabilizer's vote finished. The window is judged across the segment's run of consecutive warmup frames, not the sub-segment: the stabilizer counts only confident frames, so a stretch under the clarity threshold leaves the vote whole while the reading-gap split cuts it into short pieces (2026-10-28 little-cry: a breathy F's five warmup frames split 4 + 1, both dropped, the Ebs either side merged — 3 of 5). A window an onset cuts is still judged piece by piece; one with 2 to `minReadings − 1` readings takes its single clearest reading (clarity halved) rather than vanishing.
3. **Cross-segment octave collapse** — delete a sub-150 ms note one or two octaves from the longer note after it (an attack-subharmonic glitch that landed before the boundary). Two octaves count only when fewer than `OCTAVE_CONFIRM_FRAMES` (3) of the note's own frames picked its pitch, here and in `collapseOctaveArtifacts`; otherwise it is a leap and stays. Since 2026-12-16 the note is measured from its first reading, not from its onset: a reading-derived onset sits 50 ms ahead of the first frame after a hole, which put a six-frame fragment exactly on the 150 ms line at some frame phases (2026-07-25 Root Frame).
4. **Octave respell** — a sub-150 ms note exactly an octave from the longer note BEFORE it, whose octave the next note does not continue, takes that neighbour's octave (keeping its onset) when the raw frequencies across the sliver plus one analyser window past its end read the neighbour's fundamental on ≥ 25% of frames. A re-tongued G3 speaks on its 2nd harmonic for ~70 ms (2026-09-09 climb-to-five); a genuinely played G4 contains no 196 Hz, so a real leap stays as played.
5. **Sandwich rule** — a note ±12 from two same-MIDI neighbours merges with both into one note, whatever its duration (a stuck 2nd-harmonic stretch mid-sustain).
6. **`mergeSamePitchWithoutAttack`** — Collapse adjacent same-MIDI segments whose boundary has no `workletOnsets` entry within ±75 ms. A worklet onset that *does* sit inside the bleed window after a `bleedOnsets` event is treated as bleed, not attack, so the split collapses anyway. Catches clarity dropouts and detector wobble that split a single held note. **One note marked twice (2026-12-17):** two same-MIDI boundaries within `ANALYSER_WINDOW_SECONDS` (93 ms) of each other also collapse, attack or not, unless BOTH are the attack detector's. A frame holds the analyser window after its stamp, so a boundary read from frames (a re-articulation check, a change of pitch) can sit up to a window from the attack onset for the same note, and the piece between is no note: 2026-12-14 Cry on the Blue's clarity-check onset 81 ms ahead of the attack (a 78 ms third C5 at one frame phase of five), the 46 ms low G ahead of Blue Monk's G3, Pent Turn / Syncopated's doubled G. Neither mark is dropped, because either can be the true start (in the 2026-09-09 Climb to Five the attack detector is the late one); the piece joins the note after it. **Cracked attacks, by order (same day):** `isUnconfirmedOctaveCrack` in `collapseOctaveArtifacts`, and the unconfirmed-octave clause of `pickMidi`, also fold when the raw pick has sat on the other octave for `OCTAVE_CONFIRM_FRAMES` frames since it last sat on the unconfirmed one (`rawPicksSince`). They used to ask only that the other octave have MORE frames, and a crack about as long as its note (Climb Through the Blue: 80 ms and 90; Honeysuckle Rose in G: 110 and 100) tied or lost at one frame phase of five.
7. **`mergeOctaveBoundariesWithoutAttack`** — Collapse a stray upper-octave segment back into its neighbour when ≥ 3 of the segment's raw frames match the lower fundamental (McLeod octave-lock artifact).
8. **`mergeWholeNoteOctaveUpLocks`** — Drop a whole note an octave when a strong majority of its frames carry `octaveUp` (a 2nd-harmonic lock). Acted on at the note level, not the frame level, so a stray attack-transient frame on a genuine mid-register note is harmless. A lock that holds only a note's edges folded earlier, in step 2 (`foldOctaveUpLocks`); this pass counts only flags whose reported MIDI still matches the note, so it never drops a folded note a second octave.
9. **Ghost notes** (only with `weakReadings`) — each `findGhostNotes` result is carved out of the notes it overlaps: a note straddling it keeps its head and tail, a note starting inside it starts where the ghost ends, fragments under `minNoteDuration` are dropped. Last, so no merge pass reaches across a ghost.

Passes 6 and 7 run only when the caller supplies attack evidence (`workletOnsets` or `articulationOnsets`); without it only pass 8 runs. The two **boundary** merge passes are conservative: they require explicit absence-of-attack evidence at the boundary, so genuine same-pitch re-articulations are preserved. Pass 8 is not a boundary merge — it re-pitches a whole note on a majority of `octaveUp` frames and has no attack-evidence requirement.

### Merge passes — exported individually

| Function | Signature |
|---|---|
| `mergeSamePitchWithoutAttack` | `(notes, workletOnsets, window = 0.075, bleedOnsets?, articulationOnsets?) → DetectedNote[]` — cents and clarity of a merged note are duration-weighted, so a long sustain isn't overridden by a glitch fragment. Articulation onsets count as attack evidence without the bleed filter (they are pitch-derived, not subject to speaker→mic latency) |
| `mergeOctaveBoundariesWithoutAttack` | `(notes, readings, workletOnsets, window = 0.075, bleedOnsets?) → DetectedNote[]` — merges toward the LOWER octave only; sub-octave artifacts are vanishingly rare and handled within segments |
| `mergeWholeNoteOctaveUpLocks` | `(notes, readings) → DetectedNote[]` — ≥ 60% of at least 3 confident frames flagged `octaveUp` |

### `findGhostNotes(readings, weakReadings): DetectedNote[]`

Recovers **ghosted** notes — half-fingered, breathed rather than blown — that read under the clarity threshold for their whole length and so leave only a HOLE in the confident stream. Reference: the 2026-09-16 sharp-9-flat-9-dom take (Deep Practice), D C D C D C B A G# with the three off-beat Cs ghosted 9–12 dB under the Ds at clarity 0.54–0.76; every C vanished into the Ds and a correct take saved as 6 of 9. A hole between consecutive readings of `GHOST_MIN_HOLE` (0.075 s) to `GHOST_MAX_HOLE` (0.4 s) yields a ghost when its weak frames hold a **plateau**: at least `GHOST_MIN_FRAMES` (3) consecutive frames (≤ 0.04 s apart), folded into the line's register (a breathy ghost flips to its doubled period), all within `GHOST_PLATEAU_TOLERANCE` (±0.35 st) of their median. The plateau must sit `GHOST_MIN_FLANK_DISTANCE` (0.75 st, ignoring octave) or more from the confident note on each side and at `GHOST_MIN_LEVEL` (−20 dB) or more of the louder of them. Up to `GHOST_MAX_ABSORBED` (2) confident frames within `GHOST_ABSORB_TOLERANCE` (0.5 st) of the plateau are the ghost's own (the reference's third C cleared the threshold on one frame); a longer run is the next note itself, and no ghost is emitted. The ghost runs from its first frame (or first absorbed frame) to the next note's first reading. Its pitch is the plateau median, **kept as measured** — `midi` the nearest semitone, `cents` the rest — and the note carries `ghost: true` (shown on /diagnostics). The scorer judges it like any other note: the reference take's first two Cs measure C + 70 and + 62 cents, round to C#, and score as wrong notes; the third (+ 43) is a C. Replayed across the 34 fixture takes, only the three ghosted Cs qualify; every other hole's plateau sits within 0.72 st of a neighbour (pinned per fixture in `pitch-replay.test.ts`).

**Three rules against the frame phase (2026-12-17).** (1) The hole runs between NOTES: a confident reading in a run of at most `GHOST_MAX_ABSORBED` (`strayConfidentFrames`) is a frame of the hole, read beside the weak ones. A ghost's frame that clears the clarity line used to end the hole there, and the plateau behind it was measured against the ghost itself (Sharp 9 Flat 9 Dom's second C, lost at two frame phases of five). A stray frame gives no octave: the plateau still folds toward the line's register (the recorder's Basis of Everything has an Ab3 whose confident frames read Ab4). (2) Each flank's pitch is `flankPitch`, the median of its `GHOST_FLANK_FRAMES` (3) readings nearest the hole, rounded; one reading was the D's attack on its way up, 61.38, a C#. (3) A plateau whose pitch AS PICKED sits within `GHOST_PLATEAU_TOLERANCE` of a flank plus `THIRD_HARMONIC_SEMITONES` (19.02) is that flank read on its third harmonic, not a ghost (Third Walks Back to Root: 441 Hz over a D3, a 67 ms "A2" at one phase of five); `isTwelfthUpLock` cannot flag those frames, because the next note fills the bins it reads as empty. The rules also recover played notes of one or two confident frames (Locrian Descent's A3 at four phases of five, where it was two). On and off across both corpora × five phases × both clocks × trimmed/untrimmed × worklet onsets/none (3120 replays): 112 differ, in seven takes, each by one of those notes gained or the false ghost lost.

**Every plateau of a hole (2026-12-18).** `findGhostPlateaus` offers the hole's plateaus longest first: the longest of all its frames, then the longest of the frames before it and after it, and so on, so no two share a frame. The first that passes every gate above is the ghost (still one to a hole). Until then only the longest was judged: on 2026-12-18 Honeysuckle Rose (lick practice) that was the Bb3 dying away through six weak frames, refused as the Bb itself, and a soft D3 of two confident frames and two weak ones behind it was never looked at. A refused plateau is refused whole; its pieces are not offered, which keeps the far end of a glide from reading as a ghost.

**Neighbour dips (2026-12-19).** `findNeighbourDips` reads a hole between two stretches of ONE note without asking a plateau. Reference: the 2026-12-19 Sharp 9 Flat 9 Dom take (lick practice, 148 BPM), whose first two ghosted Cs last about 100 ms from leaving the D to being back on it, as long as the analyser window. Every frame of them also holds a D, so they read as a V: weak frames going down, two to four frames at 60.7–61.4 (the samples say 60.5–60.6), the climb back. The pitch-change rule asks three frames that hold a pitch and these slide (60.86 · 60.92 · 61.34 on the saved take) or are two; the plateau rule asks a plateau. The Ds joined across the dip: saved 5 of 9 with a 0.74 s D, and 6, 2, 5, 5 and 6 of 9 at five frame phases. A plateau is what tells a ghost from the glide between two notes, and between two stretches of the same note there is no glide. The hole is the plateau rule's (`GHOST_MIN_HOLE`–`GHOST_MAX_HOLE`) but runs between frames the pitch-change rule would hold: `passingFrames` (confident runs on one MIDI in which no `PITCH_CHANGE_MIN_HOLD` frames in a row pass `holdsPitch`) are read beside the weak frames. A dip is `GHOST_MIN_FRAMES` (3) of those in a row (≤ 0.04 s apart), folded into the note's register, none rounding to the note, all on one side of it, their median `GHOST_MIN_FLANK_DISTANCE` (0.75 st) or more from it, at `GHOST_MIN_LEVEL` of the louder flank, and not the note's third harmonic. The ghost is the median as measured, from the dip's first frame to the note's first frame back. A dip that overlaps a plateau ghost is dropped. Both corpora at five frame phases hold a run of three or more such frames in two takes, this one and the 2026-09-16 one, on the same two Cs (3–9 frames, medians 0.85–1.36 st under the D); every other candidate is two frames.

**Opening ghost (2026-10-30):** `findOpeningGhost` also admits a leading weak plateau immediately followed (≤ 0.04 s) by a contiguous warmup-only burst on its rounded pitch class: three to `WARMUP_FRAMES` frames that are not a warmup window completed on one MIDI (`isCompletedWarmup`, the test `emitNote` keeps a warmup window by). Until 2026-12-17 it counted frames of one pitch class and stepped aside at five; Pent Turn / Syncopated's burst is five at one frame phase, C3 C3 C3 C4 C3, complete for this rule and incomplete for that one. The following different note must stabilize within `GHOST_MAX_HOLE` of the burst, and the plateau starts no more than that limit before the following note. Complete warmups remain on the ordinary segmentation path. The existing plateau tolerance, minimum frame count, flank-distance and level gates apply; the octave folds toward the following note. Pent Turn / Syncopated’s weak C plateau (four frames, 0.86× the following attack’s level) corroborates its four-frame C warmup, restoring 4 of 4 hits. Across 47 WAVs and 230 saved/raw/trimmed replay/live comparisons, only this recording changes.

**The bleed evidence is load-bearing, and the caller supplies it.** `resolveOnsets` takes no bleed argument, so a click can and does survive as a base onset; what removes the resulting split is `bleedOnsets` reaching `findReArticulations` and `mergeSamePitchWithoutAttack` (via `segmentNotes`). Dropping it at a call site silently restores the phantom — `tests/integration/pitch-replay.test.ts` scores the same take both ways. The same holds for `weakReadings`: a call site that drops them silently loses every ghosted note (pinned on the 2026-09-16 take).

### `resolveOnsets(workletOnsets, readings): number[]`

The baseline onset list for segmentation — **no bleed argument**. Worklet onsets are validated (`validateOnsets`); if none survive, it falls back to `extractOnsetsFromReadings`. It then prepends stable-pitch-run starts for notes the worklet missed before its first attack (legato entries, a take that starts mid-note), skipping warmup readings so an attack subharmonic can't seed a ghost; when the last such start lands within 150 ms of the first worklet onset and the note after agrees on pitch, the two describe one attack and the earlier stable-run start replaces the worklet onset.

### `extractOnsetsFromReadings(readings): number[]`

Fallback onset extractor for when the worklet produced nothing useful: the first reading, then every reading after a hole > 0.1 s (backdated 50 ms for attack latency) or on a MIDI change, at least 80 ms apart.

### `findReArticulations(readings, baseOnsets, bleedOnsets?, onReedReset?, notches?): number[]`

`notches` are the sample-level notches of `level-notch.ts`, on the readings' clock (`ReplayResult.notches`, passed by every path that replays a recording). After the seven frame tiers have run, each notch that `isTonguedNotch` accepts is compared with the onsets already found: an onset from `NOTCH_SAME_TONGUE_BEFORE` (0.1 s) ahead of the notch to `NOTCH_SAME_TONGUE_AFTER` (0.2 s) past it, and no later than the notch's `stretchEnd`, is the same tongue (the frames report a tongue where the tone comes back, which after a long stop is well past the notch: 2026-08-11 Blue Note Climb, 1.65 s and 1.79 s). If a frame tier's onset is there, nothing is added. If a baseline onset is there, its time is returned as attack evidence, as `hasBandStopAtOnset` does, so a click's onset on the same instant is not merged away. Otherwise the notch's own time is returned. The notches add onsets and remove none. A live capture passes none. A baseline onset goes to the nearest notch and to one only, one `hasBandStopAtOnset` already vouches for included (those are served first, and returned with or without a notch), a boundary one notch made never answers for another, and two notches within 60 ms (`RE_ARTICULATION_MIN_INTERVAL`) are one tongue.

The optional callback reports the recovered onset of an envelope dip with a reed reset and a drop and recovery in instrument-band energy. The lick recorder uses this evidence to protect a tongued final note during rhythm transcription.

The counterpart to the merge passes — it *splits* a same-MIDI run where the player re-attacked but the worklet's amplitude-weighted HFC threshold missed it. Scans contiguous same-MIDI runs of the READINGS (not the baseline segments, because a re-articulation can straddle a boundary the merge pass would collapse) — after folding 3rd-harmonic lock RUNS a twelfth down and, since 2026-11-02, 2nd-harmonic lock RUNS an octave down (`foldTwelfthUpLockRuns` and `foldOctaveUpLockRuns`, the live onset extractor's folds, applied together as `foldHarmonicLockRuns`), because a lock inside a held note chops it into short runs and a tongue whose dip straddles a lock edge is never seen whole (2026-10-24 Up to the Seventh: a D3 pair read A4 on 46 of 63 frames, runs of 6 · 18 · 4 · 16, and the segmenter's later sub-segment fold reunited the fragments into ONE note after the tiers had run; since 2026-11-04 a flagged run of 1–2 frames with the fundamental on both sides folds too, because locks that short at the floor of the Through the Blue to the Root tongue ended the run mid-dip); only `midi`/`midiFloat` move, every measured field stays — and returns extra onset times the caller merges into the onset list AND passes to `segmentNotes` as `articulationOnsets`, so the merge passes keep the new boundaries. `baseOnsets` (the `resolveOnsets` output) lets the shape tier treat an attack the baseline already found as the start of a settle window; `bleedOnsets` carries the scheduled click times. Six tiers run in this order, each rejecting an impostor the others let through, and each run's onsets are sorted and deduped within 60 ms:

| Tier | Trigger | Key constants |
|---|---|---|
| Reading gap | Pitch tracking drops out inside the run — see the gap rules below | `RE_ARTICULATION_READING_GAP` (0.15 s), `RE_ARTICULATION_GAP_SUSTAIN` (0.85), `RE_ARTICULATION_GAP_ATTACK_RISE` (1.2), `RE_ARTICULATION_GAP_BLOOM_*`, `RE_ARTICULATION_BROKEN_ENTRY_SHAPE` (0.25), `RE_ARTICULATION_GAP_BAND_STOP` / `_HOLD` (0.75 / 0.75) |
| High-frequency spike | `hfRms` spikes ≥ 3× the run median with the fundamental perturbed ≥ 0.1 st against its local neighbours and the envelope sustained | `HF_RE_ARTICULATION_SPIKE_RATIO`, `HF_RE_ARTICULATION_MIN_PITCH_PERTURB`, `HF_RE_ARTICULATION_MIN_RMS_SUSTAIN`, `HF_BLEED_SUPPRESS_BEFORE` / `_AFTER` |
| Envelope dip | `rmsMin` dips and recovers with no dropout. Recovery has three shapes: the window RMS back at `ENV_RECOVER_RATIO`; `reBloomsAndHolds` (softer repeat, held 100–400 ms); `floorDipUndone` (softer repeat too short to hold: the floor climbs back ≥ `ENV_FLOOR_UNDONE` of its fall, by its median over the recovery window). Corroborated by tongue noise, a pitch wobble, `resetsReed` or `dampsReed` (the `upperRms` level falls ≥ 8.5 dB from the note's bright level and comes back as far: the damped-reed V on a note whose level did dip, 2026-12-16 Root Climb) | `ENV_DIP_RATIO`, `ENV_RECOVER_RATIO`, `ENV_FLOOR_UNDONE` (0.5), `ENV_FLOOR_UNDONE_MIN_FRAMES` (3), `ENV_HF_CORROBORATION`, `ENV_PITCH_PERTURB`, `ENV_DAMPED_DB` (8.5) |
| Clarity dip | Clarity drop paired with an RMS dip and recovery | `RE_ARTICULATION_CLARITY_DROP`, `RE_ARTICULATION_RMS_DROP_RATIO`, `RE_ARTICULATION_RMS_RECOVERY_RATIO` |
| Waveform shape | `shapeBreak` dips — the legato-tongue last resort; its settle gate sees every onset the tiers above emitted | `SHAPE_CLEAN_BASELINE`, `SHAPE_MIN_DROP`, `SHAPE_MIN_PERIODICITY`, `SHAPE_SETTLE_TIME`, `SHAPE_MIN_SUSTAIN` |
| Timbre switch | A `brightnessLift` ≥ 4.25 dB whose brighter tone lasts (the two readings wholly after it ≥ 3.6 dB over the two wholly before) on a note that held its energy without swelling (RMS ×1.0–1.3), on a clean, settled run; defers to any onset within the settle time either side. For a legato tongue whose reed reset spreads over several cycles, so shape never breaks (2026-10-17 Blue Note Step-Up) | `TIMBRE_LIFT_MIN`, `TIMBRE_PERSIST_MIN`, `TIMBRE_PERSIST_FRAMES`, `TIMBRE_MAX_SWELL`, plus the shape tier's clean, settle, trailing and sustain gates |
| Damped reed | The `upperRms` level (dB) at a trough sits ≥ 10 dB under the brightest level the note sustained in the 0.5 s before (5-reading median) and comes back ≥ 9 dB within 0.3 s, while the full-band `rms` never falls: ≥ 0.9× at the trough and where the tone returns, and no more than 1.3× there. Settled 0.2 s from the run start, no reading gap from the bright point to the return, and it defers to any onset within the settle time either side. The onset is the first reading half-way back. For a tongue that rests on the reed without stopping the note (2026-12-12 Up to the Seventh) | `UPPER_DIP_DB`, `UPPER_REBOUND_DB`, `UPPER_PRE_WINDOW`, `UPPER_POST_WINDOW`, `UPPER_SMOOTH_FRAMES`, `UPPER_MIN_SUSTAIN`, `TIMBRE_MAX_SWELL`, `SHAPE_SETTLE_TIME` |

Each tier is gated on its field being present, so readings restored from older diagnostic JSON skip the tiers they cannot feed.

**Soft, short repeats (2026-11-15).** Five takes merged a tongued swung-eighth pair whose repeat landed at 0.79–0.90 of the first note and ended within 0.2 s. Four rules changed, one per mechanism:

- **`floorDipUndone`.** Compares the `rmsMin` floor with itself: median over the `ENV_LOCAL_FRAMES` before the dip, minimum inside it, median over `ENV_RECOVER_WINDOW` after. A fading note reaches the dip ratio without a dip of its own, because a falling floor runs under a trailing level, and its share comes out below zero. Across the 55 ear-training takes in every replay variant the three tongues read 0.66–0.79 and the nearest corroborated dip that must not split reads 0.20.
- **`resetsReed`, deep path.** A break under `SHAPE_MIN_PERIODICITY` with an instrument-band dip and recovery also accepts a clean tone over the eight frames BEFORE the dip when the whole-run median is not clean. A 28-frame note holding a seven-frame tongue and a six-frame click read 0.883 by its own median on a 0.985 tone. The shallow path keeps the whole-run median: its 0.015 drop is at the size of the noise.
- **`findSameMidiRuns`.** An excursion shorter than `PITCH_CHANGE_MIN_HOLD` frames that returns to the run's MIDI no longer ends the run, as `splitByPitchChange` already ruled. Warmup frames count towards the excursion's length (a breathy note can be all warmup but one frame, 2026-10-28 Little Cry). The short-gap tier's bridge test accordingly asks for a WARMUP frame in the hole, since a stray frame is the re-attack and not the note carrying on.
- **`segmentNotes`, the onset guard (`envelopeRestartsAt`).** At a re-articulation onset, frames inside the guard window that read the previous note are kept when the floor stopped before the onset and they carry it restarted (lowest `rmsMin` over the 0.15 s before under half their median). Without this a repeat followed 0.19 s later by another pitch with no onset of its own left two frames, and the next note took the segment. Worklet onsets and slurs keep the guard: a slur's old pitch gliding away reads 0.88–0.93 on the same measure against the repeat's 0.23.

**The reading-gap rules.** A hole of 75 ms (the segmenter's split threshold) up to 150 ms is a *short* gap; ≥ 150 ms is a *bare* gap.

- **Bare gap:** fires when the energy after the hole is ≥ `RE_ARTICULATION_GAP_SUSTAIN` × the energy before it — a click on a decaying note wipes tracking just as long, but the note keeps fading (0.67 on the counterexample, 0.94/0.97 on real tongue stops). When a scheduled click lands **inside** the hole the floor rises to a genuine step-up (`RE_ARTICULATION_GAP_ATTACK_RISE`): a click only ever adds energy and masks tracking, it can never make the note louder, and the 2026-08-10 pent run split a held G by landing at 0.85, right on the plain floor.
- **Short gap:** must be a true detector silence — a hole bridged by warmup frames is a stabilizer-reset artifact and never fires. Then any one of four acceptances: **step-up** (energy ≥ 1.2× across the hole); **bloom** (the attack fell inside the hole, so the note resumes below the pre-hole level and climbs past it within 200 ms); **broken entry** (both of the last two tracked frames before the hole carry `shapeBreak` ≤ 0.25 with energy sustained ≥ 0.85 — tongue damping is progressive, so it leaves TWO deep frames at the entry where an impulse abrupt enough to blank tracking leaves at most one; 2026-08-18 crescendo tongue); **stop-and-hold** (the instrument-band floor `bandRmsMin` falls ≤ 0.75× across the hole, or the last three pre-hole frames already show that drop against the preceding eight-frame median (`bandFloorFellIntoHole`, 2026-11-10 Blue Note Drop) — click-immune — AND the level 100–400 ms after tracking resumes holds ≥ 0.75× the pre-hole level; a note decaying under a click passes the first test and fails the second; 2026-09-09 blue-note-drop).
- **One hole, one onset:** once the gap tier has marked a hole, the clarity tier defers on it — its recovery-anchored onset lands 50–150 ms later, past the dedupe, and the sliver between the two became a fourth note (2026-05-20 blues-curl-up).

Two non-obvious rules govern the HF and shape tiers, and both are load-bearing:

- **`SHAPE_MIN_PERIODICITY` is a floor, not a ceiling.** The tier fires on a *shallow* similarity dip and rejects deep ones. A genuine legato tongue only reshapes an oscillation that never stops, so similarity barely moves (0.957, 0.961 against ~0.99 baselines); an impulsive contaminant — a metronome click, a key click, a thump — *adds* an uncorrelated signal and drives similarity toward zero (0.33, 0.54, 0.86 in the fixture corpus). Anything that destroys periodicity belongs to another tier or to nothing at all. Inverting this gate reintroduces every click false-positive.
- **The click-schedule veto is conditional, not unconditional.** A click's broadband burst clears every HF gate, so a spike inside a click's window (`HF_BLEED_SUPPRESS_BEFORE` 0.10 s / `_AFTER` 0.28 s) is discarded — but the beat is exactly where notes start, so the veto has three rescues, one per tongue signature a click can't fake: an in-span dip of the 250–5000 Hz instrument-band floor and a pre-spike stop-and-recover (both `bandFloorDips` — a click can only *add* energy), and the **feather tongue** (`feathersTongueShape`, 2026-08-13 repeated-Eb pair): no energy evidence at all, but a multi-frame `shapeBreak` dip in the shallow 0.80–0.92 band on a clean-baseline run, which also stands in for the pitch-perturbation corroborator and accepts the 0.85 re-attack sustain floor. Measured clicks null `shapeBreak` or drive it ≤ 0.60; the corpus's shallow non-events are single-frame or ≥ 0.956. The band-floor rescue is only ever consulted at cymbal clicks — kicks cannot reach the HF tier's 3× requirement in the first place.

**The timbre switch needs all three of its tests.** Brightness wanders on a held tone, rises with loudness and collapses on a release, so each test rejects a different neighbour in the fixture corpus: the abrupt lift rejects Blue Monk's held A (lift 3.06, though it stays brighter by 4.96 dB), persistence rejects Third Walks Back to Root's D3 flicker (lift 4.22, gone again — 2.47 dB), and the swell bound rejects the same D3's crescendo (lift 4.46, persists 5.45, but 1.5× louder). The tongue they were set against reads 5.44 / 4.74 / ×1.13, and across the 43 takes no other run segments differently with the tier on. No click suppression: the band stops two octaves under the ride and hi-hat corners.

**The damped-reed tier reads a band the timbre switch cannot.** The timbre switch measures the share of the harmonic energy under 2 kHz carried from 600 Hz up. On the 2026-12-12 Up to the Seventh D4 the 2nd partial (592 Hz) sits under that split and the 3rd (888 Hz) rose 3 dB as everything above it fell 10–25 dB, so the share barely moved (largest lift 2.96 dB against the 4.25 floor) and the full-band level went up, not down. The 1.5–5 kHz level fell 13.5 dB and came back 11.6. Across the 58 ear-training and lick-practice takes and the 14 recorder takes, in both time bases, the deepest V on a note that held its level is 5.5 / 6.8 dB (Climb to Five's legato G3, which the shape tier finds); the Vs as deep as this one all sit on notes whose level fell to 0.24–0.47 at the trough, which are tongues the tiers above find or releases. The level test is what separates them, and it is why a hairpin does not split. Since 2026-12-16 it covers every reading the return's median is taken over, not just up to the middle one: a release click lights the band in the last windows of a note, and after an earlier dropout click that made the V (0.94 of the level at the middle reading, 0.72 two readings on).

**A damped reed with a level dip is the envelope tier's.** The damped-reed tier requires a level that holds (≥ 0.9× at the trough and the return, ≤ 1.3× there), which is what keeps a hairpin and a release out of it. The 2026-12-16 Root Climb Bb4 pair (soprano) is the tongue that rule leaves over: the upper band was 6 dB down while the level was still steady, then the `rmsMin` floor fell to 0.58 of the note for 100 ms and the repeat came back at 1.77×. The envelope tier found the dip and its recovery and had no corroborator (tongue noise 1.16× against 2×, wobble 0.021 st against 0.08, shape 0.991 on a 0.99 tone), so the take saved one 0.62 s Bb, 4 of 5. `dampsReed` reads the same V with the damped-reed tier's windows and 5-reading medians (`upperBandV`): from the brightest level in the 0.5 s before the span's darkest reading down to it, and back up to the brightest level in the 0.3 s after, both ≥ `ENV_DAMPED_DB` (8.5 dB). Across every recovered dip the three older gates left uncorroborated in both corpora (63 ear-training and lick-practice WAVs in both time bases, with worklet onsets and with none, every export's saved readings, 14 recorder takes) the tongue reads 9.9 down / 10.9 back; the deepest that must stay refused is Dexter Gordon's Bb3 at 7.2 / 7.1; two fades go down 9.2 and 10.1 and come back 2.5 and 1.7, which is why both sides are asked for; octave-flat-seven-drop's D4 reads 7.8 / 4.0 and every other one is under 2 on the shallower side. Only that take changes. The export carries `upperRms`, so its saved readings show the fix as well as its WAV.

`SHAPE_SETTLE_TIME` (and `RE_ARTICULATION_READING_GAP`) are **physical, not beat-relative**. They admit the swung-eighth pair the tier was built for (0.34 s at 105 BPM) but not straight sixteenths at fast tempos — intended conservatism for last-resort tiers, since a re-articulation that fast disturbs the envelope enough for the tiers above to catch it.

### `getMetronomeBleedOnsets(recordingTransportSeconds, tempo, recordingDuration): number[]`

Computes click times rather than reading them from a log: the metronome plays every beat from Transport 0, so click times are integer multiples of `60/tempo`, converted to recording time by subtracting `recordingTransportSeconds`, with a 250 ms pre-recording lookback so a click that fired just before capture but arrived inside it is still represented. Onsets landing inside the 50–200 ms speaker→mic window (`BLEED_LATENCY_MIN` / `BLEED_LATENCY_MAX`) after a computed click aren't counted as attack evidence.

**Settled (2026-10-03): the grid runs one Tone lookahead early, and that is all.** `Transport.seconds` reads `currentTime + lookAhead`, so the stamped grid predicts each click ~0.1 s before it sounds (0.077–0.101 s across every metronome fixture) — inside `isLikelyBleed`'s 50–200 ms window and the HF suppression window, which were built around a "latency" of that size. The "0.25–0.40 s drift" recorded on 2026-09-08 was a measurement error: the diagnostic export's `context.transportSeconds` already includes the capture trim, and the survey (and the test helper `replayEarTrainingTake`) added it again. Hand an exported stamp to this function as it is; add the trim only to the RAW `RecordingMetadata.transportSeconds`. `pitch-replay.test.ts` pins the lag per fixture.

---

## metronome.ts

Synthesized jazz metronome using Tone.js synths.

### `warmUpMetronome(): Promise<void>`

Pre-create the metronome synths so the audio graph is stable before the first beat fires. Call during instrument loading, well before the first `playPhrase()`.

### `scheduleMetronome(beatsPerBar, bars, startAt?, isStillCurrent?): Promise<void>`

Schedule a jazz metronome pattern.

| Parameter | Type | Description |
|---|---|---|
| `beatsPerBar` | `number` | Typically 4 |
| `bars` | `number \| null` | Number of bars, or `null` for infinite loop. `playPhrase` passes `1` — the count-in bar only — whenever the backing track will play, so the synthesized kit never doubles the real one |
| `startAt` | `string \| number` | Transport time of the first beat (default `0`). Pass **ticks** (e.g. `` `${8 * transport.PPQ}i` ``), never bar notation like `'2m'`: bar-based times convert through the **sticky global** `Transport.timeSignature`, which a prior playback in another meter may have left at 3 |
| `isStillCurrent` | `() => boolean` | Checked once, after both internal awaits and before the sequence slot is touched (default `() => true`). `playPhrase` passes its generation guard, so a continuation that a `stopPlayback()` or a newer phrase overtook neither leaves a sequence started on the stopped transport nor disposes the newer phrase's — the same effect as `scheduleBackingTrack`'s guard, which checks after each of its awaits |

**Pattern:**
- **Kick drum** (beat 1): `MembraneSynth` at C1 for a short membrane thump marking the downbeat
- **Ride cymbal** (beats 2–4): White noise through 8kHz highpass filter. The kick *replaces* it on the downbeat rather than layering with it
- **Hi-hat chick** (beats 2 and 4): Pink noise through 6kHz highpass filter

Must be called before `Transport.start()`.

**Each beat sounds once, even when Tone delivers it twice.** Tone's clock covers `[previous end, currentTime + lookAhead)` per pass, adding up tick durations as it goes. When a pass ends exactly on a tick, the tick can fall inside that pass and, recomputed, inside the next one as well, a rounding error later. The render quantum makes this recur at fixed beats: at 240 BPM, beat 102 (mod 128) at 44.1 kHz and beat 3 of every bar at 48 kHz. A synth restarted at one instant throws "Start time must be strictly greater than previous start time" in `Source.start`, and Tone then skips the rest of that pass's ticks. So every Sequence callback here, count-in included, goes through `playEachBeatOnce`, which drops a beat within 1 ms of the last one played. Exact time equality is not enough, because the re-delivery comes back slightly later. Since the same day, `guardTickRedelivery` drops the re-delivered tick at the transport clock before any Sequence sees it. `playEachBeatOnce` stays as the inner layer, because the metronome is the one place where a duplicate throws instead of doubling a note, and this guard does not rely on Tone's private clock. The bug was latent until practice went metronome-only by default (2026-10-01), because before that the synthesized kit played only the count-in bar under the backing track. Pinned in `tests/unit/audio/metronome.test.ts`.

### `scheduleCountInClicks(beatsPerBar, bars): Promise<void>`

Schedule a finite run of count-in clicks from transport 0: high, dead-short woodblock tocks (`MembraneSynth`), downbeats accented. Deliberately nothing like the kit — record-a-lick pairs this with `scheduleMetronome(4, null, startAt)` so the kit enters exactly where the tocks stop, and the **texture change is the audible "your entrance" cue**. The tocks stay on the same quarter grid as the kit, so `getMetronomeBleedOnsets` needs no special-casing. Must be called before `Transport.start()`.

### `setMetronomeVolume(volume): Promise<void>`

Set the shared Click amplitude (`0–1`, default 0.5) through `setMixerLevels`. The UI converts its logarithmic dial position to this amplitude before calling. Synthesized clicks retain the fixed `CLICK_CALIBRATION` / `METRONOME_TRIM` of 0.6 (about −4.4 dB) before Click; the separately calibrated drummer’s count-off also follows Click.

### `disposeMetronome(): void`

Stop and dispose the metronome sequences (kit and count-in).

---

## recorder.ts

Mixes microphone input with Program (melody, click and backing before listening Master) into a `MediaRecorder` stream for listening, and separately captures microphone-only PCM for scoring. Replay and Master changes do not alter the digitally recorded accompaniment balance.

### `RecorderHandle` interface

```typescript
interface RecordedAudio {
  blob: Blob;                    // Listening mix
  scoringBlob: Blob | null;      // Microphone-only WAV; null if capture failed
  scoring: ScoringAudio | null;  // The same capture with its own samples beside the WAV (scoring-capture.ts)
}

interface RecordedParts {
  playback: Promise<Blob>;                // Listening mix, when the MediaRecorder has stopped
  scoring: Promise<ScoringAudio | null>;  // Microphone capture, as soon as it has stopped; null if capture failed
}

interface RecorderOptions {
  onScoringChunk?: (chunk: Float32Array, offset: number) => void;  // The capture's samples while it runs (createScoringCapture's onChunk)
}

interface RecorderHandle {
  start(contextTime?: number): void; // Single-use; defaults to audioCtx.currentTime
  stop(): Promise<RecordedAudio>;
  stopParts(): RecordedParts;
  dispose(): void;
  /** The latest start() call and the recorder's `start` event, on the audio and page clocks. Null before start(). */
  timing(): RecorderTiming | null;
}
```

`stopParts()` tells both captures to stop, once, and hands each back when it is ready (2026-12-21). The microphone capture does not wait for the MediaRecorder, so the Ear Training replay can start while the listening mix is still being closed. `stop()` is `stopParts()` with both awaited. A second call while a stop is pending returns the same parts. Before `start()`, both resolve at once with an empty blob and `null`.

### `createRecorder(micSource, programGain, audioCtx, options?): RecorderHandle`

| Parameter | Type | Description |
|---|---|---|
| `micSource` | `MediaStreamAudioSourceNode` | From `openMicrophone()` |
| `programGain` | `GainNode` | From `getProgramGain()`; before listening Master |
| `audioCtx` | `AudioContext` | Shared audio context |
| `options` | `RecorderOptions` | `onScoringChunk` asks the microphone capture for its samples while it records. Ear Training passes it where its worker follows the take; Lick Practice does not and gets no chunks |

Fans out both sources into a `MediaStreamDestinationNode` without disturbing existing connections. Mic signal in the listening mix is multiplied by `MICROPHONE_RECORDING_GAIN` (0.4, about −8 dB); microphone-only scoring capture bypasses that trim. Program is tapped before the listening sample ceiling as well as Master, so that ceiling does not protect the recording sum. Chooses `audio/webm;codecs=opus` where supported, falling back to `audio/mp4` (Safari) or browser default.

---

## scoring-capture.ts

The microphone-only capture a take is scored from: unity-gain PCM on the shared audio clock, taken by the `scoring-capture` AudioWorklet (`scoring-capture-worklet.js`, a plain JavaScript asset). It never outputs audible audio. `createRecorder` owns one per take.

### `prepareScoringCapture(context, signal?): Promise<void>`

Loads the worklet on the native context. Call it before practice begins, so that opening a timed window needs no await. Without it `createScoringCapture` returns `null` and the live score stands.

### `createScoringCapture(source, context, onChunk?): ScoringCapture | null`

```typescript
interface ScoringAudio {
  blob: Blob;             // The capture as a 16-bit WAV: what is saved
  samples: Float32Array;  // The capture's own samples, before the WAV rounded them
  sampleRate: number;
}

interface ScoringCapture {
  start(contextTime: number): void;
  stop(contextTime: number): Promise<ScoringAudio | null>;
  dispose(): void;
}
```

`start(contextTime)` anchors sample zero at that instant on the audio clock. The worklet stores by absolute sample position, so silence and a late start message are kept and sample zero stays at the arm instant. `stop(contextTime)` resolves with the recording up to that instant, or `null` when the capture failed, held no samples, ran past 180 seconds, or did not answer within a second. Since 2026-12-21 it resolves `ScoringAudio` where it resolved a WAV blob: the samples come back beside the WAV so that the scorer does not have to decode what was just encoded.

With `onChunk` the capture also hands on its samples while it runs, in chunks of `SCORING_CHUNK_SAMPLES` (2048, 46 ms at 44.1 kHz), each with its `offset` in samples from the start of the recording. The worklet posts chunks only when the start message asks for them, which only Ear Training does. No chunk is delivered once `stop` has been called. The chunks are a copy for a reader that follows the take (`take-reader.ts`). The recording `stop` resolves with stays the capture's answer, because a chunk can hold samples past a stop that had not yet arrived.

---

## wav.ts

The 16-bit mono WAV the microphone capture is saved as.

### `encodeWavMono16(samples, sampleRate): ArrayBuffer` · `decodeWavMono16(buffer): { samples, sampleRate }` · `wavHeader(frames, sampleRate, channels): ArrayBuffer`

`encodeWavMono16` clips each sample to ±1, scales the negative side by 32768 and the positive side by 32767, and cuts toward zero. `decodeWavMono16` reads that fixed format back with no resampling, dividing every value by 32768, and throws on any other header. /diagnostics and the test corpora read a capture this way. `wavHeader` is the 44-byte RIFF header for interleaved 16-bit PCM.

### `appDecodeTable(): Float32Array`

The float `decodeWavMono16` gives for each of the 65,536 16-bit values, lowest first.

### `mapMono16(samples, table): Float32Array`

Each sample as a decoder reads it back from the WAV `encodeWavMono16` writes, in place. `table` holds that decoder's float for every 16-bit value, lowest first. With `appDecodeTable()` the result is `decodeWavMono16(encodeWavMono16(samples))`. With a browser's own table (`learnBrowserDecode` in `score-timing.ts`) it is that browser's `decodeAudioData` of the same WAV, without the WAV. The Ear Training worker uses the second form, so a take scores as it did when the page decoded the saved file (`tests/unit/audio/wav-map.test.ts`).

---

## fine-pitch.ts

Notes shorter than the detector's window (2026-12-19). The analysis window is 4096 samples, 93 ms, and a note shorter than that never fills a frame: each frame that holds it holds its neighbours too, so `midiFloat` is a blend that slides between them. The pitch-change rule asks three frames in a row on one MIDI that stay put (`holdsPitch`), and whether a 60–90 ms note gives it those depends on where the frames fall. The 2026-12-19 Wouldn't It Be Loverly take (lick practice, 154 BPM) saved 7 of 10 without its 65 ms F and its 90 ms Db; replayed at 21 frame phases it read the F at 7 and the Db at 17.

### `measureFinePitch(buffer, sampleRate, frequency | null): FineMeasure | null`

Reads the pitch of `FINE_COUNT` (7) sub-windows of `FINE_WINDOW` (1024) samples at the newest end of `buffer`, `FINE_HOP` (320) apart, at half the sample rate, from the normalised square difference (McLeod's measure, computed directly over the lags searched, with the key-maximum rule at 0.9). With a `frequency` each sub-window is searched 7 semitones either side of it, which keeps the octave the frame reported; with `null` every lag up to half a sub-window is searched. A sub-window under clarity 0.7 reads 0. Returns `{ pitch, level, step }`, or null when the buffer is shorter than the sub-windows reach or the pitch is too low for the search to fit half a sub-window (under about 130 Hz at 44.1 kHz). `detectFrame` attaches the result to every reading as `finePitch` / `fineLevel` / `fineStep`: a confident reading is searched around the pitch it reports, a weak one over every lag. Seven sub-windows reach back four frame hops, so the track has no hole while at most two frames in a row carry no reading. Each lag's products are summed once along the overlapping sub-windows and a sub-window's share read off between two marks of the running sum. Cost in the test sandbox: 0.10 ms a frame at 311 Hz, 0.18 at 150 Hz, 0.34 for a weak frame; a replay pass is 14% slower with it and the five-pass Ear Training rescore 7% (0.83 s → 0.89 s for a 3.1 s take).

### `fineSamples(readings): FineSample[]` · `findFinePlateaus(samples, minSeconds): FinePlateau[]`

`fineSamples` lays every clear sub-window of every reading out in time order. The newest sub-window of a reading is centred half a sub-window before the end of its window, so the samples need no window anchor: every sample and frame of one stream is displaced alike. A weak frame's samples are moved by octaves to within half an octave of the nearest confident frame's sample. `findFinePlateaus` returns the stretches that stand still: pitches within `FINE_PLATEAU_SPAN` (0.4 st) of each other with no step over `FINE_MAX_STEP` (15 ms), the longest first and then the longest either side of it, each lasting `minSeconds`.

### `findBriefNotes(readings, weakReadings, notes): DetectedNote[]`

The notes the fine track holds and `notes` do not. A plateau becomes a note (`brief: true`, its pitch the plateau's median, moved by octaves into the register of the note that holds it) when all of these hold:

| Gate | Constant | Measured (both corpora, five frame phases, 2026-12-19) |
|---|---|---|
| It stands still long enough | `BRIEF_MIN_SECONDS` 0.036 | The reference F 38–44 ms across 15 phases, the Db 35–56 (38–53 where the frames lose it), Locrian Descent's A3 50, the 2026-10-03 Honeysuckle Rose C4 46–55. Under it: ledges of slurs 20–31 ms, a tongue chirp 26–35 |
| A whole tone or more from the note that holds it, in its register | `BRIEF_MIN_STEP` 1.5 st, after `foldToward` | Recovered notes 1.66–3.22 st from their holders; ledges and bends 0.75–1.02. The fine track gets none of the frames' octave corrections: the recorder's Basis of Everything read a G#3 as a G#4 |
| Clear of every note beside it in any octave, and of their third harmonics | `BRIEF_MIN_CLEARANCE` 0.75 st, `BRIEF_HARMONIC_TOLERANCE` 0.5 st | Most plateaus off the detected notes are one of these: an attack cracked an octave low, a lock on a partial |
| In tune with a note beside it | `BRIEF_TUNING` 0.2 st from a whole number of semitones | Recovered notes 0.00–0.20 off; the 2026-11-15 Blue Note Step Up chirp 0.38, a ghosted C of Sharp 9 Flat 9 Dom 0.40–0.44 |
| At least half the holder's level | `BRIEF_MIN_LEVEL` 0.5 of the median `rms` of the holder's readings | Recovered notes 0.58–1.09; Blue Monk's register squeak 0.41–0.43, the room after a release 0.00–0.09 |
| Inside the line | — | From the first note's onset to the last note's end |

"Beside it" is the holder, the notes before and after it, and any note within `BRIEF_REACH` (0.1 s). The note starts and ends at the stamp of the first frame, confident or weak, whose window is centred on the instant, which is how a pitch change found by the frames is timed; where less than `BRIEF_MIN_REMAINDER` (0.1 s, a window) of the holder would be left after it, it runs to the holder's end.

In the scored corpus it adds notes to three takes, every one a note of the take's line: this take's Db at the four phases of 21 where the frames lose it, and its F where no other rule finds it (with `settleShortNotePitches`, ten of ten at all 21 phases, on the session's clock and the replay clock), Locrian Descent's A3 at the one phase of five that lost it, and the 2026-10-03 Honeysuckle Rose (concert G) C4, a 70 ms note 30–40 cents sharp, at all five (3 of 5 becomes 4 of 5). The margins are narrow where one example sets a line: the chirp stands 35 ms against 36, the squeak reads 0.43 against 0.5. A new take that lands in a gap is evidence about that plateau, not a reason to move a line.

### `settleShortNotePitches(readings, weakReadings, notes): DetectedNote[]`

A note under `SHORT_NOTE_SECONDS` (0.2), a ghost included, takes the pitch of the plateau that runs through it when all of these hold: `SHORT_NOTE_PLATEAU_SHARE` (half) of the plateau lies inside the note; the plateau covers `SHORT_NOTE_SHARE` (0.4) of the note (a note shorter than the window is detected up to a window longer than it sounds); the plateau stands `SHORT_NOTE_MARGIN` (0.65 st) or more from the note's own semitone, clear of the band in which rounding is a coin toss; the note's reading is under `BRIEF_MIN_STEP` from it and `SHORT_NOTE_MIN_CORRECTION` (0.3 st) or more, so that the plateau tells something the frames did not; and the new pitch is not that of a note within `SHORT_NOTE_BESIDE` (0.1 s) before or after it. Only `midi` and `cents` move. Two things on the reference take needed it. Replayed with window-start stamps the opening Eb was five warmup frames on Eb, which count a quarter each in `pickMidi`, and two frames of the glide into the F that round to E and outvoted them: the diagnostics replay opened on an E4 at 7 of 21 frame phases. And `findNeighbourDips` reads the F, a pitch the line leaves the Eb for and comes straight back from, as a ghost at the median of its blend frames: an E at 6 of 21 phases, where the fine track holds 65.05. The margin leaves a coin toss alone: the second C of the 2026-12-19 Sharp 9 Flat 9 Dom stands at 60.50 on the fine track and stays the C# its frames read. In both corpora at five phases, each take on its own path, no other note meets these terms.

The last two terms date from a survey of 356 other lick-practice takes at five frame phases the same day (a private archive, not in the repository). As first written the rule renamed notes in ten of them: in six to the line's note, in two off it. A C between two C#s, read for 69 ms at 60.21, took the pitch of the bend down from the C# (60.74 on the track); a low E played half a semitone sharp (frames 52.35–52.75, track 52.67) became an F. On the fixed code the fine track credits 16,481 notes of 18,285 on that archive where the frames alone credit 16,424, with 52 replays of 1,780 better and one worse.

The recorder reads the brief notes and not this rule (`settleShortNotes: false` in `transcribeTakeWithKey`). On 348 archive takes at five phases the brief notes take 7,612 corrections to 7,569 (24 replays better, 4 worse by one each) and the 14 baseline takes' 77 to 70; with the pitch rule as well it is 7,588 and 19 worse, because `recorderBoundaries` weighs a short note by the frames on its pitch and drops one renamed against them.

## phase-vote.ts

A tongued repeat is one the majority of frame phases found (2026-12-18). The re-articulation tiers read frames, and a tier whose measure sits near its line fires at some frame phases only; a path that holds the samples reads the take at several phases and asks them all.

### `voteOnArticulations(streams: number[][]): PhaseVote`

`streams[j]` is stream j's `findReArticulations` output, all on one clock. Onsets within `VOTE_SAME_EVENT` (0.1 s) of each other, chained, are one event; an event is real when more than half the streams hold an onset in it. Returns `{ stream, onsets }`: the stream that agrees with the majority at the most events (the first on a tie) and that stream's own onsets less those in events only a minority found. It never returns a time from another stream. With one stream it returns that stream's onsets untouched.

`REPLAY_VOTE_PHASES` (5) is what the Ear Training rescore (the take worker, since 2026-12-21, where the passes run while the take is played) and the diagnostics replay of an ear-training take pass as `ReplayOptions.votePhases`. The replay (`createReplayReader`, and so `replaySamples`) then returns `alternates: ReadingStream[]` (`{ readings, weakReadings }` per extra phase, first frames `hopSize / votePhases` samples apart, same onsets and notches, same clock); `trimToPerformance(…, alternates)` floor-gates each and moves it by the first stream's offset (`TrimmedCapture.alternates`; `diagnosticsReplayFrame` passes them for `'ear-training'` only); `segmentPerformance({ alternates })` runs `resolveOnsets` and `findReArticulations` per stream, votes, and segments the chosen stream, returning `stream`, `readings` and `weakReadings` beside `detected`. A reed reset (`onReedReset`) whose onset the vote dropped is not reported. `pitch-replay-frame-phase.test.ts` replays ear-training takes this way, and "the vote holds between the phases it reads" checks nine takes at phases half-way between the voted ones.

## level-notch.ts

Tongued repeats read from the samples, with no frame grid (2026-12-16). Every re-articulation tier in `note-segmenter.ts` reads the detector's frames, and swept over five frame phases eight tongued repeats in the corpus were found at some phases and missed at others (`tests/integration/pitch-replay-frame-phase.test.ts`). This module follows the level of the horn band (250–5000 Hz, `bandRmsMin`'s corners, the whole recording filtered once) in `STEP_SAMPLES` (64, 1.5 ms) steps, each the RMS over two whole cycles of the note, inside each stretch of one pitch.

### `findLevelNotches(samples, sampleRate, stretches: PitchStretch[]): LevelNotch[]`

A notch is a step whose level sits under BOTH shoulders, the median level `SHOULDER_NEAR`–`SHOULDER_FAR` (30–100 ms) before and after; every local maximum of that depth of `REPORT_DB` (1.5) or more is reported, on the samples' clock:

| Field | Meaning |
|---|---|
| `time` | the middle of the span the level spends more than half the depth down (the lowest point itself wanders along a flat floor) |
| `depth` | dB under the lower shoulder |
| `width` | seconds more than half the depth down |
| `step` | dB from the shoulder before to the shoulder after (under zero: the note is fading) |
| `level` | dB from the stretch's median level to the shoulder before (far under zero: a tail) |
| `toneBefore`, `toneAfter` | cycle-to-cycle likeness of the band over each shoulder (best normalised correlation of the cycle before a point with the cycle after it, lags within 4% of the period and of twice the period) |
| `transient`, `transientBase` | the lowest such likeness of the FULL band within 20 ms of the notch, and its median over the shoulder before |

Nothing within `SHOULDER_FAR` of a stretch's ends is judged, which is what makes a frame more or less at either end irrelevant, and a notch holding a run of exact zeros of 2 ms or more (audio the stream lost) is not reported. `PitchStretch` is `{ start, end, frequency, lead? }` on the samples' clock (`lead`: how much earlier the stretch could have begun at another frame phase, one frame hop, set by `replaySamples`; only `findUpperNotches` reads it); `samePitchStretches(readings, windowCentre)` in `note-segmenter.ts` builds them: neighbouring same-MIDI runs, lock runs folded, joined across a hole of up to 0.5 s, runs an octave or two apart joined at the lower pitch.

### `isTonguedNotch(notch): boolean` · `isNotchInNote(notch): boolean`

A notch must first sit in a note: `toneBefore` ≥ `NOTCH_TONE_BEFORE` (0.92), `toneAfter` ≥ `NOTCH_TONE_AFTER` (0.8), `transientBase` ≥ `NOTCH_CLEAN_BEFORE` (0.85), `step` ≥ `NOTCH_MAX_FADE` (−6 dB), `level` ≥ `NOTCH_MAX_TAIL` (−10 dB). Then one of two rules:

1. **Clear**: `depth` ≥ `NOTCH_CLEAR_DB` (5.5). Both corpora at five phases: every such notch is a played repeat; the rule is needed from 6.4 dB (2026-11-25 Climb to Five) and finds a repeat no frame tier found at any phase (the third F of 2026-05-07 Locrian Descent, 6.5). The deepest notch on a held note is 4.1 dB (2026-09-18 Blues Curl Up's Bb), then 3.8. Tongued repeats of 4.6–5.4 dB exist in four takes; the frame tiers find each at all five phases, so the line stands clear of the held notes and not among those tongues.
2. **Slight, under a transient**: `depth` ≥ `NOTCH_SLIGHT_DB` (1.8), `width` in [`NOTCH_SLIGHT_MIN_WIDTH`, `NOTCH_SLIGHT_MAX_WIDTH`] (20–60 ms), `transient` ≤ `NOTCH_TRANSIENT` (0.75) and `transientBase` ≥ `NOTCH_SLIGHT_CLEAN` (0.95). The tongue on the beat, under the click: Down to the Third (2.3 dB, 38 ms, 0.68), Blues Curl Up 2026-08-18 (2.1, 32, 0.44), Flat Five Chromatic Down 2026-10-10 (2.3, 32, 0.33), each found by the frame tiers at two phases of five. A kick on a held note makes a notch as deep and as broken that lasts 6–12 ms; a wobble as deep and as long reads 0.81 and up.

`pitch-replay-frame-phase.test.ts` ("what the samples hold") keeps the list of all 25 tongued notches in the corpora, that each is one at every phase, and that no notch lies in the gaps the lines were put in. A new take that lands in a gap is evidence about that notch.

### `findUpperNotches(samples, sampleRate, stretches: PitchStretch[]): LevelNotch[]`

The same scan on the band above 1.5 kHz (`upperRms`'s filters: three 2-pole high-passes at 1500 Hz, the 5 kHz low-pass), 2026-12-18: the damped reed read from the samples. The level is taken over the whole cycles nearest `UPPER_WINDOW_SECONDS` (6 ms), two at least; notches of `UPPER_REPORT_DB` (6) or more are reported, each marked `upper: true`. `depth` and `width` are the upper band's; `step`, `level`, `toneBefore`/`toneAfter` and the transient measures are the horn band's and the full band's at the same place, so `isNotchInNote` applies unchanged. `isTonguedNotch` takes an upper notch in a note from `UPPER_NOTCH_DB` (8.5) lasting `UPPER_NOTCH_MIN_WIDTH` (0.02 s), and judges it by nothing else. The two repeats it exists for read 11.2–11.6 dB / 41 ms (2026-12-18 Step Up Blue) and 9.6–10.1 dB / 22 ms (2026-12-14 Blue Note Step-Up) across five phases, with the full level under 2 dB down; the frames' `upperRms` shows 5.7 and 2.6 dB there. Held notes reach 7.4 dB (the ripple 0.14 s after Step Up Blue's tongue) and 6.4. `replaySamples` puts both kinds in `ReplayResult.notches`. `transcribeTake` drops the `upper` ones before segmenting (on the private recorder archive they added a note at 11 places in 8 of 277 takes and cost 22 corrections); the Ear Training rescore and the diagnostics replay keep them. `findReArticulations` serves level notches first and reads an upper notch within `NOTCH_UPPER_SAME_TONGUE` (0.15 s) of a tongue another notch made as that tongue. The sweep's "what the samples hold" keeps the two tongues, the 23 places where an upper notch is a tongue on a repeat found anyway, and the two held-note notches.

**A tongue ahead of a louder note (2026-12-20).** A notch is measured under the lower of its two shoulders, and when a ghosted note is followed by its accented repeat that shoulder is the ghosted note, which the tongue sits only 5–6 dB under while the level itself never comes down. So `findUpperNotches` also reports a notch from `REATTACK_REPORT_DB` (3) when the horn band's `step` across it is `REATTACK_REPORT_STEP_DB` (3) or more, with the upper band's own shoulder-to-shoulder step in `upperStep`. Where the stretch carries a `lead`, such a notch is also judged from that much sooner than `SHOULDER_FAR` after the stretch's start, marked `early`: a stretch's start moves by up to a frame hop with the frame phase, so a notch a tenth of a second into a note was judged at some phases and not at others. Nothing else is reported in the lead, every notch past it is picked out as before, and a notch's `width` now reaches back into the lead in either region (cut off at the old edge it read 6 ms at one frame phase and 16 at the next). `isTonguedNotch` takes an upper notch in a note when `depth` ≥ `REATTACK_NOTCH_DB` (4.9), `width` ≥ `REATTACK_MIN_WIDTH` (12 ms), `step` ≥ `REATTACK_STEP_DB` (5), `upperStep` ≥ `REATTACK_UPPER_STEP_DB` (5) and `level` ≥ `REATTACK_MIN_LEVEL_DB` (−4); the `UPPER_NOTCH_DB` rule does not apply to an `early` notch. The level line is what separates it from a note growing out of its own soft start, which has the same dip and step: a swung pair stands about its stretch's level, a soft start far under what the stretch goes on at. The tongue it exists for, 2026-12-20 Blues Walk Down's second C at 14 frame phases: 5.6–6.1 dB, 16–17 ms, step 6.0–6.1, upper step 6.0–6.1, `level` −0.9 to −1.2, 0.100–0.114 s after the stretch's start. Both corpora at five phases, the archive's 350 microphone-only Ear Training takes at three and its 658 microphone-only Lick Practice takes at two (as held and tongued notes; that path has no notches): one other place passes (a repeat the other checks find at every phase, `level` −1.8), and no other take's notes change. Nearest refusals, each passing the other lines: `level` −7.8 and −8.9 (two tongued repeats ahead of a long louder note, found by the other checks) and −8.5 (a note's own soft start); depth 4.0–4.2; upper step 4.2; step 4.1. Not found by this rule: a ghosted note ahead of a LONG louder note of the same pitch, and one shorter than about 0.1 s from the first frame that reads it. Two earlier forms (a lead of half a window; no level line of its own) took a note's own attack for a tongue 60–70 ms after a stretch's start; the constants' comment in `level-notch.ts` has both, and the sweep's "what the samples hold" keeps the tongue at every phase, that attack unjudged and the gaps empty. The recorder drops these with the other `upper` notches and has not been measured with them.

`StretchNotch` is a `LevelNotch` on the readings' clock with `stretchEnd`, the latest time on that clock at which an onset can still belong to the notch's stretch; `replaySamples` builds them.

---

## replay.ts

Offline replay of a captured buffer through the same pitch + onset pipeline as the live path (`detectFrame`, `processOnsetFrame`). Deterministic — no rAF jitter or worklet scheduling. Ear Training's authoritative score comes from this replay of the microphone-only capture, falling back to the live score when capture fails; it does not rescore the listening mix. Since 2026-12-21 that replay no longer has to wait for the take to end: a worker reads the capture while the take is played (`replay-reader.ts` and `take-reader.ts` below), and reads the whole recording afterwards only where it could not follow the take. The functions here are the same reader given the whole recording at once. No rule, threshold or score changed with that. Lick Practice scores live microphone readings. Also drives `tests/integration/pitch-replay.test.ts` and the /diagnostics Pitch Replay panel.

### `replayFromAudioBuffer(buffer, opts?: ReplayOptions): Promise<ReplayResult>`

Onsets are computed first, in 128-sample blocks to match the worklet, so the pitch loop can reset the octave stabilizer at each onset and every note warms up independently. `ReplayOptions` is `{ hopSize?, fftSize?, clarityThreshold?, minFrequency?, maxFrequency?, votePhases? }` (`votePhases`: read the take at that many frame phases and return the others as `alternates`, see phase-vote.ts) — `hopSize` defaults to `sampleRate / 60` (the live 60 fps), `fftSize` to 4096 (the `AnalyserNode` size). Returns `ReplayResult = { readings, weakReadings, onsets, notches, duration, sampleRate }` (`weakReadings`: the sub-threshold frames, as `getWeakReadings()` on the live path; `notches`: the sample-level notches of `level-notch.ts` inside each stretch of one pitch, moved onto the readings' clock by half a window, the sign following `windowAnchor`), time base starting at 0 (readings stamped at their window START — the live path stamps the END; see `FrameOptions.windowAnchor`). Accepts any AudioBuffer-like `{ sampleRate, length, numberOfChannels, duration, getChannelData }`, so tests pass a shim.

### `replaySamples(channel, sampleRate, opts?: ReplayOptions): Promise<ReplayResult>`

Replays one decoded channel. `replayFromAudioBuffer` calls it with the buffer's first channel. It makes a `createReplayReader`, pushes the whole channel and calls `finish()`. So /diagnostics (`replayRecording`), the recorder's worker (`record-take-worker.ts`) and every corpus test run the code the Ear Training worker runs.

### `replayFromBlob(blob, audioCtx?, opts?): Promise<ReplayResult>`

Decodes a media blob and replays it. A supplied context remains open. The decoder closes its own temporary context after decoding, including on failure. Diagnostic microphone fixtures use their stored PCM sample rate directly.

---

## replay-reader.ts

The replay of a recording, taking its samples as they come (2026-12-21). `replaySamples` used to read a finished recording: the attack detector over all of it, then one pass of the pitch detector per frame phase, then the sample scans. For an Ear Training take all of that came after the player had stopped. Nothing in a pass needs audio that has not been played yet. A frame is a function of its own samples, the attacks found at or before its time, and its pass's octave stabilizer; the attack detector reads the samples in order. So the reader is handed samples in pieces and reads as far as they allow.

### `createReplayReader(sampleRate, opts?: ReplayOptions, { hold?, capacity? }?): Promise<ReplayReader>`

```typescript
interface ReplayReader {
  readonly length: number;                    // Samples held
  readonly consumed: number;                  // Samples read so far, in whole 128-sample blocks: 0 while it only holds
  push(chunk: Float32Array): void;            // Append samples, and read as far as they allow unless the reader is holding
  read(): void;                               // Stop holding: read what is held, and each later push as it comes
  matches(recording: Float32Array): boolean;  // Whether what is held and `recording` are the same samples as far as both go
  finish(total?: number): ReplayResult;       // The recording ends at `total` samples (default: all that are held). The reader is spent afterwards
}
```

| Option | Default | Description |
|---|---|---|
| `hold` | `false` | Only store samples until `read()` is called |
| `capacity` | 65,536 | Samples to make room for at the start; the store doubles when it fills |

Each `push` reads every whole 128-sample attack block, then every frame of every phase's pass whose window is whole and whose attacks are known. A frame stamped at its window's end waits for the attack block that holds its time, since an attack can be found anywhere in that block. A frame stamped at its window's start never waits, because that block lies inside its window. Only `finish` needs the end: the frames still unread, `resolveRepeatedOctaveAttacks`, the stretches of one pitch and the two sample scans (`findLevelNotches`, `findUpperNotches`).

A caller may have pushed samples past where the recording turns out to end, because the capture posts its chunks before it is told to stop. `finish(total)` takes the true length and returns what a one-piece replay of exactly that many samples returns. **Past the end, an attack is kept by its block and a frame by its window, never by its time:** an attack found in the block the recording ends in has a time inside the recording, and it does not exist in a one-piece replay. With end-stamped frames and samples held past the end, such an attack can have reset a frame that is kept, so the reader reads again from the start. `finish` throws when `total` is more than the samples it was given.

`tests/integration/replay-stream.test.ts` keeps the old one-piece replay beside the reader and compares the two, value for value, over all 83 recordings of both corpora: pieces of uneven size, a reader held and then caught up, samples pushed past the end, end-stamped frames, and five frame phases fed in the capture's own 2048-sample chunks.

---

## take-reader.ts, take-reader-worker.ts and take-reader-core.ts

One worker per page visit reads **and scores** Ear Training takes (2026-12-21). They replace `replay-take.ts`, `replay-take-worker.ts` and `replayTakeInWorker`, which started a worker for each take after it had ended and handed it the whole recording; the page then trimmed, segmented and scored the result itself. One worker for the visit means its modules, the pitch detector and its compiled code are loaded once.

| File | Role |
|---|---|
| `take-reader.ts` | The page's side: `createTakeReader` |
| `take-reader-worker.ts` | The worker module: `createTakeQueue` over `createTakeCore`, behind `onmessage` |
| `take-reader-core.ts` | What the worker does, as plain code a Node test drives: `createTakeCore`, `createTakeQueue`, `scoreReplay` |

### `createTakeReader(table: Float32Array | null, spawn?): TakeReader`

`table` is the browser's decode of a 16-bit WAV (`learnBrowserDecode`), or `null` where it has none. The worker is started by the first `begin` and sent a copy of the table; the page keeps its own for a worker started after a failure.

```typescript
interface TakeReader {
  begin(sampleRate: number, opts: ReplayOptions): OpenTake;  // Open a take for a capture
  dispose(): void;                                           // Close the worker once every finished take has reported
}

interface OpenTake {
  push(chunk: Float32Array, offset: number): void;  // The capture's next samples, `offset` samples into the recording. Handed over, not copied
  enter(): void;                                    // The player has come in: read what has been sent, and each later chunk as it comes
  finish(samples: Float32Array, mapped: boolean, context: TakeScoringContext): Promise<TakeWorkerResult>;
  drop(): void;                                     // Nobody came in. A take that has finished is never dropped
}
```

How the Ear Training page uses it:

1. `enterAwaitingInput` arms the capture and calls `begin` with the capture's sample rate, the instrument's harmonic-lock bands and `REPLAY_VOTE_PHASES`. The recorder's `onScoringChunk` forwards each chunk to `push`. This happens only where the browser's decode is a table.
2. `beginRecording` calls `enter` at the first confident live reading. Until then the worker only stores.
3. `finishRecording` calls `stopParts()`, runs the live pass, and hands the rest to `finishTake`, whose `analyse` calls `finish` with the capture's whole recording.
4. `disposeArmedRecorder` calls `drop` for a window nobody entered (Stop, or leaving the page). A take that has ended is no longer the armed one and is still scored and saved after the page is left; the page calls `dispose` once those takes are through.

`finish` takes the whole recording, handed over and not copied. When `mapped` is true the samples are the capture's own and the worker reads them through the decode table. When it is false they are samples the browser has already decoded from the saved WAV (a browser with no table), and the take was not streamed. The promise rejects when the worker fails, when it replies that it could not score the take, when its answer cannot be read, or when it does not answer within 30 seconds or the take's own length, whichever is longer. The live score then stands. A worker that dies fails the takes it held, and the next `begin` starts a new one. A worker that lets a take's deadline pass is closed in the same way: it handles its messages in order, so the takes waiting behind that one could not have been answered either. A take that was still being played when its worker was lost loses its stream and nothing else: at its end `finish` opens it afresh in a new worker, under a new number, and hands over the whole recording. A finished take always reports: `dispose` closes the worker only after the last finished take has answered.

`TakeScoringContext` is what scoring needs as plain data that can cross to a worker: `{ phrase, tempo, swing, transportSeconds, schedule, metronomeEnabled, metronomeDenominator, instrumentId }`. `transportSeconds` is the raw transport stamp of the recording's first sample, before any trim. `schedule` is `BackingTrackSchedule.data` or `null`.

`TakeWorkerResult` is `{ outcome, streamed, worker: { read, score } }`: the `TakeOutcome` (score, notes, bleed log, recording-relative bleed onsets; `take-finish.ts`), whether the take was read from the stream or from the whole recording, and the worker's own milliseconds after the take ended.

### `createTakeCore(now?, makeReader?)` · `createTakeQueue(core, post)` · `scoreReplay(raw: ReplayResult, context: TakeScoringContext): TakeOutcome`

`createTakeQueue(core, post)` returns the function the worker calls with each message. It handles them one at a time in the order they came, because opening a take loads the pitch detector and a chunk must not overtake it, and it posts each answer. A message that fails does not stop the ones after it. A `finish` that fails, or whose answer cannot be posted, is answered with `{ take, error }`, so the page shows the live score at once and does not wait out its timeout.

`createTakeCore().handle(message)` takes six messages and answers only `finish`:

| Message | What the worker does |
|---|---|
| `table` | Keeps the browser's decode table, or `null` |
| `begin` | Makes a held `createReplayReader` for the take (`makeReader`, which a test replaces). If the reader cannot be made, because the pitch detector did not load, the take stays open with its stream marked broken: its `finish` asks for a reader again and reads the whole recording. If that fails too, the reply is `{ take, error, unusable: true }` and the page closes the worker and starts another for the next take, because a browser can keep a failed module load for as long as the worker lives |
| `chunk` | Maps the samples through the table and pushes them. A chunk whose `offset` is not the reader's length, or one that arrives with no table, marks the take's stream broken |
| `enter` | `reader.read()`: reads what is held, then each later chunk as it comes |
| `drop` | Forgets the take |
| `finish` | Reads what is left, scores the take, replies |

**The whole recording is the source of truth.** On `finish` the worker maps the recording through the table (when `mapped`) and, before anything is taken from the stream, compares every streamed sample with it (`reader.matches`). If they are the same, it pushes the tail that never filled a chunk and finishes the reader at the recording's length (`streamed: true`). If a chunk was lost or out of place, if one sample differs, or if there were no chunks, a new reader reads the recording from its start (`streamed: false`). A fault in the stream costs time and cannot change a score (`tests/integration/take-reader-core.test.ts`).

`scoreReplay` scores the replay as the Ear Training rescore always has: `readTake` with `source: 'ear-training'` (the armed lead-in trimmed), the schedule as bleed evidence whenever one was built for the take (`scheduleFromData`), and the take's instrument, so notes under its floor are dropped; then `scoreTakeReading`. A replay that read nothing returns `score: null`, still with the take's backing bleed onsets when it had a schedule, and the live score stands.

---

## take-score.ts

Read a take and score it: the one place the sequence is written (2026-12-21). The Ear Training page used to write it out twice, once for the live frames and once for the replay, and `replayRecording` wrote its first three steps a third time.

### `readTake(capture: TakeCapture, context: TakeReadContext): TakeReading`

Three steps: put the capture in the frame its practice mode scores in (`diagnosticsReplayFrame(context.source, capture)`), find the bleed evidence for that frame, segment (`segmentPerformance`).

`TakeCapture` is `{ readings, weakReadings, onsets, duration, notches?, alternates? }` on one clock that starts at the capture's first sample: the live detectors' arrays, or a `ReplayResult` (only a replay has `notches` and `alternates`).

The bleed evidence, in this order: `context.savedBleedOnsets` (a saved take's `RecordingMetadata.backingBleedOnsets`), used as given; else `resolveBleedEvidence` from the schedule or the click grid, at `transportSeconds + frame.offset`; nothing when the take stored no transport stamp.

Returns the `segmentPerformance` result with `frame` (the capture as it was segmented), `bleedOnsets`, and `transportSeconds` (the stamp with the trim added, `null` when the take stored none). Pass `instrument` only on the paths that score: with it, notes under the instrument's floor are dropped.

### `scoreTakeReading(read, context: TakeScoreContext): ScorePipelineResult` · `scoreTake(capture, context)`

`scoreTakeReading` drops what the backing schedule played (`filterBleed`, when `context.schedule` is set), then scores the notes against the phrase (`runScorePipeline`), with the audio check read on the stream the notes came from. `scoreTake` is `readTake` then `scoreTakeReading`; it returns the reading with `result`.

| Caller | Calls | Notes |
|---|---|---|
| Ear Training page, live pass | `scoreTake` | The live detectors' frames; `backingTrackEnabled` from settings |
| The take worker (`scoreReplay`) | `readTake`, `scoreTakeReading` | The replay of the capture, five frame phases |
| /diagnostics (`replayRecording`) | `readTake` | No `instrument`, the take's saved bleed onsets first |

`transportSeconds` here is always the raw stamp, the one that describes the recording's first sample. Whoever trims the lead-in adds the trim to it. The corpus tests' own helpers are deliberately not callers: an export's `context.transportSeconds` already holds the trim.

---

## take-finish.ts

### `finishTake(take: TakeFinish): Promise<void>`

What happens to an Ear Training take after it ends, in an order that can be tested without a browser (`tests/unit/audio/take-finish.test.ts`). It never rejects. The page hands over the two recordings (`parts`, from `RecorderHandle.stopParts()`), the `sessionId` the live score was recorded under, the take's `metadata` as the live pass left it, a `timer`, and the things only the page can do: `analyse`, `save`, `updateMetadata`, `onScore`, `onLive`, `persistScore`.

1. The replay (`analyse`) starts as soon as the microphone capture is in hand. It does not wait for the MediaRecorder.
2. When both recordings have stopped: a take whose listening mix is empty, or that has no session row, shows the live score (`onLive`) and saves nothing. This is the one thing the score waits on the MediaRecorder for.
3. Otherwise the save starts, beside the replay and not ahead of it, with `scoringAudio` set to `'microphone'` or `'unavailable'`.
4. When the replay returns a score: `onScore` shows it (the page ignores a stale take here), then `persistScore` corrects the session row (keyed by its id, so never ignored for a stale take). After the save, `updateMetadata` writes the score, `scoreSource: 'replay'`, the notes, the bleed log, the bleed onsets and `scoreTiming`.
5. When there is no score (no microphone audio, a replay that failed, or one that read nothing): `onLive`, then after the save `updateMetadata` writes the timing and, where the replay returned, its bleed onsets. Recordings that fail to stop also end in `onLive`.

`onScore` and `onLive` answer whether the score reached the screen. The page answers `false` for a take that has gone stale, and `scoreTiming` then keeps `shown: null` and `scoreShown: null`: the stale take's row and record are still corrected, and its timing does not claim a score that nobody saw.

Once a score is on screen, nothing that fails afterwards puts the live score back: a failed save or a failed correction is logged.

`TakeOutcome` is `{ score: Score | null, notes, bleedLog, backingBleedOnsets? }`. A `null` score means the replay read nothing.

The provisional live score is not this module's business and is unchanged: the page still records it with `recordAttempt` before `finishTake` runs, and it still drives the level signal.

---

## score-timing.ts

Where an Ear Training take's time to score goes (2026-12-21). The score a player sees comes from a replay of the microphone capture, and each accuracy fix that added to that replay was costed alone. This record adds them up.

### `createScoreTimer(now?): ScoreTimer`

Call it when the take has just ended. `mark(step)` stamps a step in milliseconds from that moment, and a step keeps its first stamp. `set(patch)` records what is not a stamp. `timing()` returns the record so far, as a copy.

```typescript
interface ScoreTiming {
  version: 1;
  // Milliseconds from the take's end to each step; null when it did not happen
  livePass: number | null;
  recordersStopped: number | null;
  saved: number | null;
  analysisStarted: number | null;
  analysisDone: number | null;
  scoreShown: number | null;
  shown: 'replay' | 'live' | null;           // Which score reached the screen
  liveFrames: number | null;                 // The live detector's getFrameStats() over the capture
  liveSeconds: number | null;
  browserDecode: 'exact' | 'mapped' | 'unmapped' | null;
  streamed?: boolean | null;                 // Read from the stream (true) or re-read whole (false)
  worker?: { read: number; score: number };  // The worker's own milliseconds after the take ended
}
```

Each Ear Training take saves it as `RecordingMetadata.scoreTiming`. /diagnostics shows it as one line under **Time to score** (`describeScoreTiming`), and the corpus export carries it as `scoreTiming`. Like the rest of a take's metadata it is kept in the browser that recorded the take and not in the cloud, which holds the listening mix alone: a take restored from the cloud has no timing, and the export then carries `null`, as it does for a take from before 2026-12-21.

Measured in the test sandbox before the take was read while it was played: the replay computed for 0.8 to 1.5 s after a take of 4 to 7 s (seven corpus takes), 96% of it the five frame-phase passes of the pitch detector, and the saved-take browser test showed its score 1470 ms after the take in Chromium and 1611 ms in WebKit. These are sandbox figures, not a statement about any player's machine. A take's own record is the measurement for that take.

### `describeScoreTiming(t: ScoreTiming): string`

The record as one line: which score was shown and when, each step that happened, the live frame rate, the browser's decode kind, whether the take was read from the stream, and the worker's time.

### `learnBrowserDecode(context): Promise<BrowserDecode>`

How `context` turns a 16-bit WAV into floats, asked once per context. The microphone capture is saved as such a WAV, and until 2026-12-21 the page scored a take by decoding that WAV with `decodeAudioData`. To score the capture's own samples and get the same score, the page has to know the numbers the browser would have given, and the engines do not agree (`tests/e2e/wav-decode.spec.ts` asks each one with no app code):

| Engine (test sandbox) | A stored value `v` decodes to |
|---|---|
| Linux WebKit | `v / 32768` for every value, as `decodeWavMono16`, /diagnostics and the test corpora read it |
| Firefox | `v / 32767` for a positive value, `v / 32768` for a negative one |
| Chromium | A positive value times a single-precision `1 / 32767`, `v / 32768` for a negative one |

So in Firefox and Chromium the page has always scored samples that differ in their last places from the ones /diagnostics replays, and it still does.

The test decodes a WAV of every one of the 65,536 values, at the context's own rate so nothing is resampled, and keeps what came back as a table. A second WAV holds the same values in another order. Where its decode agrees with the table, value for value, the decoder gives a value the same float wherever it stands, and `mapMono16` with the table is that decoder.

`BrowserDecode` is `{ kind, table }`:

| `kind` | Meaning | What Ear Training does |
|---|---|---|
| `exact` | The numbers `decodeWavMono16` gives | Streams the capture to the worker and maps it through the table |
| `mapped` | Another number for some values, but always the same number for the same value | The same |
| `unmapped` | Anything else, a refused decode included; `table` is `null` | Keeps decoding the saved WAV with `decodeAudioData`; nothing streams, and the worker reads the take after it ends |

Whether the page should read the app's own numbers in every browser is a decision nobody has made. It would be one line (`appDecodeTable()` in place of the learned table), and it would move Firefox's and Chromium's scores by whatever a 0.003% asymmetry in level moves.

---

## recorder-rhythm.ts

### `quantizeRecorderRhythm(detected, tempo, skipCosts?, firstTick?, endingRelease?)`

Used by the record-a-lick transcription pipeline. Returns the written `notes`, the fitted clock offset in seconds (`phaseSeconds`), and the number of in-range attacks sharing a slot (`collisions`), plus the indices of optional acoustic boundaries omitted from the winning path. A finite skip cost lets the decoder consider a continuation. The optional first position is in sixths of a quarter note. An optional release time in seconds joins two final attacks of equal pitch when the PCM confirms a single sustain. It is applied after fitting the clock. The note fractions are relative to the scheduled entrance in 4/4. See [Rhythmic Quantization](../reference/algorithm-details.md#rhythmic-quantization) for the figure search and release rules.

## quantizer.ts

The baseline harness retains the earlier beat-local quantizer for comparisons on the same detected attacks. The historical comparison uses this module’s most-frequent-note `detectKey`.

Rhythmic quantization: converts `DetectedNote[]` into `Note[]` with fraction-based offsets and durations on a 1/48 whole-note grid. Jazz-aware by design: **swung eighths are WRITTEN straight**, so the output vocabulary per quarter-note beat is only {0, 1/3, 1/2, 2/3} — sixteenths and finer degrade to the nearest allowed position, and anything surviving the capture's rebase tolerance ahead of the entrance downbeat clamps to beat 0. The swing-eighth logic assumes a quarter-note beat; the baseline uses 4/4, and the time signature affects only the 8-bar cap.

### `quantizeNotes(detected, tempo, timeSignature): Note[]`

| Parameter | Type | Description |
|---|---|---|
| `detected` | `DetectedNote[]` | Notes from `segmentNotes()` |
| `tempo` | `number` | BPM |
| `timeSignature` | `[number, number]` | e.g. `[4, 4]` |

**Algorithm (per-beat swing classification):**
1. Label each onset by its fraction within its quarter-note beat: *downbeat* (< 1/6), *first-triplet* (1/6–5/12), *offbeat* (5/12 up to `MAX_SWING` + 0.05 jitter). An upbeat heavier than that last boundary is more plausibly a rushed next downbeat than a swing feel the settings knob can't even express, so it counts toward beat k+1.
2. Classify **triplet beats, per beat** — never per take, so one bar can mix swung eighths with a genuine triplet. A beat is a triplet beat iff it contains a first-triplet onset (only triplet figures put anything near 1/3 — no swing feel places an upbeat that early), or its late upbeat (≥ 7/12) continues a quarter-note-triplet from the next beat (which must itself be a triplet beat with no downbeat onset of its own — the walk runs right to left).
3. Snap: downbeats to 0, first-triplet onsets to 1/3; upbeats resolve to the triplet grid (1/3 or 2/3) on triplet beats, and otherwise collapse to the straight eighth — the **swung-pair collapse**: straight 0.5 through `MAX_SWING` (which includes the 2/3 "triplet swing" point) all notate as a straight off-beat eighth.
4. Durations are measured as the distance to the next onset; the last note rounds its detected duration to its beat's own unit (eighth, or triplet eighth on a triplet beat), so a short swung final note reads as a full eighth rather than leaking sub-vocabulary ticks like 1/48.
5. Insert a rest when the gap between the previous note's end and the current onset exceeds 1.5 grid ticks.
6. Cap at `MAX_BARS = 8` bars; notes beyond that are truncated or dropped.

### `detectKey(detected): PitchClass`

Return the pitch class with the highest count in the detected-note pitch-class histogram. Defaults to `'C'` when there are no detected notes.

---

## voicings.ts

Jazz chord voicing utilities used by the backing track engine.

### `pitchClassToNumber(pc: PitchClass): number`

Return the index of a `PitchClass` name within `PITCH_CLASSES` (C=0, Db=1, ..., B=11).

### `shellVoicing(rootPc, quality, registerMidi?): number[]`

Shell voicing: root + 3rd + 7th (guide tones). Falls back to root + 3rd + 5th for triads without a 7th. Default `registerMidi = 54` (around F#3).

### `drop2Voicing(rootPc, quality, registerMidi?): number[]`

Drop-2 voicing: 4-note close-position voicing with the second-from-top note dropped an octave. Default `registerMidi = 60` (C4).

### `rootlessVoicingA(rootPc, quality, registerMidi?): number[]`

Rootless "A-form" voicing: 3-5-7-9 stacked from the 3rd. Altered tensions read from `CHORD_DEFINITIONS` replace the plain tones they colour — b9/#9 in the 9-slot, #11/b13 in the 5-slot — so altered dominants voice their colour tones. Returns `[]` for triads with no 7th-slot tone (`aug`, `dim`). Default `registerMidi = 62`; output is clamped into the mid-piano band (lowest ≥ 48, highest ≤ 84) so the comp never collides with the bass.

### `rootlessVoicingB(rootPc, quality, registerMidi?): number[]`

Rootless "B-form" voicing: 7-9-3-13 stacked from the 7th. Plain dominants take the natural 13 on top (the classic 13 / 13b9 sound); a b13 or #11 in the definition takes the top slot instead; other qualities top with the 5th. Same register clamp and triad behavior as the A-form.

### `guideToneVoicing(rootPc, quality, registerMidi?): number[]`

Just the 3rd and 7th — the two notes that define the harmony (3rd + 5th for triads). The comping planner's occasional guide-tone bars use this for the "leave space" color.

### `quartalVoicing(rootPc, quality, registerMidi?): number[]`

Fourth-stack on 9-5-1 (root on top), the modal McCoy-flavored shape; min7/min6/minMaj7/sus qualities add the 11 as a fourth voice. Returns `[]` for altered/diminished/augmented qualities — fourth-stacks blur exactly the tensions those chords exist to state — so voicing selection falls through to the rootless shapes.

### `voiceLead(chords, voicingFn, registerMidi?): number[][]`

`registerMidi` accepts one center or one per chord — a per-chord center only re-centers that chord's ±12 search window, so closeness to the previous voicing still dominates and an intensity arc drifts the comp gradually.

Apply a voicing function across a sequence of chords and minimize total semitone movement between successive voicings. Searches ±12 semitones around `registerMidi` per chord and picks the candidate closest to the previous voicing. Note-count mismatches are penalized by 12 semitones each. `voicingFn` may also be an **array** of `VoicingFn` (one per chord) so the comping engine can mix shell/rootless/drop-2 shapes while voice-leading still drives the register choice.

---

## sample-maps.ts

Static maps of MIDI numbers to sample URLs and per-note tuning corrections for custom multi-sampled instruments.

### `SampleRegion`, `SampleMap`, `DrumBufferName` interfaces

```typescript
interface SampleRegion {
  url: string;   // Path under /static
  tune: number;  // Cents correction (MTG SFZ mapping)
}

interface SampleMap {
  piano: Record<number, SampleRegion>;   // velocity ≤ split
  forte: Record<number, SampleRegion>;   // velocity > split
  velocitySplit: number;
}

type DrumBufferName =
  | 'kick'
  | 'ride' | 'ride_soft' | 'ride_acc' | 'ride_bell'
  | 'hihat' | 'hihat_pedal'
  | 'snare_ghost' | 'snare_med' | 'snare_acc'
  | 'crossstick'
  | 'crash';
```

### Constants

- **`TENOR_SAX_SAMPLES: SampleMap`** — 33 chromatic samples (MIDI 44–76) × 2 velocity layers, sourced from the MTG Solo Sax library (CC-BY 4.0, Universitat Pompeu Fabra). Tuning corrections compensate for A=442 Hz recording pitch.
- **`ALTO_SAX_SAMPLES: SampleMap`** — Alto sax multi-samples with per-note tuning corrections.
- **`SOPRANO_SAX_SAMPLES: SampleMap`** — Soprano sax multi-samples with per-note tuning corrections.
- The per-instrument registry is `INSTRUMENT_VOICES` in `instrument-voices.ts` (its `samples` field), not this file.
- **`DRUM_BUFFERS: Record<DrumBufferName, string>`** — Static drum sample URLs (Virtuosity Drums, CC0), one per velocity layer/articulation (kick, three ride layers + bell, hats + pedal, three snare layers, cross-stick, crash).
- **`DRUM_ARTICULATIONS: Record<DrumVoice, DrumLayer[]>`** — velocity layers per semantic voice, `DrumLayer = { buffer, maxVelocity }` (inclusive upper bound, 0–1): ride `ride_soft` ≤ 0.38 / `ride` ≤ 0.72 / `ride_acc`; snare `snare_ghost` ≤ 0.3 / `snare_med` ≤ 0.62 / `snare_acc`; every other voice one layer. Layers exist only where a soft and a hard stroke differ in timbre, not just level — all buffers are peak-normalized to −3 dBFS, so musical velocity controls articulation dynamics; separate amplitude gains control voice balance. **`drumBufferForVelocity(voice, velocity)`** picks the buffer for a generated, pre-trim velocity (the top layer when nothing matches).
- **`DRUM_FAMILY_BY_VOICE`** / **`DRUM_BUFFER_FAMILY`** — which sampler family (kick / snare / cymbals — see `DrumFamily` in backing-mix.ts) plays each semantic voice; the buffer-level table is derived from `DRUM_ARTICULATIONS` so a future velocity layer lands in its voice's family automatically.

### `layerToBuffers(layer): Record<string, string>`

Convert a `Record<number, SampleRegion>` velocity layer into the `{ noteName: url }` shape that smplr's `Sampler` expects (e.g. `{ "C4": "...", "C#4": "..." }`).

### `getTuneCorrection(map, midi, velocity): number`

Look up the tuning correction (cents) for a given MIDI + velocity in a `SampleMap`. Returns `0` if the region is missing.

---

## generation-rng.ts

Deterministic pseudo-random generation for the backing track engine (mulberry32, matching `util/seeded-shuffle.ts`). Every musical choice the generators make draws from a seeded stream so the same phrase at the same tempo reproduces the exact same backing.

### `SeededRng` interface

```typescript
interface SeededRng {
  float(): number;                    // [0, 1)
  int(min: number, max: number): number;  // inclusive bounds
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
  weighted<T>(entries: ReadonlyArray<{ value: T; weight: number }>): T;
}
```

### `createRng(seed: number): SeededRng`

### `seedFrom(...parts: Array<string | number>): number`

FNV-1a hash over the joined parts. Callers pass e.g. `(phraseId, tempo, 'bass', barIndex)` so the same bar of the same phrase always seeds the same stream.

---

## backing-intensity.ts

The ensemble intensity arc: one deterministic, **RNG-free** number per bar that every generator reads to shape density, dynamics and color. Intensity consumes no draws itself and only multiplies weights and probabilities at existing draw sites, so it can never reshuffle a *different* seed stream (within a stream, a flipped outcome can change dependent draw counts — as any weight tweak would; cross-stream isolation is the invariant).

### `barIntensity(input): number`

Mapped phrases (a `chorusIndex` present) build by chorus: `0.35 + 0.20·min(chorus, 2) + 0.08·cadence` — the band starts settled, digs in each chorus, leans into cadence bars. Sectionless phrases ramp gently across their length (`0.45 + 0.25·bar/total`) — a loop breathes, it doesn't peak. Reachable range: 0.35–0.83 mapped, 0.45–0.7 flat (the [0.2, 0.9] clamp is defensive, for out-of-contract inputs). Stamped on every `BarInfo` by `buildBarInfos` and carried into `GenerationContext.intensity`.

### `lerp(from, to, t): number`

The hook shape used at every intensity site: `weight × lerp(low, high, intensity)`.

**What the arc moves** — comp: rank-2 busy figures ×lerp(0.7, 1.7), deliberate rest ×lerp(2.2, 0.6), guide-tone bars mostly retire, realization velocity ±(−4…+6), voicing weights (shells early, quartal color later) and the voice-led register center lerp(58, 66); drums: ride modes (breathing bars early, skip-plus later), feathered-kick bar probability lerp(0.55, 0.9), snare silence lerp(6, 2.5), fill/crash probabilities ×lerp(0.9, 1.08); bass: ornament probabilities (ghosts, pickups, octave skips, cadence triplet) ×lerp(0.6, 1.4). Internal only — no settings knob.

---

## backing-styles.ts

Style definitions consumed by the backing generation engine. Patterns are generated one **bar** at a time from a `GenerationContext` — bar-level granularity is what lets a style state figures (Charleston, spang-a-lang, anticipations) that per-beat callbacks cannot express.

### `GenerationContext`, `CompHitSpec`, `DrumHitSpec`, `StyleDefinition` interfaces

```typescript
interface GenerationContext {
  barIndex: number;
  beatsPerBar: number;
  sectionIndex?: number;      // from Phrase.sectionMap (tunes only)
  chorusIndex?: number;       // pass through the form
  isSectionFirstBar: boolean; // section-arrival crash gate
  isSectionFinalBar: boolean;
  isChorusFirstBar?: boolean; // first bar of a chorus pass (downbeat crash stays home)
  isChorusFinalBar?: boolean; // last bar of a chorus when another follows — the long fill's home
  isFinalBar: boolean;
  intensity: number;          // ensemble arc (backing-intensity.ts), [0.2, 0.9]
  swing: number;
  rng: SeededRng;             // per-bar seeded stream
  compOnsets?: number[];      // beat offsets, for drum accent alignment
  plannedComp?: {             // resolved figure for compPlanning styles
    hits: Array<{ b: number; d: number }>;
    tags: string[];
    guideTones: boolean;
  };
  bassOnsets?: number[];      // beat offsets, for kick/bass pickup coupling
  fillRng?: SeededRng;        // dedicated drum-fill stream (form punctuation)
  clavePhase?: '32' | '23';   // phrase-level bossa clave phase (clavePhaseFor)
}

interface CompHitSpec { beatOffset: number; velocity: number; durationBeats: number }
interface DrumHitSpec { drum: DrumVoice; beatOffset: number; velocity: number }
// DrumVoice: 'kick' | 'ride' | 'hihat' | 'hihat-pedal' | 'snare' |
//            'crossstick' | 'ride-bell' | 'crash'

interface StyleDefinition {
  name: string;
  defaultSwing: number;       // the style's own grid; wins outright when swingModel is 'fixed'
  swingModel: 'tempo' | 'fixed';  // 'tempo' → swingForTempo curve
  timing: Record<TimingRole, TimingProfile>;  // ensemble microtiming
  compPlanning?: boolean;     // comp figures planned phrase-wide
  drumPattern: (ctx: GenerationContext) => DrumHitSpec[];  // one bar
  compPattern: (ctx: GenerationContext) => CompHitSpec[];  // one bar
  bass: 'auto' | 'two' | 'pattern';  // walking | permanent two-feel | bossa ostinato
  intensityCap?: number;             // ceiling on the ensemble arc (ballad: 0.6)
  voicingBias?: Partial<Record<     // comp voicing-weight multipliers
    'rootlessA' | 'rootlessB' | 'shell' | 'drop2' | 'quartal', number>>;
  compFigureBias?: Partial<Record<string, number>>; // figure-planner weight multipliers
}
```

`beatOffset` values of `x.5` are eighth off-beats — the generation layer places them late per the swing ratio.

> **Velocity scales:** Drum velocities are `0–1` (converted to MIDI at trigger time). Comp and bass velocities are MIDI `0–127` (smplr's convention). The two scales are intentionally different — don't swap them.

### Constants

- **`BACKING_STYLES: Record<BackingStyle, StyleDefinition>`** — Keys `swing`, `bossa-nova`, `ballad`, `straight`.
  - **Swing** (tempo-curve swing, 0.67 fallback; density/dynamics shaped per bar by `ctx.intensity`): drums are composed vocabulary passes (backing-drum-vocab.ts) — per-bar ride modes (standard spang-a-lang / breathing quarters-only / skip-plus / broken), hi-hat on 2 & 4 (the stick voice, `hihat` — the ballad is the style that uses the pedal), feathered kick under the felt-not-heard ceiling, sparse snare ghosts in dialogue with the comp, kick coupling to comp pushes and bass pickups, fills and setups marking the 4/8-bar form (incl. the hand-to-foot triplet, the Philly Joe kick bomb, the Moanin' side-stick, and a chorus-top long fill rolling over the barline), and section arrivals punctuated by a crash — sometimes anticipated onto the previous bar's final and with the kick, in which case the arrival keeps its downbeat ride — or, when the crash draw fails, a Blakey ride-bell accent that *does* replace the downbeat ride. Added voices are capped at one per beat offset (the anticipated push deliberately bypasses that cap, or its kick would be dropped under its own crash). Comping is phrase-planned (`compPlanning` → backing-comp-figures.ts): the pattern function realizes the planned figure's velocity and articulation.
  - **Bossa Nova** (straight, tight timing): rim-click clave on the cross-stick — 3-side `{1, 2&, 4}` / 2-side `{2, 3&}` (the Brazilian variant), the side per bar set by a **phrase-level phase draw** (`clavePhaseFor`, `clave` stream) shared by comp and drums so rim and guitar-hand never disagree; steady eighth hats with quarter accents over the surdo-derived kick `{1, 2&, 3, 4&}`; João-style comp figures tracking the clave side (the 2-side's and-of-3 push rides the anticipation voicing); `bass: 'pattern'` → `generateBossaBass`.
  - **Ballad** (fixed swing 0.53, loose timing, `intensityCap: 0.6`): the library has no brushes, so the kit speaks in the quietest stick voices — soft ride quarters, the hi-hat FOOT on 2 & 4, whisper kick, cross-stick / ghost-snare color, a cross-stick lean marking section ends. Comp is pads and space (whole-bar sustains, half pads, late pads, deliberate rests — section arrivals always sound) with `voicingBias` leaning drop-2 and quartal. `bass: 'two'` pins the walking planner to permanent two-feel: no chorus latch, no walk escapes, half notes all night.
  - **Straight** (fixed 0.5, halved timing offsets): the swing library played on even eighths — the full drum vocabulary and the phrase-planned comping run unchanged at ratio 0.5, with two leans: the figure planner rests more (`compFigureBias: { rest: 1.3 }` — even eighths clutter faster than swung ones) and a cross-stick colors beat 4. Walking bass (`'auto'`).
- **`BACKING_STYLE_NAMES: Record<BackingStyle, string>`** — Display names for UI menus.
- **`BACKING_STYLE_IDS: BackingStyle[]`** — The ids in display order; every style picker and validator derives from this (tune-practice buttons, settings validation) instead of hand-copying the union.
- **`StyleDefinition.bass`** — which bass engine the style uses: `'auto'` = the walking planner, `'two'` = the planner pinned to permanent two-feel (ballad), `'pattern'` = the bossa ostinato (non-4/4 falls back to walking). Values are added only with their implementation.
- **`StyleDefinition.intensityCap`** — optional ceiling on the per-bar ensemble arc, applied to the whole BarInfo timeline before any generator reads it (ballad: 0.6).
- **`StyleDefinition.voicingBias`** — optional multipliers over the comp voicing-choice weights (rootless A/B, shell, drop-2, quartal); how a style colors its harmony.
- **`StyleDefinition.compFigureBias`** — optional multipliers over the comp figure-planner weights, keyed by figure id; how a `compPlanning` style leans the shared library (straight: `rest: 1.3`).

---

## backing-generation.ts

Pure, Node-testable backing event generation — no Tone.js, no Web Audio. `backing-track.ts` turns these events into scheduled parts. Beat offsets are laid out straight, swung at the beat→tick conversion (`applySwingToBeats` — off-beat eighths land late), then given a few milliseconds of seeded jitter on top.

### `generateBacking(harmony, style, params): GeneratedBacking`

Entry point: generates comp first (drums read its onsets for accents), then bass, then drums. `params` (`BackingGenerationParams`) is `{ phraseId, tempo, ppq, beatsPerBar, swing, sectionMap?, timing? }`; the section map (from `Phrase.sectionMap`) drives section/chorus awareness, and bars are counted flat without it. `timing` overrides the per-role microtiming profiles and defaults to the style's own `timing` table. Returns `GeneratedBacking` = `{ bassEvents, compEvents, drumEvents }` — all carry tick-string `time` values plus a pre-swing `absBeat` for diagnostics and tests.

### `generateBackingCached(harmony, style, params): GeneratedBacking`

`generateBacking` behind a 4-entry LRU — provably safe because generation is deterministic in its inputs. The live scheduler uses this (lick-practice loops and per-key restarts regenerate the identical backing many times per session); cache hits are re-parsed from serialized JSON so every caller gets fresh objects. Keys include the full harmony content; styles key by `name`.

### `clavePhaseFor(phraseId, tempo): '32' | '23'`

The phrase-level bossa clave phase — one draw from the dedicated `clave` stream, deterministic in `(phraseId, tempo)` so the comp and drum generators (which each compute it) always agree. `'32'` = even-indexed bars carry the 3-side.

### `generateBossaBass(harmony, beatsPerBar, params, barInfos): BassLineResult`

Lives in `backing-bass.ts` and is **not** re-exported here — import it from `$lib/audio/backing-bass`. Dispatched via `StyleDefinition.bass === 'pattern'`: the surdo-derived root–fifth ostinato on the BAR grid with a per-beat chord lookup, so split bars (|Dm7 G7|) state the new root at the change point — root of the sounding chord on 1; on 3 the mid-bar chord's root when the harmony moves there (always stated), else the quality-aware fifth (the surdo drop below the root, guaranteed in band by the register policy); eighth pickups on the and-of-2 (chromatic approach when the chord changes at 3) and and-of-4 (approach when the barline brings a new chord); variation drops thin the pickups so the pattern breathes. Register sits flat around E2; events go through the same per-role timing placement as the walking line. 4/4 only — other meters fall back to the walking planner.

### `generateBassLine(harmony, beatsPerBar, params, barInfos, feelOverride?): BassLineResult`

Lives in `backing-bass.ts` (re-exported here, along with `chordToneIntervalsForBass`): the phrase-aware contour planner — register arcs per 4-bar group, coherent approach devices targeting the pitch the next downbeat will actually sound, scale-aware interior walk with anti-stutter guards, two-feel first choruses latching open to four, ornament probabilities (ghosts, pickups, octave skips, cadence triplet) scaled ×lerp(0.6, 1.4, intensity). Upright band E1–G3, leaps ≤ an octave (the octave-drop device's 13-semitone resolve excepted). `BassLineResult` is `{ events, onsetsByBar }`; `onsetsByBar` feeds the drum vocabulary's bass/kick coupling.

`feelOverride: 'two'` pins the planner to permanent two-feel — no chorus latch, no walk escapes. This is the entire ballad bass mechanism: `generateBacking` passes it whenever `style.bass === 'two'`.

### `generateComping(harmony, beatsPerBar, style, params, barInfos): { events, onsetsByBar }`

`events` are `CompEvent`s; `onsetsByBar` (`Map<bar, beatOffsets[]>`) is what `generateDrums` reads for comp/snare dialogue. A voicing type per chord (rootless A/B, shell, drop-2, or quartal where the quality suits it — seeded, quality-aware; the arc thins shells out and brings quartal color in as intensity builds, and the voice-led register center drifts lerp(58, 66, intensity)), voice-led across the sequence, placed by the style's per-bar figures; for `compPlanning` styles in 4/4 the figures come from the phrase-wide planner and guide-tone bars thin the voicing to the 3rd+7th. Off-beat (eighth) hits voice the chord sounding on the **next** beat, so pushes across a chord change anticipate the coming harmony.

### `generateDrums(beatsPerBar, style, params, barInfos, compOnsetsByBar, bassOnsetsByBar?): DrumEvent[]`

Per-bar pattern calls with a context carrying that bar's comp and bass onsets (for dialogue/coupling) and a dedicated `('drum-fill', bar)` stream (`ctx.fillRng`) so form punctuation never reshuffles the timekeeping draws. Two dedupe rules run over the whole timeline, and both must be cross-bar because the anticipated push is emitted at a negative offset and lands inside the previous bar:

1. **Loudest wins** on `(voice, absBeat)` — a later, quieter hit at the same instant is dropped.
2. **One right hand** — wherever a `crash` survives, any `ride` or `hihat` at that same instant is deleted. Kick and snare are deliberately kept (crash-with-shot is idiomatic). `suppressDownbeatRide` already handles this at the pattern level for downbeats; only `generateDrums` can see the *cross-bar* seam where an anticipated crash collides with the previous bar's ride skip.

### `buildBarInfos(totalBars, sectionMap?): BarInfo[]`

Per-bar `{ sectionIndex?, chorusIndex?, isSectionFirstBar, isSectionFinalBar, isChorusFirstBar?, isChorusFinalBar?, isFinalBar, intensity }`. A new chorus starts wherever the emitted `sourceSection` sequence restarts (body, ending 1, body, ending 2); the chorus flags mark its boundary bars (the phrase's final bar is never chorus-final — nothing follows). Bars past the last entry (harmony tail extension) belong to the last section. `intensity` is stamped by `barIntensity` (backing-intensity.ts).

### `chordToneIntervalsForBass(quality)`

`{ third, fifth, seventh | null }` semitone intervals read from `CHORD_DEFINITIONS` — min7b5 → b3/b5/b7, dim7 → b3/b5/bb7, aug7 → 3/#5/b7, sus4 → 4/5/b7. The natural 5th wins when the definition also carries a colour tone (7#11, 7b13); 6th chords walk their 6th in the 7th slot.

### `resolveBackingSwing(userSwing, style, tempo): number`

The backing's swing value. **The style owns the grid:** a `swingModel: 'fixed'` style (straight, bossa-nova, ballad) returns its `defaultSwing` unconditionally, because a bossa is straight regardless of the user's taste. Only `'tempo'` (the swing style) defers to the knob — `userSwing` when above `STRAIGHT_SWING`, otherwise `swingForTempo(bpm)` in `music/swing.ts` (Friberg–Sundström: constant ~100 ms short eighth, ≈3.5:1 cap below ~132 BPM, straight by 300).

This was inverted until 2026-08-09: any `userSwing > 0.5` overrode the style, and since the knob's minimum *is* 0.5 with a 0.05 step, every non-default position silently swung Straight and Bossa Nova. The old rule existed to keep the band on the soloist's grid; that invariant is now upheld from the other side by `resolveMelodySwing` (see backing-styles.ts) rather than by dragging the band onto the melody.

Shared by the live scheduler and the listening-lab bounce. `swingForTempo` remains banned from playback/scoring/tricks modules by a unit test, so the grid the scorer expects never varies with tempo.

### `resolveMelodySwing(userSwing, style): number` · `melodySwingForStyle(userSwing, styleId): number`

In `backing-styles.ts`. The melody's swing — what playback shifts and what the scorer expects. `'fixed'` styles return `defaultSwing` so the soloist shares the band's grid; `'tempo'` returns `userSwing` untouched. Deliberately tempo-independent and free of any `swingForTempo` reference.

Consumed by the three routes where a non-swing style is selectable (lick-practice session, ear-training, tune practice), including the swing value persisted with a recording and the one used to rescore it — otherwise a rescore would grade a take against a different grid than it was played on. Note ballad's `defaultSwing` is 0.53, so on ballad the melody grid differs from the raw knob even with the knob at 0.50.

---

## backing-timing.ts

Per-role ensemble microtiming: placement = straight beat → `applySwingToBeats` → role offset → triangular jitter → clamp ≥ 0, in ticks. `SWING_TIMING` profiles (ms): ride/bell 0±4 (the reference clock), hats 0±3, kick +2±6, snare/cross-stick +4±7, crash 0±5, bass −3±5 ("on top"), comp +12±8 (lays back). Offsets are constant milliseconds — compressed to 4% of the beat at fast tempi — and jitter is constant-ms too (the old `humanizeTicks` scaled with `120/tempo`, making slow tempi sloppier and fast tempi robotic). The three derived tables attach per style via `StyleDefinition.timing`, each built by `scaleTiming(SWING_TIMING, offsetScale, jitterScale, overrides?)`: `BALLAD_TIMING` (offsets ×1, jitter ×1.5, comp pinned to +18±12 — looser everywhere), `BOSSA_TIMING` (offsets ×0, jitter ×0.6 — on the grid and tight), `STRAIGHT_TIMING` (offsets ×0.5, **jitter unchanged** — the ensemble tightens toward the grid without becoming machine-even).

`placeEventTicks(absBeat, swing, ppq, tempo, profile, rng)` is the placement entry point; `MAX_OFFSET_BEAT_FRACTION` (0.04) is the fast-tempo clamp.

Jitter draws come from dedicated per-`(role, bar)` streams (`seedFrom(phraseId, tempo, '<role>-time', barIndex)` via `createTimingStreams`), so musical probability checks in a generator can never reshuffle another voice's — or later notes' — timing.

---

## backing-mix.ts

Per-instrument amplitude levels persist per device under `backing-mix-levels-v3`.
Every value is a gain in `[0, 3]`; unity preserves the calibrated balance. Drum
voices have separate gain nodes, so a fader changes amplitude without changing
musical velocity or sample-layer selection. The fourth Listening Studio fader is
Room. There is one overall Backing level after compression across all pages.

### `BackingMixLevels` interface, `DEFAULT_BACKING_MIX`

`bass`, `comp`, `drums`, `room` and the eight drum-voice keys default to unity.
The retired band `master` is absent. Main Master, Melody, Click and Backing
settings belong to `mixer.ts`/`mixer-policy.ts`.

### `BACKING_BASE_TRIMS`

Bass 0.05, keyboard 0.1 and kit 1.8 retain their instrument calibrations.
The historical drum-voice trims are squared into fixed amplitude calibration by
`drumCalibration`; they no longer multiply user velocity. Samplers use explicit
unity channel volume, with the former channel default and Soundfont extra gain
incorporated into named calibrations. Keyboard style corrections and the
bank-qualified bass compensation are retained.

### `migrateBackingMix(value): BackingMixLevels`

Converts v2 device mixes once: squares the former drum velocity faders and folds
the former band Master into the three instrument faders, bounded at 3. Mutes
survive. Historical saturation/compression is not exactly reproducible. The
original v2 entry remains stored; subsequent loads read v3 directly.

### `normalizeBackingMix(value): BackingMixLevels`

Merge an untrusted value over the defaults: known keys only, finite numbers only, clamped. Never throws.

### `loadBackingMix()` / `saveBackingMix(mix)`

localStorage round-trip; SSR-safe (defaults without storage).

### `voiceVelocity(base, trim): number`

Apply a voice trim to a generated drum velocity, clamped to `[0, 1]`.

### Spatial + bus policy (`DrumFamily`, `BACKING_PANS`, `ROOM_SENDS`, `ROOM_RETURN_GAIN`, `ROOM_IR_URL`, `BACKING_BUS_COMPRESSOR`)

Live playback and WAV export use the same backing bus. Bass and kick stay centered. Keys pan slightly left, snare sits just left of center, and ride and other cymbals sit to the right. The small-room sends are 15% for snare, 12% for keys, ride and other cymbals, 4% for bass and 2% for kick.

The normalized impulse response and the sends both attenuate the signal. The return trim is 3 (+9.54 dB) before the Room fader. A fader reading of 0 dB uses that reference balance. Mute removes the ambience without muting the dry instruments. Musicality meters the return after the fader and before the backing compressor, so changing Backing volume leaves the Room reading alone. Melody and count-off bypass the room.

---

## backing-track-schedule.ts

Queryable snapshot of a scheduled backing track. Two consumers: the pitch-based bleed filter asks "what backing-track MIDI was active at transport time T?" (`activeMidiAt`), and the note segmenter asks "when do backing transients land inside this recording window?" (`bleedEventsIn` — the backing replaces the metronome grid as computed bleed evidence once the click is count-in only).

### `BackingScheduleNote`, `BackingScheduleData`, `BackingTrackSchedule` interfaces

```typescript
interface BackingScheduleNote {
  midi: number;
  startSeconds: number;     // Transport-relative
  durationSeconds: number;
  source: 'bass' | 'comp';
}

interface BackingScheduleData {   // everything activeMidiAt and bleedEventsIn read, as plain data
  notes: BackingScheduleNote[];
  transientOnsets: number[];
  loopSeconds: number | null;
  offsetSeconds: number;          // Transport seconds at which the (looped) material starts
}

interface BackingTrackSchedule {
  notes: BackingScheduleNote[];
  activeMidiAt(transportSeconds: number, tolerance?: number): number[];
  transientOnsets: number[];      // every audible start (bass+comp+drums), deduped 30ms
  loopSeconds: number | null;     // loop period when the parts loop
  data: BackingScheduleData;      // the schedule as plain data, for scheduleFromData on the other side of a worker
  bleedEventsIn(recordingTransportSeconds: number, recordingDuration: number): number[];
}
```

`activeMidiAt` defaults `tolerance` to `0.15` seconds; in loop mode it wraps the query onto the first generated pass and probes symmetrically — one period later *and* one period earlier — for notes ringing across the seam. `bleedEventsIn` returns recording-relative onsets with the same 250 ms pre-recording lookback as `getMetronomeBleedOnsets`, repeated across loop passes — previously coverage silently ended after the first pass of a looped recording. Because each pass was deduped independently at build time, the concatenated multi-pass output gets a **second** sequential 30 ms dedupe: an onset just before a loop's end and one just after the next pass's start otherwise land inside the same mic window and both count as evidence. The non-loop branch needs no second pass.

Drum hits contribute to `transientOnsets` only — never to the pitched `notes` list, which the bleed filter matches against.

### `buildSchedule(bassEvents, compEvents, drumEvents, tickOffset, ppq, tempo, loopTicks?): BackingTrackSchedule`

Collapse the generated event arrays (tick-string `time` values) into the schedule. Comp chords are expanded so each voice becomes an individual schedule note; drum events feed the transient-onset lists only (unpitched — never the pitch list). `tickOffset` adds the count-in bar; `loopTicks` (default null) enables loop-aware queries. It ends in `scheduleFromData`.

### `scheduleFromData(data: BackingScheduleData): BackingTrackSchedule`

The schedule a set of data describes (2026-12-21). A schedule holds functions, so it cannot cross to a worker. The Ear Training page sends `BackingTrackSchedule.data` with a finished take, and the worker makes the schedule of it again here. `buildSchedule` ends in the same function, so both sides answer `activeMidiAt` and `bleedEventsIn` with the same arithmetic (`tests/unit/audio/backing-track-schedule.test.ts`).

---

## bleed-evidence.ts

### `resolveBleedEvidence(ctx): number[] | undefined`

The one rule for what bleed evidence the segmenter receives, shared by the scored recording surfaces (ear training — live and the authoritative replay rescore — lick practice, tune practice). Since 2026-12-21 Ear Training (the live pass and the worker's replay) and /diagnostics reach it through `readTake` (`take-score.ts`), which uses a saved take's own `backingBleedOnsets` first where it is given them. /diagnostics passes those and no schedule, so it still replays the evidence stored with the recording: `backingBleedOnsets`, else the metronome grid from the saved transport stamp. `ctx` is `{ schedule, backingTrackEnabled, metronomeEnabled, recordingTransportSeconds, tempo, recordingDuration }`. Backing enabled + schedule present → the schedule's `bleedEventsIn(...)` (the synth metronome is count-in only under backing, so the quarter-note click grid would be false evidence — and it never covered off-beat backing content); else metronome enabled → `getMetronomeBleedOnsets(...)`; else `undefined`. This also closes the old hole where metronome-off + backing-on produced no suppression at all.

---

## backing-track.ts

Backing-track scheduler: loads the instruments, calls `backing-generation.ts` for the events, and schedules them against the Tone.js Transport. Bass, comp **and drums** are all tick-placed `Tone.Part`s (drums moved off `Tone.Sequence` so their swung eighths share the swing grid). The effective swing comes from `resolveBackingSwing(options.swing, style, options.tempo)` — the style's own grid for `swingModel: 'fixed'`, the user's knob (or the tempo curve when it sits straight) for `'tempo'`. So the swing style's ride pattern swings even while the melody setting sits straight, and it swings by the *tempo curve*, not by `defaultSwing`.

**Instruments:**
- **Upright bass** — Smolken "Pizzicato" double-bass sample library
- **Comp** — `SplendidGrandPiano` (Splendid library: PPP, PP, MP, MF and FF velocity bands, with filtered PP samples reused for PPP) for piano, or `Soundfont('drawbar_organ', kit: 'MusyngKite')` for organ
- **Drums** — one `smplr.Sampler` and calibrated gain per semantic voice, grouped into kick / snare-family / cymbal panners by `DRUM_FAMILY_BY_VOICE`. `createDrumMixer` also owns an independent cross-stick count-off sampler routed through Click (Virtuosity Drums, CC0).

The CDN libraries (bass, piano, organ) load through smplr's `CacheStorage` (versioned cache `mankunku-samples-v1`) when the Cache API is available, so revisits skip the network and the instruments work offline after a first load.

**The backing bus:** calibrated bass, comp and drum voices feed `backingGain` at fixed drive 0.6, then the gentle glue compressor (`BACKING_BUS_COMPRESSOR`), then the shared Backing output gain, then `getProgramGain()`. The output gain is `4 × Backing / 0.6`; changing Backing does not change compressor drive. Melody bypasses this compressor.

Comp is panned (`BACKING_PANS.comp`); drum voices share four family panners and a `drumBus` at `BACKING_BASE_TRIMS.drums × mix.drums`. The small-room convolver takes post-pan sends per `ROOM_SENDS` and returns at `ROOM_RETURN_GAIN × mix.room` before the compressor. Drum sends include the kit trim and fader so they track the dry kit. The return node exists before the optional IR arrives; a missing IR leaves the mix dry. The decoded IR is cached across teardown.

### `getBackingMix()` / `setBackingMix(partial)`

Read / update per-instrument mix levels. Instrument and Room gains update live; drum-voice amplitude gains use a 5 ms smoothing time constant with immediate mute, without changing velocity or sample layers. Offline setup applies initial drum gains immediately, including events at time zero. Changes persist via `saveBackingMix`. The `/diagnostics/backing-mixer` page is the UI over these.

### Diagnostics types

```typescript
interface BackingTrackBeat {
  beat: number;
  bassMidi: number;
  compMidi: number[] | null;
  compVelocity: number | null;
  drumParts: string[];
  melodyMidi: number | null;
}

interface BackingTrackSegmentLog {
  chord: string;
  startBeat: number;
  durationBeats: number;
  beats: BackingTrackBeat[];
}

interface BackingTrackLog {
  timestamp: number;
  phraseId: string;
  phraseName: string;
  key: string;
  tempo: number;
  timeSignature: [number, number];
  segments: BackingTrackSegmentLog[];
}
```

### `getBackingTrackLog(count?): BackingTrackLog[]`

Return the most recent backing-track schedules (newest first). Default and internal cap are both `MAX_LOG_ENTRIES` (10). Backed by `sessionStorage` so `/diagnostics` can render schedules from prior phrase playbacks.

### `loadBackingInstruments(instrumentType?, style?, options?): Promise<void>`

Load the shared bass + comp instruments. `instrumentType` is `'piano'` (default) or `'organ'`. Bass is loaded once and reused; comp is re-loaded only when the type changes. Safe to call concurrently — an internal load-id guards against stale loads overwriting newer ones.

`options.bassRange` and `options.compRange` are `'full'` (default) or `'generated'`. Only the Musicality listening desk passes `'generated'`: its band stays in one register, so the bass loads the recordings for MIDI 28–55 and the keyboard the files MIDI 45–84 play from (`GENERATED_COMP_NOTES`): 108 of the piano's 226 files (252 MiB of decoded audio in place of 492), or 40 of the organ's 88. Inside the range each key plays the same file, pitch and velocity layer as the whole bank; a note past either end plays the nearest loaded file retuned. A `'full'` request replaces a trimmed keyboard, and a whole one serves a later `'generated'` request.

### `isBackingLoaded(range?): boolean`

Returns `true` when both bass and comp are loaded. With no argument that means the whole banks: it stays `false` while only the listening desk's bass or trimmed keyboard is loaded. `'generated'` accepts either.

### `scheduleBackingTrack(phrase, options, tickOffset, loop?, isStillCurrent?): Promise<void>`

Generate and schedule walking bass + comping + drums for a phrase.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `phrase` | `Phrase` | — | Source of harmony + time signature |
| `options` | `PlaybackOptions` | — | `{ tempo, backingStyle?, backingTrackVolume?, backingInstrument? }` |
| `tickOffset` | `number` | — | Ticks to shift events (usually one count-in bar) |
| `loop` | `boolean` | `false` | Loop bass/comp/drum parts at the end of the harmony |
| `isStillCurrent` | `() => boolean` | `() => true` | Guard for concurrent reschedules — the function bails out without touching module-level state once this returns false |

Also captures diagnostics into the log and builds a `BackingTrackSchedule` available via `getActiveSchedule()`.

### `startBackingTrack(phrase, options, keepLooping): Promise<void>`

Convenience: `loadBackingInstruments()` → `scheduleBackingTrack()` with a one-bar count-in offset. Call before `Transport.start()`.

### `getActiveSchedule(): BackingTrackSchedule | null`

Return the schedule produced by the most recent `scheduleBackingTrack()` invocation, or `null` if no backing track is active. Consumed by the bleed filter.

### `disposeBackingParts(): void`

Stop and release the current `Tone.Part`s (bass, comp, drums). Keeps the loaded instruments. Called between reschedules.

### `disposeBackingTrack(): void`

Full teardown: dispose parts, disconnect bass/comp/drum samplers and the shared gain node.

### `setBackingTrackVolume(volume: number): void`

Clamp to `0–1` and update the shared Backing level. The post-compression output gain follows `backingOutputGain(volume)`; fixed compressor drive is unchanged. Affects bass, comp, drums and their Room return together, but not Click/count-off.

### `playTransitionChords(stabs, velocity?): void`

Trigger one-off chord stabs directly on the module-level comp instrument, outside any `Tone.Part`. No-op if the comp instrument isn't loaded. Drives the inter-lick **ii-V transition cue** in lick-practice sessions (built via `getTransitionCadenceChords` in `data/progressions.ts`).

| Parameter | Type | Default | Description |
|---|---|---|---|
| `stabs` | `Array<{ notes: number[]; time: number; duration: number }>` | — | Chord stabs to trigger; `time` is absolute AudioContext seconds |
| `velocity` | `number` | `65` | MIDI velocity (0–127) |

Stab times **must** be near-now (within smplr's ~200 ms lookahead) so a later `compInstrument.stop()` (`disposeBackingParts` / teardown) can cut them. Schedule far-future stabs as Transport events that call this at fire time instead.

### `playBackingHitsNow(hits: readonly BackingHit[], time: number, ownershipPrefix?: string): () => void`

The full-rhythm-section version of the same near-now contract: triggers bass, comp and drum `BackingHit`s (from `buildTurnaroundBarEvents`, below) directly on the loaded instruments, outside any `Tone.Part`. Callers schedule each batch as a transport event and pass the callback's `time` through. The returned function cancels this batch. An ownership prefix gives each voice its own stop ID. Scheduled, immediate and offline drums all use the same mixer trigger to select a decoded velocity layer.

---

## turnaround-bar.ts

One bar of rhythm-section ii-V into a target key as plain, schedulable data — the glue between continuous deep-practice cycles. It cannot be phrase harmony: the next cycle's `scheduleNextPhrase` runs a deferred `disposeBackingParts()` that destroys not-yet-fired Part events exactly when the turnaround should sound. Nor can it be built into the super phrase: its target is the NEXT cycle's head key, decided by scores earned during the current cycle.

### `buildTurnaroundBarEvents({ progressionType, targetKey, backingStyle, tempo, swing, ppq, beatsPerBar }): TurnaroundEvent[]`

Realizes `turnaroundHarmony(progressionType, targetKey, beatsPerBar)` through `generateBacking` (seeded on `turnaround:<type>:<key>`, so each key gets its own figures and replays are identical) and returns `{ tickOffset, hit }` events relative to the bar start, sorted. Events are clamped into the bar: negative jitter plays at 0, anything pushed past the barline is dropped so it can't collide with the next cycle's downbeat. `BackingHit` is a tagged union — `{ kind: 'bass', midi, velocity, duration } | { kind: 'comp', notes, velocity, duration } | { kind: 'drum', drum, velocity }`.

`turnaroundHarmony` itself lives in `data/progressions.ts` (re-exported here) so the lead-sheet reading pause can vamp the same bar inside a super phrase without the state layer importing audio code.

---

## backing-comp-figures.ts

Swing comping vocabulary: `COMP_FIGURES` (13 one- and two-bar figures — Charleston family, off-beat pairs, pushes, pads, 2-bar Red Garland / call-answer shapes, deliberate rest — all hits on the x.0/x.5 eighth grid the anticipation convention requires) and `planCompFigures(barInfos, beatsPerBar, phraseId, tempo, figureBias?): PlannedBar[]`, a sequential planner (the optional `figureBias` — `StyleDefinition.compFigureBias` — multiplies figure weights per id) whose anti-repetition memory reshapes WEIGHTS only — each bar keeps its own `('comp-figure', bar)` seed stream, so plans are reproducible per bar and the stream-isolation guarantee holds. Plan rules: no figure three choices running; bar 0 must open with an `early` figure; cadence (section-final, non-final) bars strongly favor `push` figures with the rest damped, and a non-push 2-bar figure may not land its tail on a cadence bar; rank-2 (busiest) figures lean in (×lerp(0.7, 1.7, intensity)) and deliberate rest thins out (×lerp(2.2, 0.6)) as the arc builds; the phrase's final bar may not rest; occasional guide-tone bars (p 0.06 × lerp(1.6, 0.4) — a low-intensity color that mostly retires as the band digs in). `hitsForPlannedBar` resolves a bar's concrete hits (handling 2-bar `'cont'` tails — via `headFigureFor`, which recovers the figure that owns a continuation bar — and final-bar suppression with a resolution-pad fallback); `compFigureById` is the lookup. Consumed by `generateComping` for styles with `StyleDefinition.compPlanning`, which hand the resolved hits to the pattern function via `ctx.plannedComp` for velocity/articulation realization: pads sustain untouched, **off-beat** non-push stabs clamp to ≤ 0.7 beats, and the **final-and** hit of a push figure holds ≥ 1.1 beats so it ties across the barline. The planner runs only for `compPlanning` styles in 4/4.

---

## backing-drum-vocab.ts

Swing drum vocabulary: composable per-bar passes the swing `drumPattern` assembles, splitting the kit into a timekeeping **ostinato** (ride + hats + feathered kick) and sparse **additions** (snare dialogue, coupling kicks, fills) capped at one added voice per beat offset. All randomness flows through the caller's per-bar `drums` stream except form punctuation, which draws from the dedicated `drum-fill` stream (`ctx.fillRng`).

- **`chooseRideMode(rng, intensity)` / `rideBar(mode, barIndex, beatsPerBar, rng)`** — per-bar ride flavor (`standard` w5 / `quarters-only` w2·lerp(1.6, 0.5, I) / `skip-plus` w1.5·lerp(0.5, 1.8, I) / `broken` w1 — breathing bars early, busier sentences later): quarters on every beat (velocity 0.36–0.48, backbeats favored, a +0.05 shade on every 4th bar's downbeat), skip eighths per mode — standard after 2 and 4, skip-plus adds one after 1 or 3, broken drops one backbeat skip and speaks after 1 instead.
- **`hihatBar(beatsPerBar, rng)`** — the hi-hat on 2 & 4, the one non-negotiable. It emits the `hihat` stick voice; the source comment calls it "foot", but the pedal sample (`hihat-pedal`) is the ballad's voice, not this one.
- **`featherBar(beatsPerBar, rng, intensity)`** — feathered kick quarters at velocity 0.07–0.13 (felt, never heard); bar probability lerp(0.55, 0.9, I) — more bars sit out early in the form.
- **`snareBar(ctx, rng)`** — conversational comping: nothing (weight lerp(6, 2.5, I) — the snare talks more as the band digs in) / single ghost / ghost pair / and-of-4 accent (the accent only before a 4-bar group boundary — a setup, not a habit), plus a p 0.25 echo ghost one beat after an off-beat comp onset.
- **`couplingBar(ctx, rng)`** — kick catches off-beat comp pushes (p 0.35) and doubles swung-eighth (x.5) bass pickups from `ctx.bassOnsets` (p 0.25); the bass's triplet ornaments are deliberately not doubled.
- **`fillBar(ctx, fillRng)`** — form punctuation: light markers at 4-bar boundaries (p 0.18, one of four — two snare shapes, the Philly Joe kick bomb on the and of 3, the Moanin' side-stick on 4), one of five setup figures on every section-final bar (incl. a snare triplet and the hand-to-foot triplet, whose 1/3-beat offsets the swing conversion never touches), a chorus-top long fill on chorus-final bars (p 0.6, replacing the setup draw: a ghost–accent–ghost build over the barline whose velocities alternate the snare sample layers, foot landing the final triplet partial), and section-first punctuation (crash p 0.6 from chorus 1, else 0.25; marker and crash probabilities ×lerp(0.9, 1.08, I)) that **replaces** the downbeat ride via the returned `suppressDownbeatRide` flag: the crash — 30% of successful mid-chorus crash draws anticipating it onto the previous bar's final and, paired with the kick, on the returned `anticipated` channel (negative offsets, ostinato-bound so the one-per-offset ledger can't drop the pair; the ride then keeps the downbeat, and the cross-bar sweep in `generateDrums` clears the previous bar's tick-coincident ride/hat) — or, when the crash draw fails (p 0.35), a Blakey ride-bell accent on 1.
- **`capAdditionsPerOffset(ostinato, additions)`** — the anti-clutter ledger: first addition wins each beat offset (the caller passes fills first, then coupling kicks, then snare chatter, so form-marking hits take contested slots); ostinato hits don't count against it. The anticipated push rides the ostinato side for exactly this reason — its crash and kick share one offset.

---

## backing-lab-presets.ts / backing-bounce.ts / backing-report.ts / backing-listening-checklist.ts

The backing **listening lab** (see `documentation/contributing/backing-listening.md` for the protocol). All four modules are pure/Node-testable except the render call itself.

- **backing-lab-presets.ts** — `BACKING_LAB_PRESETS` (ii-V-I-VI loop, 12-bar F blues, rhythm-changes A, 3-chorus AABA with a `sectionMap`), `LAB_TEMPO_PRESETS` (90/160/240), `labPhraseWithSeed(preset, seed)` (suffixes the phrase id — all generation streams derive from it, so a suffix re-rolls every stream), and `buildChorusedForm(sections, choruses)` which emits the flattened harmony plus a sectionMap whose `sourceSection` restart marks each chorus boundary.
- **backing-bounce.ts** — `generateForBounce(params)` (the exact generation call the live scheduler makes, at `BOUNCE_PPQ = 192`), `bounceBacking(params, drumBuffers, roomIr?)` (renders to a WAV blob via smplr `renderOffline` at `BOUNCE_SAMPLE_RATE = 44100`, using the shared backing bus with fixed drive → glue compressor → Backing fader, panned comp, calibrated per-voice drum samplers grouped into three panned families, optional room-convolver sends, amplitude faders), `renderEventsToWav`, `renderGoldenJsonToWav` (plays a past engine's committed events through today's instruments), `eventTicksToSeconds`, `harmonyDurationBeats`, `eventsDurationSeconds`, `bounceFilename`. Output preserves the calibrated program amplitude before listening Master, with no peak normalization. A latency-free −1 dBFS sample ceiling matches live output protection; it is not a true-peak limiter. The compressor drive stays fixed at 0.6 and the Backing fader follows it, so volume changes do not change compression.

  Every instrument shares one smplr scheduler whose lookahead spans the entire render. An offline context can finish before a timer queues a second batch of notes.

  `getBounceBuffers(sampleRate)` in backing-track.ts decodes the drums and room impulse response together on an offline context. Export can run without speakers or a live playback clock. A convolver requires the impulse response to match the render rate, so a 44.1 kHz render must decode its own copy even when playback has cached one at 48 kHz. A missing response leaves the mix dry. The bounce calls `generateBacking` directly.
- **backing-report.ts** — `buildBackingReport()`: deterministic ASCII statistics over lab presets × tempi × seeds (bass intervals/stepwise/downbeat-root, comp density/placement, drum voice activity). Snapshot at `documentation/reference/backing-report.txt`, regenerated by `npm run backing:report` and pinned by `tests/unit/audio/backing-report.test.ts`; golden event fixtures live under `tests/fixtures/backing/` via `npm run backing:golden`.
- **backing-listening-checklist.ts** — `LISTENING_CHECKLIST` (the single source of truth for human listening items: `ListeningChecklistItem = { id, section, prompt, detail }`, grouped by `ChecklistSection` — swing-feel / bass / comp / drums / ensemble / mix, labelled by `CHECKLIST_SECTION_LABELS`), `buildListeningReport(meta: ListeningReportMeta, verdicts)` → markdown for PRs and the listening log (`ChecklistVerdict` is `'pass' | 'fail' | 'skip'`; `meta` is `{ presetLabel, style, tempo, seed, notes? }`).

---

## bleed-filter.ts

Reference-aware filter that rejects detected notes likely produced by backing-track audio bleeding into the microphone.

### `BleedFilterResult` interface

```typescript
interface BleedFilterResult {
  kept: DetectedNote[];
  filtered: DetectedNote[];
}
```

### `filterBleed(detected, schedule, recordingTransportSeconds, clarityFloor?): BleedFilterResult`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `detected` | `DetectedNote[]` | — | Notes from the segmenter (post onset-validation) |
| `schedule` | `BackingTrackSchedule` | — | Usually from `getActiveSchedule()` |
| `recordingTransportSeconds` | `number` | — | Transport time when recording began |
| `clarityFloor` | `number` | `0.88` | Clarity below which a pitch-matched note is rejected |

**Decision tree (per note):**
1. Compute `transportTime = recordingTransportSeconds + note.onsetTime`, then ask the schedule for active backing MIDI at that time.
2. If the detected pitch does **not** match any active backing MIDI (allowing 0 / 12 / 24 semitone aliasing), keep.
3. If clarity ≥ `0.92` (ceiling), keep — the user is clearly playing along.
4. If clarity < `clarityFloor`, reject as bleed.
5. Borderline clarity: reject only if the detected onset lands within 50 ms of a backing note start.
6. Otherwise, keep (benefit of the doubt).
