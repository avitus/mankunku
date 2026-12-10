# Browser test exclusions on December 10, 2026

The audit covered 152 ordinary Playwright spec files and nine opt-in diagnostics on the development branch. Every explicit skip in an ordinary spec was conditional. No ordinary spec used an unconditional skip, fixme, focused test, or expected-failure marker.

## Engine-specific cases

| Scope | Affected cases |
| --- | --- |
| Chromium only | [Speaker-room checks](../../tests/e2e/speaker-room.spec.ts) cover the Settings speaker check, two attempts without calibration, stereo subtraction in both practice modes, stop/retry after each failure, and releasing a calibration microphone or remembering a negative result. |
| WebKit only | [Playback budget](../../tests/e2e/musicality-playback-budget.spec.ts) covers four seeds with each of two keyboard instruments. |
| Chromium and WebKit | [Backing WAV renders](../../tests/e2e/backing-render-audio.spec.ts) check both the full bounce and the isolated bass and piano stems. |
| Firefox exception | [Native ownership cancellation](../../tests/e2e/backing-native-arming.spec.ts#L8) skips the mid-render cancellation scenario on Firefox because its offline context lacks the required suspension API. |

## Linux Firefox without a real-time audio sink

Linux CI and the standard Linux sandbox skip the cases linked below. Each link points to a test or a shared setup call that applies the restriction. Parameterized definitions cover every value in their local loop. The three definitions in `ear-training-audio.spec.ts` can run on an executor that supplies `MANKUNKU_TEST_AUDIO_SINK=1`.

| Spec | Audio guard by source line |
| --- | --- |
| `accompaniment-meter.spec.ts` | [9](../../tests/e2e/accompaniment-meter.spec.ts#L9) |
| `accompaniment-release.spec.ts` | [31](../../tests/e2e/accompaniment-release.spec.ts#L31) |
| `audio-mixer.spec.ts` | [86](../../tests/e2e/audio-mixer.spec.ts#L86) |
| `backing-drum-timing.spec.ts` | [7](../../tests/e2e/backing-drum-timing.spec.ts#L7) |
| `backing-native-arming.spec.ts` | [103](../../tests/e2e/backing-native-arming.spec.ts#L103) |
| `ear-training-audio.spec.ts` | [10](../../tests/e2e/ear-training-audio.spec.ts#L10), [87](../../tests/e2e/ear-training-audio.spec.ts#L87), [113](../../tests/e2e/ear-training-audio.spec.ts#L113) |
| `ear-training.spec.ts` | [61](../../tests/e2e/ear-training.spec.ts#L61), [129](../../tests/e2e/ear-training.spec.ts#L129), [223](../../tests/e2e/ear-training.spec.ts#L223) |
| `lick-detail.spec.ts` | [179](../../tests/e2e/lick-detail.spec.ts#L179) |
| `lick-practice-daily-report.spec.ts` | [18](../../tests/e2e/lick-practice-daily-report.spec.ts#L18), [67](../../tests/e2e/lick-practice-daily-report.spec.ts#L67), [95](../../tests/e2e/lick-practice-daily-report.spec.ts#L95) |
| `lick-practice-deep.spec.ts` | [17](../../tests/e2e/lick-practice-deep.spec.ts#L17), [115](../../tests/e2e/lick-practice-deep.spec.ts#L115), [218](../../tests/e2e/lick-practice-deep.spec.ts#L218), [235](../../tests/e2e/lick-practice-deep.spec.ts#L235) |
| `lick-practice-focus-drill.spec.ts` | [22](../../tests/e2e/lick-practice-focus-drill.spec.ts#L22) |
| `lick-practice-focus-target.spec.ts` | [37](../../tests/e2e/lick-practice-focus-target.spec.ts#L37) |
| `lick-practice-lead-sheet.spec.ts` | [20](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L20), [114](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L114), [145](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L145), [207](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L207) |
| `lick-practice-session.spec.ts` | [29](../../tests/e2e/lick-practice-session.spec.ts#L29), [84](../../tests/e2e/lick-practice-session.spec.ts#L84), [155](../../tests/e2e/lick-practice-session.spec.ts#L155) |
| `microphone-scoring.spec.ts` | [8](../../tests/e2e/microphone-scoring.spec.ts#L8), [129](../../tests/e2e/microphone-scoring.spec.ts#L129) |
| `musicality-ballad-return.spec.ts` | [11](../../tests/e2e/musicality-ballad-return.spec.ts#L11) |
| `musicality-ballad-third.spec.ts` | [11](../../tests/e2e/musicality-ballad-third.spec.ts#L11) |
| `musicality-bossa-pickup.spec.ts` | [11](../../tests/e2e/musicality-bossa-pickup.spec.ts#L11) |
| `musicality-broken-two.spec.ts` | [11](../../tests/e2e/musicality-broken-two.spec.ts#L11) |
| `musicality-common-tones.spec.ts` | [19](../../tests/e2e/musicality-common-tones.spec.ts#L19) |
| `musicality-cross-bar.spec.ts` | [10](../../tests/e2e/musicality-cross-bar.spec.ts#L10) |
| `musicality-desk.spec.ts` | [77](../../tests/e2e/musicality-desk.spec.ts#L77) |
| `musicality-displaced-answer.spec.ts` | [11](../../tests/e2e/musicality-displaced-answer.spec.ts#L11) |
| `musicality-dominant-riff.spec.ts` | [11](../../tests/e2e/musicality-dominant-riff.spec.ts#L11) |
| `musicality-eighth-anticipation.spec.ts` | [44](../../tests/e2e/musicality-eighth-anticipation.spec.ts#L44) |
| `musicality-ensemble-colors.spec.ts` | [10](../../tests/e2e/musicality-ensemble-colors.spec.ts#L10) |
| `musicality-ensemble-continuity.spec.ts` | [11](../../tests/e2e/musicality-ensemble-continuity.spec.ts#L11) |
| `musicality-feedback-save.spec.ts` | [21](../../tests/e2e/musicality-feedback-save.spec.ts#L21) |
| `musicality-inner-motion.spec.ts` | [11](../../tests/e2e/musicality-inner-motion.spec.ts#L11) |
| `musicality-keyboard-melodic-handoff.spec.ts` | [11](../../tests/e2e/musicality-keyboard-melodic-handoff.spec.ts#L11) |
| `musicality-listening-ballad-colors.spec.ts` | [19](../../tests/e2e/musicality-listening-ballad-colors.spec.ts#L19) |
| `musicality-listening-bossa-terminal.spec.ts` | [14](../../tests/e2e/musicality-listening-bossa-terminal.spec.ts#L14) |
| `musicality-listening-lifecycle.spec.ts` | [12](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L12), [99](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L99), [121](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L121), [151](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L151), [170](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L170), [203](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L203) |
| `musicality-listening-local-aaba.spec.ts` | [13](../../tests/e2e/musicality-listening-local-aaba.spec.ts#L13), [94](../../tests/e2e/musicality-listening-local-aaba.spec.ts#L94), [185](../../tests/e2e/musicality-listening-local-aaba.spec.ts#L185) |
| `musicality-listening-native-rhythm.spec.ts` | [11](../../tests/e2e/musicality-listening-native-rhythm.spec.ts#L11) |
| `musicality-listening-replies.spec.ts` | [13](../../tests/e2e/musicality-listening-replies.spec.ts#L13), [43](../../tests/e2e/musicality-listening-replies.spec.ts#L43), [72](../../tests/e2e/musicality-listening-replies.spec.ts#L72) |
| `musicality-listening-returns.spec.ts` | [14](../../tests/e2e/musicality-listening-returns.spec.ts#L14), [45](../../tests/e2e/musicality-listening-returns.spec.ts#L45), [83](../../tests/e2e/musicality-listening-returns.spec.ts#L83) |
| `musicality-listening-solo-memory.spec.ts` | [16](../../tests/e2e/musicality-listening-solo-memory.spec.ts#L16), [60](../../tests/e2e/musicality-listening-solo-memory.spec.ts#L60) |
| `musicality-listening-terminal.spec.ts` | [40](../../tests/e2e/musicality-listening-terminal.spec.ts#L40), [136](../../tests/e2e/musicality-listening-terminal.spec.ts#L136) |
| `musicality-longer-sentences.spec.ts` | [11](../../tests/e2e/musicality-longer-sentences.spec.ts#L11) |
| `musicality-melodic-handoff.spec.ts` | [11](../../tests/e2e/musicality-melodic-handoff.spec.ts#L11) |
| `musicality-mixer.spec.ts` | [62](../../tests/e2e/musicality-mixer.spec.ts#L62) |
| `musicality-native-handoff.spec.ts` | [17](../../tests/e2e/musicality-native-handoff.spec.ts#L17) |
| `musicality-performance-arc.spec.ts` | [116](../../tests/e2e/musicality-performance-arc.spec.ts#L116) |
| `musicality-phrase-colors.spec.ts` | [9](../../tests/e2e/musicality-phrase-colors.spec.ts#L9) |
| `musicality-phrase-dialogue.spec.ts` | [9](../../tests/e2e/musicality-phrase-dialogue.spec.ts#L9) |
| `musicality-quarter-anticipation.spec.ts` | [11](../../tests/e2e/musicality-quarter-anticipation.spec.ts#L11) |
| `musicality-rhythm-memory.spec.ts` | [11](../../tests/e2e/musicality-rhythm-memory.spec.ts#L11) |
| `musicality-ride-triplet.spec.ts` | [11](../../tests/e2e/musicality-ride-triplet.spec.ts#L11) |
| `musicality-trio-conversation.spec.ts` | [9](../../tests/e2e/musicality-trio-conversation.spec.ts#L9) |
| `record-lick.spec.ts` | [16](../../tests/e2e/record-lick.spec.ts#L16) |
| `recorder-editor-pitch.spec.ts` | [8](../../tests/e2e/recorder-editor-pitch.spec.ts#L8) |
| `solo-listening.spec.ts` | [48](../../tests/e2e/solo-listening.spec.ts#L48), [251](../../tests/e2e/solo-listening.spec.ts#L251) |
| `tricks.spec.ts` | [235](../../tests/e2e/tricks.spec.ts#L235), [268](../../tests/e2e/tricks.spec.ts#L268) |
| `tune-desk.spec.ts` | [132](../../tests/e2e/tune-desk.spec.ts#L132), [163](../../tests/e2e/tune-desk.spec.ts#L163), [224](../../tests/e2e/tune-desk.spec.ts#L224) |
| `tune-endings-a-train.spec.ts` | [386](../../tests/e2e/tune-endings-a-train.spec.ts#L386) |
| `tune-follow-visibility.spec.ts` | [8](../../tests/e2e/tune-follow-visibility.spec.ts#L8) |
| `tune-harmonic-regions.spec.ts` | [48](../../tests/e2e/tune-harmonic-regions.spec.ts#L48), [67](../../tests/e2e/tune-harmonic-regions.spec.ts#L67) |
| `tune-head-layout.spec.ts` | [15](../../tests/e2e/tune-head-layout.spec.ts#L15) |
| `tune-jam-endings.spec.ts` | [54](../../tests/e2e/tune-jam-endings.spec.ts#L54), [110](../../tests/e2e/tune-jam-endings.spec.ts#L110), [134](../../tests/e2e/tune-jam-endings.spec.ts#L134) |
| `tune-jam.spec.ts` | [46](../../tests/e2e/tune-jam.spec.ts#L46), [91](../../tests/e2e/tune-jam.spec.ts#L91) |
| `tune-playback-preferences.spec.ts` | [78](../../tests/e2e/tune-playback-preferences.spec.ts#L78) |
| `tune-practice-setup.spec.ts` | [137](../../tests/e2e/tune-practice-setup.spec.ts#L137) |
| `tune-practice.spec.ts` | [293](../../tests/e2e/tune-practice.spec.ts#L293), [327](../../tests/e2e/tune-practice.spec.ts#L327), [379](../../tests/e2e/tune-practice.spec.ts#L379), [421](../../tests/e2e/tune-practice.spec.ts#L421), [473](../../tests/e2e/tune-practice.spec.ts#L473), [510](../../tests/e2e/tune-practice.spec.ts#L510), [636](../../tests/e2e/tune-practice.spec.ts#L636), [695](../../tests/e2e/tune-practice.spec.ts#L695) |
| `tune-session-options.spec.ts` | [76](../../tests/e2e/tune-session-options.spec.ts#L76), [129](../../tests/e2e/tune-session-options.spec.ts#L129) |

The guard in `record-lick.spec.ts` covers its entire Studio Desk group. In `solo-listening.spec.ts` it covers every case through the shared `setup` helper or the explicit rolling-playback guard. Listening tests that call `playToBar` inherit its real-time guard.

Two tests have partial engine coverage. [Tune import recovery](../../tests/e2e/tune-compact-desk.spec.ts#L31) checks recovery on all engines and ends before the headless Linux Firefox count-in. [Microphone scoring](../../tests/e2e/microphone-scoring.spec.ts#L108) checks mixed-file spectral power only on Chromium.

## Explicit diagnostics

The diagnostics configuration selects these files separately. The [sandbox guide](../../tests/e2e/README.md#artifact-recording-tools) lists their commands.

| Diagnostic | Measurement or output |
| --- | --- |
| [audio-mixer-reference](../../tests/e2e/audio-mixer-reference.diagnostic.ts) | Native mixer reference levels and WAV output |
| [backing-bass-selection](../../tests/e2e/backing-bass-selection.diagnostic.ts) | Real bass layers and velocity transitions |
| [backing-calibration](../../tests/e2e/backing-calibration.diagnostic.ts) | Drum and instrument peaks |
| [backing-keyboard-level](../../tests/e2e/backing-keyboard-level.diagnostic.ts) | Keyboard balance and clipping |
| [backing-keyboard-phrasing](../../tests/e2e/backing-keyboard-phrasing.diagnostic.ts) | Keyboard phrasing over the release, seed, style and tune matrix |
| [backing-milestone-render](../../tests/e2e/backing-milestone-render.diagnostic.ts) | WAV files from milestone event captures |
| [backing-pitched-timing](../../tests/e2e/backing-pitched-timing.diagnostic.ts) | Bass and piano attack times in a dry render |
| [musicality-native-audio](../../tests/e2e/musicality-native-audio.diagnostic.ts) | Native instrument signal and bass calibration |
| [record-omr-fixtures](../../tests/e2e/record-omr-fixtures.diagnostic.ts) | PDF-import recognition fixtures |

The bass-selection, pitched-timing and native-audio diagnostics check that the isolated sandbox is active. Pitched timing and the native-audio full-tune cases also require real-time audio.
