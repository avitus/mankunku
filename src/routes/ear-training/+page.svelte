<script lang="ts">
	import { onMount, onDestroy, untrack } from 'svelte';
	import { roomChecks } from '$lib/audio/room-scoring-state.svelte';
	import { acquireScreenWakeLock, releaseScreenWakeLock } from '$lib/util/wake-lock';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import { getGradeCaption } from '$lib/scoring/grades';
	import EarTrainingConsole from '$lib/components/practice/EarTrainingConsole.svelte';
	import { getAllLicks } from '$lib/phrases/library-loader';
	import { selectEarTrainingLicks, transposeEarTrainingLick } from '$lib/phrases/ear-training-pool';
	import { INSTRUMENTS } from '$lib/types/instruments';
	import { settings, getInstrument, getInstrumentId, getEffectiveHighestNote, saveSettings } from '$lib/state/settings.svelte';
	import { getAudioContext, setMasterVolume, getProgramGain } from '$lib/audio/audio-context';
	import { replayTakeInWorker } from '$lib/audio/replay-take';
	import { createScoreTimer, learnBrowserDecode, type ScoreTimer } from '$lib/audio/score-timing';
	import { REPLAY_VOTE_PHASES } from '$lib/audio/phase-vote';
	import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
	import { prepareScoringCapture } from '$lib/audio/scoring-capture';
	import { createRecorder, type RecorderHandle } from '$lib/audio/recorder';
	import { buildCaptureTiming, snapshotArmTiming, type ArmTiming } from '$lib/audio/capture-timing';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { session } from '$lib/state/session.svelte';
	import { decideNext, orderEarTrainingLicks, resolveBoundPhrase, type RunShuffle } from '$lib/state/ear-training-flow';
	import { nsKey } from '$lib/persistence/namespace';
	import { progress, recordAttempt, updateSessionScore, getUnlockContext } from '$lib/state/progress.svelte';
	import { runScorePipeline } from '$lib/scoring/score-pipeline';
	import { cleanTuningSamples, createTuningMonitor, type TuningAlert, type TuningSample } from '$lib/scoring/tuning';
	import { summarizeTuning } from '$lib/scoring/tuning-summary';
	import TuningFaders from '$lib/components/practice/TuningFaders.svelte';
	import { segmentPerformance } from '$lib/audio/segment-performance';
	import { durationThroughLastReading, trimToPerformance } from '$lib/audio/capture-window';
	import { startListeningTimer } from '$lib/audio/listening-timer';
	import { resolveBleedEvidence } from '$lib/audio/bleed-evidence';
	import { filterBleed } from '$lib/audio/bleed-filter';
	import { getTodaysTonality, isTonalityUnlocked, SCALE_TYPE_NAMES, SCALE_TYPE_TO_SCALE_ID } from '$lib/tonality/tonality';
	import { getScale } from '$lib/music/scales';
	import { createInitialScaleProficiency } from '$lib/difficulty/adaptive';
	import { levelSignalDirection } from '$lib/difficulty/level-signal';
	import { LEVEL_SIGNAL_MS } from '$lib/ui/level-fireworks';
	import { loadBackingInstruments, getActiveSchedule } from '$lib/audio/backing-track';
	import { micCeilingMonitor, resetMicInput } from '$lib/audio/mic-input-state.svelte';
	import { melodySwingForStyle } from '$lib/audio/backing-styles';
	import type { PlaybackOptions } from '$lib/types/audio';
	import type { Score } from '$lib/types/scoring';
	import type { PitchDetectorHandle } from '$lib/audio/pitch-detector';
	import type { MicCapture } from '$lib/audio/capture';
	import type { OnsetDetectorHandle } from '$lib/audio/onset-detector';
	import { page } from '$app/state';
	import TourTrigger from '$lib/components/ui/TourTrigger.svelte';
	import { earTrainingTour } from '$lib/tour/tours/ear-training';
	import HelpLink from '$lib/components/ui/HelpLink.svelte';

	// Auth state from layout load chain — derive supabase client for cloud sync
	const supabase = $derived(page.data?.supabase ?? null);
	const user = $derived(page.data?.user ?? null);

	let playback = $state.raw<typeof import('$lib/audio/playback') | null>(null);
	let captureModule: typeof import('$lib/audio/capture') | null = null;
	let pitchModule: typeof import('$lib/audio/pitch-detector') | null = null;
	let onsetModule: typeof import('$lib/audio/onset-detector') | null = null;

	// Pin the daily tonality at page load. Each Start gets its own lick order.
	const sessionUnlockCtx = getUnlockContext();
	const sessionDailyTonality = getTodaysTonality(sessionUnlockCtx);

	// Clear stale overrides that reference locked content (e.g. after a reset)
	// Uses localStorage-only save here — this is one-time init cleanup, cloud sync
	// happens through subsequent user interactions (recordAttempt, settings changes)
	if (settings.tonalityOverride && !isTonalityUnlocked(settings.tonalityOverride, sessionUnlockCtx)) {
		settings.tonalityOverride = null;
		saveSettings();
	}

	const activeTonality = $derived(settings.tonalityOverride ?? sessionDailyTonality);
	/**
	 * The grid the soloist plays on. Fixed-grid styles (straight, bossa,
	 * ballad) pin it; only the swing style defers to the user's knob. Must
	 * be used everywhere `settings.swing` would otherwise flow into playback
	 * or scoring, so the melody and the band never disagree.
	 */
	const effectiveSwing = $derived(melodySwingForStyle(settings.swing, settings.backingStyle));
	const instrument = $derived(getInstrument());
	const writtenKey = $derived(concertKeyToWritten(activeTonality.key, instrument));
	// Use per-scale proficiency level for lick filtering
	const scaleProfLevel = $derived(
		(progress.scaleProficiency[activeTonality.scaleType] ?? createInitialScaleProficiency()).level
	);

	const allLicksRaw = getAllLicks();
	const filteredLicks = $derived(
		selectEarTrainingLicks(allLicksRaw, scaleProfLevel, activeTonality.scaleType)
	);
	const scaleId = $derived(SCALE_TYPE_TO_SCALE_ID[activeTonality.scaleType]);
	const scaleNoteCount = $derived(
		getScale(scaleId)?.intervals.length ?? 7
	);
	let runShuffle = $state.raw<RunShuffle | null>(null);
	let openerId: string | null = null;
	let lastPlayedId: string | null = null;
	const shuffledLicks = $derived(runShuffle ? orderEarTrainingLicks(filteredLicks, runShuffle) : filteredLicks);
	const allLicks = $derived(shuffledLicks.map(lick =>
		transposeEarTrainingLick(lick, activeTonality.key, activeTonality.scaleType, instrument.concertRangeLow, getEffectiveHighestNote(), instrument.transpositionSemitones)
	));

	let phraseIndex = $state(0);
	let micCapture: MicCapture | null = null;
	let pitchDetector: PitchDetectorHandle | null = null;
	/** The instrument `pitchDetector` was made for: a take is scored, rescored and saved as this one. */
	let detectorInstrumentId = getInstrumentId();
	let onsetDetector: OnsetDetectorHandle | null = null;
	let listeningTimer: ReturnType<typeof startListeningTimer> | null = null;
	let recorderHandle: RecorderHandle | null = null;
	let awaitingInput = $state(false);
	let recordingTransportSeconds = 0;
	/** The clocks at the arm instant, saved with the take for the click-grid investigation (capture-timing.ts). */
	let armTiming: ArmTiming | null = null;
	// Synchronous guard against double-start. handlePlay awaits getUserMedia /
	// instrument load before engineState/isLoadingInstrument flip, so without
	// this a second click during that window enters handlePlay twice.
	let starting = $state(false);
	let playGeneration = 0;
	let preparingMic: Promise<boolean> | null = null;
	let micSetupAbort: AbortController | undefined;
	const currentRun = (generation: number): boolean => !destroyed && generation === playGeneration;

	/**
	 * Monotonic id for each in-flight rescore. Bumped every time finishRecording
	 * kicks off a new replay, captured before the async save+replay chain, and
	 * re-checked before any post-await writes to session state. Guards against
	 * an earlier slow replay clobbering a later take's score/notes.
	 */
	let latestRescoreId = 0;

	// ─── Auto-advance loop state ─────────────────────────────
	const PASS_THRESHOLD = 0.70;
	let failCount = $state(0);
	let looping = $state(false);
	let autoAdvanceTimer: ReturnType<typeof setTimeout> | null = null;
	/** Persists across loop iterations — only replaced when a new score arrives */
	let persistentScore: Score | null = $state(null);
	const tuningMonitor = createTuningMonitor();
	let tuningAlert = $state<TuningAlert | null>(null);
	/**
	 * Every clean note of the current run, for the per-note panel shown on
	 * pause. Unlike the monitor's five-take window this keeps the whole run;
	 * both start fresh together on every Start and settings change.
	 */
	let tuningSamples = $state.raw<TuningSample[]>([]);
	const tuningSummary = $derived(summarizeTuning(tuningSamples));
	$effect(() => {
		// Hydrated settings can change while the page is open. Evidence must
		// belong to the current instrument, key and scale, including late replays.
		void settings.instrumentId;
		void activeTonality.key;
		void activeTonality.scaleType;
		untrack(() => {
			++latestRescoreId;
			tuningMonitor.reset();
			tuningAlert = null;
			tuningSamples = [];
		});
	});
	/**
	 * Quote shown in the reserved region only while practice is paused. Refreshed
	 * every 10 scored attempts (on attempts 1, 11, 21, …) rather than on
	 * every attempt, so its variable length doesn't reflow the page on every
	 * lick transition. Kept out of the score block so score-block height
	 * stays constant even when the quote changes.
	 */
	let scoredAttemptCount = $state(0);
	let bottomQuote = $state('');

	/**
	 * Publish a take's score to the visible strip (and refresh the rotating
	 * quote at its 10-attempt boundary). Called once per take with the FINAL
	 * score — the authoritative replay rescore when one runs, the provisional
	 * live score only when no replay score exists — so the number on screen
	 * never changes after it appears.
	 */
	function revealScore(score: Score) {
		persistentScore = score;
		tuningAlert = tuningMonitor.record(score);
		tuningSamples = [...tuningSamples, ...cleanTuningSamples(score.noteResults)];
		if ((scoredAttemptCount - 1) % 10 === 0) {
			bottomQuote = getGradeCaption(score.grade);
		}
	}

	/**
	 * Snapshot the scale and level reached during recordAttempt() so the
	 * feedback survives the transition to the next phrase.
	 */
	let levelSignal = $state<{ dir: 'up' | 'down'; scaleName: string; level: number } | null>(null);
	let levelSignalTimer: ReturnType<typeof setTimeout> | undefined;

	/** Show the level signal for `LEVEL_SIGNAL_MS`, replacing one still on screen. */
	function showLevelSignal(dir: 'up' | 'down', scaleName: string, level: number): void {
		clearTimeout(levelSignalTimer);
		levelSignal = { dir, scaleName, level };
		levelSignalTimer = setTimeout(() => { levelSignal = null; }, LEVEL_SIGNAL_MS);
	}

	const isActive = $derived(
		session.engineState === 'playing' ||
		session.engineState === 'recording' ||
		session.engineState === 'loading'
	);

	// ─── Practice-time counter ───────────────────────────────
	/**
	 * Discreet count-up of time actually spent practising on this page visit.
	 * `practising` has to span the whole run, not just `isActive` — the engine
	 * drops to 'ready' both while the mic is open awaiting the user's turn and
	 * during the inter-lick auto-advance pause, and neither is idle time.
	 * `looping` covers those; `starting` covers the getUserMedia/instrument-load
	 * window before engineState flips.
	 */
	const practising = $derived(starting || looping || awaitingInput || isActive);

	/** Reactive readout, in ms. Written only by the ticker below. */
	let practiceElapsedMs = $state(0);
	/**
	 * Time banked by previous runs. Deliberately *not* $state: the ticker effect
	 * both reads and writes the elapsed pair, and a reactive read here would
	 * re-trigger the effect on every tick.
	 */
	let practiceBankedMs = 0;

	/**
	 * Runs the clock for as long as a practice run is live, then banks the total
	 * so the next run resumes rather than restarts. Each tick recomputes from a
	 * wall-clock delta instead of incrementing a counter, so a throttled
	 * background tab loses resolution but never drifts.
	 */
	$effect(() => {
		if (!practising) return;
		const startedAt = Date.now();
		const banked = practiceBankedMs;
		const elapsed = () => banked + (Date.now() - startedAt);
		practiceElapsedMs = elapsed();
		const id = setInterval(() => { practiceElapsedMs = elapsed(); }, 1000);
		return () => {
			clearInterval(id);
			// Bank the final total rather than reading practiceElapsedMs back out,
			// so the last partial second isn't lost between ticks.
			practiceBankedMs = elapsed();
			practiceElapsedMs = practiceBankedMs;
		};
	});

	// Bind the active phrase to the derived lick list. Runs reactively so a
	// later activeTonality.key flip (which reshapes allLicks) lands on a
	// matching phrase. An empty pool clears the idle session rather than
	// substituting an unfiltered test phrase in the wrong key or scale.
	//
	// `resolveBoundPhrase` freezes the active phrase while `looping` is true so
	// an adaptive-difficulty reshuffle of allLicks between a miss and its retry
	// can't swap the lick out from under the user mid-retry.
	//
	// session.phrase is read with untrack() so this effect, which *writes*
	// session.phrase, doesn't also depend on it — that self-dependency would be
	// an infinite update loop (effect_update_depth_exceeded). The effect still
	// re-runs on activeTonality.key / allLicks / phraseIndex / looping changes.
	$effect(() => {
		void activeTonality.key;
		if (allLicks.length === 0) {
			if (!looping) session.phrase = null;
			return;
		}
		const resolved = resolveBoundPhrase({
			looping,
			current: untrack(() => session.phrase),
			licks: allLicks,
			index: phraseIndex
		});
		phraseIndex = resolved.index;
		if (resolved.phrase) session.phrase = resolved.phrase;
	});
	session.tempo = settings.defaultTempo;

	/** Set by onDestroy, so a late import rejection knows the page is gone. */
	let destroyed = false;
	/** The audio modules failed to import while the page was up — Play is inert, the status line says why. */
	let audioLoadFailed = $state(false);

	onMount(async () => {
		void acquireScreenWakeLock();
		try {
			// All or nothing: a partial set would let Play start a phrase whose
			// listening window can never open.
			[playback, captureModule, pitchModule, onsetModule] = await Promise.all([
				import('$lib/audio/playback'),
				import('$lib/audio/capture'),
				import('$lib/audio/pitch-detector'),
				import('$lib/audio/onset-detector')
			]);
		} catch (err) {
			// A navigation that cuts the fetch off rejects the import too; once
			// the page is gone that is nobody's error. While it is still up
			// (offline, a stale deploy's missing chunk), say so rather than
			// leave a Play button that silently does nothing.
			if (destroyed) return;
			console.warn('[ear-training] audio modules failed to load', err);
			audioLoadFailed = true;
			return;
		}
		// The success path can land after teardown too — a navigation that let
		// the fetch finish — and so can the permission query behind it. The
		// page's state is nobody's to write then, on either side of the await.
		if (destroyed) return;
		const micPermission = await captureModule.checkMicPermission();
		if (destroyed) return;
		session.micPermission = micPermission;
	});

	onDestroy(() => {
		destroyed = true;
		micSetupAbort?.abort();
		++playGeneration;
		++latestRescoreId;
		releaseScreenWakeLock();
		stopDetection();
		stopRecording();
		if (autoAdvanceTimer) clearTimeout(autoAdvanceTimer);
		clearTimeout(levelSignalTimer);
		onsetDetector?.dispose();
		onsetDetector = null;
		disposeArmedRecorder();
		if (micCapture) captureModule?.closeMicrophone(micCapture);
		micCapture = null;
	});

	// ─── Mic + Detection ─────────────────────────────────────

	async function ensureMicCapture(generation = playGeneration): Promise<boolean> {
		if (preparingMic) await preparingMic;
		if (!currentRun(generation)) return false;
		if (!captureModule) return false;
		if (micCapture) return true;
		const controller = new AbortController();
		micSetupAbort = controller;
		const pending = prepareMicrophone(generation, controller.signal);
		preparingMic = pending;
		try { return await pending; }
		finally {
			if (preparingMic === pending) {
				preparingMic = null;
				micSetupAbort = undefined;
			}
		}
	}

	/** Acquire the microphone and prepare its detectors for this practice run. */
	async function prepareMicrophone(generation: number, signal: AbortSignal): Promise<boolean> {
		if (!captureModule) return false;
		try {
			const capture = await captureModule.openMicrophone(signal);
			if (!currentRun(generation)) {
				captureModule.closeMicrophone(capture);
				return false;
			}
			micCapture = capture;
			await captureModule.preparePracticeRoom(capture, settings.backingTrackEnabled);
			if (!currentRun(generation) || !micCapture) return false;
			await prepareScoringCapture(micCapture.context, signal).catch(error => {
				if (signal.aborted) return;
				console.warn('Microphone scoring capture unavailable, using live detection:', error);
			});
			if (!currentRun(generation)) return false;
			session.micPermission = 'granted';
			// Once per visit, off any take's path: what this browser's decoder
			// makes of a capture WAV (score-timing.ts).
			void getAudioContext().then(learnBrowserDecode).catch(() => null);

			if (onsetModule && !onsetDetector) {
				try {
					const onset = await onsetModule.createOnsetDetector(
						micCapture.context,
						micCapture.source,
						undefined,
						signal
					);
					if (!currentRun(generation)) {
						onset.dispose();
						return false;
					}
					onsetDetector = onset;
				} catch (err) {
					if (signal.aborted) return false;
					console.warn('AudioWorklet onset detector unavailable, using fallback:', err);
				}
			}
			return true;
		} catch (err) {
			if (!currentRun(generation)) return false;
			// A refusal (or no input device) is the player's call, not a fault:
			// the page falls back to listen-only and says so.
			const refused = err instanceof DOMException && ['NotAllowedError', 'NotFoundError', 'SecurityError'].includes(err.name);
			(refused ? console.warn : console.error)('Mic error:', err);
			session.micPermission = 'denied';
			return false;
		}
	}

	/**
	 * Open the microphone and start the page's pitch detector, feeding its one
	 * input-ceiling monitor. The detector serves every take until the page is
	 * left or the instrument changes. A run that has moved on by the time
	 * either is ready starts nothing.
	 */
	async function startDetection(generation = playGeneration) {
		if (!pitchModule || !captureModule) return;
		if (!(await ensureMicCapture(generation)) || !currentRun(generation)) return;
		const instrumentId = getInstrumentId();
		const detector = await pitchModule.createPitchDetector(
			micCapture!.analyser,
			(reading, rawClarity) => {
				if (reading) {
					session.currentPitchMidi = reading.midi;
					session.currentPitchCents = reading.cents;
					if (awaitingInput) {
						awaitingInput = false;
						beginRecording(reading.time);
					} else if (session.isRecording && pitchDetector) {
						listeningTimer?.hear(reading.time, pitchDetector.getReadings);
					}
				} else {
					session.currentPitchMidi = null;
					session.currentPitchCents = 0;
				}
				session.currentClarity = rawClarity;
			},
			// One monitor for the page's microphone, so the meter keeps its
			// memory when the detector is replaced.
			{
				inputCeiling: micCeilingMonitor(micCapture!.analyser.context.sampleRate),
				lockBands: harmonicLockBandsFor(INSTRUMENTS[instrumentId])
			}
		);
		if (!currentRun(generation)) { detector.stop(); return; }
		pitchDetector = detector;
		detectorInstrumentId = instrumentId;
		pitchDetector.start();
		session.isDetecting = true;
	}

	function stopDetection() {
		if (pitchDetector) {
			pitchDetector.stop();
			session.isDetecting = false;
		}
		session.currentPitchMidi = null;
		session.currentPitchCents = 0;
		session.currentClarity = 0;
	}

	// ─── Playback ─────────────────────────────────────────────

	function getPlaybackOptions(): PlaybackOptions {
		return {
			tempo: session.tempo,
			swing: effectiveSwing,
			countInBeats: 0,
			metronomeEnabled: settings.metronomeEnabled,
			metronomeVolume: settings.metronomeVolume,
			backingTrackEnabled: settings.backingTrackEnabled,
			backingInstrument: settings.backingInstrument,
			backingTrackVolume: settings.backingTrackVolume,
			backingStyle: settings.backingStyle
		};
	}

	function demonstrationOptions(resolveAtMelodyEnd: boolean) {
		const verify = micCapture && roomChecks.get(micCapture.source)?.measure;
		const phraseId = session.phrase?.id;
		return {
			resolveAtMelodyEnd,
			tongueRepeats: settings.instrumentId.endsWith('-sax'),
			onDemonstration: verify ? (start: number, seconds: number) => verify(start, seconds, phraseId) : undefined
		};
	}

	/** Remember only the opening catalog id across visits in this tab. */
	function startLickOrder() {
		const key = 'mankunku:' + nsKey('ear-training-opener');
		try {
			openerId ??= sessionStorage.getItem(key);
		} catch { /* In-memory history still works when storage is blocked. */ }
		runShuffle = {
			seed: Math.floor(Math.random() * 0x100000000),
			previousOpener: openerId,
			previousLast: lastPlayedId
		};
		phraseIndex = 0;
		// Bind synchronously: playPhrase runs before the idle binding effect.
		session.phrase = allLicks[0] ?? null;
		openerId = lastPlayedId = shuffledLicks[0]?.id ?? null;
		if (openerId) {
			try {
				sessionStorage.setItem(key, openerId);
			} catch { /* Best effort across reloads. */ }
		}
	}

	/** Start a practice run with fresh tuning evidence and exclusive audio setup. */
	async function handlePlay() {
		if (starting) return;
		if (!playback || !session.phrase) return;
		const generation = ++playGeneration;
		starting = true;
		// A paused player may have retuned. Start fresh, and fence any replay
		// still completing from the previous run before it can supply evidence.
		++latestRescoreId;
		tuningMonitor.reset();
		tuningAlert = null;
		tuningSamples = [];
		// A paused player may have moved the microphone too.
		resetMicInput();
		session.lastScore = null;
		awaitingInput = false;
		disposeArmedRecorder();
		failCount = 0;

		try {
			// Always capture mic before playback — even when permissions.query()
			// reports 'granted', the actual getUserMedia() stream may not exist yet
			// (fresh page load). Calling getUserMedia() mid-Transport forces a
			// full-duplex mode switch that disrupts metronome timing.
			await ensureMicCapture(generation);
			if (!currentRun(generation)) return;

			const backing = settings.backingTrackEnabled ? settings.backingInstrument : undefined;
			if (!playback.isInstrumentLoaded(settings.instrumentId)) {
				session.isLoadingInstrument = true;
				session.engineState = 'loading';
				await playback.loadInstrument(settings.instrumentId, settings.masterVolume, backing);
				if (!currentRun(generation)) return;
				session.isLoadingInstrument = false;
			} else if (backing) {
				// Ensure backing instrument matches current setting (idempotent)
				await loadBackingInstruments(backing);
				if (!currentRun(generation)) return;
			}

			// Apply master volume (audio context is now initialized)
			setMasterVolume(settings.masterVolume);

			startLickOrder();
			if (!session.phrase) {
				session.engineState = 'ready';
				return;
			}
			session.engineState = 'playing';
			const hasMic = session.micPermission === 'granted';
			// resolveAtMelodyEnd: open the listening window 1 beat after the
			// call's last note — not after its harmony vamp (which can extend
			// bars past a short melody and let the user's echo start before
			// the mic is live). Without a mic there's no handoff, so keep the
			// bar-aligned stop.
			await playback.playPhrase(session.phrase, getPlaybackOptions(), hasMic, demonstrationOptions(hasMic));

			if (!currentRun(generation)) return;
			if (hasMic) {
				looping = true;
				await enterAwaitingInput(generation);
			} else {
				session.engineState = 'ready';
			}
		} catch (err) {
			if (!currentRun(generation)) return;
			console.error('Playback error:', err);
			session.engineState = 'error';
			session.isLoadingInstrument = false;
		} finally {
			if (currentRun(generation)) starting = false;
		}
	}

	/** Cancel pending setup and stop playback while keeping a prepared microphone available. */
	async function handleStop() {
		if (!playback) return;
		const generation = ++playGeneration;
		micSetupAbort?.abort();
		starting = false;
		session.isLoadingInstrument = false;
		if (micCapture) {
			roomChecks.get(micCapture.source)?.cancel();
			if (preparingMic) {
				captureModule?.closeMicrophone(micCapture);
				micCapture = null;
			}
		}
		if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
		looping = false;
		failCount = 0;
		await playback.stopPlayback();
		if (!currentRun(generation)) return;
		stopRecording();
		disposeArmedRecorder();
		awaitingInput = false;
		session.engineState = 'ready';
	}

	// ─── Recording ───────────────────────────────────────────

	/**
	 * Arm the capture and wait for the user to come in.
	 *
	 * Everything that defines the capture's t=0 — the pitch detector, the onset
	 * worklet, the MediaRecorder and the transport snapshot — starts HERE, one
	 * decay-wait after the call phrase ends, rather than when the user's first
	 * note is detected. Arming on first detection could never capture that
	 * note's attack: the trigger is a confident pitch reading, and a reading
	 * only becomes confident once the note fills most of the 4096-sample
	 * analyser window, so the attack is always already in the past by the time
	 * it fires (~190 ms on the 2026-08-10 pent-run capture, which lost 56% of
	 * its first note and scored it as three wrong notes).
	 *
	 * `finishRecording` trims the resulting lead-in back off — see
	 * `trimToPerformance`.
	 */
	async function enterAwaitingInput(generation = playGeneration) {
		if (!pitchModule || !captureModule) return;
		if (!(await ensureMicCapture(generation)) || !currentRun(generation)) return;
		// Settings can arrive from the cloud between takes; the next take needs a
		// detector made for the instrument now selected.
		if (session.isDetecting && detectorInstrumentId !== getInstrumentId()) stopDetection();
		if (!session.isDetecting) {
			await startDetection(generation);
			if (!currentRun(generation)) return;
		}
		// Stop detector during cooldown so playback decay isn't captured
		pitchDetector?.stop();
		disposeArmedRecorder();
		session.engineState = 'recording';
		// Wait for acoustic decay + AnalyserNode buffer to flush (~85ms buffer + margin)
		await new Promise(resolve => setTimeout(resolve, 150));
		if (!currentRun(generation) || session.engineState !== 'recording') return;
		// Restart fresh — buffer now has only ambient/user audio
		pitchDetector?.start();
		recordingTransportSeconds = playback?.getTransportSeconds() ?? 0;
		const armContextTime = micCapture?.context.currentTime ?? 0;
		onsetDetector?.reset(armContextTime);
		// Diagnostic: where this instant sits on every clock the recording's
		// alignment depends on, taken in the same synchronous block as the
		// stamp above.
		armTiming = micCapture
			? snapshotArmTiming(
					micCapture.context,
					recordingTransportSeconds,
					playback?.getTransportClockAt(armContextTime) ?? null,
					micCapture.analyser.fftSize,
					performance.now()
				)
			: null;

		// Capture microphone PCM for scoring and the listening mix from this
		// arm instant, before the first attack. Only the mic reaches the rescore.
		if (micCapture) {
			let armed: RecorderHandle | null = null;
			try {
				armed = createRecorder(micCapture.source, getProgramGain(), micCapture.context);
				armed.start(armContextTime);
				recorderHandle = armed;
			} catch (err) {
				// createRecorder wires its nodes into the graph before start() is
				// ever called, so a throw from start() leaves them connected —
				// dispose rather than dropping the reference.
				armed?.dispose();
				recorderHandle = null;
				console.warn('Audio recording unavailable:', err);
			}
		}
		awaitingInput = true;
	}

	/** Tear down a recorder armed for a listening window the user never entered. */
	function disposeArmedRecorder() {
		if (!recorderHandle) return;
		const armed = recorderHandle;
		recorderHandle = null;
		armed.stop().catch(() => { /* nothing was captured */ }).finally(() => armed.dispose());
	}

	/**
	 * The user has come in. The capture is already running — this only marks
	 * the take as live and bounds how long it runs for.
	 */
	function beginRecording(firstTime: number) {
		if (!pitchDetector || !session.phrase) return;
		session.isRecording = true;
		session.recordedNotes = [];
		const phraseDuration = playback?.getPhraseDuration(session.phrase, session.tempo) ?? 10;
		const graceTime = 2 * (60 / session.tempo);
		listeningTimer = startListeningTimer(firstTime, phraseDuration + graceTime, finishRecording);
	}

	/** Stop the current take and disarm all its deadlines. */
	function stopRecording() {
		session.isRecording = false;
		listeningTimer?.stop();
		listeningTimer = null;
	}

	/** Score and save the finished take, then schedule its retry, advance, or pool-empty stop. */
	function finishRecording() {
		if (!session.isRecording || !session.phrase || !pitchDetector) return;
		// The take has ended: every later step is timed from here.
		const timer = createScoreTimer();
		const liveFrames = pitchDetector.getFrameStats();
		timer.set({ liveFrames: liveFrames.frames, liveSeconds: liveFrames.seconds });
		const rawReadings = pitchDetector.getReadings();
		const rawWeakReadings = pitchDetector.getWeakReadings();
		stopRecording();

		const rawWorkletOnsets = onsetDetector?.getOnsets() ?? [];
		// The live detectors' view of the take, untrimmed and on the audio clock
		// from the arm instant — /diagnostics lines it up against the saved
		// blob's replay to measure where the blob starts.
		const captureTiming = armTiming
			? buildCaptureTiming({
					arm: armTiming,
					recorder: recorderHandle?.timing() ?? null,
					liveOnsets: rawWorkletOnsets,
					liveReadings: rawReadings
				})
			: undefined;
		// Segment over the full capture, not the notional phrase length: the
		// recording deliberately runs past the phrase end (grace beats) because
		// the user starts late by their reaction latency, so the final note can
		// land after phraseDuration and a phrase-length bound truncates it.
		const rawDuration = durationThroughLastReading(rawReadings);

		// Discard the lead-in between arming the capture and the user coming in,
		// keeping a fixed pre-roll so the first note's attack survives. The
		// stored blob keeps the lead-in — `recordingTransportSeconds` still
		// describes its first sample — so every replay path re-derives this
		// offset from the audio rather than trusting a persisted value.
		const trimmed = trimToPerformance(rawReadings, rawWorkletOnsets, rawDuration, undefined, rawWeakReadings);
		const readings = trimmed.readings;
		const workletOnsets = trimmed.workletOnsets;
		const recordingDuration = trimmed.duration;
		const transportSeconds = recordingTransportSeconds + trimmed.offset;

		const schedule = getActiveSchedule();
		const bleedOnsets = resolveBleedEvidence({
			schedule,
			backingTrackEnabled: settings.backingTrackEnabled,
			metronomeEnabled: settings.metronomeEnabled,
			recordingTransportSeconds: transportSeconds,
			tempo: session.tempo,
			metronomeDenominator: session.phrase.timeSignature[1],
			recordingDuration
		});
		const { detected } = segmentPerformance({
			readings,
			duration: recordingDuration,
			workletOnsets,
			bleedOnsets,
			weakReadings: trimmed.weakReadings,
			instrument: INSTRUMENTS[detectorInstrumentId]
		});
		const bleedResult = schedule
			? filterBleed(detected, schedule, transportSeconds)
			: null;

		const result = runScorePipeline({
			detected,
			phrase: session.phrase,
			tempo: session.tempo,
			transportSeconds,
			swing: effectiveSwing,
			bleedResult,
			readings
		});

		session.bleedFilterLog = result.bleedLog;
		session.recordedNotes = result.useFiltered ? result.filteredNotes : result.detected;
		session.lastScore = result.chosen;

		if (session.lastScore) {
			scoredAttemptCount++;
			// The daily session is scale-focused, so report the current scale's
			// proficiency level: compare it before/after the attempt and surface
			// the actual level reached (up or down).
			const scaleType = activeTonality.scaleType;
			const prevScaleLevel =
				progress.scaleProficiency[scaleType]?.level ?? createInitialScaleProficiency().level;
			recordAttempt(
				session.phrase.id,
				session.phrase.name ?? session.phrase.id,
				session.phrase.category,
				session.phrase.key,
				session.tempo,
				session.phrase.difficulty.level,
				session.lastScore,
				scaleType,
				supabase,
				'ear-training'
			);
			const newScaleLevel =
				progress.scaleProficiency[scaleType]?.level ?? createInitialScaleProficiency().level;
			const dir = levelSignalDirection(prevScaleLevel, newScaleLevel, 0, 0);
			if (dir) showLevelSignal(dir, SCALE_TYPE_NAMES[scaleType], newScaleLevel);
		}
		timer.mark('livePass');

		// Save the listening mix and microphone audio, then re-score only
		// the microphone WAV. The replay path is deterministic (no rAF jitter,
		// no AudioWorklet scheduling); live readings drift across runs even
		// on identical audio, so the replay score is authoritative. The UI
		// holds the previous take's score until the replay resolves
		// (~200–500 ms) and shows only the authoritative result — the
		// provisional score used to render first and then silently change
		// under the user's eyes when the rescore landed. The provisional
		// score is still what gets persisted immediately (recordAttempt
		// above; corrected by updateSessionScore) and is the fallback
		// display whenever the replay can't produce a score.
		if (recorderHandle) {
			const handle = recorderHandle;
			const sessionId = progress.sessions[0]?.id;
			const phraseForRescore = session.phrase;
			const tempoForRescore = session.tempo;
			// The instrument the take was read and scored as: the replay drops
			// notes below it, and settings can change while the take is decoding.
			const instrumentIdForSave = detectorInstrumentId;
			const instrumentForRescore = INSTRUMENTS[instrumentIdForSave];
			const transportForRescore = recordingTransportSeconds;
			const swingForRescore = effectiveSwing;
			const metronomeEnabledForRescore = settings.metronomeEnabled;
			const provisionalScore = $state.snapshot(session.lastScore);
			const provisionalNotes = $state.snapshot(session.recordedNotes);
			const provisionalBleedLog = $state.snapshot(session.bleedFilterLog);
			const rescoreId = ++latestRescoreId;
			recorderHandle = null;
			// Shows the provisional live score when the authoritative replay
			// never produces one (empty blob, decode/save failure, silent
			// replay). Guarded on rescoreId so a slow old take can't clobber
			// a newer take's strip.
			const revealProvisionalFallback = () => {
				if (rescoreId === latestRescoreId && provisionalScore) revealScore(provisionalScore);
				timer.mark('scoreShown');
				timer.set({ shown: 'live' });
			};
			handle.stop().then(async ({ blob, scoringBlob }) => {
				handle.dispose();
				timer.mark('recordersStopped');
				timer.set({ browserDecode: await getAudioContext().then(learnBrowserDecode).then((decode) => decode.kind, () => null) });
				if (blob.size > 0 && sessionId) {
					const { saveRecording } = await import('$lib/persistence/audio-store');
					const { getBackingTrackLog } = await import('$lib/audio/backing-track');
					// Only attach the backing-track log when backing track was
					// actually scheduled for THIS phrase. The log is a global
					// sessionStorage-backed list populated by every
					// scheduleBackingTrack() call (including lick-practice
					// super-phrases), so reading the latest entry unconditionally
					// would attach a stale log from another session/phrase — e.g.
					// a 12-key lick-practice progression — to an ear-training
					// recording where backing track was off.
					const latestBackingLog = schedule
						? getBackingTrackLog(1)[0] ?? null
						: null;
					const attachedBackingLog =
						latestBackingLog && latestBackingLog.phraseId === phraseForRescore.id
							? latestBackingLog
							: null;
					const baseMetadata = {
						phraseId: phraseForRescore.id,
						phraseName: phraseForRescore.name ?? phraseForRescore.id,
						source: 'ear-training' as const,
						instrumentId: instrumentIdForSave,
						tempo: tempoForRescore,
						key: phraseForRescore.key,
						swing: swingForRescore,
						score: provisionalScore,
						detectedNotes: provisionalNotes,
						backingTrackLog: attachedBackingLog,
						bleedFilterLog: provisionalBleedLog,
						transportSeconds: transportForRescore,
						metronomeEnabled: metronomeEnabledForRescore,
						metronomeDenominator: phraseForRescore.timeSignature[1],
						captureTiming,
						scoringAudio: scoringBlob ? 'microphone' as const : 'unavailable' as const,
						scoreSource: 'live' as const
					};
					await saveRecording(sessionId, blob, {
						metadata: baseMetadata,
						scoringBlob: scoringBlob ?? undefined,
						supabase,
						userId: user?.id
					});
					timer.mark('saved');
					const produced = scoringBlob ? await rescoreFromBlob(
						scoringBlob,
						phraseForRescore,
						tempoForRescore,
						transportForRescore,
						swingForRescore,
						schedule,
						metronomeEnabledForRescore,
						instrumentForRescore,
						sessionId,
						baseMetadata,
						rescoreId,
						timer
					).catch((err) => {
						console.warn('post-hoc rescore failed', err);
						return null;
					}) : null;
					if (!produced) {
						revealProvisionalFallback();
						// A replay that read nothing has written its own metadata; a
						// take with no replay, or a failed one, has only what was saved.
						if (produced === null) {
							const { updateRecordingMetadata } = await import('$lib/persistence/audio-store');
							await updateRecordingMetadata(sessionId, { ...baseMetadata, scoreTiming: timer.timing() })
								.catch((err) => console.warn('take timing not saved', err));
						}
					}
				} else {
					revealProvisionalFallback();
				}
			}).catch((err) => {
				console.error(err);
				revealProvisionalFallback();
			}).finally(() => handle.dispose());
		} else if (session.lastScore) {
			// No recorder → no rescore is coming; the live score IS the final
			// one. Bump the id so a still-in-flight rescore chain from an
			// earlier take goes stale rather than clobbering this reveal.
			++latestRescoreId;
			revealScore(session.lastScore);
		}

		if (looping && session.lastScore) {
			const barMs = (60 / session.tempo) * 4 * 1000;
			session.engineState = 'playing';
			autoAdvanceTimer = setTimeout(() => {
				autoAdvanceTimer = null;
				// Decide on the score in session.lastScore *now*, not at scoring
				// time: the post-hoc replay rescore (~200-500 ms) has overwritten
				// the provisional value by the time this fires, so the retry/advance
				// choice matches the authoritative score the user sees. Falls back
				// to the provisional score when no rescore ran (recorder
				// unavailable) or it hasn't landed yet.
				const latest = session.lastScore;
				if (latest) {
					const decision = decideNext({
						scoreOverall: latest.overall,
						failCount,
						passThreshold: PASS_THRESHOLD,
						hasEligiblePhrases: allLicks.length > 0
					});
					failCount = decision.nextFailCount;
					if (decision.action === 'stop') {
						void handleStop();
						session.phrase = null;
						return;
					}
					// On 'retry' the phrase is left untouched so playNextInLoop
					// replays the same lick; the loop-freeze in the binding effect
					// keeps it from being swapped out underneath us.
					if (decision.action === 'advance') nextPhrase();
				}
				playNextInLoop();
			}, barMs);
			return;
		}

		playback?.stopPlayback();
		session.engineState = 'ready';
	}

	async function playNextInLoop() {
		if (!playback || !session.phrase || !looping) return;
		const generation = playGeneration;
		session.lastScore = null;
		try {
			session.engineState = 'playing';
			await playback.scheduleNextPhrase(session.phrase, getPlaybackOptions(), demonstrationOptions(true));
			if (looping && currentRun(generation)) await enterAwaitingInput(generation);
		} catch (err) {
			if (!currentRun(generation)) return;
			console.error('Loop playback error:', err);
			looping = false;
			session.engineState = 'error';
		}
	}

	/**
	 * Replay the saved recording through the offline pipeline and publish the
	 * result as the take's one visible score. Deterministic, so identical
	 * recordings always yield identical scores. Returns whether a score was
	 * produced — `false` (silent replay) or a rejection tells the caller to
	 * fall back to revealing the provisional live score instead. Every input
	 * is the take's own, captured when it ended, `instrument` included: the
	 * replay runs after an await, and its score is saved to that take.
	 */
	async function rescoreFromBlob(
		blob: Blob,
		phrase: import('$lib/types/music').Phrase,
		tempo: number,
		transportSeconds: number,
		swing: number,
		schedule: ReturnType<typeof getActiveSchedule>,
		metronomeEnabled: boolean,
		instrument: ReturnType<typeof getInstrument>,
		sessionId: string | null = null,
		baseMetadata: import('$lib/persistence/audio-store').RecordingMetadata | null = null,
		rescoreId: number = latestRescoreId,
		timer: ScoreTimer = createScoreTimer()
	): Promise<boolean> {
		timer.mark('analysisStarted');
		// Read at several frame phases, so a tongued repeat is one the majority
		// of them found and not one that depends on where the first frame fell
		// (phase-vote.ts). One detector pass per phase, in the worker.
		const rawReplay = await replayTakeInWorker(blob, await getAudioContext(), {
			lockBands: harmonicLockBandsFor(instrument),
			votePhases: REPLAY_VOTE_PHASES
		});
		timer.mark('analysisDone');
		// Same trim the live path applied, re-derived from the blob rather than
		// carried across — `transportSeconds` describes the blob's first sample,
		// so the offset has to be added back on top of it here.
		const trimmed = trimToPerformance(
			rawReplay.readings, rawReplay.onsets, rawReplay.duration, undefined,
			rawReplay.weakReadings, rawReplay.notches, rawReplay.alternates
		);
		const replay = {
			readings: trimmed.readings,
			weakReadings: trimmed.weakReadings,
			onsets: trimmed.workletOnsets,
			duration: trimmed.duration
		};
		const trimmedTransportSeconds = transportSeconds + trimmed.offset;
		// Recording-relative backing onsets — computed from the decoded blob
		// length, so persist them even when the replay yields no readings
		// (a silent take should still carry its evidence for /diagnostics).
		const bleedOnsets = resolveBleedEvidence({
			schedule,
			backingTrackEnabled: schedule !== null,
			metronomeEnabled,
			recordingTransportSeconds: trimmedTransportSeconds,
			tempo,
			metronomeGridOriginSeconds: baseMetadata?.metronomeGridOriginSeconds,
			metronomeDenominator: baseMetadata ? baseMetadata.metronomeDenominator ?? 4 : phrase.timeSignature[1],
			recordingDuration: replay.duration
		});
		const backingBleedOnsets = schedule ? bleedOnsets : undefined;
		const { detected, readings: scoredReadings } = segmentPerformance({
			readings: replay.readings,
			duration: replay.duration,
			workletOnsets: replay.onsets,
			bleedOnsets,
			weakReadings: replay.weakReadings,
			instrument,
			// The replay read these from the samples; the live pass above had none.
			notches: trimmed.notches,
			alternates: trimmed.alternates
		});
		// An alternate phase can win the vote even when the first is silent.
		if (scoredReadings.length === 0) {
			if (sessionId && baseMetadata) {
				const { updateRecordingMetadata } = await import('$lib/persistence/audio-store');
				timer.mark('scoreShown');
				timer.set({ shown: 'live' });
				await updateRecordingMetadata(sessionId, { ...baseMetadata, backingBleedOnsets, scoreTiming: timer.timing() });
			}
			return false;
		}
		const bleedResult = schedule
			? filterBleed(detected, schedule, trimmedTransportSeconds)
			: null;

		const result = runScorePipeline({
			detected,
			phrase,
			tempo,
			transportSeconds: trimmedTransportSeconds,
			swing,
			bleedResult,
			// The stream the notes were read from, which the vote may have changed.
			readings: scoredReadings
		});

		const authoritativeNotes = result.useFiltered ? result.filteredNotes : result.detected;

		// Only overwrite session state if this rescore is still the latest take.
		// An earlier-started replay finishing after the user moves on would
		// otherwise clobber the provisional score of the current take.
		if (rescoreId === latestRescoreId) {
			session.bleedFilterLog = result.bleedLog;
			session.recordedNotes = authoritativeNotes;
			session.lastScore = result.chosen;
			revealScore(result.chosen);
		}
		timer.mark('scoreShown');
		timer.set({ shown: 'replay' });

		// Past this point the score is on screen — a persistence failure must
		// not escape as a rejection, or the caller would read it as "no score
		// produced" and flip the display back to the provisional value.
		try {
			// Align the persisted session entry with the authoritative score so
			// the progress page matches what the user just saw on screen. Keyed
			// by id (not the live UI), so a stale rescore that finishes after a
			// newer take still correctly fixes its own session entry — same
			// rationale as the recording-metadata update below.
			if (sessionId) {
				updateSessionScore(sessionId, result.chosen, supabase);
			}

			if (sessionId && baseMetadata) {
				const { updateRecordingMetadata } = await import('$lib/persistence/audio-store');
				await updateRecordingMetadata(sessionId, {
					...baseMetadata,
					score: result.chosen,
					scoreSource: 'replay',
					detectedNotes: authoritativeNotes,
					bleedFilterLog: result.bleedLog,
					// Recording-relative backing onsets so /diagnostics replays this
					// recording with the same bleed evidence the live path used.
					backingBleedOnsets,
					scoreTiming: timer.timing()
				});
			}
		} catch (err) {
			console.warn('post-rescore persistence failed', err);
		}
		return true;
	}

	// ─── Navigation ──────────────────────────────────────────

	/** Advance within the eligible pool, stopping if a proficiency change emptied it. */
	function nextPhrase() {
		if (allLicks.length === 0) {
			handleStop();
			session.phrase = null;
			return;
		}
		phraseIndex = (phraseIndex + 1) % allLicks.length;
		session.phrase = allLicks[phraseIndex];
		lastPlayedId = shuffledLicks[phraseIndex].id;
		session.lastScore = null;
	}
