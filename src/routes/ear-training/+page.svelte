<script lang="ts">
	import { onMount, onDestroy, untrack } from 'svelte';
	import { settlePracticeScore, trackPracticeSave } from '$lib/ui/practice-reload';
	import { protectScoreHandoff } from '$lib/ui/score-handoff';
	import { roomChecks } from '$lib/audio/room-scoring-state.svelte';
	import { MicStartupError } from '$lib/audio/mic-stabilization';
	import { PracticeMicWarmup } from '$lib/audio/practice-mic-warmup';
	import { acquireScreenWakeLock, releaseScreenWakeLock } from '$lib/util/wake-lock';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import { getGradeCaption } from '$lib/scoring/grades';
	import EarTrainingConsole from '$lib/components/practice/EarTrainingConsole.svelte';
	import { lickStaffTransposition, getAllLicks } from '$lib/phrases/library-loader';
	import { selectEarTrainingLicks, transposeEarTrainingLick } from '$lib/phrases/ear-training-pool';
	import { INSTRUMENTS } from '$lib/types/instruments';
	import { settings, getInstrument, getInstrumentId, getEffectiveHighestNote, saveSettings } from '$lib/state/settings.svelte';
	import { getAudioContext, setMasterVolume, getProgramGain } from '$lib/audio/audio-context';
	import { createTakeReader, type OpenTake, type TakeReader, type TakeScoringContext } from '$lib/audio/take-reader';
	import type { ReplayOptions } from '$lib/audio/replay';
	import { createScoreTimer, learnBrowserDecode, type BrowserDecode } from '$lib/audio/score-timing';
	import { finishTake } from '$lib/audio/take-finish';
	import { scoreTake } from '$lib/audio/take-score';
	import { REPLAY_VOTE_PHASES } from '$lib/audio/phase-vote';
	import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
	import { prepareScoringCapture } from '$lib/audio/scoring-capture';
	import { createRecorder, type RecorderHandle } from '$lib/audio/recorder';
	import { buildCaptureTiming, snapshotArmTiming, type ArmTiming } from '$lib/audio/capture-timing';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { session } from '$lib/state/session.svelte';
	import { decideNext, orderEarTrainingLicks, resolveBoundPhrase, retryFailures, type RunShuffle } from '$lib/state/ear-training-flow';
	import { nsKey } from '$lib/persistence/namespace';
	import { progress, recordAttempt, updateSessionScore, getUnlockContext } from '$lib/state/progress.svelte';
	import { cleanTuningSamples, createTuningMonitor, type TuningAlert, type TuningSample } from '$lib/scoring/tuning';
	import { summarizeTuning } from '$lib/scoring/tuning-summary';
	import { createLiveTuning } from '$lib/ui/live-tuning';
	import TuningFaders from '$lib/components/practice/TuningFaders.svelte';
	import { durationThroughLastReading, entranceListeningStart } from '$lib/audio/capture-window';
	import { silenceLimitSeconds, startListeningTimer } from '$lib/audio/listening-timer';
	import { quarterBeatsPerBar } from '$lib/tunes/meter';
	import { getTodaysTonality, isTonalityUnlocked, SCALE_TYPE_NAMES, SCALE_TYPE_TO_SCALE_ID } from '$lib/tonality/tonality';
	import { createInitialScaleProficiency } from '$lib/difficulty/adaptive';
	import { levelSignalDirection } from '$lib/difficulty/level-signal';
	import { LEVEL_SIGNAL_MS } from '$lib/ui/level-fireworks';
	import { loadBackingInstruments, getActiveSchedule, getBackingTrackLog } from '$lib/audio/backing-track';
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
	let runShuffle = $state.raw<RunShuffle | null>(null);
	let openerId: string | null = null;
	let lastPlayedId: string | null = null;
	const shuffledLicks = $derived(runShuffle ? orderEarTrainingLicks(filteredLicks, runShuffle) : filteredLicks);
	const allLicks = $derived(shuffledLicks.map(lick =>
		transposeEarTrainingLick(lick, activeTonality.key, activeTonality.scaleType, instrument.concertRangeLow, getEffectiveHighestNote(), lickStaffTransposition(instrument))
	));

	let phraseIndex = $state(0);
	let micCapture: MicCapture | null = null;
	let rateCheckStart = 0;
	let retryRate = $state<string | null>(null);
	let rateMessage = $state('');
	let pitchDetector: PitchDetectorHandle | null = null;
	/** The instrument `pitchDetector` was made for: a take is scored, rescored and saved as this one. */
	let detectorInstrumentId = getInstrumentId();
	let onsetDetector: OnsetDetectorHandle | null = null;
	let listeningTimer: ReturnType<typeof startListeningTimer> | null = null;
	let recorderHandle: RecorderHandle | null = null;
	/** What this browser's decoder makes of a capture WAV, learned once per visit (score-timing.ts). */
	let browserDecode: BrowserDecode | null = null;
	/** The worker that reads and scores this visit's takes (take-reader.ts). */
	let takeReader: TakeReader | null = null;
	/** The armed capture's take in that worker, which is sent its samples while the player plays. */
	let armedTake: OpenTake | null = null;
	/** Takes that have ended and are still being scored and saved (take-finish.ts). */
	const finishing = new Set<Promise<void>>();
	// Client-side navigation must let the bounded check hand the ended
	// take to finishing before teardown closes its monitor and reader.
	let closingTake: Promise<void> | undefined;
	let retired = $state('');
	const scope = protectScoreHandoff(() => closingTake, (message: string): void => {
		if (retired) return;
		retired = message;
		teardownPractice();
		void playback?.stopPlayback();
	});
	/**
	 * How the worker reads a take played on `instrumentId`: at several frame
	 * phases, so a tongued repeat is one the majority of them found and not
	 * one that depends on where the first frame fell (phase-vote.ts), and
	 * under that instrument's harmonic-lock bands.
	 */
	const takeReadOptions = (instrumentId: typeof detectorInstrumentId): ReplayOptions => ({
		lockBands: harmonicLockBandsFor(INSTRUMENTS[instrumentId]),
		votePhases: REPLAY_VOTE_PHASES
	});
	let awaitingInput = $state(false);
	/** From when, on the armed capture's clock, a reading can be the player coming in. */
	let entranceFrom = 0;
	/** The time of the reading that began the take now being played, on the same clock. */
	let entranceHeardAt: number | null = null;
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
	const warmup = new PracticeMicWarmup();
	let micStartup = $state('');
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
	let updateTuning = createLiveTuning();
	let liveCents = $state<number | null>(null);

	/** Clear both the run reminder and the display filter when the reference changes. */
	function resetTuning(): void {
		tuningMonitor.reset();
		tuningAlert = null;
		tuningSamples = [];
		updateTuning = createLiveTuning();
		liveCents = null;
	}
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
			resetTuning();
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
		if (destroyed) return;
		warmup.start();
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
			warmup.cancel();
			console.warn('[ear-training] audio modules failed to load', err);
			audioLoadFailed = true;
			return;
		}
		// The success path can land after teardown too — a navigation that let
		// the fetch finish — and so can the permission query behind it. The
		// page's state is nobody's to write then, on either side of the await.
		if (destroyed) return;
		const micPermission = await captureModule.checkMicPermission();
		if (destroyed || playGeneration !== 0) return;
		session.micPermission = micPermission;
	});

	onDestroy(teardownPractice);

	/** A verified account switch ends capture even if the player cancels the reload. */
	function teardownPractice(): void {
		if (destroyed) return;
		destroyed = true;
		warmup.cancel();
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
		// A take that has ended is still scored and saved after the page is
		// left: the worker is closed only once the last of them is through.
		const reader = takeReader;
		takeReader = null;
		void Promise.allSettled([...finishing]).then(() => reader?.dispose());
		if (micCapture) captureModule?.closeMicrophone(micCapture);
		micCapture = null;
	}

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
			const capture = await captureModule.openMicrophone(signal, true, () => {
				if (currentRun(generation)) micStartup = 'Preparing microphone…';
			}, warmup);
			if (!currentRun(generation)) {
				captureModule.closeMicrophone(capture);
				return false;
			}
			micCapture = capture;
			micStartup = '';
			await captureModule.preparePracticeRoom(capture, settings.backingTrackEnabled);
			if (!currentRun(generation) || !micCapture) return false;
			await prepareScoringCapture(micCapture.context, signal).catch(error => {
				if (signal.aborted) return;
				console.warn('Microphone scoring capture unavailable, using live detection:', error);
			});
			if (!currentRun(generation)) return false;
			session.micPermission = 'granted';
			// Once per visit: what this browser's decoder makes of a capture WAV
			// (score-timing.ts), and the worker that reads the visit's takes
			// through it (take-reader.ts).
			browserDecode ??= await getAudioContext()
				.then(learnBrowserDecode)
				.catch((): BrowserDecode => ({ kind: 'unmapped', table: null }));
			if (!currentRun(generation)) return false;
			takeReader ??= createTakeReader(browserDecode.table);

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
			if (err instanceof MicStartupError) {
				micStartup = err.message;
				session.engineState = 'error';
				return false;
			}
			micStartup = '';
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
					// Until the call is over, what the microphone hears may be the
					// call's last note through the speakers (`entranceListeningStart`).
					if (awaitingInput && reading.time >= entranceFrom) {
						awaitingInput = false;
						entranceHeardAt = reading.time;
						beginRecording(reading.time);
					} else if (session.isRecording && pitchDetector) {
						listeningTimer?.hear(reading.time, pitchDetector.getReadings);
					}
				} else {
					session.currentPitchMidi = null;
					session.currentPitchCents = 0;
				}
				// Keep the last indication through rests and calls. Only a player's
				// response can move it, never the armed mic hearing the call.
				if (session.isRecording) liveCents = updateTuning(reading);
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
		if (destroyed || starting) return;
		if (!playback || !session.phrase) return;
		const generation = ++playGeneration;
		starting = true;
		micStartup = '';
		// A paused player may have retuned. Start fresh, and fence any replay
		// still completing from the previous run before it can supply evidence.
		++latestRescoreId;
		resetTuning();
		// A paused player may have moved the microphone too.
		resetMicInput();
		session.lastScore = null;
		awaitingInput = false;
		disposeArmedRecorder();
		failCount = retryFailures(retryRate, session.phrase?.id, failCount);

		try {
			// Decode samples before attaching the input. A backlog during cold
			// startup can make Safari speed up the mic for the entire answer.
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

			// The switch to full duplex must still precede Transport.start().
			await ensureMicCapture(generation);
			if (!currentRun(generation) || micStartup) return;
			setMasterVolume(settings.masterVolume);

			if (!retryRate) startLickOrder();
			// The pool can change during a failed restart or while setup awaits permission.
			failCount = retryFailures(retryRate, session.phrase?.id, failCount);
			retryRate = null;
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
			watchTakeSpeed();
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
			warmup.cancel();
			console.error('Playback error:', err);
			session.engineState = 'error';
			session.isLoadingInstrument = false;
		} finally {
			if (currentRun(generation)) starting = false;
		}
	}

	/** Drop the entire call and response before either scoring path can credit it. */
	function watchTakeSpeed(): void {
		if (!micCapture) return;
		const start = rateCheckStart = micCapture.context.currentTime;
		const phraseId = session.phrase?.id;
		micCapture.onRateFault = end => {
			if (destroyed || (end !== null && end <= start)) return;
			discardForRate(phraseId, end === null ? 'Microphone speed check interrupted.' : 'Microphone speed changed.');
		};
	}

	/** Keep retry credit only for the interrupted phrase, even if setup later fails. */
	function discardForRate(phraseId: string | undefined, message: string): void {
		retryRate = phraseId ?? null;
		rateMessage = message;
		session.lastScore = persistentScore = null;
		awaitingInput = false;
		stopRecording();
		disposeArmedRecorder();
		void handleStop(true);
	}

	/** Cancel pending setup and stop playback while keeping a prepared microphone available. */
	async function handleStop(discard: boolean = false): Promise<void> {
		const request = playGeneration;
		if (!discard && closingTake) await closingTake;
		if (!playback || !currentRun(request)) return;
		const generation = ++playGeneration;
		warmup.cancel();
		micSetupAbort?.abort();
		starting = false;
		micStartup = '';
		session.isLoadingInstrument = false;
		if (micCapture) {
			micCapture.onRateFault = undefined;
			roomChecks.get(micCapture.source)?.cancel();
			if (preparingMic) {
				captureModule?.closeMicrophone(micCapture);
				micCapture = null;
			}
		}
		if (autoAdvanceTimer) { clearTimeout(autoAdvanceTimer); autoAdvanceTimer = null; }
		looping = false;
		failCount = retryFailures(retryRate, session.phrase?.id, failCount);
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
	 *
	 * Arming the capture is not yet listening for the entrance. The capture
	 * opens at the call's handoff, which can be a beat and a half before the
	 * call is over, and through speakers the call's last note is then the
	 * first thing the detector reads. A reading begins the take only from
	 * `entranceFrom` on (`entranceListeningStart`): 2026-12-22, the call's own
	 * tail began a take and the silence limit ended it before the player, who
	 * answered a bar later, had played a note.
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
		// The capture is open; the entrance is listened for once the call is
		// over, which can be a beat and a half from now.
		const secondsToCallEnd = playback?.getSecondsToCallEnd(armContextTime) ?? null;
		entranceFrom = entranceListeningStart(secondsToCallEnd);
		entranceHeardAt = null;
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
			// The worker follows the take from here: it is sent the capture's
			// samples as they come, stores them, and reads them from the moment
			// the player comes in, so that little is left to read when the take
			// ends (take-reader.ts). Only where this browser's decode of a
			// capture WAV is a table the worker can apply.
			let take: OpenTake | null = null;
			try {
				// A worker that cannot be started must not cost the window: the
				// take is then read whole when it ends, or scored live.
				try {
					take = takeReader && browserDecode?.table
						? takeReader.begin(micCapture.context.sampleRate, takeReadOptions(detectorInstrumentId))
						: null;
				} catch (err) {
					console.warn('Take reader unavailable for this window:', err);
				}
				const following = take;
				armed = createRecorder(micCapture.source, getProgramGain(), micCapture.context,
					following ? { onScoringChunk: (chunk, offset) => following.push(chunk, offset) } : {});
				armed.start(armContextTime);
				recorderHandle = armed;
				armedTake = take;
			} catch (err) {
				// createRecorder wires its nodes into the graph before start() is
				// ever called, so a throw from start() leaves them connected —
				// dispose rather than dropping the reference.
				armed?.dispose();
				take?.drop();
				recorderHandle = null;
				console.warn('Audio recording unavailable:', err);
			}
		}
		awaitingInput = true;
	}

	/** Tear down a recorder armed for a listening window the user never entered. */
	function disposeArmedRecorder() {
		// Nobody came in: the worker forgets the window. (A take that has
		// ended is no longer the armed one, and is never dropped.)
		armedTake?.drop();
		armedTake = null;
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
		armedTake?.enter();
		session.isRecording = true;
		session.recordedNotes = [];
		const phraseDuration = playback?.getPhraseDuration(session.phrase, session.tempo) ?? 10;
		const beat = 60 / session.tempo;
		const graceTime = 2 * beat;
		// The player may rest a bar before answering, so silence ends the take
		// after two seconds or a bar, whichever is longer.
		const barSeconds = quarterBeatsPerBar(session.phrase.timeSignature) * beat;
		listeningTimer = startListeningTimer(firstTime, phraseDuration + graceTime, finishRecording, {
			listenFrom: entranceFrom,
			silenceSeconds: silenceLimitSeconds(barSeconds)
		});
	}

	/** Stop the current take and disarm all its deadlines. */
	function stopRecording() {
		session.isRecording = false;
		updateTuning(null);
		listeningTimer?.stop();
		listeningTimer = null;
	}

	/** Register the handoff synchronously so Pause and navigation see it. */
	function finishRecording(): void {
		if (closingTake) return;
		closingTake = settlePracticeScore(commitRecording()).finally(() => { closingTake = undefined; });
	}

	/** Score and save the finished take, then schedule its retry, advance, or pool-empty stop. */
	async function commitRecording(): Promise<void> {
		if (!session.isRecording || !session.phrase || !pitchDetector) return;
		const generation = playGeneration;
		const drained = micCapture?.drainRate?.(rateCheckStart);
		// The take has ended: every later step is timed from here.
		const timer = createScoreTimer();
		const liveFrames = pitchDetector.getFrameStats();
		timer.set({ liveFrames: liveFrames.frames, liveSeconds: liveFrames.seconds });
		timer.set({ browserDecode: browserDecode?.kind ?? null });
		const rawReadings = pitchDetector.getReadings().slice();
		const rawWeakReadings = pitchDetector.getWeakReadings().slice();
		stopRecording();

		const rawWorkletOnsets = onsetDetector?.getOnsets() ?? [];
		// The live detectors' view of the take, untrimmed and on the audio clock
		// from the arm instant — /diagnostics lines it up against the saved
		// blob's replay to measure where the blob starts.
		const captureTiming = armTiming
			? buildCaptureTiming({
					arm: armTiming,
					entrance: entranceHeardAt === null ? undefined : { listenFrom: entranceFrom, heardAt: entranceHeardAt },
					recorder: recorderHandle?.timing() ?? null,
					liveOnsets: rawWorkletOnsets,
					liveReadings: rawReadings
				})
			: undefined;
		// Tell both captures to stop before anything else is done with the
		// take: the replay needs only the microphone's samples, and the live
		// pass below need not stand between the take's end and them.
		const handle = recorderHandle;
		recorderHandle = null;
		const parts = handle?.stopParts();
		const openTake = armedTake;
		armedTake = null;
		// A capture that failed has nothing to finish the take with.
		void parts?.scoring.then((audio) => { if (!audio) openTake?.drop(); }, () => openTake?.drop());

		// One context for the take. The live pass here and the replay below
		// read the same phrase, tempo, clocks and instrument, whatever the
		// settings do while the replay runs. The transport stamp is the raw
		// one: it describes the recording's first sample, and whoever trims
		// the armed lead-in adds the trim to it (take-score.ts).
		const phrase = session.phrase;
		const scaleType = activeTonality.scaleType;
		const rescoreId = ++latestRescoreId;
		const schedule = getActiveSchedule();
		const instrumentId = detectorInstrumentId;
		const takeContext = {
			backingTrackEnabled: settings.backingTrackEnabled,
			source: 'ear-training',
			phrase,
			tempo: session.tempo,
			swing: effectiveSwing,
			transportSeconds: recordingTransportSeconds,
			schedule,
			metronomeEnabled: settings.metronomeEnabled,
			metronomeDenominator: phrase.timeSignature[1],
			instrument: INSTRUMENTS[instrumentId]
		};

		// Keep the fault handler armed until the worklet and worker have both
		// crossed this take's boundary. Never credit a stopped or superseded take.
		if (handle && parts) {
			void Promise.allSettled([parts.playback, parts.scoring]).then(() => handle.dispose());
		}
		const complete = drained ? await drained : true;
		if (scope.aborted || !currentRun(generation) || !complete) {
			openTake?.drop();
			if (!scope.aborted && currentRun(generation)) discardForRate(phrase.id, 'Microphone speed check interrupted.');
			return;
		}
		if (micCapture) micCapture.onRateFault = undefined;

		// The live pass: the detector's own frames, read over the full capture
		// and not the notional phrase length (the recording runs past the
		// phrase's end on purpose, because the player starts late by their
		// reaction time), with the lead-in between arming and the player's
		// entrance trimmed to a fixed pre-roll.
		const result = scoreTake(
			{ readings: rawReadings, weakReadings: rawWeakReadings, onsets: rawWorkletOnsets, duration: durationThroughLastReading(rawReadings) },
			takeContext
		).result;

		session.bleedFilterLog = result.bleedLog;
		session.recordedNotes = result.useFiltered ? result.filteredNotes : result.detected;
		session.lastScore = result.chosen;

		if (session.lastScore) {
			scoredAttemptCount++;
			// The daily session is scale-focused, so report the current scale's
			// proficiency level: compare it before/after the attempt and surface
			// the actual level reached (up or down).
			const prevScaleLevel =
				progress.scaleProficiency[scaleType]?.level ?? createInitialScaleProficiency().level;
			recordAttempt(
				phrase.id,
				phrase.name ?? phrase.id,
				phrase.category,
				phrase.key,
				takeContext.tempo,
				phrase.difficulty.level,
				session.lastScore,
				scaleType,
				supabase,
				'ear-training'
			);
			const newScaleLevel =
				progress.scaleProficiency[scaleType]?.level ?? createInitialScaleProficiency().level;
			const dir = levelSignalDirection(prevScaleLevel, newScaleLevel, 0, 0);
			if (dir && rescoreId === latestRescoreId) showLevelSignal(dir, SCALE_TYPE_NAMES[scaleType], newScaleLevel);
		}
		timer.mark('livePass');

		// Save the listening mix and microphone audio, then re-score only
		// the microphone audio. The replay path is deterministic (no rAF
		// jitter, no AudioWorklet scheduling); live readings drift across runs
		// even on identical audio, so the replay score is authoritative. The UI
		// holds the previous take's score until the replay resolves and shows
		// only the authoritative result: the provisional score used to render
		// first and then silently change under the user's eyes when the
		// rescore landed. The provisional score is still what gets persisted
		// immediately (recordAttempt above; corrected by updateSessionScore)
		// and is the fallback display whenever the replay can't produce a
		// score. take-finish.ts holds the order of what follows.
		if (handle && parts) {
			const sessionId = progress.sessions[0]?.id;
			const provisionalScore = $state.snapshot(session.lastScore);
			// Only attach the backing-track log when backing track was
			// actually scheduled for THIS phrase. The log is a global
			// sessionStorage-backed list populated by every
			// scheduleBackingTrack() call (including lick-practice
			// super-phrases), so reading the latest entry unconditionally
			// would attach a stale log from another session/phrase — e.g.
			// a 12-key lick-practice progression — to an ear-training
			// recording where backing track was off.
			const latestBackingLog = schedule ? getBackingTrackLog(1)[0] ?? null : null;
			// What the worker scores with: plain copies, since nothing reactive
			// can cross to it.
			const workerContext: TakeScoringContext = {
				phrase: $state.snapshot(phrase) as typeof phrase,
				tempo: takeContext.tempo,
				swing: takeContext.swing,
				transportSeconds: takeContext.transportSeconds,
				schedule: schedule?.data ?? null,
				metronomeEnabled: takeContext.metronomeEnabled,
				metronomeDenominator: takeContext.metronomeDenominator,
				instrumentId
			};
			const reader = takeReader;
			const decode = browserDecode;
			const finished = finishTake({
				parts,
				sessionId,
				timer,
				metadata: {
					phraseId: phrase.id,
					phraseName: phrase.name ?? phrase.id,
					source: 'ear-training',
					// The instrument the take was read and scored as: settings can
					// change while the replay runs.
					instrumentId,
					// The scale the take's notes are spelled by on /diagnostics:
					// the take outlives the session row that also holds it.
					scaleType,
					tempo: takeContext.tempo,
					key: phrase.key,
					swing: takeContext.swing,
					score: provisionalScore,
					detectedNotes: $state.snapshot(session.recordedNotes),
					backingTrackLog: latestBackingLog && latestBackingLog.phraseId === phrase.id ? latestBackingLog : null,
					bleedFilterLog: $state.snapshot(session.bleedFilterLog),
					transportSeconds: takeContext.transportSeconds,
					metronomeEnabled: takeContext.metronomeEnabled,
					metronomeDenominator: takeContext.metronomeDenominator,
					captureTiming,
					scoreSource: 'live'
				},
				analyse: async (audio) => {
					// The worker reads the take, trims it, segments it and scores it
					// (take-reader-core.ts). It has followed this take since the
					// capture was armed; where it could not, it is handed the whole
					// recording now.
					const take = openTake ?? reader?.begin(audio.sampleRate, takeReadOptions(instrumentId));
					if (!take) throw new Error('No take reader.');
					// The capture's own samples, read through this browser's decode
					// of the WAV they are saved as, which is what the page scored
					// when it decoded that WAV. A browser whose decoder is not such
					// a table still decodes the WAV itself.
					let samples = audio.samples;
					const mapped = Boolean(decode?.table);
					if (!mapped) {
						const decoded = await (await getAudioContext()).decodeAudioData(await audio.blob.arrayBuffer());
						const own = new Float32Array(decoded.length);
						decoded.copyFromChannel(own, 0);
						samples = own;
					}
					const { outcome, streamed, worker } = await take.finish(samples, mapped, workerContext);
					timer.set({ streamed, worker });
					return outcome;
				},
				save: async (blob, scoringBlob, metadata) => {
					const { saveRecording } = await import('$lib/persistence/audio-store');
					if (scope.aborted) return;
					await saveRecording(sessionId!, blob, { metadata, scoringBlob, supabase, userId: user?.id });
				},
				updateMetadata: async (metadata) => {
					const { updateRecordingMetadata } = await import('$lib/persistence/audio-store');
					if (scope.aborted) return;
					await updateRecordingMetadata(sessionId!, metadata);
				},
				// Only a take that is still the latest writes to the session and
				// the screen: an earlier-started replay finishing after the user
				// has moved on would otherwise clobber the current take's score.
				onScore: (outcome) => {
					if (rescoreId !== latestRescoreId) return false;
					session.bleedFilterLog = outcome.bleedLog;
					session.recordedNotes = outcome.notes;
					session.lastScore = outcome.score;
					revealScore(outcome.score);
					return true;
				},
				onLive: () => {
					if (rescoreId !== latestRescoreId || !provisionalScore) return false;
					revealScore(provisionalScore);
					return true;
				},
				// Align the persisted session entry with the authoritative score so
				// the progress page matches what the user just saw. Keyed by id,
				// so a stale rescore still fixes its own session entry.
				persistScore: (score) => {
					if (!scope.aborted && sessionId) updateSessionScore(sessionId, score, supabase);
				}
			});
			trackPracticeSave(finished);
			finishing.add(finished);
			void finished.finally(() => finishing.delete(finished));
		} else if (session.lastScore) {
			// Stale results still belong in progress but cannot supply tuning evidence.
			if (rescoreId === latestRescoreId) revealScore(session.lastScore);
		}

		if (looping && session.lastScore) {
			const barMs = (60 / session.tempo) * 4 * 1000;
			session.engineState = 'playing';
			autoAdvanceTimer = setTimeout(() => {
				autoAdvanceTimer = null;
				// Decide on the score in session.lastScore *now*, not at scoring
				// time: the replay's score, which lands within a bar, has overwritten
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

	/** Start the next call with a fresh speed check on the existing microphone. */
	async function playNextInLoop() {
		if (!playback || !session.phrase || !looping) return;
		const generation = playGeneration;
		session.lastScore = null;
		try {
			session.engineState = 'playing';
			watchTakeSpeed();
			await playback.scheduleNextPhrase(session.phrase, getPlaybackOptions(), demonstrationOptions(true));
			if (looping && currentRun(generation)) await enterAwaitingInput(generation);
		} catch (err) {
			if (!currentRun(generation)) return;
			console.error('Loop playback error:', err);
			looping = false;
			session.engineState = 'error';
		}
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

{#if retired}
	<p role="alert">{retired} Reload the page to resume practice.</p>
{:else}
<EarTrainingConsole
	{writtenKey}
	scaleName={SCALE_TYPE_NAMES[activeTonality.scaleType]}
	elapsedMs={practiceElapsedMs}
	{practising}
	phase={session.isLoadingInstrument ? 'loading' : audioLoadFailed || session.engineState === 'error' ? 'error' : awaitingInput || session.isRecording ? 'play' : session.engineState === 'playing' ? 'listen' : practising ? 'next' : persistentScore ? 'paused' : 'ready'}
	disabled={audioLoadFailed || (!practising && (!playback || session.isLoadingInstrument || !session.phrase))}
	onToggle={(pause) => pause ? handleStop() : handlePlay()}
	score={persistentScore}
	{liveCents}
	quote={bottomQuote}
	message={micStartup || (audioLoadFailed ? "Couldn't load audio — reload to try again" : session.engineState === 'error' ? 'Unable to start audio. Please try again.' : !session.phrase ? 'No phrases fit this scale at your current level.' : retryRate === session.phrase.id ? rateMessage + ' No score saved. Start practice to retry this lick.' : !practising && session.micPermission !== 'granted' ? 'Microphone access required' : '')}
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
				context="{instrument.name} · {writtenKey} {SCALE_TYPE_NAMES[activeTonality.scaleType]}"
			/>
		{/if}
	{/snippet}
</EarTrainingConsole>
{/if}
