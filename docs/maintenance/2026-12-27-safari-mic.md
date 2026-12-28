# Testing microphone speed on macOS

## Incident and scope

On December 27, 2026 at 4:16:16 PM PST, Safari opened two Web Audio inputs six milliseconds apart. The WebKit log recorded two high-buffer events at 4:16:17.631 PM during instrument setup. Regular conversion resumed at 4:16:46.153 and 4:16:46.313 PM. The first answer was affected throughout. A held note in the next answer fell from about 349 Hz to 331.5 Hz as the converter recovered. Three more starts on that page logged the same paired warnings 1–2 seconds after opening, with recovery in 3–4 seconds.

The observed duration ratio of 0.95 predicts a pitch shift of 1200 × log₂(1/0.95), about +88.8 cents. The room return also moves forward by about 53 ms per second. This distinguishes a clock change from a tuning error, a constant delay or the detector choosing a backing note. The [WebKit converter](https://github.com/WebKit/WebKit/blob/WebKit-7625.2.8.11.9/Source/WebCore/platform/audio/cocoa/AudioSampleDataConverter.mm#L48-L117) changes speed according to queued audio. The logs establish the high buffer. They do not identify the exact task that let it build up.

Ear Training and Lick Practice finish loading samples before opening the input. They share the native input across the analyser, room filter and recording paths. An output-connected silent worklet consumes the input continuously. It pairs raw microphone audio with the actual speaker mix on the same render clock. Only microphone audio enters the scorer.

The worker compares 200 ms blocks with up to 1.65 seconds of output delay. It tests 95%, 100% and 105% duration, looking for a strong phase-correlation peak and a second independent peak that follows the predicted delay slope. A speed fault needs at least 18 ms of delay movement and agreement within 1.5 ms. Releasing a take on the first confirmed fault prevents a later recovery from hiding it. Missing evidence leaves scoring unchanged. Short events, events at the very end, other rates, very long delays and weak speaker returns can escape. No pitch correction is applied.

## Mac Safari procedure

1. Run `npm run test:safari-mic` from the checkout after installing dependencies. Open **http://127.0.0.1:4286/** manually in Safari. The page is local and independent of the app account. Check the synthetic fast-to-normal result first.
2. Use the same input and speakers as practice, at comfortable volume. Close other tabs using the mic and keep this tab active. Allow access when asked. Treat the first permission prompt as a separate run.
3. Run **C**, **B**, **A**, then **A**, **B**, **C**. Every run uses a fresh AudioContext and microphone. A opens the mic after decoding. B opens it before decoding. C also creates the second input. All three decode the same local soprano and drum samples, use the practice constraints and monitor, and play the same 32 seconds of quiet broadband noise. These are controlled variations on setup, not a reconstruction of the whole app. Keep the direct-track option off for this comparison.
4. Select **Save results** before closing the page. The JSON contains timing, sample rates, browser, processing flags and match data. Audio stays in memory. For Safari's own clock evidence run `sh scripts/safari-mic/events.sh` within ten minutes. Its times are local. The JSON start time is UTC. Match each run by its start time and source count. The log can include other Safari tabs.
5. Repeat after quitting Safari and reopening it, rotating the first mode across launches. For a warm comparison in the actual app, use a build containing the change, play the same exercise with backing, then retry without reloading. Preserve existing site settings. A clean synthetic run or a Linux WebKit pass cannot clear macOS capture.

**Interpretation.** Compare C with B for source count and B with A for opening order. A fast or slow result reports the first confirmed change and any recovery. A normal result requires matches across the run, including startup and the end. Inconclusive means there was too little usable evidence. A clock lag by itself does not prove microphone corruption. If all three modes remain normal, the trigger was not reproduced. A repeatable fault in A means the startup mitigation is insufficient.

**Independent check.** Repeat with direct recording enabled. A normal direct track and a fast Web Audio input implicate the Web Audio path. With headphones, rustle paper continuously near the mic and compare Web Audio to the direct track. This checks their relative speed only. Both can share an upstream fault. An unsupported recording codec can leave the comparison inconclusive.

## Regression coverage

- `npm run test:sandbox -- unit tests/unit/audio/capture-rate.test.ts` exercises signal matching without devices.
- `npm run test:e2e -- capture-rate.spec.ts safari-mic.spec.ts --project=chromium --project=webkit` runs the practice retry flows and the standalone page with synthetic input in Linux.
- The reported microphone take matched the accelerated rate at five window offsets using the backing portion of the matching mix. A development check against 69 unrelated recordings at five offsets and delayed copies at normal speed produced no alerts. These are calibration observations, not an estimate of sensitivity or false alarm rate. No private recordings are included.
