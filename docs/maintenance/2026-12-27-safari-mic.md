# Testing microphone speed on macOS

## Incident and scope

On December 27, 2026 at 4:16:16 PM PST, Safari opened two Web Audio inputs six milliseconds apart. The WebKit log recorded two high-buffer events at 4:16:17.631 PM during instrument setup. Regular conversion resumed at 4:16:46.153 and 4:16:46.313 PM. The first answer was affected throughout. A held note in the next answer fell from about 349 Hz to 331.5 Hz as the converter recovered. Three more starts on that page logged the same paired warnings 1–2 seconds after opening, with recovery in 3–4 seconds.

The observed duration ratio of 0.95 predicts a pitch shift of 1200 × log₂(1/0.95), about +88.8 cents. The room return also moves forward by about 53 ms per second. This distinguishes a clock change from a tuning error, a constant delay or the detector choosing a backing note. The [WebKit converter](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/audio/cocoa/AudioSampleDataConverter.mm#L48-L117) changes speed according to queued audio. The logs establish the high buffer. They do not identify the exact task that let it build up.

Ear Training and Lick Practice finish loading samples before opening the input. They share the native input across the analyser, room filter and recording paths. An output-connected silent worklet consumes the input continuously. It pairs raw microphone audio with the actual speaker mix on the same render clock. Only microphone audio enters the scorer.

The worker compares 200 ms blocks with up to 1.65 seconds of output delay. It tests 95%, 100% and 105% duration, looking for a strong phase-correlation peak and a second independent peak that follows the predicted delay slope. A speed fault needs at least 18 ms of delay movement and agreement within 1.5 ms. Releasing a take on the first confirmed fault prevents a later recovery from hiding it. Missing evidence leaves scoring unchanged. Short events, events at the very end, other rates, very long delays and weak speaker returns can escape. No pitch correction is applied.

## Physical evidence from the first three Safari 27.2 runs

The December 27 Mac test used the same input and output devices as the interrupted answer. All three runs returned **Inconclusive**. Each had a single confirmed normal match out of 161 blocks. No candidate delay survived past 0.7 seconds of reference audio. Direct recording was off. The WebKit log independently establishes that **all three reached high-buffer conversion**. The detector missed that event in every run. These tests cannot establish that a particular note was shifted or that the app would have caught it.

| Run and local start (PST) | Time from input connection to high buffer | Time in high buffer | Peak playback clock lag |
| --- | ---: | ---: | ---: |
| C · 5:38:11 PM | 1.529 s | 3.168 s | 2.248 s |
| B · 5:39:03 PM | 1.839 s | 3.008 s | 2.313 s |
| A · 5:39:45 PM | 1.840 s | 2.922 s | 2.290 s |

One input and preloading were insufficient. The mic stream and context both reported 44.1 kHz. Core Audio had a 48 kHz USB camera microphone and a 44.1 kHz external output. In all three tests and the original incident, Core Audio reconfigured a combined device around mic startup. WebKit [stores a voice processing unit for three seconds](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/mediastream/cocoa/CoreAudioCaptureUnit.cpp#L286-L300). High buffer began before the release. Output stopped on the combined device at release and restarted on the external device while mic input remained open. The timing suggests a route change as a contributor. The device rates alone do not establish a conversion error.

On each test, the requested microphone position fell behind the oldest available frame. In A, for example, Safari requested frame 116000 and the earliest available frame was 155300. WebKit [resets its read offset after an out-of-range pull](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/audio/cocoa/AudioSampleDataSource.mm#L270-L300). Regular conversion resumed 11–152 ms after the logged read failures. The original incident had no such logged reset. Catching up gradually instead is consistent with its much longer recovery.

## Mac Safari procedure

1. Run `npm run test:safari-mic` from the checkout after installing dependencies. Open **http://127.0.0.1:4286/** manually in Safari. The page is local and independent of the app account. Check the synthetic fast-to-normal result first.
2. Use the same input and speakers as practice, at comfortable volume. Close other tabs using the mic and keep this tab active. Allow access when asked. Treat the first permission prompt as a separate run.
3. Compare **A** and **D**. Both load the samples first. A connects the Web Audio input immediately. D opens the microphone, waits six seconds before creating its Web Audio source, then starts the same test. This delay is an experiment confined to the test page. B opens the mic before decoding and C also creates a second input. Every run uses a fresh context, the practice mic constraints and monitor, and the same 32 seconds of broadband noise. Leave direct recording off for the comparison.
4. Select **Save results** before closing the page. The JSON includes paired wall and audio clocks sampled every 100 ms from mic readiness, the input attachment time, sample rates, processing flags and match data. Audio stays in memory. Run `sh scripts/safari-mic/events.sh` within 30 minutes. Compare local event times with the UTC start plus each mark's wall time. Other tabs can appear in the log. An empty log gives no evidence of a pass.
5. Repeat after quitting Safari and reopening it, rotating the first mode across launches. For a warm comparison in the actual app, use a build containing the change, play the same exercise with backing, then retry without reloading. Preserve existing site settings. A clean synthetic run or a Linux WebKit pass cannot clear macOS capture.

**Interpretation.** D tests whether delaying the input connection moves the clock stall ahead of capture. Look for release before attachment, little lag after attachment, no high-buffer event or out-of-range read, and normal acoustic matches. Repeat in reverse order. Inconclusive means there was too little acoustic evidence. A clock lag by itself does not prove microphone corruption. A high buffer with no acoustic alert is a missed warning even if the clock later recovers.

**Independent check.** Repeat with direct recording enabled. A normal direct track and a fast Web Audio input implicate the Web Audio path. With headphones, rustle paper continuously near the mic and compare Web Audio to the direct track. This checks their relative speed only. Both can share an upstream fault. An unsupported recording codec can leave the comparison inconclusive.

## Regression coverage

- `npm run test:sandbox -- unit tests/unit/audio/capture-rate.test.ts` exercises signal matching without devices.
- `npm run test:e2e -- capture-rate.spec.ts safari-mic.spec.ts --project=chromium --project=webkit` runs the practice retry flows and the standalone page with synthetic input in Linux.
- The reported microphone take matched the accelerated rate at five window offsets using the backing portion of the matching mix. A development check against 69 unrelated recordings at five offsets and delayed copies at normal speed produced no alerts. These are calibration observations, not an estimate of sensitivity or false alarm rate. No private recordings are included.
