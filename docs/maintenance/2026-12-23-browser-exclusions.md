# Conditional browser coverage, December 23, 2026

Playwright discovers 214 ordinary specs. No unconditional skip, focus, fixme or expected failure was found in those specs. The table lists the source of each condition. One definition can generate several cases or guard only part of a file.

- **Real-time suite** means [requireRealtimeAudio](../../tests/e2e/fixtures/realtime-audio.ts). The ordinary CI job sets `E2E_REALTIME=skip`. The separate real-time job selects those files by the literal call in the spec. It uses Chromium on impacted branches, Chromium and WebKit for full runs and main. A WebKit-only budget case therefore waits for a full run. Local runs leave the variable unset unless requested.
- **No Linux Firefox audio** covers real-time work on a headless Linux executor without an output device. The shared guard also applies this condition. Some individual guards check a supplied audio sink. The default sandbox supplies none.
- **Partial checks** run without starting playback on Linux Firefox in [tune recovery](../../tests/e2e/tune-compact-desk.spec.ts#L31) and [soloist comparison](../../tests/e2e/musicality.spec.ts#L125). The first verifies reload through Play becoming available. The second still exercises seeking, mix changes, export and navigation.
- **Engine limits** include offline-context suspension in Firefox, the native Chromium speaker graph and WebKit timing budgets. An offline render and real-time playback are different checks.

## Guard locations

| Spec | Guard and line |
| --- | --- |
| accompaniment-meter.spec.ts | Real-time suite [L9](../../tests/e2e/accompaniment-meter.spec.ts#L9) |
| accompaniment-release-bossa-ballad.spec.ts | Real-time suite [L20](../../tests/e2e/accompaniment-release-bossa-ballad.spec.ts#L20) |
| accompaniment-release.spec.ts | Real-time suite [L32](../../tests/e2e/accompaniment-release.spec.ts#L32) |
| audio-mixer.spec.ts | Real-time suite [L92](../../tests/e2e/audio-mixer.spec.ts#L92) |
| backing-drum-timing.spec.ts | Real-time suite [L7](../../tests/e2e/backing-drum-timing.spec.ts#L7) |
| backing-native-arming.spec.ts | No Firefox suspension [L8](../../tests/e2e/backing-native-arming.spec.ts#L8) · Real-time suite [L103](../../tests/e2e/backing-native-arming.spec.ts#L103) |
| ear-training-audio.spec.ts | No Linux Firefox audio [L10](../../tests/e2e/ear-training-audio.spec.ts#L10), [L87](../../tests/e2e/ear-training-audio.spec.ts#L87), [L113](../../tests/e2e/ear-training-audio.spec.ts#L113) |
| ear-training-takes.spec.ts | Real-time suite [L8](../../tests/e2e/ear-training-takes.spec.ts#L8), [L155](../../tests/e2e/ear-training-takes.spec.ts#L155) |
| ear-training.spec.ts | No Linux Firefox audio [L33](../../tests/e2e/ear-training.spec.ts#L33), [L88](../../tests/e2e/ear-training.spec.ts#L88), [L156](../../tests/e2e/ear-training.spec.ts#L156) |
| lick-detail.spec.ts | No Linux Firefox audio [L163](../../tests/e2e/lick-detail.spec.ts#L163) |
| lick-practice-daily-report.spec.ts | No Linux Firefox audio [L18](../../tests/e2e/lick-practice-daily-report.spec.ts#L18), [L67](../../tests/e2e/lick-practice-daily-report.spec.ts#L67), [L95](../../tests/e2e/lick-practice-daily-report.spec.ts#L95) |
| lick-practice-deep.spec.ts | No Linux Firefox audio [L17](../../tests/e2e/lick-practice-deep.spec.ts#L17), [L111](../../tests/e2e/lick-practice-deep.spec.ts#L111), [L214](../../tests/e2e/lick-practice-deep.spec.ts#L214), [L231](../../tests/e2e/lick-practice-deep.spec.ts#L231) |
| lick-practice-focus-drill.spec.ts | No Linux Firefox audio [L18](../../tests/e2e/lick-practice-focus-drill.spec.ts#L18) |
| lick-practice-focus-target.spec.ts | No Linux Firefox audio [L33](../../tests/e2e/lick-practice-focus-target.spec.ts#L33) |
| lick-practice-lead-sheet.spec.ts | No Linux Firefox audio [L20](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L20), [L114](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L114), [L145](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L145), [L207](../../tests/e2e/lick-practice-lead-sheet.spec.ts#L207) |
| lick-practice-pause.spec.ts | Real-time suite [L47](../../tests/e2e/lick-practice-pause.spec.ts#L47), [L93](../../tests/e2e/lick-practice-pause.spec.ts#L93) |
| lick-practice-session.spec.ts | No Linux Firefox audio [L25](../../tests/e2e/lick-practice-session.spec.ts#L25), [L80](../../tests/e2e/lick-practice-session.spec.ts#L80), [L147](../../tests/e2e/lick-practice-session.spec.ts#L147) |
| mic-meter.spec.ts | No Linux Firefox audio [L38](../../tests/e2e/mic-meter.spec.ts#L38) |
| microphone-scoring.spec.ts | No Linux Firefox audio [L8](../../tests/e2e/microphone-scoring.spec.ts#L8), [L136](../../tests/e2e/microphone-scoring.spec.ts#L136) |
| musicality-ballad-outline.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-ballad-outline.spec.ts#L12) |
| musicality-ballad-return.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-ballad-return.spec.ts#L11) |
| musicality-ballad-third.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-ballad-third.spec.ts#L11) |
| musicality-blues-drum-space.spec.ts | Real-time suite [L7](../../tests/e2e/musicality-blues-drum-space.spec.ts#L7) |
| musicality-bossa-long-short.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-bossa-long-short.spec.ts#L11) |
| musicality-bossa-pickup-organ.spec.ts | Real-time suite [L18](../../tests/e2e/musicality-bossa-pickup-organ.spec.ts#L18) |
| musicality-bossa-pickup.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-bossa-pickup.spec.ts#L12) |
| musicality-broken-two.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-broken-two.spec.ts#L11) |
| musicality-common-bass-pedal.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-common-bass-pedal.spec.ts#L11) |
| musicality-common-tones-arcs.spec.ts | Real-time suite [L27](../../tests/e2e/musicality-common-tones-arcs.spec.ts#L27) |
| musicality-common-tones-initial-arc.spec.ts | Real-time suite [L27](../../tests/e2e/musicality-common-tones-initial-arc.spec.ts#L27) |
| musicality-common-tones-organ.spec.ts | Real-time suite [L26](../../tests/e2e/musicality-common-tones-organ.spec.ts#L26) |
| musicality-common-tones.spec.ts | Real-time suite [L20](../../tests/e2e/musicality-common-tones.spec.ts#L20) |
| musicality-cross-bar-organ.spec.ts | Real-time suite [L17](../../tests/e2e/musicality-cross-bar-organ.spec.ts#L17) |
| musicality-cross-bar.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-cross-bar.spec.ts#L11) |
| musicality-desk.spec.ts | Real-time suite [L78](../../tests/e2e/musicality-desk.spec.ts#L78) |
| musicality-displaced-answer.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-displaced-answer.spec.ts#L11) |
| musicality-dominant-riff.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-dominant-riff.spec.ts#L11) |
| musicality-dotted-quarter.spec.ts | Real-time suite [L21](../../tests/e2e/musicality-dotted-quarter.spec.ts#L21) |
| musicality-eighth-anticipation.spec.ts | Real-time suite [L44](../../tests/e2e/musicality-eighth-anticipation.spec.ts#L44) |
| musicality-ensemble-colors-organ.spec.ts | Real-time suite [L18](../../tests/e2e/musicality-ensemble-colors-organ.spec.ts#L18) |
| musicality-ensemble-colors.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-ensemble-colors.spec.ts#L11) |
| musicality-ensemble-continuity-ballad-organ.spec.ts | Real-time suite [L20](../../tests/e2e/musicality-ensemble-continuity-ballad-organ.spec.ts#L20) |
| musicality-ensemble-continuity-ballad.spec.ts | Real-time suite [L20](../../tests/e2e/musicality-ensemble-continuity-ballad.spec.ts#L20) |
| musicality-ensemble-continuity-bossa.spec.ts | Real-time suite [L19](../../tests/e2e/musicality-ensemble-continuity-bossa.spec.ts#L19) |
| musicality-ensemble-continuity-straight.spec.ts | Real-time suite [L19](../../tests/e2e/musicality-ensemble-continuity-straight.spec.ts#L19) |
| musicality-ensemble-continuity.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-ensemble-continuity.spec.ts#L12) |
| musicality-extended-fill.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-extended-fill.spec.ts#L11) |
| musicality-feedback-save.spec.ts | Real-time suite [L21](../../tests/e2e/musicality-feedback-save.spec.ts#L21) |
| musicality-fly-variation.spec.ts | Real-time suite [L7](../../tests/e2e/musicality-fly-variation.spec.ts#L7) |
| musicality-form-ride.spec.ts | Real-time suite [L13](../../tests/e2e/musicality-form-ride.spec.ts#L13) |
| musicality-inner-motion-organ.spec.ts | Real-time suite [L18](../../tests/e2e/musicality-inner-motion-organ.spec.ts#L18) |
| musicality-inner-motion.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-inner-motion.spec.ts#L12) |
| musicality-keyboard-drum-echo.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-keyboard-drum-echo.spec.ts#L12) |
| musicality-keyboard-melodic-handoff.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-keyboard-melodic-handoff.spec.ts#L11) |
| musicality-keys-answer-released-band.spec.ts | Real-time suite [L16](../../tests/e2e/musicality-keys-answer-released-band.spec.ts#L16) |
| musicality-keys-answer.spec.ts | Real-time suite [L9](../../tests/e2e/musicality-keys-answer.spec.ts#L9) |
| musicality-listening-ballad-colors.spec.ts | Real-time suite [L20](../../tests/e2e/musicality-listening-ballad-colors.spec.ts#L20) |
| musicality-listening-bass-approach.spec.ts | Real-time suite [L22](../../tests/e2e/musicality-listening-bass-approach.spec.ts#L22) |
| musicality-listening-bossa-terminal-f-sharp.spec.ts | Real-time suite [L22](../../tests/e2e/musicality-listening-bossa-terminal-f-sharp.spec.ts#L22) |
| musicality-listening-bossa-terminal.spec.ts | Real-time suite [L15](../../tests/e2e/musicality-listening-bossa-terminal.spec.ts#L15) |
| musicality-listening-drum-returns.spec.ts | Real-time suite [L26](../../tests/e2e/musicality-listening-drum-returns.spec.ts#L26) |
| musicality-listening-lifecycle.spec.ts | Real-time suite [L97](../../tests/e2e/musicality-listening-lifecycle.spec.ts#L97) |
| musicality-listening-local-aaba.spec.ts | Real-time suite [L14](../../tests/e2e/musicality-listening-local-aaba.spec.ts#L14), [L80](../../tests/e2e/musicality-listening-local-aaba.spec.ts#L80) |
| musicality-listening-native-rhythm.spec.ts | Real-time suite [L9](../../tests/e2e/musicality-listening-native-rhythm.spec.ts#L9) |
| musicality-listening-replies.spec.ts | Real-time suite [L44](../../tests/e2e/musicality-listening-replies.spec.ts#L44), [L73](../../tests/e2e/musicality-listening-replies.spec.ts#L73) |
| musicality-listening-returns.spec.ts | Real-time suite [L14](../../tests/e2e/musicality-listening-returns.spec.ts#L14), [L44](../../tests/e2e/musicality-listening-returns.spec.ts#L44) |
| musicality-listening-solo-memory.spec.ts | Real-time suite [L17](../../tests/e2e/musicality-listening-solo-memory.spec.ts#L17) |
| musicality-listening-terminal.spec.ts | Real-time suite [L40](../../tests/e2e/musicality-listening-terminal.spec.ts#L40), [L136](../../tests/e2e/musicality-listening-terminal.spec.ts#L136) |
| musicality-longer-sentences-organ.spec.ts | Real-time suite [L19](../../tests/e2e/musicality-longer-sentences-organ.spec.ts#L19) |
| musicality-longer-sentences.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-longer-sentences.spec.ts#L12) |
| musicality-melodic-handoff.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-melodic-handoff.spec.ts#L11) |
| musicality-mixer.spec.ts | Real-time suite [L65](../../tests/e2e/musicality-mixer.spec.ts#L65) |
| musicality-native-handoff-ballad.spec.ts | Real-time suite [L25](../../tests/e2e/musicality-native-handoff-ballad.spec.ts#L25) |
| musicality-native-handoff.spec.ts | Real-time suite [L18](../../tests/e2e/musicality-native-handoff.spec.ts#L18) |
| musicality-performance-arc-later-cases.spec.ts | Real-time suite [L52](../../tests/e2e/musicality-performance-arc-later-cases.spec.ts#L52) |
| musicality-performance-arc.spec.ts | Real-time suite [L43](../../tests/e2e/musicality-performance-arc.spec.ts#L43) |
| musicality-phrase-colors.spec.ts | Real-time suite [L9](../../tests/e2e/musicality-phrase-colors.spec.ts#L9) |
| musicality-phrase-dialogue-organ.spec.ts | Real-time suite [L17](../../tests/e2e/musicality-phrase-dialogue-organ.spec.ts#L17) |
| musicality-phrase-dialogue.spec.ts | Real-time suite [L10](../../tests/e2e/musicality-phrase-dialogue.spec.ts#L10) |
| musicality-playback-budget-seed-256.spec.ts | WebKit only [L23](../../tests/e2e/musicality-playback-budget-seed-256.spec.ts#L23) · Real-time suite [L24](../../tests/e2e/musicality-playback-budget-seed-256.spec.ts#L24) |
| musicality-playback-budget-seed-7.spec.ts | WebKit only [L23](../../tests/e2e/musicality-playback-budget-seed-7.spec.ts#L23) · Real-time suite [L24](../../tests/e2e/musicality-playback-budget-seed-7.spec.ts#L24) |
| musicality-playback-budget-seed-9.spec.ts | WebKit only [L23](../../tests/e2e/musicality-playback-budget-seed-9.spec.ts#L23) · Real-time suite [L24](../../tests/e2e/musicality-playback-budget-seed-9.spec.ts#L24) |
| musicality-playback-budget.spec.ts | WebKit only [L16](../../tests/e2e/musicality-playback-budget.spec.ts#L16) · Real-time suite [L17](../../tests/e2e/musicality-playback-budget.spec.ts#L17) |
| musicality-quarter-anticipation.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-quarter-anticipation.spec.ts#L11) |
| musicality-quarter-pedal.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-quarter-pedal.spec.ts#L11) |
| musicality-rhythm-memory.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-rhythm-memory.spec.ts#L11) |
| musicality-rhythm-reply.spec.ts | Real-time suite [L7](../../tests/e2e/musicality-rhythm-reply.spec.ts#L7) |
| musicality-ride-triplet.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-ride-triplet.spec.ts#L11) |
| musicality-rim-backbeat.spec.ts | Real-time suite [L11](../../tests/e2e/musicality-rim-backbeat.spec.ts#L11) |
| musicality-section-marks.spec.ts | Real-time suite [L8](../../tests/e2e/musicality-section-marks.spec.ts#L8) |
| musicality-soloist-follow.spec.ts | Real-time suite [L8](../../tests/e2e/musicality-soloist-follow.spec.ts#L8) |
| musicality-soloist-setups-released-band.spec.ts | Real-time suite [L17](../../tests/e2e/musicality-soloist-setups-released-band.spec.ts#L17) |
| musicality-soloist-setups.spec.ts | Real-time suite [L8](../../tests/e2e/musicality-soloist-setups.spec.ts#L8) |
| musicality-synthetic-sax.spec.ts | Real-time suite [L7](../../tests/e2e/musicality-synthetic-sax.spec.ts#L7) |
| musicality-three-over-four.spec.ts | Real-time suite [L12](../../tests/e2e/musicality-three-over-four.spec.ts#L12) |
| musicality-trio-conversation.spec.ts | Real-time suite [L9](../../tests/e2e/musicality-trio-conversation.spec.ts#L9) |
| musicality-waltz.spec.ts | Real-time suite [L75](../../tests/e2e/musicality-waltz.spec.ts#L75), [L112](../../tests/e2e/musicality-waltz.spec.ts#L112), [L133](../../tests/e2e/musicality-waltz.spec.ts#L133), [L173](../../tests/e2e/musicality-waltz.spec.ts#L173), [L206](../../tests/e2e/musicality-waltz.spec.ts#L206) |
| progress-flag-scoring-error.spec.ts | Real-time suite [L279](../../tests/e2e/progress-flag-scoring-error.spec.ts#L279) |
| record-lick.spec.ts | No Linux Firefox audio [L16](../../tests/e2e/record-lick.spec.ts#L16) |
| recorder-editor-pitch.spec.ts | No Linux Firefox audio [L8](../../tests/e2e/recorder-editor-pitch.spec.ts#L8) |
| solo-listening-live-horn-released-band.spec.ts | Real-time suite [L7](../../tests/e2e/solo-listening-live-horn-released-band.spec.ts#L7) |
| solo-listening-live-horn.spec.ts | Real-time suite [L7](../../tests/e2e/solo-listening-live-horn.spec.ts#L7) |
| solo-listening.spec.ts | Real-time suite [L52](../../tests/e2e/solo-listening.spec.ts#L52), [L176](../../tests/e2e/solo-listening.spec.ts#L176), [L291](../../tests/e2e/solo-listening.spec.ts#L291) |
| speaker-room.spec.ts | No Linux Firefox audio [L24](../../tests/e2e/speaker-room.spec.ts#L24) · Chromium only [L49](../../tests/e2e/speaker-room.spec.ts#L49), [L103](../../tests/e2e/speaker-room.spec.ts#L103), [L126](../../tests/e2e/speaker-room.spec.ts#L126), [L497](../../tests/e2e/speaker-room.spec.ts#L497), [L554](../../tests/e2e/speaker-room.spec.ts#L554) · Real-time suite [L130](../../tests/e2e/speaker-room.spec.ts#L130) |
| tricks.spec.ts | No Linux Firefox audio [L222](../../tests/e2e/tricks.spec.ts#L222), [L255](../../tests/e2e/tricks.spec.ts#L255) |
| tune-desk.spec.ts | No Linux Firefox audio [L132](../../tests/e2e/tune-desk.spec.ts#L132), [L164](../../tests/e2e/tune-desk.spec.ts#L164), [L225](../../tests/e2e/tune-desk.spec.ts#L225) |
| tune-endings-a-train.spec.ts | No Linux Firefox audio [L386](../../tests/e2e/tune-endings-a-train.spec.ts#L386) |
| tune-follow-visibility.spec.ts | No Linux Firefox audio [L8](../../tests/e2e/tune-follow-visibility.spec.ts#L8) |
| tune-harmonic-regions.spec.ts | No Linux Firefox audio [L48](../../tests/e2e/tune-harmonic-regions.spec.ts#L48), [L67](../../tests/e2e/tune-harmonic-regions.spec.ts#L67) |
| tune-head-layout.spec.ts | No Linux Firefox audio [L15](../../tests/e2e/tune-head-layout.spec.ts#L15) |
| tune-jam-endings-lick-practice.spec.ts | No Linux Firefox audio [L22](../../tests/e2e/tune-jam-endings-lick-practice.spec.ts#L22), [L78](../../tests/e2e/tune-jam-endings-lick-practice.spec.ts#L78), [L103](../../tests/e2e/tune-jam-endings-lick-practice.spec.ts#L103) |
| tune-jam-endings.spec.ts | No Linux Firefox audio [L40](../../tests/e2e/tune-jam-endings.spec.ts#L40), [L98](../../tests/e2e/tune-jam-endings.spec.ts#L98) |
| tune-jam-lick-practice.spec.ts | No Linux Firefox audio [L27](../../tests/e2e/tune-jam-lick-practice.spec.ts#L27), [L72](../../tests/e2e/tune-jam-lick-practice.spec.ts#L72) |
| tune-jam.spec.ts | No Linux Firefox audio [L58](../../tests/e2e/tune-jam.spec.ts#L58), [L103](../../tests/e2e/tune-jam.spec.ts#L103) |
| tune-playback-cue.spec.ts | Real-time suite [L19](../../tests/e2e/tune-playback-cue.spec.ts#L19) |
| tune-playback-preferences.spec.ts | No Linux Firefox audio [L78](../../tests/e2e/tune-playback-preferences.spec.ts#L78) |
| tune-practice-autumn-leaves.spec.ts | No Linux Firefox audio [L34](../../tests/e2e/tune-practice-autumn-leaves.spec.ts#L34), [L95](../../tests/e2e/tune-practice-autumn-leaves.spec.ts#L95) |
| tune-practice-freestyle.spec.ts | No Linux Firefox audio [L29](../../tests/e2e/tune-practice-freestyle.spec.ts#L29), [L101](../../tests/e2e/tune-practice-freestyle.spec.ts#L101), [L134](../../tests/e2e/tune-practice-freestyle.spec.ts#L134) |
| tune-practice-setup.spec.ts | No Linux Firefox audio [L137](../../tests/e2e/tune-practice-setup.spec.ts#L137) |
| tune-practice.spec.ts | No Linux Firefox audio [L171](../../tests/e2e/tune-practice.spec.ts#L171), [L205](../../tests/e2e/tune-practice.spec.ts#L205), [L254](../../tests/e2e/tune-practice.spec.ts#L254), [L294](../../tests/e2e/tune-practice.spec.ts#L294) |
| tune-scored-report.spec.ts | Real-time suite [L11](../../tests/e2e/tune-scored-report.spec.ts#L11) |
| tune-session-options.spec.ts | No Linux Firefox audio [L76](../../tests/e2e/tune-session-options.spec.ts#L76), [L129](../../tests/e2e/tune-session-options.spec.ts#L129) |

## Opt-in diagnostics

The following 13 tools run through the [diagnostics configuration](../../playwright.diagnostics.config.ts). Use `npm run test:sandbox -- diagnostics <name> --project=chromium` with the name before `.diagnostic.ts`. The [runner guide](../../tests/e2e/README.md#artifact-recording-tools) describes the input directories and artifact handling. Some tools assert measurements and others only capture evidence.

- [audio-mixer-reference.diagnostic.ts](../../tests/e2e/audio-mixer-reference.diagnostic.ts)
- [backing-bass-selection.diagnostic.ts](../../tests/e2e/backing-bass-selection.diagnostic.ts)
- [backing-calibration.diagnostic.ts](../../tests/e2e/backing-calibration.diagnostic.ts)
- [backing-keyboard-level.diagnostic.ts](../../tests/e2e/backing-keyboard-level.diagnostic.ts)
- [backing-keyboard-phrasing.diagnostic.ts](../../tests/e2e/backing-keyboard-phrasing.diagnostic.ts)
- [backing-milestone-render.diagnostic.ts](../../tests/e2e/backing-milestone-render.diagnostic.ts)
- [backing-pitched-timing.diagnostic.ts](../../tests/e2e/backing-pitched-timing.diagnostic.ts)
- [ear-training-schedule-lateness.diagnostic.ts](../../tests/e2e/ear-training-schedule-lateness.diagnostic.ts)
- [musicality-blues-output.diagnostic.ts](../../tests/e2e/musicality-blues-output.diagnostic.ts)
- [musicality-blues-stem.diagnostic.ts](../../tests/e2e/musicality-blues-stem.diagnostic.ts)
- [musicality-motif-output.diagnostic.ts](../../tests/e2e/musicality-motif-output.diagnostic.ts)
- [musicality-native-audio.diagnostic.ts](../../tests/e2e/musicality-native-audio.diagnostic.ts)
- [record-omr-fixtures.diagnostic.ts](../../tests/e2e/record-omr-fixtures.diagnostic.ts)