</script>

<SeoHead
	title="Ear Training — Mankunku"
	description="Call-and-response jazz ear training. Hear a phrase in the day's key, echo it on your instrument, and get pitch and rhythm scored note by note in real time."
/>

<EarTrainingConsole
	{writtenKey}
	scaleName={SCALE_TYPE_NAMES[activeTonality.scaleType]}
	{scaleNoteCount}
	elapsedMs={practiceElapsedMs}
	{practising}
	phase={session.isLoadingInstrument ? 'loading' : audioLoadFailed || session.engineState === 'error' ? 'error' : awaitingInput || session.isRecording ? 'play' : session.engineState === 'playing' ? 'listen' : practising ? 'next' : persistentScore ? 'paused' : 'ready'}
	disabled={audioLoadFailed || (!practising && (!playback || session.isLoadingInstrument || !session.phrase))}
	onToggle={(pause) => pause ? handleStop() : handlePlay()}
	score={persistentScore}
	quote={bottomQuote}
	message={audioLoadFailed ? "Couldn't load audio — reload to try again" : session.engineState === 'error' ? 'Unable to start audio. Please try again.' : !session.phrase ? 'No phrases fit this scale at your current level.' : !practising && session.micPermission !== 'granted' ? 'Microphone access required' : ''}
	{levelSignal}
	{tuningAlert}
>
	{#snippet help()}
		<TourTrigger tourId="ear-training" steps={earTrainingTour} label="Practice tour" />
		<HelpLink href="/docs/user-guide#side-a-ear-training" label="Practice docs" size={18} />
	{/snippet}
	{#snippet tuning()}
		{#if tuningSummary.notes.length > 0}
			<TuningFaders
				studio
				summary={tuningSummary}
				transpositionSemitones={instrument.transpositionSemitones}
				displayKey={writtenKey}
				{scaleId}
				instrumentId={settings.instrumentId}
				context="{instrument.name} · {writtenKey} {SCALE_TYPE_NAMES[activeTonality.scaleType]}"
			/>
		{/if}
	{/snippet}
</EarTrainingConsole>
