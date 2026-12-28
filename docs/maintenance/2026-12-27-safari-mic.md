# Testing microphone speed on macOS

## Incident and scope

On December 27, 2026 at 4:16:16 PM PST, Safari opened two Web Audio inputs six milliseconds apart. The WebKit log recorded two high-buffer events at 4:16:17.631 PM during instrument setup. Regular conversion resumed at 4:16:46.153 and 4:16:46.313 PM. The first answer was affected throughout. A held note in the next answer fell from about 349 Hz to 331.5 Hz as the converter recovered. Three more starts on that page logged the same paired warnings 1–2 seconds after opening, with recovery in 3–4 seconds.

The observed duration ratio of 0.95 predicts a pitch shift of 1200 × log₂(1/0.95), about +88.8 cents. The room return also moves forward by about 53 ms per second. This distinguishes a clock change from a tuning error, a constant delay or the detector choosing a backing note. The [WebKit converter](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/audio/cocoa/AudioSampleDataConverter.mm#L48-L117) changes speed according to queued audio. The logs establish the high buffer. They do not identify the exact task that let it build up.

Ear Training and Lick Practice finish loading samples before opening the input. They share the native input across the analyser, room filter and recording paths. An output-connected silent worklet consumes the input continuously. It pairs raw microphone audio with the actual speaker mix on the same render clock. Only microphone audio enters the scorer.

The worker compares 200 ms blocks with up to 1.65 seconds of output delay. It tests 95%, 100% and 105% duration, looking for a strong phase-correlation peak and a second independent peak that follows the predicted delay slope. A speed fault needs at least 18 ms of delay movement and agreement within 1.5 ms. Releasing a take on the first confirmed fault prevents a later recovery from hiding it. Missing evidence leaves scoring unchanged. Short events, events at the very end, other rates, very long delays and weak speaker returns can escape. No pitch correction is applied.

## Closing a take

At the end of each answer or pass, practice sends a numbered message through the worklet and then the worker. Both queues preserve order. The page freezes the recording and detector readings at the boundary and keeps the fault handler active until the message returns. A confirmed fault discards that pass before either score or progress can be saved. Lick Practice captures the next scheduled pass on its original downbeat. Each closed window keeps its own readings and recording while progress and cycle changes wait for the result. A fault discards the provisional next window too, so Resume starts with the affected pass. Ear Training keeps the previous miss count only for the same lick. In both modes, Pause and in-app navigation wait for a closed take to reach local progress and the background save queue. End Session also waits before building the report. During this check the page requests browser confirmation on reload or close. Browsers can suppress the prompt. Confirming the exit or force-quitting can lose both the pending score and its recording.

Each pass keeps the tempo, swing and instrument settings in effect at close. Ear Training also keeps the scale for both proficiency and diagnostic metadata, even if cloud settings arrive before the verdict. A detected deployment and recovery from a failed page load both wait for local progress before replacing the document. Only the latest destination can trigger the reload. These full reloads also give pending recording saves up to four seconds to finish, allowing for the three-second database open timeout. A stalled recorder or database can still cost the recording. Ordinary in-app navigation lets those saves continue in the background.

A verified account switch or sign-out ends the practice session before the reload. Even if the browser stays open, the old session cannot submit pending scores, start a recording write or apply a late replay correction to the next account. An unverified sign-out during a network outage leaves the original session active. Switching accounts deliberately discards an answer still awaiting verification. Neither the new account nor an unauthenticated background process can finish a score on behalf of the previous player. If another tab announces the switch through the account channel or storage, the practice tab stops the microphone and retires pending work before requesting a reload. A skipped reload leaves practice disabled until the server confirms the account.

A practice reset records a new marker for the account before clearing history. Other tabs stop practice, and delayed scores and recording writes check the marker again before writing. The previous release removes the history metadata during reset. Practice initializes missing metadata to JSON `null` so it can also detect that removal, even for a first take. During an upgrade or rollback, reload older tabs before practicing. Already open practice pages running the previous release cannot gain these protections until they reload.

The microphone marker covers complete blocks through the end of a pass. If the worker backlog forces the tap to drop a block during that pass, the page rejects the result even if the remaining replies arrive on time. The next pass starts with a clean boundary. A partial block or an unavailable monitor supplies no evidence. If an active monitor fails before or during this wait, it immediately interrupts the take. A wait longer than 750 ms has the same effect. Closing the monitor releases the wait. A fresh microphone setup starts a new monitor.

The standalone test waits for the same marker before reporting speed. It reports an incomplete check as inconclusive. The standalone test lets Stop finish while the browser still shows a permission prompt. If permission is granted later, the abandoned request releases every track.

## Physical evidence from the first three Safari 27.2 runs

The December 27 Mac test used the same input and output devices as the interrupted answer. All three runs returned **Inconclusive**. Each had a single confirmed normal match out of 161 blocks. No candidate delay survived past 0.7 seconds of reference audio. Direct recording was off. The WebKit log independently establishes that **all three reached high-buffer conversion**. The detector missed that event in every run. These tests cannot establish that a particular note was shifted or that the app would have caught it.

| Run and local start (PST) | Time from input connection to high buffer | Time in high buffer | Peak playback clock lag |
| --- | ---: | ---: | ---: |
| C · 5:38:11 PM | 1.529 s | 3.168 s | 2.248 s |
| B · 5:39:03 PM | 1.839 s | 3.008 s | 2.313 s |
| A · 5:39:45 PM | 1.840 s | 2.922 s | 2.290 s |

One input and preloading were insufficient. The mic stream and context both reported 44.1 kHz. Core Audio had a 48 kHz USB camera microphone and a 44.1 kHz external output. In all three tests and the original incident, Core Audio reconfigured a combined device around mic startup. WebKit [stores a voice processing unit for three seconds](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/mediastream/cocoa/CoreAudioCaptureUnit.cpp#L286-L300). High buffer began before the release. Output stopped on the combined device at release and restarted on the external device while mic input remained open. The timing suggests a route change as a contributor. The device rates alone do not establish a conversion error.

On each test, the requested microphone position fell behind the oldest available frame. In A, for example, Safari requested frame 116000 and the earliest available frame was 155300. WebKit [resets its read offset after an out-of-range pull](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/audio/cocoa/AudioSampleDataSource.mm#L270-L300). Regular conversion resumed 11–152 ms after the logged read failures. The original incident had no such logged reset. Catching up gradually instead is consistent with its much longer recovery.

## Separating startup from acoustic evidence

In **D**, opening the mic and waiting six seconds before creating its source moved 2,228 ms of clock lag ahead of attachment. Peak lag afterwards was 2 ms. The Mac logged no high-buffer warning during that run. The acoustic result was still inconclusive. A steady playback clock alone cannot establish microphone speed.

On desktop Mac Safari, Ear Training and Lick Practice now leave the stream open without a Web Audio source for at least 4.2 seconds. The minimum covers the observed second route change. The last 900 ms must show a running context with no more than 25 ms cumulative drift from the observation baseline. Poll gaps over 300 ms restart the observation. Replaying D gives attachment at 5.488 seconds, after both stalls. A ten-second timeout or a disconnected track releases the input and offers a retry before any count-in. These bounds are empirical. A later device change can still interrupt a take.

D’s early peaks at about 89 ms faded as playback history filled. The old search whitened over two seconds of playback against each 200 ms mic block. With a simulated constant weak return, a reflection and independent noise, it matched zero of the last 30 blocks. The first revision matched 29. The saved Mac reports have no audio, so this reproduces a failure mechanism without establishing the room signal level in D.

The full-history search still runs first. If unconfirmed, the worker searches overlapping 330 ms sections across the same 1.65 seconds of delays. Each section has its own correlation background. The fallback needs three independent blocks with consistent delay motion. The two searches keep separate histories. Using short sections alone missed three of the five original recording offsets and produced a false alarm in the control set. The combined search detected all five with no alerts in the 414 controls below.

## First automatic run on the Mac

**E** started at 8:20:26 PM PST on December 27. Safari released the voice processing unit at 8:20:33.212 PM and attached the Web Audio source at 8:20:34.999 PM, 4.864 seconds after mic readiness. The two clock stalls consumed 1,486 ms before attachment. Peak lag afterwards was 1 ms. No high-buffer or out-of-range read appeared in the corresponding WebKit log. This supports the startup fix for that run.

All 161 observations arrived at 200 ms intervals. All 47 confirmed returns were normal, with delays of 89–92 ms. The longest gap between confirmations was 4.6 seconds. Around 6.4 seconds the mic level fell by about 8.7 dB without a manual adjustment or a corresponding volume event in the Core Audio log. The cause is unknown. The first E report included mic RMS only.

The revised detector can also confirm **normal** speed from three winning normal-rate peaks in five observations, including the current one. Their delay range must fit within 3.5 ms and each must have at least half the usual peak power relative to background. This allows nearby reflections to trade places. Either changed rate moves over 9 ms in one observation. Only full-strength peaks can trigger the existing speed fault check. No previous match can stand in for a missing current return.

A simulation with competing reflections and a similar level drop gave 56 normal matches out of 160 before this change and 156 afterwards. The longest interval between matches fell from 4.0 to 0.6 seconds. A separate test preserved a four-second dropout. Testing the reference noise against 70 unrelated recordings at two offsets gave no matches over 2,973 blocks. Only another physical run can establish the new coverage on the Mac.

## Mac Safari procedure

1. Run `npm run test:safari-mic` from the checkout after installing dependencies. Open **http://127.0.0.1:4286/** manually in Safari. The page is local and independent of the app account. Check the synthetic fast-to-normal result first.
2. Use the same input and speakers as practice, at comfortable volume. Close other tabs using the mic and keep this tab active. Allow access when asked. Treat the first permission prompt as a separate run.
3. Start with **E**, which uses the same automatic wait as practice. Check for **Clock settled**, little lag after connection and **Normal speed observed** across the 32 seconds of sound. A skipped wait means the browser did not match Mac Safari. Leave direct recording off for this comparison. A connects immediately, D waits six seconds, B opens the mic before decoding and C also creates a second input. All five use a fresh context, the practice mic constraints and the same detector.
4. Select **Save results** even on a timeout. The JSON contains paired wall and audio clocks from mic readiness, attachment timing, processing flags, per-block microphone and digital output RMS, matches and gaps. The output measurement is taken before the physical speakers. `coverage.grouped` counts confirmations from repeated weak returns. Audio stays in memory. Run `sh scripts/safari-mic/events.sh` within 30 minutes. Compare local event times with the UTC start plus each mark's wall time. Other tabs can appear in the log. An empty log gives no evidence of a pass.
5. Repeat after quitting Safari and reopening it, rotating the first mode across launches. For a warm comparison in the actual app, use a build containing the change, play the same exercise with backing, then retry without reloading. Preserve existing site settings. A clean synthetic run or a Linux WebKit pass cannot clear macOS capture.

**Interpretation.** D tests whether delaying the input connection moves the clock stall ahead of capture. Look for release before attachment, little lag after attachment, no high-buffer event or out-of-range read, and normal acoustic matches. Repeat in reverse order. Inconclusive means there was too little acoustic evidence. A clock lag by itself does not prove microphone corruption. A high buffer with no acoustic alert is a missed warning even if the clock later recovers.

**Independent check.** Repeat with direct recording enabled. A normal direct track and a fast Web Audio input implicate the Web Audio path. With headphones, rustle paper continuously near the mic and compare Web Audio to the direct track. This checks their relative speed only. Both can share an upstream fault. An unsupported recording codec can leave the comparison inconclusive.

## Regression coverage

- `npm run test:sandbox -- unit tests/unit/audio/capture-rate.test.ts tests/unit/audio/capture-weak.test.ts tests/unit/audio/mic-stabilization.test.ts` exercises signal matching and replays the Mac clock trace without devices.
- `npm run test:e2e -- capture-rate.spec.ts capture-rate-boundary.spec.ts capture-rate-handoff.spec.ts safari-mic.spec.ts --project=chromium --project=webkit` runs the practice retry flows and the standalone page with synthetic input in Linux.
- The reported microphone take matched the accelerated rate at five window offsets using the backing portion of the matching mix. A development check against 69 unrelated recordings at five offsets and delayed copies at normal speed produced no alerts. These are calibration observations, not an estimate of sensitivity or false alarm rate. No private recordings are included.
