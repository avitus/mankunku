<script lang="ts">
	import { quarterBeatsPerBar } from '$lib/tunes/meter';
	import { precedingCycleRow } from '$lib/ui/key-stack-layout';
	import { keyChipLabel, keyLabel } from '$lib/music/notation';
	import { abcjsLoader } from '$lib/notation/abcjs-loader';
	import { getContext, onMount, onDestroy } from 'svelte';
	import { PracticeMicWarmup } from '$lib/audio/practice-mic-warmup';
	import { roomChecks, roomStatus } from '$lib/audio/room-scoring-state.svelte';
	import { MicStartupError } from '$lib/audio/mic-stabilization';
	import { goto } from '$app/navigation';
	import { trackPracticeSave } from '$lib/ui/practice-reload';
	import { protectScoreHandoff } from '$lib/ui/score-handoff';
	import SpeakerLed from '$lib/components/practice/SpeakerLed.svelte';
	import MicMeter from '$lib/components/practice/MicMeter.svelte';
	import MicLimitCaption from '$lib/components/practice/MicLimitCaption.svelte';
	import { micCeilingMonitor, resetMicInput } from '$lib/audio/mic-input-state.svelte';
	import KeyProgressRing from '$lib/components/lick-practice/KeyProgressRing.svelte';
	import LickHeader from '$lib/components/lick-practice/LickHeader.svelte';
	import SessionTimer from '$lib/components/lick-practice/SessionTimer.svelte';
	import UpcomingKeysDisplay, { KEY_STACK_MIN_HEIGHT } from '$lib/components/lick-practice/UpcomingKeysDisplay.svelte';
	import LickBreatherCard from '$lib/components/lick-practice/LickBreatherCard.svelte';
	import SessionKeyMap from '$lib/components/lick-practice/SessionKeyMap.svelte';
	import NextStepCard from '$lib/components/lick-practice/NextStepCard.svelte';
	import { continueRecommendations, type RecommendationContext } from '$lib/state/lick-practice-next-steps';
	import {
		lickPractice,
		isDailyPractice,
		getCurrentPlanItem,
		getCurrentProgressionType,
		getCurrentKey,
		getCurrentPhrase,
		getPhraseFor,
		getPlannedKeysForLick,
		getHandoffPreviewKey,
		getFocusProjectionRows,
		isFocusTake,
		usesDeepRetryQueue,
		queuedRetryRow,
		buildLickSuperPhrase,
		getKeyBars,
		getLickCycle,
		type LickCycle,
		recordKeyAttempt,
		advance,
		startInterLickTransition,
		advanceSingleLickRound,
		updateElapsedTime,
		markSessionTransportStart,
		resetSession,
		resetLick,
		startSession,
		startSingleLickSession,
		getSessionReport,
		getUpcomingLicks,
		getNextStep,
		getNextSteps
	} from '$lib/state/lick-practice.svelte';
	import { scoreToGrade } from '$lib/scoring/grades';
	import { accuracyTierInfo } from '$lib/ui/score-colors';
	import {
		getActiveSubstitution,
		PROGRESSION_TEMPLATES,
		progressionMode
	} from '$lib/data/progressions';
	import {
		resolveNextCycleStart,
		planCycleWindows,
		cyclePositionAt,
		fastestClearByKey,
		type CyclePositionArgs
	} from '$lib/state/lick-practice-rotation';
	import {
		INTER_LICK_REST_BARS,
		SCORE_HOLD_BARS
	} from '$lib/state/lick-practice-duration';
	import {
		buildPhaseTimeline,
		phaseCueAt,
		type PhaseCue,
		type PhaseSegment
	} from '$lib/state/lick-practice-phase';
	import { buildTurnaroundBarEvents, transitionCueStabs, type BackingHit } from '$lib/audio/turnaround-bar';
	import { melodySwingForStyle } from '$lib/audio/backing-styles';
	import type {
		PlannedKey,
		LickBreatherInfo,
		NextStepAction
	} from '$lib/state/lick-practice.svelte';
	import type { FocusRampSummary } from '$lib/types/lick-practice';
	import { acquireScreenWakeLock, releaseScreenWakeLock } from '$lib/util/wake-lock';
	import { session } from '$lib/state/session.svelte';
	import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
	import { settings, getInstrument, getInstrumentId } from '$lib/state/settings.svelte';
	import { INSTRUMENTS } from '$lib/types/instruments';
	import { setMasterVolume, getProgramGain } from '$lib/audio/audio-context';
	import { runScorePipeline } from '$lib/scoring/score-pipeline';
	import { scoreFluency } from '$lib/scoring/fluency';
	import { getTrickById, transposeTrickContext } from '$lib/tricks';
	import { segmentPerformance } from '$lib/audio/segment-performance';
	import { backingWindowSeconds, resolveBleedEvidence } from '$lib/audio/bleed-evidence';
	import { durationThroughLastReading } from '$lib/audio/capture-window';
	import { filterBleed } from '$lib/audio/bleed-filter';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { prepareScoringCapture } from '$lib/audio/scoring-capture';
	import { createRecorder, type RecorderHandle } from '$lib/audio/recorder';
	import { buildCaptureTiming, snapshotArmTiming, type ArmTiming } from '$lib/audio/capture-timing';
	import { currentLickReportGeneration } from '$lib/persistence/lick-report-resets';
	import { saveLickPracticeRecording } from '$lib/persistence/lick-practice-recording';
	import {
		upsertLickPracticeSession,
		splitReportByProgression
	} from '$lib/persistence/lick-practice-sessions';
	import { NEW_LICK_DEFAULT_TEMPO, getLickTempo } from '$lib/persistence/lick-practice-store';
	import { bumpStreakForToday } from '$lib/state/progress.svelte';
	import { recomputeDailySummary, localDateStr } from '$lib/state/history.svelte';
	import { enqueue } from '$lib/persistence/outbox';
	import { page } from '$app/state';
	import type { DetectedNote, PlaybackOptions } from '$lib/types/audio';
	import type { Score } from '$lib/types/scoring';
	import type {
		ChordProgressionType,
		LickPracticeKeyResult,
		SessionReport
	} from '$lib/types/lick-practice';
	import type { PitchDetectorHandle, PitchReading } from '$lib/audio/pitch-detector';
	import type { MicCapture } from '$lib/audio/capture';
	import type { OnsetDetectorHandle } from '$lib/audio/onset-detector';
	import type { BackingTrackSchedule } from '$lib/audio/backing-track-schedule';
	import type { Phrase, PitchClass } from '$lib/types/music';

	// Auth state from layout load chain — derive supabase client for cloud sync
	const supabase = $derived(page.data?.supabase ?? null);
	const user = $derived(page.data?.user ?? null);

	let playback: typeof import('$lib/audio/playback') | null = null;
	let captureModule: typeof import('$lib/audio/capture') | null = null;
	let pitchModule: typeof import('$lib/audio/pitch-detector') | null = null;
	let onsetModule: typeof import('$lib/audio/onset-detector') | null = null;
	let backingTrack: typeof import('$lib/audio/backing-track') | null = null;
	let toneModule: typeof import('tone') | null = null;

	/**
	 * The grid the soloist plays on. Fixed-grid styles (straight, bossa,
	 * ballad) pin it; only the swing style defers to the user's knob. Every
	 * path that would otherwise read `settings.swing` — playback, scoring,
	 * the turnaround bar, and the swing persisted with the recording — goes
	 * through this, so melody and band never disagree and a rescore grades
	 * against the same grid the take was played on.
	 */
	const effectiveSwing = $derived(
		melodySwingForStyle(settings.swing, lickPractice.config.backingStyle)
	);

	let micCapture: MicCapture | null = null;
	let pitchDetector: PitchDetectorHandle | null = null;
	let onsetDetector: OnsetDetectorHandle | null = null;
	let timerInterval: ReturnType<typeof setInterval> | null = null;
	let unsubscribeBeatClock: (() => void) | null = null;
	// Per-window mic+playback recorder. Lifecycle: created when a recording
	// window opens. A closed window owns its recording through stop and
	// disposal. Teardown discards any window still open.
	let recorderHandle: RecorderHandle | null = null;

	let isRecording = $state(false);
	let isSessionRunning = $state(false);
	let isLoading = $state(false);
	let paused = $state(false);
	let elapsedBeforePause = 0;
	// The next take to play. A rehearsal advances only the pass, and opening
	// a window consumes its demo / reading bars even if the take is interrupted.
	let remainingCycle: LickCycle | null = null;
	// Setup errors replace the stack until a paused player retries.
	let micError = $state(false);
	let micSetupAbort: AbortController | undefined;
	const warmup = getContext<PracticeMicWarmup>(PracticeMicWarmup);
	let micWaiting = $state(false);
	let micStartupError = $state('');
	let rateCheckStart = 0;
	let retryRate = $state('');
	let pendingScore: Promise<void> | null = null;
	let retired = $state('');
	const scope = protectScoreHandoff(() => pendingScore, (message: string): void => {
		if (retired) return;
		retired = message;
		destroyed = true;
		releaseScreenWakeLock();
		releaseAudio();
	});

	/** Serialize progress and cycle changes. Capture stays on the audio clock. */
	function afterScore(generation: number, action: () => void): void {
		if (!setupIsCurrent(generation)) return;
		if (pendingScore) void pendingScore.then(() => afterScore(generation, action));
		else action();
	}
	// The audio modules failed to import at mount; same banner slot, the
	// session never starts.
	let loadError = $state(false);
	/** Set by onDestroy, so a late import rejection knows the page is gone. */
	let destroyed = false;
	let setupGeneration = 0;
	const setupIsCurrent = (generation: number): boolean => !destroyed && !scope.aborted && generation === setupGeneration;
	let currentBeat = $state(0);
	let sessionReport: SessionReport | null = $state(null);
	const useKeyMap = $derived.by(() => !!sessionReport && lickPractice.phase === 'complete' && !sessionReport.licks.some(lick => isTrickReportEntry(lick.lickId)));

	// Reset-a-struggling-lick UI state on the final report. A low-scoring lick
	// card offers a two-stage inline confirm (matching the library Delete
	// pattern); `confirmingResetId` holds the lick mid-confirm, `resetLickIds`
	// records licks already reset so the card can show feedback.
	let confirmingResetId: string | null = $state(null);
	let resetLickIds: string[] = $state([]);

	// A trick report entry's "lickId" is the composite variant key, not a lick
	// id — the plan (intact on the report screen) is the source of truth for
	// which entries are trick items.
	function isTrickReportEntry(lickId: string): boolean {
		return lickPractice.plan.some((item) => item.kind === 'trick' && item.phraseId === lickId);
	}

	function handleReportReset(lickId: string): void {
		// Trick progress reset is not offered from the report — variant keys must never enter the lick store's merge-meta/progress blobs.
		if (isTrickReportEntry(lickId)) return;
		if (confirmingResetId !== lickId) {
			confirmingResetId = lickId;
			return;
		}
		resetLick(lickId);
		confirmingResetId = null;
		if (!resetLickIds.includes(lickId)) resetLickIds = [...resetLickIds, lickId];
	}

	// The component instance outlives a single report (restart flows reuse it),
	// so clear per-report reset state before another session begins — otherwise
	// a later report could show a matching lick id as already reset.
	function clearReportResetState(): void {
		confirmingResetId = null;
		resetLickIds = [];
	}

	// Continuous-scroll preview state. plannedKeysForLick is set at lick
	// start; scrollFraction is updated on the audio clock from
	// transport.ticks via startBeatTracking().
	let plannedKeysForLick = $state<PlannedKey[]>([]);
	let nextCycleKey = $state<PlannedKey | null>(null);
	// Future focus takes or scored retries, drawn beneath the scheduled rows.
	let projectedRows = $state<PlannedKey[]>([]);
	let precedingKey = $state<PlannedKey | null>(null);
	// Audio must be queued during lookahead, but the chart must retain the
	// sounding cycle until its final beat has actually finished.
	let pendingCycleDisplay: {
		startTick: number;
		rows: PlannedKey[];
		preview: PlannedKey | null;
		projected: PlannedKey[];
		/** A focus take scrolls in even when it repeats the key just played. */
		scrollSameKey: boolean;
		layout: CyclePositionArgs;
		timeline: PhaseSegment[];
	} | null = null;
	let scrollFraction = $state(0);
	// Score-hold: true only during the first inter-lick rest bar, while the
	// finished lick's last-key chart would otherwise sit frozen on screen. It
	// drives the cross-fade that swaps that chart for the breather card. Set
	// when the last key scores (advance() returns 'end-of-lick' in
	// closeAndScoreWindow); cleared when startLick flips the display to the
	// next lick a bar later.
	let inScoreHold = $state(false);
	// Snapshot of the just-finished lick for the breather card, captured when
	// the hold begins so the card's content stays stable while it fades out
	// (by the next bar currentLickIndex has advanced and keyResults cleared).
	let breatherInfo = $state<LickBreatherInfo | null>(null);
	// Single-lick inline feedback: the just-scored key's result, flashed as a
	// tier-colored chip on its chart row without interrupting the scroll.
	// `at` keys the CSS animation so back-to-back flashes restart it.
	let scoreFlash = $state<{ key: PitchClass; score: number; at: number; cycle?: number } | null>(null);
	let scoreFlashTimeout: ReturnType<typeof setTimeout> | null = null;
	// Idempotence guard for the single-lick cycle boundary: the tick whose
	// boundary already ran. A cancelled-but-dequeued close event firing after
	// stopAll is blocked by isSessionRunning; this guards a hypothetical
	// double fire of the same boundary within a running session.
	let lastBoundaryTick: number | null = null;
	// Non-reactive tick-domain layout of the current cycle, installed by
	// scheduleLickWindows from the SAME window plan the recorder is scheduled
	// against, then read on each audio clock tick (`cyclePositionAt`) to derive
	// scrollFraction and currentBeat: which row is current, how far through
	// its passes, which beat to light — and −1 through a reading pause or
	// past the cycle end, so the finished chart never animates through
	// phantom beats. Ticks, not seconds, so a tempo change between licks
	// cannot skew it. Null between a display flip and its scheduling (the
	// display then sits on row 0, beat 0, exactly as a lead-in should look).
	let cycleLayout: CyclePositionArgs | null = null;
	// Rotation slot → planned row, for the same cycle (rows skip a key whose
	// phrase failed to build, so the two can differ).
	let rowOfKey: number[] = [];

	// Listen/play signalling. The timeline is a non-reactive tick anchor
	// (rebuilt from the SAME window plan the recorder is scheduled against,
	// so the cue can never disagree with the microphone); `phaseCue` is the
	// reactive read of it, refreshed from the beat tracker's rAF loop and
	// assigned only when the rendered fields actually change.
	let phaseTimeline: PhaseSegment[] = [];
	const IDLE_CUE: PhaseCue = { phase: 'idle', next: null, beatsUntilNext: null, countdown: 0 };
	let phaseCue = $state<PhaseCue>(IDLE_CUE);
	// True through the lead-in bar before the user's window opens — used to
	// pre-light the chart so the eye is already on the right row at the switch.
	const isArming = $derived(phaseCue.countdown > 0 && phaseCue.next === 'play');

	// Stable base id + start timestamp for this session's log entries.
	// Generated once at session start in initializeSession(); each scored
	// key upserts one row per practiced progression under the composite
	// key `${lickPracticeSessionLogId}-${progressionType}`. Standard
	// sessions produce a single entry; Daily Practice produces N entries
	// (one per progressionType in the plan) so a browser crash mid-session
	// keeps each progression's activity on disk.
	let lickPracticeSessionLogId = $state('');
	// Survives recommended restarts; the active plan becomes a single Deep lick.
	let recommendationContext = $state<RecommendationContext>();
	const completedRecommendationContext = $derived(sessionReport && recommendationContext
		? continueRecommendations(sessionReport, lickPractice.plan, lickPracticeSessionLogId, recommendationContext)
		: undefined);
	let lickPracticeSessionStartTs = 0;
	let reportGeneration: string | null = null;

	// Inter-lick rest (STANDARD mode only): INTER_LICK_REST_BARS of
	// backing-only between licks. The rest is split visually: the first
	// SCORE_HOLD_BARS keep the finished lick on screen so the last key's score
	// dot is actually seen (it lands at the same tick the lick ends), then the
	// display flips to the next lick while a ii-V cue into its key fills the
	// final rest bar. Both constants live in lick-practice-duration.ts, where
	// the session-length estimate reads them — the estimate and the scheduler
	// must never hold separate copies of this layout.
	//
	// The final score resolves the next entrance. Read the audible clock for
	// any cycle that can join its successor without a turnaround.
	const TURNAROUND_BARS = 1;
	const canJoinCycles = $derived(usesDeepRetryQueue() ||
		(!!lickPractice.ramp && lickPractice.config.practiceMode === 'continuous'));

	/**
	 * Recording window — captures the state needed to score a single key's
	 * attempt. Populated at window open, consumed at window close.
	 */
	interface RecordingWindow {
		/** Stable ID used as the IndexedDB key for the saved recording. */
		sessionId: string;
		lickIndex: number;
		keyIndex: number;
		key: PitchClass;
		phrase: Phrase;
		schedule: BackingTrackSchedule | null;
		backingSeconds: number;
		reductionAtOpen: boolean;
		recordingTransportSeconds: number;
		metronomeGridOriginSeconds?: number;
		micStartTime: number;
		readingsStartCount: number;
		/** Same as `readingsStartCount`, for the detector's weak-reading stream. */
		weakReadingsStartCount: number;
		/**
		 * The key's last window this cycle — the attempt of record. A revealed
		 * key plays `LEAD_SHEET_PASSES` windows; the earlier ones are rehearsals:
		 * scored and flashed, never persisted, no recording kept.
		 */
		finalPass: boolean;
		/** Windows this key gets in the cycle (1, or the lead-sheet passes). */
		passes: number;
		/** The round the window belongs to — its score flash lands on that round's row. */
		cycle: number;
		/** The clocks at window open, saved with the take for the click-grid investigation (capture-timing.ts). */
		armTiming: ArmTiming | null;
	}
	let currentWindow: RecordingWindow | null = null;

	/**
	 * Scheduled transport events registered via transport.scheduleOnce —
	 * tracked so we can cancel them via transport.cancel() on End Session
	 * without killing the music that's already sounding.
	 */
	let scheduledEventIds: number[] = [];

	const currentItem = $derived(getCurrentPlanItem());
	// The scheduler's key index moves during lookahead. In a focused drill
	// the large key name and ring must follow the sounding chart instead.
	const currentKey = $derived.by(() => {
		if (lickPractice.mode === 'single-lick' && lickPractice.ramp && plannedKeysForLick.length) {
			const row = Math.min(plannedKeysForLick.length - 1, Math.max(0, Math.floor(scrollFraction)));
			return plannedKeysForLick[row].key;
		}
		return getCurrentKey();
	});

	// The Deep ring keeps its full circle as the queue shrinks. It shows the
	// latest score at this tempo and locates the active dot by pitch class.
	const ringKeys = $derived(
		lickPractice.mode === 'single-lick' ? lickPractice.sessionKeys : (currentItem?.keys ?? [])
	);
	const ringResults = $derived(
		lickPractice.mode === 'single-lick'
			? Object.values(lickPractice.latestKeyResults).filter(
					(r): r is LickPracticeKeyResult => r !== undefined
				)
			: lickPractice.keyResults
	);
	const currentPhrase = $derived(getCurrentPhrase());
	const currentProgressionType = $derived(getCurrentProgressionType());
	const instrument = $derived(getInstrument());

	// Focus-ramp status for the lick header's key-count slot. "Key 1/1" on a
	// one-dot ring reads as a bug, so while the ramp is live the slot says
	// what is actually happening. Written pitch, never concert.
	const rampStatusLabel = $derived.by(() => {
		const ramp = lickPractice.ramp;
		if (lickPractice.mode !== 'single-lick' || !ramp || ramp.phase === 'complete') return null;
		if (ramp.phase === 'focus' || (ramp.phase === 'handoff' && ramp.admitted.length === 1)) {
			const key = keyLabel(concertKeyToWritten(ramp.focusKey, instrument), progressionMode(currentProgressionType));
			return `Focus · ${key} · ${lickPractice.currentTempo} → ${ramp.targetTempo} BPM`;
		}
		return `Rebuilding · ${ramp.admitted.length} of ${lickPractice.sessionKeys.length} keys`;
	});

	/** One sentence telling a focus ramp's story on the report. */
	function rampSummaryText(ramp: FocusRampSummary, openingTempo: number): string {
		const key = keyLabel(concertKeyToWritten(ramp.focusKey, instrument), progressionMode(currentProgressionType));
		const parts = [`Focus drill on ${key}: opened at ${openingTempo} BPM`];
		if (ramp.lowestTempo < openingTempo) parts.push(`dipped to ${ramp.lowestTempo}`);
		if (ramp.upToSpeedRound != null) parts.push(`back up to speed in round ${ramp.upToSpeedRound}`);
		else parts.push(`still under the saved ${ramp.targetTempo}`);
		if (ramp.rebuiltRound != null) parts.push(`full rotation by round ${ramp.rebuiltRound}`);
		else if (ramp.upToSpeedRound != null) parts.push('rotation still rebuilding');
		return `${parts.join(', ')}.`;
	}
	// Countdown total = how long the PLAN takes, not the duration budget. A
	// standard session plays its plan once and stops; with a typical book the
	// plan runs out well before the budget does, so counting down from
	// `durationMinutes` used to leave minutes on the clock at the report
	// screen. Falls back to the budget only if a plan somehow carries no
	// estimate (e.g. state restored from an older session shape).
	const totalSeconds = $derived(
		lickPractice.plannedSeconds > 0
			? Math.round(lickPractice.plannedSeconds)
			: lickPractice.config.durationMinutes * 60
	);

	// Label shown in the header when the current lick is playing via a
	// harmonic substitution (e.g. minor lick shifted over a dominant chord).
	// Daily Practice sessions mix progressions across plan items, so this
	// must read the active item's progressionType rather than config's.
	const substitutionLabel = $derived.by(() => {
		if (!currentItem) return null;
		const rule = getActiveSubstitution(
			currentProgressionType,
			currentItem.category,
			lickPractice.config.enableSubstitutions ?? false
		);
		return rule?.name ?? null;
	});

	const pct = (n: number) => Math.round(n * 100);

	// Redirect if no active session
	$effect(() => {
		if (lickPractice.phase === 'setup' && lickPractice.plan.length === 0) {
			goto('/lick-practice');
		}
	});

	onMount(async () => {
		void acquireScreenWakeLock();
		// Fetch the notation engine now, alongside the audio setup below (mic,
		// samples, detector), so a lead-sheet row — the first lick's in a Daily
		// session, or any later cycle's — engraves from a warm module instead
		// of paying a ~125 KB download during the count-in. A failed fetch is
		// not fatal here: NotationDisplay retries on mount.
		abcjsLoader.load().catch(() => {});
		try {
			playback = await import('$lib/audio/playback');
			captureModule = await import('$lib/audio/capture');
			pitchModule = await import('$lib/audio/pitch-detector');
			onsetModule = await import('$lib/audio/onset-detector');
			backingTrack = await import('$lib/audio/backing-track');
			toneModule = await import('tone');
		} catch (err) {
			// A navigation that cuts the fetch off rejects the import too; once
			// the page is gone that is nobody's error. Still up (offline, a stale
			// deploy's missing chunk), the session can't start, so the banner
			// takes the key stack's place and says why.
			if (destroyed) return;
			warmup.cancel();
			console.warn('[lick-practice] audio modules failed to load:', err);
			loadError = true;
			return;
		}
		// The success path can land after teardown too — a navigation that let
		// the last import finish — and stopAll() has already run by then. A
		// timer or a session opened here would outlive the page.
		if (destroyed) return;

		if (lickPractice.phase === 'count-in') {
			await initializeSession();
		} else {
			warmup.cancel();
		}
	});

	onDestroy(() => {
		destroyed = true;
		releaseScreenWakeLock();
		stopAll();
	});

	function getPlaybackOptions(): PlaybackOptions {
		return {
			tempo: lickPractice.currentTempo,
			swing: effectiveSwing,
			countInBeats: 0,
			metronomeEnabled: settings.metronomeEnabled,
			metronomeVolume: settings.metronomeVolume,
			backingTrackEnabled: settings.backingTrackEnabled,
			backingInstrument: settings.backingInstrument,
			backingTrackVolume: settings.backingTrackVolume,
			backingStyle: lickPractice.config.backingStyle
		};
	}

	/** Prepare one microphone per uninterrupted run and release acquisitions from superseded starts. */
	async function ensureMicCapture(generation: number): Promise<boolean> {
		if (!captureModule) return false;
		if (micCapture) return true;
		try {
			micSetupAbort = new AbortController();
			const capture = await captureModule.openMicrophone(micSetupAbort.signal, true, () => {
				if (setupIsCurrent(generation)) micWaiting = true;
			}, warmup);
			if (!setupIsCurrent(generation)) {
				captureModule.closeMicrophone(capture);
				return false;
			}
			micCapture = capture;
			micWaiting = false;
			await captureModule.preparePracticeRoom(capture, settings.backingTrackEnabled);
			if (!setupIsCurrent(generation)) return false;
			await prepareScoringCapture(micCapture.context).catch(error => {
				console.warn('Microphone scoring capture unavailable, using live detection:', error);
			});
			// End Session also cancels setup while this route remains mounted.
			// stopAll has released this capture; do not touch a newer setup.
			if (!setupIsCurrent(generation)) return false;

			if (onsetModule && !onsetDetector) {
				try {
					const onset = await onsetModule.createOnsetDetector(
						micCapture.context,
						micCapture.source,
						// Per-onset stabilizer reset: each note attack warms up
						// independently so the McLeod subharmonic is warmup-
						// flagged. pitchDetector is created in
						// ensurePitchDetector and held until pause or end; gate on
						// isRecording so onsets between recording windows
						// don't waste warmup frames.
						(time: number) => {
							if (isRecording) {
								pitchDetector?.resetOctaveStateAt(time);
							}
						}
					);
					if (!setupIsCurrent(generation)) {
						// The worklet came up after Stop released its capture.
						onset.dispose();
						return false;
					}
					onsetDetector = onset;
				} catch {
					// AudioWorklet unavailable
				}
			}
			return true;
		} catch (error) {
			if (setupIsCurrent(generation) && error instanceof MicStartupError) micStartupError = error.message;
			return false;
		}
	}

	/**
	 * Ensure the continuously-running pitch detector exists.
	 *
	 * In the continuous lick-practice modes the detector runs for the
	 * entire uninterrupted run. Recording windows slice it by time rather than
	 * starting/stopping the detector per key. This avoids the small
	 * re-arm gap at bar boundaries where the first note could be missed.
	 */
	async function ensurePitchDetector(generation: number): Promise<void> {
		if (!pitchModule || !micCapture || pitchDetector) return;
		const instrumentId = getInstrumentId();
		const detector = await pitchModule.createPitchDetector(
			micCapture.analyser,
			() => {
				/* no-op — session page polls readings itself */
			},
			{
				inputCeiling: micCeilingMonitor(micCapture.analyser.context.sampleRate),
				lockBands: harmonicLockBandsFor(INSTRUMENTS[instrumentId])
			}
		);
		// Teardown during creation has already released the capture; a
		// detector that was never started has nothing to stop — just don't
		// publish it (or read `micCapture.context` off a cleared capture).
		if (!setupIsCurrent(generation) || !micCapture) return;
		pitchDetector = detector;
		detectorInstrumentId = instrumentId;
		// Capture the mic-context time at the exact moment start() sets its
		// internal recordingStartTime. PitchReading.time is always relative
		// to that moment, so closeAndScoreWindow needs this to rebase
		// readings to the window's local timeline.
		sessionPitchStartMicTime = micCapture.context.currentTime;
		pitchDetector.start();
	}

	/**
	 * On start or resume, open the mic, prepare instruments and count in.
	 * Only a new session gets a new log ID.
	 */
	async function initializeSession(): Promise<void> {
		const resuming = paused;
		if (destroyed || !playback) return;
		const generation = ++setupGeneration;
		// A new session starts with a clear meter, whatever the last one heard.
		resetMicInput();

		// Build the first lick's key stack NOW, before the mic, worklet, samples
		// and detector below. The rows are plan state, not audio state, and the
		// sheet (engine fetched at mount) is readable while the instrument
		// loads — 307 sample decodes on the Daily path, which on a slow
		// connection is the whole download and on a contended CI runner
		// measured 20–45 s (three consecutive e2e builds on 2026-09-07 timed
		// out waiting for the row). startLick rebuilds the same rows when the
		// audio starts; the keyed rows keep their DOM.
		if (!resuming || !remainingCycle) {
			plannedKeysForLick = getPlannedKeysForLick(lickPractice.currentLickIndex);
			projectedRows = getFocusProjectionRows(lickPractice.currentLickIndex);
			rowOfKey = rowIndexByKey(plannedKeysForLick);
		}

		isLoading = true;
		micError = false;
		micStartupError = '';
		loadError = false;
		retryRate = '';

		// A failed sample fetch or detector setup releases the mic and shows
		// the setup banner. A paused session can retry with the same rows.
		try {
			if (!playback.isInstrumentLoaded(settings.instrumentId)) {
				await playback.loadInstrument(
					settings.instrumentId,
					settings.masterVolume,
					settings.backingInstrument
				);
			} else if (backingTrack) {
				await backingTrack.loadBackingInstruments(settings.backingInstrument);
			}
			if (!setupIsCurrent(generation)) return;

			// Attach the input only once cold sample decoding has finished.
			const micOk = await ensureMicCapture(generation);
			if (!setupIsCurrent(generation)) return;
			if (!micOk) {
				micError = true;
				releaseAudio();
				return;
			}
			setMasterVolume(settings.masterVolume);
			await ensurePitchDetector(generation);
		} catch (err) {
			if (!setupIsCurrent(generation)) return;
			console.warn('[lick-practice] audio setup failed:', err);
			releaseAudio();
			loadError = true;
			return;
		}
		if (!setupIsCurrent(generation)) return;

		// Stamp the session log base id + timestamp once per session. Per-key
		// upserts keyed off the composite `${baseId}-${progressionType}` keep
		// each entry's totalAttempts in sync with the keys played so far, so
		// a browser crash mid-session preserves real activity (the
		// daily-summary derivation reads from the same log).
		if (!resuming) {
			lickPracticeSessionLogId = `lp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
			lickPracticeSessionStartTs = Date.now();
			reportGeneration = currentLickReportGeneration();
		}

		await startLick(lickPractice.currentLickIndex, /* startTransport */ true);
	}

	/**
	 * Begin playback + scheduling for a single lick. On start or resume
	 * this calls playPhrase (which performs the 1-bar count-in and starts
	 * the transport). For subsequent licks the transport is already
	 * running, so it calls scheduleNextPhrase instead, aligned to the end
	 * of the inter-lick rest.
	 */
	async function startLick(
		lickIdx: number,
		startTransport: boolean,
		/** Pre-computed tick where the new lick's audio should begin.
		 *  Only used for non-first licks (passed from scheduleLickWindows). */
		nextAudioStartTick?: number,
		boundaryTime?: number
	): Promise<void> {
		if (!playback || !toneModule || !backingTrack) return;

		const resume = startTransport && paused ? remainingCycle : null;
		const cycle = resume ?? getLickCycle(lickIdx);
		const superPhrase = buildLickSuperPhrase(lickIdx, cycle);
		if (!superPhrase) {
			releaseAudio();
			loadError = true;
			return;
		}
		remainingCycle = cycle;

		const opts = getPlaybackOptions();
		const mode = lickPractice.config.practiceMode;
		// A joined focused cycle has no demo. Other cycles may embed a demo
		// (or a call per key in C&R), so retain their melody.
		const skipMelody = boundaryTime !== undefined && mode === 'continuous';

		const transport = toneModule.getTransport();
		const ppq = transport.PPQ;
		const ticksPerBar = quarterBeatsPerBar(superPhrase.timeSignature) * ppq;
		const keyBars = getKeyBars();
		// Per-lick cycle length in bars — equals the progression's bar count
		// for licks that fit, longer for licks with extension. Drives demo
		// length and (in C&R mode) the offset between the app and user halves.
		const lickBars = mode === 'call-response' ? keyBars / 2 : keyBars;

		// Build the planned-keys stack for the continuous scroll preview. It
		// updates on every lick boundary so the scroll resets cleanly when a
		// new lick starts; the tick layout the scroll reads is installed with
		// the windows (scheduleLickWindows), from the same plan.
		if (boundaryTime === undefined && !resume) {
			const rows = getPlannedKeysForLick(lickIdx);
			precedingKey = !startTransport && lickPractice.mode === 'single-lick' && currentItem?.kind !== 'trick'
				? precedingCycleRow(plannedKeysForLick, rows, isFocusTake()) : null;
			plannedKeysForLick = rows;
			nextCycleKey = getHandoffPreviewKey(lickIdx);
			projectedRows = getFocusProjectionRows(lickIdx);
			rowOfKey = rowIndexByKey(plannedKeysForLick);
			cycleLayout = null;
		}

		lickPractice.phase = 'lick-running';
		lickPractice.currentKeyIndex = cycle.firstKey;
		// The display now flips to this lick's first key — end any score-hold
		// left over from the previous lick so the breather card cross-fades
		// back to the sliding chart.
		inScoreHold = false;

		if (startTransport) {
			isSessionRunning = true;
			currentBeat = 0;
			scrollFraction = rowFractionFor(cycle.firstKey);
			const generation = setupGeneration;

			// playPhrase schedules count-in (1 bar) + metronome + backing +
			// the full super-phrase melody (which now includes the continuous
			// demo notes). The super phrase's harmony spans the demo, any
			// reading pause, and one slot per pass (buildLickSuperPhrase).
			//
			// CRITICAL: schedule the recording-window callbacks inside the
			// onStarted hook. playPhrase calls stopPlayback() (which runs
			// transport.cancel()) early in its async setup, so any events
			// queued BEFORE that point would be wiped. onStarted fires
			// after transport.start(), well past the cancel point.
			void playback.playPhrase(superPhrase, opts, true, {
				skipMelody,
				loopBacking: false,
				onStarted: () => {
					// The session clock starts HERE, not at the Start press:
					// everything before this — the navigation, the mic prompt,
					// the instrument load — is off the transport, and the
					// countdown's total (plannedSeconds) counts bars only.
					if (!setupIsCurrent(generation)) return;
					markSessionTransportStart(elapsedBeforePause);
					timerInterval = setInterval(updateElapsedTime, 1000);
					paused = false;
					isLoading = false;
					// Pause discards the open recorder and retains the current
					// key and pass. It also cancels later boundary callbacks.
					if (micCapture) {
						const start = rateCheckStart = micCapture.context.currentTime;
						micCapture.onRateFault = end => {
							if ((end !== null && end <= start) || inScoreHold || !setupIsCurrent(generation)) return;
							retryRate = end === null ? 'Microphone speed check interrupted.' : 'Microphone speed changed.';
							pauseSession();
						};
					}
					startBeatTracking();
					// Transport starts at tick 0 with a 1-bar count-in, so
					// the lick's audio begins at tick `ticksPerBar`. The
					// scheduler then offsets the user windows by demoBars.
					scheduleLickWindows(
						lickIdx,
						cycle,
						ticksPerBar,
						keyBars,
						lickBars,
						ticksPerBar,
						/* countInBars */ 1
					);
				}
			}).catch((error) => {
				if (!setupIsCurrent(generation)) return;
				console.warn('[lick-practice] playback failed:', error);
				releaseAudio();
				loadError = true;
			});
		} else {
			// Use the pre-computed audioStartTick from scheduleLickWindows so
			// the visual update (which fires at lickEndTick) and the audio
			// scheduling agree on the exact bar boundary.
			const audioStartTick = nextAudioStartTick!;

			// Set BPM synchronously so the inter-lick rest plays at the new
			// tempo immediately, before scheduleNextPhrase's async setup.
			// Without this, the metronome runs at the old BPM until
			// scheduleNextPhrase's await getTone() resolves.
			if (toneModule && boundaryTime === undefined) {
				toneModule.getTransport().bpm.value = opts.tempo;
			}

			void playback.scheduleNextPhrase(superPhrase, opts, {
				skipMelody,
				loopBacking: false,
				startTick: audioStartTick,
				boundaryTime,
				onStarted: boundaryTime === undefined ? undefined : () => {
					if (!isSessionRunning) return;
					scheduleLickWindows(lickIdx, cycle, audioStartTick, keyBars, lickBars, ticksPerBar, 0, boundaryTime);
				}
			});

			if (boundaryTime === undefined) {
				scrollFraction = 0;
				scheduleLickWindows(lickIdx, cycle, audioStartTick, keyBars, lickBars, ticksPerBar);
			}
		}
	}

	/**
	 * Schedule the per-key recording windows for a lick, plus the
	 * inter-lick transition that fires at the end. All callbacks use
	 * transport.scheduleOnce so they fire on the audio clock, not JS timers.
	 *
	 * `audioStartTick` is the transport tick where the lick's audio begins.
	 * In continuous mode this is followed by a `lickBars`-long demo before
	 * the first user window opens; in C&R mode the audio begins directly
	 * with the first key's app phase, so demoBars = 0. `lickBars` is the
	 * lick's effective cycle length (≥ progressionBars for licks with a
	 * tail extension).
	 */
	function scheduleLickWindows(
		lickIdx: number,
		cycle: LickCycle,
		audioStartTick: number,
		keyBars: number,
		lickBars: number,
		ticksPerBar: number,
		/** Count-in bars preceding `audioStartTick` — 1 for the session's first
		 *  lick (the transport opens on a count-in bar), 0 thereafter. */
		countInBars: number = 0,
		boundaryTime?: number
	): void {
		if (!toneModule) return;
		const transport = toneModule.getTransport();
		const item = lickPractice.plan[lickIdx];
		if (!item) return;

		const mode = lickPractice.config.practiceMode;
		// Demo block (if any) precedes the first user window. Same source as
		// startLick and buildLickSuperPhrase (getDemoBars), so a skipped
		// demo shortens the audio and the windows in lockstep.
		const { demoBars, passes, firstPass } = cycle;
		// In call-response mode the user's bars start `lickBars` into each
		// key window (after the app has played its half); continuous-mode
		// users play the full window.
		const userBarsOffset = mode === 'call-response' ? lickBars * ticksPerBar : 0;

		// Windows per key (one, or the lead-sheet passes for a revealed key)
		// and the reading pause before a revealed key that does not open the
		// cycle. Same sources buildLickSuperPhrase laid the backing out from.
		const windows = planCycleWindows({
			...cycle,
			audioStartTick,
			keyBars,
			ticksPerBar,
			keyCount: item.keys.length,
			userBarsOffsetTicks: userBarsOffset
		});
		const lickEndTick = windows.cycleEndTick;

		// The display reads its position from this same plan on each audio clock tick.
		const ticksPerPrintedBeat = transport.PPQ * 4 / (getPhraseFor(lickIdx, 0)?.timeSignature[1] ?? 4);
		const nextLayout: CyclePositionArgs = {
			firstPass,
			audioStartTick,
			demoBars,
			keyBars,
			ticksPerBar,
			ticksPerBeat: ticksPerPrintedBeat,
			loopBeats: lickBars * ticksPerBar / ticksPerPrintedBeat,
			windows
		};

		// Derive the cue from the recording windows. Focused drills have no
		// trailing gap; other deep drills retain a turnaround, and standard
		// sessions retain their inter-lick rest.
		const previousPlay = phaseTimeline.at(-1);
		const nextTimeline = buildPhaseTimeline({
			audioStartTick,
			windows,
			ticksPerBar,
			countInBars,
			trailingBars:
				lickPractice.mode === 'single-lick' ? (canJoinCycles ? 0 : TURNAROUND_BARS) : INTER_LICK_REST_BARS
		});
		const roomCheck = micCapture && roomChecks.get(micCapture.source)?.measure;
		if (roomCheck) {
			const phraseId = getPhraseFor(lickIdx, 0)?.id;
			for (const segment of nextTimeline) {
				if (segment.phase !== 'listen') continue;
				const seconds = (segment.endTick - segment.startTick) * 60 / (transport.PPQ * lickPractice.currentTempo);
				if (boundaryTime !== undefined && segment.startTick === audioStartTick) {
					roomCheck(boundaryTime, seconds, phraseId);
				} else {
					const event = transport.scheduleOnce(time => roomCheck(time, seconds, phraseId), `${segment.startTick}i`);
					scheduledEventIds.push(event);
				}
			}
		}

		// Keep PLAY stable across a joined boundary, including the lookahead
		// between the scheduled callback and the audible downbeat.
		if (boundaryTime !== undefined && previousPlay?.phase === 'play' &&
			previousPlay.endTick === audioStartTick) {
			if (nextTimeline[0]?.phase === 'play') nextTimeline[0].startTick = previousPlay.startTick;
			else nextTimeline.unshift(previousPlay);
		}
		if (boundaryTime !== undefined) {
			pendingCycleDisplay = {
				startTick: audioStartTick,
				rows: getPlannedKeysForLick(lickIdx),
				preview: getHandoffPreviewKey(lickIdx),
				projected: getFocusProjectionRows(lickIdx),
				scrollSameKey: isFocusTake(),
				layout: nextLayout,
				timeline: nextTimeline
			};
		} else {
			cycleLayout = nextLayout;
			phaseTimeline = nextTimeline;
		}

		const generation = setupGeneration;
		for (let w = 0; w < windows.opens.length; w++) {
			const keyIndexForCallback = windows.keyIndex[w];
			const finalPass = windows.finalPass[w];
			const passCount = passes[keyIndexForCallback] ?? 1;
			const isLastWindow = w === windows.opens.length - 1;

			if (boundaryTime !== undefined && windows.opens[w] === audioStartTick) {
				// This tick is already being dispatched; scheduling another
				// callback at it would miss the first recording window.
				openRecordingWindow(lickIdx, keyIndexForCallback, finalPass, passCount, boundaryTime, windows.opens[w]);
			} else {
				const openId = transport.scheduleOnce((time: number) => {
					if (!setupIsCurrent(generation)) return;
					// Capture the first sample on time even if the previous pass
					// is still awaiting its verdict. A fault releases both.
					openRecordingWindow(lickIdx, keyIndexForCallback, finalPass, passCount, time, windows.opens[w]);
				}, `${windows.opens[w]}i`);
				scheduledEventIds.push(openId);
			}

			const closeId = transport.scheduleOnce((time: number) => {
				if (!setupIsCurrent(generation)) return;
				const score: Promise<void> = closeAndScoreWindow(generation, pendingScore).then(() => {
					if (!setupIsCurrent(generation)) return;
					if (pendingScore === score) pendingScore = null;
					if (isLastWindow && lickPractice.mode === 'single-lick') {
						handleSingleLickCycleBoundary(lickEndTick, ticksPerBar, time);
					}
				}).catch(error => {
					if (!setupIsCurrent(generation)) return;
					console.warn('[lick-practice] window failed:', error);
					pauseSession();
				});
				pendingScore = score;
			}, `${windows.closes[w]}i`);
			scheduledEventIds.push(closeId);
		}

		// Single-lick mode joins cycles via the score boundary above —
		// no rest, no delayed transition event.
		if (lickPractice.mode === 'single-lick') return;

		// End of lick (standard mode): the last key's score lands in
		// keyResults at lickEndTick (its close callback fires there), so the
		// transition waits SCORE_HOLD_BARS before flipping the display —
		// flipping at lickEndTick would wipe the final dot's colour in the
		// same frame it appears. The pre-computed nextLickStartTick is passed
		// through so scheduleNextPhrase can land the audio on the correct bar
		// boundary regardless of when the callback fires.
		const nextMeter = getPhraseFor(lickIdx + 1, 0)?.timeSignature;
		const nextBarTicks = nextMeter ? quarterBeatsPerBar(nextMeter) * transport.PPQ : ticksPerBar;
		const nextLickStartTick = lickEndTick + SCORE_HOLD_BARS * ticksPerBar +
			(INTER_LICK_REST_BARS - SCORE_HOLD_BARS) * nextBarTicks;

		const restId = transport.scheduleOnce(() => {
			afterScore(generation, () => { void handleLickComplete(nextLickStartTick, nextBarTicks); });
		}, `${lickEndTick + SCORE_HOLD_BARS * ticksPerBar}i`);
		scheduledEventIds.push(restId);
	}

	/**
	 * STANDARD mode only. Called SCORE_HOLD_BARS into the inter-lick rest
	 * (the finished lick, with its last key's score dot, stays on screen for
	 * that bar) — archives results, bumps tempo if all 12 keys passed, and
	 * either transitions to the next lick or completes the session. The
	 * pre-computed nextLickStartTick ensures the audio lands on the correct
	 * bar boundary however late the callback fires. Single-lick sessions
	 * never schedule this — their cycles join after the score in
	 * handleSingleLickCycleBoundary.
	 */
	async function handleLickComplete(
		nextLickStartTick: number,
		ticksPerBar: number
	): Promise<void> {
		// A cancelled event can still fire if it was already dequeued when
		// End Session ran — never restart audio after stopAll().
		if (!isSessionRunning) return;
		const result = startInterLickTransition();
		if (result === 'complete') {
			finishSession();
			return;
		}
		// Start the next lick.  nextLickStartTick tells startLick exactly
		// where to place the audio so the 2-bar inter-lick rest is preserved
		// even though this callback fires a bar earlier.
		await startLick(lickPractice.currentLickIndex, false, nextLickStartTick);
		scheduleTransitionCue(nextLickStartTick, ticksPerBar);
	}

	/**
	 * Score the final key, resolve the next rotation/tempo, then queue its
	 * audio and windows. Previewed retries can join on this downbeat using
	 * Tone's audio lookahead. Other entrances get a turnaround bar. A late
	 * callback falls back to a future bar to avoid clipping the entrance.
	 */
	function handleSingleLickCycleBoundary(lickEndTick: number, ticksPerBar: number, time: number): void {
		// A cancelled event can still fire if it was already dequeued when
		// End Session ran — never restart audio after stopAll().
		if (!isSessionRunning || !toneModule) return;
		if (lastBoundaryTick === lickEndTick) return;
		lastBoundaryTick = lickEndTick;

		const joinDownbeat = advanceSingleLickRound();
		const transport = toneModule.getTransport();
		const seamless = joinDownbeat && time - toneModule.immediate() >= 0.015;
		const nextStartTick = seamless ? lickEndTick : resolveNextCycleStart(
			lickEndTick + TURNAROUND_BARS * ticksPerBar,
			transport.ticks,
			ticksPerBar,
			transport.PPQ
		);

		void startLick(0, false, nextStartTick, seamless ? time : undefined);
		if (!seamless) scheduleTurnaroundBand(nextStartTick, ticksPerBar);
	}

	/**
	 * One bar of full rhythm section (ii-V into the next cycle's head key)
	 * filling the single-lick turnaround. Same transport-event + near-now
	 * trigger pattern as scheduleTransitionCue — and for the same reason:
	 * startLick's scheduleNextPhrase runs a deferred disposeBackingParts()
	 * that would destroy anything riding the backing Parts, and one-off
	 * events stay cancellable by End Session's transport.cancel(). Anchored
	 * to the LAST bar before the downbeat, so when a late boundary stretched
	 * the turnaround the band still resolves straight into the new cycle.
	 */
	function scheduleTurnaroundBand(nextLickStartTick: number, ticksPerBar: number): void {
		if (!toneModule || !backingTrack) return;
		if (!settings.backingTrackEnabled || !backingTrack.isBackingLoaded()) return;
		const item = getCurrentPlanItem();
		// startLick has just rebuilt plannedKeysForLick for the NEW cycle, so
		// row 0 is the key the turnaround resolves into.
		const nextKey = plannedKeysForLick[0]?.key ?? item?.keys[0];
		if (!item || !nextKey) return;

		const transport = toneModule.getTransport();
		const ppq = transport.PPQ;
		const meter = getCurrentPhrase()?.timeSignature;
		if (!meter) return;
		const events = buildTurnaroundBarEvents({
			progressionType: item.progressionType,
			targetKey: nextKey,
			backingStyle: lickPractice.config.backingStyle ?? 'swing',
			backingInstrument: settings.backingInstrument,
			tempo: lickPractice.currentTempo,
			swing: effectiveSwing,
			ppq,
			beatsPerBar: meter[0],
			denominator: meter[1]
		});

		const barStartTick = nextLickStartTick - ticksPerBar;
		const hitsByTick = new Map<number, BackingHit[]>();
		for (const ev of events) {
			const hits = hitsByTick.get(ev.tickOffset);
			if (hits) hits.push(ev.hit);
			else hitsByTick.set(ev.tickOffset, [ev.hit]);
		}
		for (const [tickOffset, hits] of hitsByTick) {
			const id = transport.scheduleOnce((time: number) => {
				backingTrack?.playBackingHitsNow(hits, time);
			}, `${barStartTick + tickOffset}i`);
			scheduledEventIds.push(id);
		}
	}

	/**
	 * ii-V cue into the next lick's first key, filling the rest bar
	 * between the display flip and the next lick's downbeat: the ii on
	 * beat 2, the V on the bar's last beat, pushing into the resolution.
	 *
	 * Each stab is a future transport event whose callback hands smplr a
	 * near-now time. Triggering the samples directly here would NOT work:
	 * scheduleNextPhrase → scheduleBackingTrack runs a deferred
	 * disposeBackingParts() (backing-track.ts) one microtask after this
	 * function, and its compInstrument.stop() kills any already-created
	 * voice before it sounds. Transport events also keep the stabs
	 * cancellable — End Session's transport.cancel() drops pending ones,
	 * and a stab that already fired is a live voice that instrument
	 * .stop() cuts — so nothing rings after teardown.
	 */
	function scheduleTransitionCue(nextLickStartTick: number, ticksPerBar: number): void {
		if (!toneModule || !backingTrack) return;
		if (!settings.backingTrackEnabled || !backingTrack.isBackingLoaded()) return;
		const item = getCurrentPlanItem();
		const nextKey = plannedKeysForLick[0]?.key ?? item?.keys[0];
		if (!item || !nextKey) return;

		const transport = toneModule.getTransport();
		const meter = plannedKeysForLick[0]?.phrase.timeSignature ?? getCurrentPhrase()?.timeSignature;
		if (!meter) return;
		const stabs = transitionCueStabs(item.progressionType, nextKey, meter, transport.PPQ, lickPractice.currentTempo);
		const cueBarStartTick = nextLickStartTick - ticksPerBar;
		for (const stab of stabs) {
			const id = transport.scheduleOnce((time: number) => {
				backingTrack?.playTransitionChords([
					{ notes: stab.notes, time, duration: stab.duration }
				]);
			}, `${cueBarStartTick + stab.tickOffset}i`);
			scheduledEventIds.push(id);
		}
	}

	/**
	 * Beat tracker drives both the ChordChart's beat indicator (per-beat
	 * highlighting on the active row) and the UpcomingKeysDisplay's
	 * continuous scroll position.
	 *
	 * Uses transport.ticks (not transport.seconds) so the tracking stays
	 * correct across BPM changes between licks. Ticks are tempo-independent
	 * — they always advance at PPQ ticks per quarter note regardless of BPM.
	 *
	 * - currentBeat wraps at `lickBars * beatsPerBar` (the lick's effective
	 *   cycle, ≥ progression's bar count when the lick has a tail extension)
	 *   so the chart's beat indicator cycles through each full play. In
	 *   continuous mode that's once per key; in call-response mode that's
	 *   twice per key (app cycle, then user cycle) — both halves animate
	 *   the chart identically, matching the first key of continuous mode.
	 * - scrollFraction is in "key units": 0 at lick start, 1 at the
	 *   start of the second key, etc. Drives the translateY animation.
	 */
	function startBeatTracking() {
		const tone = toneModule;
		if (!tone) return;
		unsubscribeBeatClock?.();
		const context = tone.getContext();
		const transport = tone.getTransport();
		// WebKit can withhold animation callbacks for several printed beats.
		// Tone's clock keeps ticking through those gaps while the transport plays.
		/** Publish the chart position and cue from the same transport sample. */
		function tick() {
			if (!isSessionRunning) return;
			// Joined cycles have no gap to absorb the scheduler's lookahead.
			// Read the audible clock so its cue cannot run past the current
			// window before Tone has dispatched the boundary callback.
			const ticks = canJoinCycles
				? transport.getTicksAtTime(context.immediate())
				: transport.ticks;
			if (pendingCycleDisplay && ticks >= pendingCycleDisplay.startTick) {
				precedingKey = currentItem?.kind !== 'trick'
					? precedingCycleRow(plannedKeysForLick, pendingCycleDisplay.rows, pendingCycleDisplay.scrollSameKey)
					: null;
				plannedKeysForLick = pendingCycleDisplay.rows;
				nextCycleKey = pendingCycleDisplay.preview;
				projectedRows = pendingCycleDisplay.projected;
				rowOfKey = rowIndexByKey(plannedKeysForLick);
				cycleLayout = pendingCycleDisplay.layout;
				phaseTimeline = pendingCycleDisplay.timeline;
				pendingCycleDisplay = null;
			}

			// Position in the cycle, off the scheduled window plan: the beat
			// sits at 0 through the lead-in (count-in / rest / turnaround) so
			// the newly shown head row doesn't animate before its downbeat,
			// counts through the demo and each key slot from ITS OWN start
			// (so a reading pause of any length leaves every later key
			// aligned), and parks at -1 (no lit cell, no bar marker) through
			// a reading pause and past the cycle end — during the score-hold
			// bar the finished chart must not wrap round to beat 0 as if the
			// key had restarted.
			const position = cycleLayout ? cyclePositionAt(ticks, cycleLayout) : null;
			currentBeat = position ? position.beat : 0;

			// Publish a new cue only when the player sees a change.
			const nextCue = phaseCueAt(ticks, phaseTimeline, cycleLayout?.ticksPerBeat ?? 0);
			if (
				nextCue.phase !== phaseCue.phase ||
				nextCue.next !== phaseCue.next ||
				nextCue.countdown !== phaseCue.countdown
			) {
				phaseCue = nextCue;
			}

			// Scroll position for the key stack, in ROW units: key units from
			// the plan (a revealed key spans its pause and its passes and holds
			// through them), mapped onto the planned rows. Clamped to the row
			// count so the display never scrolls into phantom rows.
			scrollFraction = position ? rowFractionFor(position.keyFraction) : 0;
		}
		context.on('tick', tick);
		unsubscribeBeatClock = () => context.off('tick', tick);
	}

	/** Release this session’s ticker subscription and clear the chart cursor. */
	function stopBeatTracking() {
		unsubscribeBeatClock?.();
		unsubscribeBeatClock = null;
		currentBeat = 0;
	}

	/**
	 * Rotation slot → row index for a planned stack. Rows are built from the
	 * same key list in order, skipping a key whose phrase fails to build, so
	 * each key's row is the count of rows whose key index precedes it.
	 */
	function rowIndexByKey(rows: readonly PlannedKey[]): number[] {
		const keyCount = rows.length > 0 ? rows[rows.length - 1].keyIndex + 1 : 0;
		const map: number[] = [];
		for (let k = 0; k < keyCount; k++) {
			map.push(rows.filter((pk) => pk.keyIndex < k).length);
		}
		return map;
	}

	/** Key units (slot + progress) → row units for the current stack. */
	function rowFractionFor(keyFraction: number): number {
		const key = Math.floor(keyFraction);
		if (key >= rowOfKey.length) return plannedKeysForLick.length;
		return (rowOfKey[key] ?? key) + (keyFraction - key);
	}

	/**
	 * Open a recording window for a single key. Captures the current
	 * transport position, the backing-track schedule (by reference — safe
	 * because the whole lick's backing is scheduled at once), and the mic
	 * start time so the scorer can align the readings to the beat grid.
	 */
	function openRecordingWindow(
		lickIdx: number,
		keyIdx: number,
		finalPass: boolean,
		passes: number,
		transportTime: number,
		openTick: number
	) {
		if (!playback || !backingTrack || !pitchDetector || !toneModule) return;

		// Derive the actual phrase for this key (transposed + progression
		// harmony). The super-phrase's harmony is the full 12-key concat,
		// so we can't use it directly for scoring — we need the single-key
		// version.
		const item = lickPractice.plan[lickIdx];
		if (!item) return;
		const key = item.keys[keyIdx];
		const phrase = currentPhraseForKey(lickIdx, keyIdx);
		if (!phrase) return;

		const transportSecondsAtOpen = playback.getTransportSeconds();
		const readings = pitchDetector.getReadings();
		const schedule = settings.backingTrackEnabled ? backingTrack.getActiveSchedule() : null;
		const downbeat = playback.getTransportClockAt(transportTime)?.secondsAtContextTime;

		// Mint an ID for this window so the scored result and the saved audio
		// blob share a key in IndexedDB. Per-window uniqueness matters —
		// lick-practice generates one record per key-recording window.
		const sessionId =
			typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
				? crypto.randomUUID()
				: `lp-${Date.now()}-${lickIdx}-${keyIdx}-${Math.random().toString(36).slice(2, 10)}`;

		currentWindow = {
			sessionId,
			lickIndex: lickIdx,
			keyIndex: keyIdx,
			key,
			phrase,
			schedule: schedule ?? null,
			backingSeconds: schedule && downbeat !== undefined
				? backingWindowSeconds(openTick, toneModule.getTransport().PPQ, lickPractice.currentTempo, transportSecondsAtOpen, downbeat)
				: transportSecondsAtOpen,
			reductionAtOpen: roomStatus.active,
			recordingTransportSeconds: transportSecondsAtOpen,
			// Each recording window opens on a scheduled downbeat. A preceding meter
			// or tempo change can place that beat off the original transport grid.
			metronomeGridOriginSeconds: downbeat,
			micStartTime: micCapture?.context.currentTime ?? 0,
			readingsStartCount: readings.length,
			weakReadingsStartCount: pitchDetector.getWeakReadings().length,
			finalPass,
			passes,
			cycle: lickPractice.roundNumber,
			armTiming: micCapture
				? snapshotArmTiming(
						micCapture.context,
						transportSecondsAtOpen,
						playback.getTransportClockAt(micCapture.context.currentTime),
						micCapture.analyser.fftSize,
						performance.now()
					)
				: null
		};

		// Keep the listening mix plus microphone-only PCM for diagnostics.
		// The score above continues to use the live microphone detector;
		// replay must not add the master bus to what that detector heard. A failed recorder init is
		// non-fatal — scoring and progress still work without the audio blob.
		// A rehearsal pass keeps no recording: nothing in keyResults would
		// reference it, and /diagnostics would list an orphan take.
		if (micCapture && finalPass) {
			let tmpRecorder: RecorderHandle | null = null;
			try {
				tmpRecorder = createRecorder(
					micCapture.source,
					getProgramGain(),
					micCapture.context
				);
				tmpRecorder.start(currentWindow.micStartTime);
				recorderHandle = tmpRecorder;
			} catch (err) {
				// If createRecorder succeeded but start() threw, the audio
				// graph nodes are still connected — dispose to clean up.
				tmpRecorder?.dispose();
				recorderHandle = null;
				console.warn('Lick-practice audio recording unavailable:', err);
			}
		}

		if (remainingCycle) {
			remainingCycle.demoBars = 0;
			remainingCycle.pauses[keyIdx] = 0;
		}
		isRecording = true;
		onsetDetector?.reset(currentWindow.micStartTime);
	}

	/**
	 * Close the current recording window, score the attempt silently,
	 * and advance the key index. The scheduler will fire the next
	 * openRecordingWindow at the appropriate tick.
	 */
	async function closeAndScoreWindow(generation: number, previous: Promise<void> | null): Promise<void> {
		if (!currentWindow || !pitchDetector) return;

		// Cloud settings may hydrate while the microphone verdict is pending.
		const tempoForSave = lickPractice.currentTempo;
		const swingForSave = effectiveSwing;
		const metronomeForSave = settings.metronomeEnabled;
		const instrumentIdForSave = detectorInstrumentId;
		const scoringInstrument = instrument;
		const drained = micCapture?.drainRate?.(rateCheckStart);
		const window = currentWindow;
		const speakerReduction = { atOpen: window.reductionAtOpen, atClose: roomStatus.active };
		currentWindow = null;
		isRecording = false;

		// Rebase readings collected since the window opened into
		// "seconds since window open" time. PitchReading.time is
		// "seconds since pitchDetector.start() was called" (session start).
		// Subtracting the delta between window open and detector start
		// converts to window-local time.
		const windowOffset = window.micStartTime - sessionPitchStartMicTime;
		const allReadings = pitchDetector.getReadings();
		const rebased: PitchReading[] = [];
		for (let i = window.readingsStartCount; i < allReadings.length; i++) {
			const r = allReadings[i];
			rebased.push({ ...r, time: r.time - windowOffset });
		}
		// The sub-threshold frames the ghost-note pass reads, sliced and
		// rebased the same way.
		const rebasedWeak = pitchDetector
			.getWeakReadings()
			.slice(window.weakReadingsStartCount)
			.map((r) => ({ ...r, time: r.time - windowOffset }));

		const workletOnsets = onsetDetector?.getOnsets() ?? [];
		// Detach this recorder before yielding. The next transport callback
		// can immediately arm its own recorder and reset the onset detector.
		const handle = recorderHandle;
		recorderHandle = null;
		// Keep the actual stop result. The recorder clears its internal
		// promises on settlement, which can precede the worker response.
		const recording = handle?.stop().catch(error => {
			console.warn('Lick-practice recording unavailable:', error);
			return null;
		}).finally(() => handle.dispose());
		if (previous) await previous;
		if (!setupIsCurrent(generation)) return;
		if (drained) {
			const complete = await drained;
			if (!setupIsCurrent(generation)) return;
			if (!complete) {
				retryRate = 'Microphone speed check interrupted.';
				pauseSession();
				return;
			}
		}
		// Segment over the full capture window, not the notional phrase length:
		// the user starts late by their reaction latency, so the final note can
		// land after the phrase end and a phrase-length bound truncates it.
		// /diagnostics replays this window over the same rule.
		const recordingDuration = durationThroughLastReading(rebased);

		const bleedOnsets = resolveBleedEvidence({
			schedule: window.schedule,
			backingTrackEnabled: !!window.schedule,
			metronomeEnabled: metronomeForSave,
			recordingTransportSeconds: window.backingSeconds,
			tempo: tempoForSave,
			metronomeDenominator: window.phrase.timeSignature[1],
			metronomeGridOriginSeconds: window.metronomeGridOriginSeconds,
			recordingDuration
		});
		const { detected } = segmentPerformance({
			readings: rebased,
			duration: recordingDuration,
			workletOnsets,
			bleedOnsets,
			weakReadings: rebasedWeak,
			// The one `getPhraseFor` placed the target for, which follows settings
			// that arrive mid-session; the detector's may not.
			instrument: scoringInstrument
		});
		const bleedResult = window.schedule
			? filterBleed(detected, window.schedule, window.backingSeconds)
			: null;

		// Trick items are scored for FLUENCY (conformance to the device
		// formula in the current key), not exact-phrase reproduction — the
		// generated example is disposable, so runScorePipeline's DTW against
		// it would punish perfectly valid realizations of the same formula.
		const windowItem = lickPractice.plan[window.lickIndex];
		let score: Score | null = null;
		let detectedNotes: DetectedNote[] = detected;
		if (
			windowItem?.kind === 'trick' &&
			windowItem.trickId &&
			windowItem.trickParameters &&
			windowItem.trickContext
		) {
			const trick = getTrickById(windowItem.trickId);
			const played = bleedResult?.kept ?? detected;
			// Window-scoped like every other input here: a close callback that
			// fires after advance() must stay rooted at the window it recorded.
			const key = window.key;
			if (trick) {
				score = scoreFluency({
					played,
					trick,
					parameters: windowItem.trickParameters,
					// Transpose every chord in the stored context, then use the
					// live tempo/swing for this window's expected beat grid.
					context: {
						...transposeTrickContext(windowItem.trickContext, key),
						tempo: tempoForSave,
						swing: swingForSave
					}
				});
			}
			detectedNotes = played;
			// The exact-phrase pipeline didn't run — don't fabricate its
			// diagnostic output.
			session.bleedFilterLog = null;
		} else {
			const result = runScorePipeline({
				detected,
				phrase: window.phrase,
				tempo: tempoForSave,
				transportSeconds: window.recordingTransportSeconds,
				swing: swingForSave,
				bleedResult,
				// Continuous mode: accept any octave of the right pitch class.
				// Call-response stays strict so the user reproduces the demo
				// register exactly, matching ear-training's contract.
				octaveInsensitive: lickPractice.config.practiceMode === 'continuous',
				readings: rebased
			});

			session.bleedFilterLog = result.bleedLog;
			score = result.chosen;
			detectedNotes = result.useFiltered ? result.filteredNotes : result.detected;
		}

		// Record the attempt to the lick-practice-only progress store.
		// We deliberately do NOT call the global ear-training recordAttempt
		// here — lick practice has its own isolated persistence so it does
		// not influence the adaptive difficulty, scale/key proficiency,
		// session history, or category/per-lick stats.
		//
		// Streak + daily-summary aggregation IS shared across modes — calendar
		// and trend views should reflect any practice activity, not just ear
		// training. recordLickPracticeAttempt updates only those fields.
		if (score) {
			// Two independent writes, each in its own try-catch:
			//   1. recordKeyAttempt: per-key lick-practice progress (passCount,
			//      tempo, keyResults for the session report).
			//   2. upsertLickPracticeSession + recomputeDailySummary: the
			//      session log entry's totalAttempts is what daily-summary
			//      derives from, so upserting per key gives the calendar
			//      per-key durability.
			// Wrapped independently so a throw in (1) can't suppress (2).
			// Both only on the key's FINAL pass — a rehearsal pass of a revealed
			// key is scored for the flash below and nothing else.
			if (window.finalPass) {
				try {
					recordKeyAttempt(score, window.sessionId);
					// The last window immediately builds the actual next stack.
					// Earlier misses are visible while the remaining keys play.
					if (usesDeepRetryQueue() && window.keyIndex < windowItem.keys.length - 1) {
						const rows = pendingCycleDisplay?.rows ?? plannedKeysForLick;
						const row = rows.find(row => row.key === window.key);
						const retry = row && queuedRetryRow(row);
						if (retry && pendingCycleDisplay) pendingCycleDisplay.projected.push(retry);
						else if (retry) projectedRows = [...projectedRows, retry];
					}
				} catch (err) {
					console.warn('[lick-practice] recordKeyAttempt failed:', err);
				}
			}
			// Inline feedback: flash the scored key's tier + percent on its chart
			// row. In single-lick flow it replaces the per-round breather card —
			// the flow never stops, so feedback rides the scroll instead of
			// pausing it. A multi-pass (revealed) key flashes every pass in
			// every mode: the passes exist to improve across, so each needs its
			// number.
			if (lickPractice.mode === 'single-lick' || window.passes > 1) {
				scoreFlash = { key: window.key, score: score.overall, at: Date.now(), cycle: window.cycle };
				if (scoreFlashTimeout) clearTimeout(scoreFlashTimeout);
				scoreFlashTimeout = setTimeout(() => {
					scoreFlash = null;
					scoreFlashTimeout = null;
				}, 2200);
			}
			if (window.finalPass) try {
				// Split the running report into per-progression slices so the
				// session log records each progression actually practiced. For
				// standard sessions (one progressionType across the whole plan)
				// this produces a single entry equivalent to the unsplit write;
				// for Daily Practice it produces N entries so the picker's
				// least-recently-practiced lookup stays accurate.
				const slices = splitReportByProgression(getSessionReport(), lickPractice.plan);
				for (const slice of slices) {
					upsertLickPracticeSession({
						id: `${lickPracticeSessionLogId}-${slice.progressionType}`,
						timestamp: lickPracticeSessionStartTs,
						reportGeneration,
						progressionType: slice.progressionType,
						practiceMode: lickPractice.config.practiceMode,
						report: slice.report
					});
				}
				const today = localDateStr(new Date(lickPracticeSessionStartTs));
				const summary = recomputeDailySummary(today);
				bumpStreakForToday(supabase ?? undefined);
				if (supabase) enqueue('lickReports');
				if (supabase && summary) enqueue('dailySummaries');
			} catch (err) {
				console.warn('[lick-practice] daily-summary update failed:', err);
			}
		}

		// Persist the audio + metadata for /diagnostics. Each key-window is
		// its own IndexedDB row with source='lick-practice'. We deliberately
		// pass backingTrackLog: null — the active log entry describes the
		// whole super-phrase (12 keys concatenated), not this single key, so
		// attaching it would be misleading. Keep mic-only context for now;
		// a future enhancement could slice the super-phrase log to this key.
		if (handle && recording) {
			const windowForSave = window;
			const scoreForSave = score;
			const detectedForSave = detectedNotes;
			// Both scoring branches leave the log they produced on session state
			// (null for trick windows — no pipeline ran).
			const bleedLogForSave = session.bleedFilterLog;
			// Backing onsets for replay parity — only when backing actually
			// drove this window's bleed evidence (see resolveBleedEvidence).
			const backingOnsetsForSave = windowForSave.schedule ? bleedOnsets : undefined;
			const supabaseForSave = supabase;
			const userIdForSave = user?.id;
			// The live detectors' view of this window, on the audio clock from
			// the window's open — /diagnostics lines it up against the blob's
			// replay to measure where the blob starts.
			const captureTimingForSave = windowForSave.armTiming
				? buildCaptureTiming({
						arm: windowForSave.armTiming,
						recorder: handle.timing(),
						liveOnsets: workletOnsets,
						liveReadings: rebased
					})
				: undefined;
			const saved = recording
				.then(async audio => {
					if (scope.aborted || !audio || audio.blob.size === 0) return;
					const { blob, scoringBlob } = audio;
					await saveLickPracticeRecording({
						sessionId: windowForSave.sessionId,
						blob,
						scoringBlob: scoringBlob ?? undefined,
						instrumentId: instrumentIdForSave,
						phrase: windowForSave.phrase,
						tempo: tempoForSave,
						swing: swingForSave,
						score: scoreForSave,
						detectedNotes: detectedForSave,
						backingTrackLog: null,
						bleedFilterLog: bleedLogForSave,
						transportSeconds: windowForSave.recordingTransportSeconds,
						metronomeEnabled: metronomeForSave,
						metronomeGridOriginSeconds: windowForSave.metronomeGridOriginSeconds,
						backingBleedOnsets: backingOnsetsForSave,
						speakerReduction,
						captureTiming: captureTimingForSave,
						supabase: supabaseForSave ?? undefined,
						userId: userIdForSave
					});
					if (!scope.aborted && userIdForSave && user?.id === userIdForSave && windowForSave.finalPass) enqueue('lickReports');
				})
				.catch((err) => console.warn('lick-practice recording save failed', err));
			trackPracticeSave(saved);
		}

		// A rehearsal pass leaves the key where it is: the next window is the
		// same key again, already scheduled.
		if (!window.finalPass) {
			if (remainingCycle) remainingCycle.firstPass++;
			return;
		}

		// Advance the key index. The scheduler has already scheduled the
		// next key's window open callback, so the UI just needs to update.
		const step = advance();
		if (remainingCycle) {
			remainingCycle.firstKey = lickPractice.currentKeyIndex;
			remainingCycle.firstPass = 0;
		}
		if (step === 'end-of-lick' && lickPractice.mode !== 'single-lick') {
			// Standard mode: the last key just scored — enter the score-hold.
			// Snapshot the finished lick now, before the delayed
			// handleLickComplete (a bar later) advances currentLickIndex and
			// clears keyResults. The cross-fade swaps the frozen chart for the
			// breather card. Single-lick mode has no hold at all — its cycle
			// boundary runs right after this function returns
			// (see scheduleLickWindows) and the score flash above is the only
			// feedback.
			breatherInfo = buildBreatherInfo();
			inScoreHold = true;
		}
	}

	/**
	 * Snapshot the just-finished lick for the breather card (standard mode
	 * only). Called from closeAndScoreWindow the moment the last key scores,
	 * while keyResults still holds the full finished lick and
	 * currentLickIndex still points at it (both change a bar later in the
	 * transition).
	 */
	function buildBreatherInfo(): LickBreatherInfo {
		const item = getCurrentPlanItem();
		const results = lickPractice.keyResults;
		const scorePct =
			results.length > 0
				? results.reduce((sum, r) => sum + r.score, 0) / results.length
				: 0;

		const nextItem = lickPractice.plan[lickPractice.currentLickIndex + 1];
		const next: LickBreatherInfo['next'] = nextItem
			? { kind: 'next', name: nextItem.phraseName }
			: { kind: 'done' };

		return { lickName: item?.phraseName ?? '', scorePct, next };
	}

	/** Pitch detector start time in mic context seconds (set once at session init). */
	let sessionPitchStartMicTime = 0;
	/**
	 * The instrument the session's detector was made for. Its takes are saved as
	 * that one, because a replay needs the same lock bands, though settings can
	 * arrive from the cloud meanwhile.
	 */
	let detectorInstrumentId = getInstrumentId();

	/**
	 * Build the single-key phrase for scoring — uses the same
	 * transposition pipeline as getCurrentPhrase() but for an arbitrary
	 * lick/key index, not just the current one.
	 */
	function currentPhraseForKey(lickIdx: number, keyIdx: number): Phrase | null {
		// Delegates to the pure getPhraseFor helper — no reactive state
		// mutation, so derived/effect observers don't flicker when the
		// scorer peeks at a non-current key.
		return getPhraseFor(lickIdx, keyIdx);
	}

	/**
	 * Pause a running session: keep the time played so far, show the rows of a
	 * cycle already scheduled ahead, and release playback and the microphone,
	 * which drops the unfinished take unscored. Does nothing during setup or
	 * when no session is running.
	 */
	function pauseSession(): void {
		if (!isSessionRunning || isLoading) return;
		elapsedBeforePause = Date.now() - lickPractice.startTime;
		updateElapsedTime();
		paused = true;
		// A Deep boundary may have already advanced the rotation in lookahead.
		// Keep the newly scheduled rows even when their downbeat hasn't sounded.
		if (pendingCycleDisplay) {
			plannedKeysForLick = pendingCycleDisplay.rows;
			nextCycleKey = pendingCycleDisplay.preview;
			projectedRows = pendingCycleDisplay.projected;
			precedingKey = null;
			rowOfKey = rowIndexByKey(plannedKeysForLick);
		}
		scrollFraction = rowFractionFor(lickPractice.currentKeyIndex);
		releaseAudio();
	}

	/**
	 * Resume a paused session by setting the audio up again, which also retries
	 * a setup that failed while paused. A pause taken in the score hold first
	 * runs the lick transition the pause cancelled, and ends the session if
	 * that was the last lick.
	 */
	function resumeSession(): void {
		if (!paused || isLoading) return;
		// The final key already counted. Its delayed transition was cancelled.
		if (inScoreHold) {
			inScoreHold = false;
			remainingCycle = null;
			if (startInterLickTransition() === 'complete') {
				finishSession();
				return;
			}
			scrollFraction = 0;
		}
		void initializeSession();
	}

	/** Finalize completed attempts only on end / navigation. */
	function stopAll() {
		if (scope.aborted) return;
		// If the session ends during the score-hold bar — after the last
		// key was scored but before the delayed handleLickComplete has
		// archived the lick — run the archival now so tempo adjustments,
		// key unlocks, and round bookkeeping aren't lost. Idempotent: the
		// transition clears keyResults, so a repeat call can't match the
		// full-lick length again. Single-lick cycles normally advance as soon
		// as the score commits, before the next user interaction.
		const heldItem = getCurrentPlanItem();
		if (heldItem && lickPractice.keyResults.length >= heldItem.keys.length) {
			if (lickPractice.mode === 'single-lick') {
				advanceSingleLickRound();
			} else {
				startInterLickTransition();
			}
		}
		remainingCycle = null;
		paused = false;
		elapsedBeforePause = 0;
		nextCycleKey = null;
		projectedRows = [];
		releaseAudio();
	}

	/** Cancel audio setup, playback and the unfinished take without scoring it. */
	function releaseAudio(): void {
		setupGeneration++;
		warmup.cancel();
		pendingScore = null;
		micSetupAbort?.abort();
		micSetupAbort = undefined;
		micWaiting = false;
		isLoading = false;
		// Kill any in-flight score flash so a stale chip can't outlive the
		// session into the report screen or a restart.
		if (scoreFlashTimeout) {
			clearTimeout(scoreFlashTimeout);
			scoreFlashTimeout = null;
		}
		scoreFlash = null;
		lastBoundaryTick = null;
		pendingCycleDisplay = null;
		cycleLayout = null;
		// Drop the listen/play cue so a stale "Play" can't outlive the session
		// on the report screen or into a restart.
		phaseTimeline = [];
		phaseCue = IDLE_CUE;
		// Capture whether the session was actually running.  Resources
		// created during initializeSession() (mic, detectors, timers)
		// can exist while isSessionRunning is still false, so we always
		// run their cleanup — only the transport/playback teardown is
		// guarded, since that's the call whose double-invocation (from
		// both finishSession() and the phase==='complete' effect) this
		// function is trying to make safe.
		const wasRunning = isSessionRunning;
		isSessionRunning = false;
		isRecording = false;
		currentWindow = null;
		// Abort any in-flight recording window — discard blob, release mic
		// graph connections so the next session starts clean.
		if (recorderHandle) {
			const handle = recorderHandle;
			recorderHandle = null;
			void handle.stop().catch(() => undefined).finally(() => handle.dispose());
		}
		stopBeatTracking();
		pitchDetector?.stop();
		pitchDetector = null;
		scheduledEventIds = [];
		if (wasRunning) {
			// stopPlayback() internally stops + cancels the transport and
			// disposes backing/melody parts.  Only meaningful when a
			// session was actually running.
			playback?.stopPlayback();
		}
		// Clear polling intervals
		if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
		// Dispose onset detector
		onsetDetector?.dispose();
		onsetDetector = null;
		resetMicInput();
		// Release microphone
		if (micCapture) {
			captureModule?.closeMicrophone(micCapture);
			micCapture = null;
		}
	}

	function finishSession() {
		if (scope.aborted) return;
		stopAll();
		const report = getSessionReport();
		sessionReport = report;
		// Final upsert(s) under the same composite `${baseId}-${progressionType}`
		// keys capture any keys archived to allAttempts by
		// startInterLickTransition since the last per-key upsert. Idempotent:
		// if the per-key path already wrote the same per-progression slice,
		// this replaces it with identical data. Wrapped in try/catch so a
		// persistence failure here can't block the phase transition —
		// per-key writes already persisted the activity.
		if (report.totalAttempts > 0) {
			try {
				// Final per-progression flush — see closeAndScoreWindow for the
				// per-key write that this mirrors. Idempotent: any per-progression
				// entry already written by the per-key path gets replaced with the
				// identical final slice.
				const slices = splitReportByProgression(report, lickPractice.plan);
				for (const slice of slices) {
					upsertLickPracticeSession({
						id: `${lickPracticeSessionLogId}-${slice.progressionType}`,
						timestamp: lickPracticeSessionStartTs,
						reportGeneration,
						progressionType: slice.progressionType,
						practiceMode: lickPractice.config.practiceMode,
						report: slice.report
					});
				}
				const today = localDateStr(new Date(lickPracticeSessionStartTs));
				const summary = recomputeDailySummary(today);
				if (supabase) enqueue('lickReports');
				if (supabase && summary) enqueue('dailySummaries');
			} catch (err) {
				console.warn('[lick-practice] finishSession persistence failed:', err);
			}
		}
		lickPractice.phase = 'complete';
	}

	/** Pause waits for a closed pass. Faults still call pauseSession directly
	 * so an invalid pass can never reach the report. */
	function handlePause(): void {
		afterScore(setupGeneration, pauseSession);
	}

	/** Honor End even if a fault pauses the session during this last check. */
	async function handleEnd(): Promise<void> {
		const generation = setupGeneration;
		while (pendingScore) await pendingScore;
		if (destroyed || lickPractice.phase === 'complete') return;
		if (generation !== setupGeneration && !paused) return;
		finishSession();
	}

	function handleDone() {
		resetSession();
		sessionReport = null;
		clearReportResetState();
		goto('/lick-practice');
	}

	/**
	 * Page-local session state outlives the prior session's stopAll; clear it
	 * before any reactive read can render stale UI between the start call
	 * (which sets phase to 'count-in') and startLick (which writes fresh
	 * values). Every restart-in-place path must run this in full — a missed
	 * field leaves the new session animating against the old session's ticks.
	 */
	function resetPageLocalSessionState(): void {
		plannedKeysForLick = [];
		precedingKey = null;
		projectedRows = [];
		scrollFraction = 0;
		currentBeat = 0;
		cycleLayout = null;
		rowOfKey = [];
		phaseTimeline = [];
		phaseCue = IDLE_CUE;
		// finishSession() can leave the score hold up, and the new plan renders
		// before startLick() clears it — without this the incoming session
		// briefly shows the previous one's breather card over its chart.
		inScoreHold = false;
		breatherInfo = null;
	}

	let isRestarting = false;

	/**
	 * Shared restart-in-place body for every report-screen start button.
	 * `start` installs the new plan and flips the phase; anything else means it
	 * bailed (no plan, unresolvable lick) and we fall back to setup rather than
	 * leaving the user on a screen whose report has already been cleared.
	 */
	async function restartInPlace(start: () => boolean): Promise<void> {
		// Re-entrancy guard: a fast double-click would otherwise race two
		// initializeSession() calls against the same shared state.
		if (isRestarting) return;
		isRestarting = true;
		try {
			resetSession();
			sessionReport = null;
			clearReportResetState();
			resetPageLocalSessionState();
			const started = start();
			if (!started || lickPractice.phase !== 'count-in') {
				goto('/lick-practice');
				return;
			}
			await initializeSession();
		} finally {
			isRestarting = false;
		}
	}

	/**
	 * Restarts in place as a focused session pinned to the chosen progression
	 * (the report's progression buttons). Drops the recommendation context
	 * first, so the new session is not chained onto earlier report advice.
	 */
	async function handleStartProgression(progressionType: ChordProgressionType) {
		if (isRestarting) return;
		recommendationContext = undefined;
		await restartInPlace(() => {
			lickPractice.config.sessionType = 'focused';
			lickPractice.config.progressionType = progressionType;
			startSession();
			// startSession has no return value; the phase check in restartInPlace
			// catches the "no plan for this progression" bail.
			return true;
		});
	}

	/**
	 * Tee up the report's single recommendation. A weak-key step carries the
	 * key as a focus key, so the drill opens on it ALONE and works it back up
	 * to speed before the other keys return (the focus ramp). The plan item's resolved
	 * Phrase is preferred over the bare id because `getLickById` misses for
	 * user/community licks. The tempo-bump knob applies through config.
	 */
	async function handleStartNextStep(action: NextStepAction) {
		if (isRestarting || !sessionReport) return;
		if (isDailyPractice() || recommendationContext) {
			recommendationContext = continueRecommendations(
				sessionReport, lickPractice.plan, lickPracticeSessionLogId, recommendationContext
			);
		}
		await restartInPlace(() =>
			startSingleLickSession(action.phrase ?? action.lickId, { focusKey: action.focusKey })
		);
	}

	const RELATIVE_DAY_MS = 24 * 60 * 60 * 1000;
	function formatLastPracticed(ts: number): string {
		if (!ts) return 'Never practiced';
		const days = Math.floor((Date.now() - ts) / RELATIVE_DAY_MS);
		if (days <= 0) return 'Today';
		if (days === 1) return 'Yesterday';
		if (days < 30) return `${days} days ago`;
		const months = Math.floor(days / 30);
		if (months === 1) return '1 month ago';
		if (months < 12) return `${months} months ago`;
		const years = Math.floor(days / 365);
		return years === 1 ? '1 year ago' : `${years} years ago`;
	}

	// Build session report automatically when phase becomes 'complete'.
	// The per-progression session log entries have been upserted incrementally
	// per key (and once more at finishSession), so no extra write is needed
	// here — this effect just surfaces the report to the UI.
	$effect(() => {
		if (lickPractice.phase === 'complete' && !sessionReport) {
			stopAll();
			sessionReport = getSessionReport();
		}
	});
</script>

<svelte:head>
	<title>Practice Session — Mankunku</title>
</svelte:head>

{#snippet deepReportSummary(sessionReport: SessionReport)}
	{#if sessionReport.roundsCompleted !== undefined && sessionReport.licks[0]}
		{@const sl = sessionReport.licks[0]}
		{@const isTrick = lickPractice.plan[0]?.kind === 'trick'}
		{@const tempoDelta = sl.newTempo != null ? sl.newTempo - sl.tempo : 0}
		<!--
		  Only a trick drill's ramp is a real gain: it persists, so the green
		  delta describes something the user keeps. Deep practice opens 2%
		  under the lick's saved tempo and rewinds to it, so the same delta
		  would read as progress the user did not make — worse, clearing one
		  rotation on a 120 lick would show "+2" for having climbed 118 → 120.
		  The lick branch shows the range plainly and names the saved tempo.
		-->
		{@const savedTempo = isTrick ? null : getLickTempo(lickPractice.progress, sl.lickId)}
		<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4 space-y-3">
			<div class="flex items-center justify-between">
				<div>
					{#if isTrick}<div class="smallcaps text-[var(--color-brass)]">Trick Drill</div>{/if}
					<div class="text-base font-medium">
						{#if isTrick}
							{sl.lickName}
						{:else}
							<a
								href="/licks/{sl.lickId}"
								class="hover:text-[var(--color-accent)] hover:underline transition-colors"
							>
								{sl.lickName}
							</a>
						{/if}
					</div>
				</div>
				<div class="flex gap-6 text-right tabular-nums">
					<div>
						<div class="font-display text-2xl font-bold">{sessionReport.roundsCompleted}</div>
						<div class="smallcaps text-[var(--color-text-secondary)]">Rounds</div>
					</div>
					<div>
						<div class="font-display text-2xl font-bold">
							{sessionReport.finalTempo}
							{#if isTrick && tempoDelta !== 0}
								<span class="ml-1 text-xs font-medium {tempoDelta > 0 ? 'text-[var(--color-success)]' : 'text-[var(--color-error-text)]'}">
									({tempoDelta > 0 ? '+' : ''}{tempoDelta})
								</span>
							{:else if !isTrick && tempoDelta !== 0}
								<span class="ml-1 text-xs font-medium text-[var(--color-text-secondary)]">
									(from {sl.tempo})
								</span>
							{/if}
						</div>
						<div class="smallcaps text-[var(--color-text-secondary)]">
							{isTrick ? 'Final BPM' : 'Session BPM'}
						</div>
					</div>
				</div>
			</div>
			{#if savedTempo != null}
				<p class="text-xs text-[var(--color-text-secondary)]">
					{#if sessionReport.ramp}
						{rampSummaryText(sessionReport.ramp, sl.tempo)}
					{/if}
					<span class="block">Saved tempo for Daily Practice · <span class="tabular-nums">{savedTempo}</span> BPM</span>
				</p>
			{/if}
			{#if sessionReport.keysMasteredByRound && sessionReport.licks.length > 0}
				{@const clears = fastestClearByKey(
					sessionReport.keysMasteredByRound,
					sessionReport.licks[0].keys.map((k) => k.key)
				)}
				<div class="flex flex-wrap items-center gap-1.5 text-xs">
					<span class="mr-1 text-[var(--color-text-secondary)]">Fastest clear</span>
					{#each clears as c (c.key)}
						<span
							class="rounded px-1.5 py-0.5 tabular-nums {c.tempo != null
								? 'bg-[var(--color-success)]/20 text-[var(--color-success)]'
								: 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)]'}"
						>
							{keyLabel(concertKeyToWritten(c.key, instrument), progressionMode(currentProgressionType))}
							{c.tempo ?? '—'}
						</span>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

{#if retired}
	<p role="alert">{retired} Reload the page to resume practice.</p>
{:else}
<div class="studio-desk practice-desk" class:keymap={useKeyMap} class:daily={isDailyPractice()} class:report={!!sessionReport && lickPractice.phase === 'complete'}>
<div class="studio-panel space-y-4" data-domain="lick-practice">
	{#if lickPractice.phase === 'complete' && sessionReport}
		{#if useKeyMap}
			{@const steps = getNextSteps(sessionReport, lickPracticeSessionLogId, completedRecommendationContext)}
			<SessionKeyMap report={sessionReport} progress={lickPractice.progress} plan={lickPractice.plan} {instrument}
				{steps}
				onstart={handleStartNextStep} ondone={handleDone} onreset={handleReportReset} {confirmingResetId} {resetLickIds}>
				{@render deepReportSummary(sessionReport)}
			</SessionKeyMap>
		{:else}
		<!-- Session report -->
		<div class="text-center">
			<h1 class="font-display text-3xl font-bold text-[var(--color-accent)]">Session notes</h1>
			<div class="jazz-rule mx-auto mt-2 max-w-[160px]"></div>
		</div>

		{#if sessionReport.totalAttempts === 0}
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-8 text-center text-[var(--color-text-secondary)]">
				No attempts recorded this session.
			</div>
		{:else}
		<!-- Summary stats -->
		<div class="grid grid-cols-3 gap-3">
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4 text-center">
				<div class="font-display text-3xl font-bold">{pct(sessionReport.overallAverage)}%</div>
				<div class="smallcaps text-[var(--color-text-secondary)]">Overall</div>
			</div>
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4 text-center">
				<div class="font-display text-3xl font-bold">
					{sessionReport.totalPassed}/{sessionReport.totalAttempts}
				</div>
				<div class="smallcaps text-[var(--color-text-secondary)]">Keys Passed</div>
			</div>
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4 text-center">
				<div class="font-display text-3xl font-bold">{sessionReport.elapsedMinutes}m</div>
				<div class="smallcaps text-[var(--color-text-secondary)]">Practiced</div>
			</div>
		</div>

		{@render deepReportSummary(sessionReport)}

		<!-- Per-lick breakdown -->
		{#each sessionReport.licks as lick}
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4 space-y-2">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div>
						<!-- A trick entry's lickId is a composite variant key, not a
						     lick id — no detail page to link to. -->
						{#if isTrickReportEntry(lick.lickId)}
							<span class="font-medium">{lick.lickName}</span>
						{:else}
							<a
								href="/licks/{lick.lickId}"
								class="lick-link font-medium hover:text-[var(--color-accent)] hover:underline transition-colors"
							>
								{lick.lickName}
							</a>
						{/if}
						<span class="ml-2 text-xs text-[var(--color-text-secondary)]">
							{#if lick.unlockedKey}
								<!-- The saved tempo already includes the score adjustment.
								     The new key takes the place of the delta in this row. -->
								{lick.newTempo ?? lick.tempo} BPM
								<span class="text-[var(--color-success)]" data-testid="unlocked-key">
									· Adding {keyChipLabel(concertKeyToWritten(lick.unlockedKey, instrument), progressionMode(lick.progressionType ?? currentProgressionType))} next time
								</span>
							{:else if lick.newTempo != null}
								{@const delta = lick.newTempo - lick.tempo}
								{lick.newTempo} BPM
								<span class={delta > 0 ? 'text-[var(--color-success)]' : 'text-[var(--color-error-text)]'}>
									({delta > 0 ? '+' : ''}{delta})
								</span>
							{:else}
								{lick.tempo} BPM
							{/if}
						</span>
					</div>
					<span class="text-sm font-bold tabular-nums">
						{lick.passedCount}/{lick.keys.length}{isDailyPractice() ? ' keys passed' : ''} · {pct(lick.averageScore)}%{isDailyPractice() ? ' average' : ''}
					</span>
				</div>
				<div class="flex flex-wrap gap-1.5">
					{#each lick.keys as k}
						{@const tier = accuracyTierInfo(k.score)}
						{@const medal =
							tier.key === 'gold' || tier.key === 'silver' || tier.key === 'bronze'
								? tier.key
								: null}
						<div
							class="score-chip flex flex-col items-center rounded px-2 py-1 text-xs {medal
								? `lp-medal-chip lp-chip-${medal}`
								: ''}"
							style={medal
								? ''
								: `background: color-mix(in srgb, ${tier.color} 13%, transparent); color: ${tier.color}`}
						>
							<span class="font-bold">{keyLabel(concertKeyToWritten(k.key, instrument), progressionMode(lick.progressionType ?? currentProgressionType))}</span>
							<span class="tabular-nums">{pct(k.score)}%</span>
						</div>
					{/each}
				</div>
				<!-- Struggling-lick reset: offered only when this lick scored in the
				     'try-again' band. Two-stage inline confirm; once reset, the card
				     shows feedback in place of the button. Never offered for trick
				     entries — their ids are variant keys, not lick ids. -->
				{#if scoreToGrade(lick.averageScore) === 'try-again' && !isTrickReportEntry(lick.lickId)}
					<div class="flex items-center gap-2 pt-1 text-xs">
						{#if resetLickIds.includes(lick.lickId)}
							<span class="text-[var(--color-text-secondary)]">
								↺ Reset — tempo back to {NEW_LICK_DEFAULT_TEMPO} BPM, keys relocked.
							</span>
						{:else}
							<span class="text-[var(--color-text-secondary)]">Struggling with this one?</span>
							<button
								onclick={() => handleReportReset(lick.lickId)}
								class="rounded px-2.5 py-1 font-medium transition-colors
									{confirmingResetId === lick.lickId
										? 'bg-[var(--color-warning)] text-black hover:opacity-80'
										: 'bg-[var(--color-bg-tertiary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-secondary)]'}"
							>
								{confirmingResetId === lick.lickId ? 'Confirm reset' : 'Reset lick'}
							</button>
						{/if}
					</div>
				{/if}
			</div>
		{/each}

		<!-- Trick drills can trigger the rest advice but never a lick recommendation. -->
		{@const nextStep = getNextStep(sessionReport, lickPracticeSessionLogId, completedRecommendationContext)}
		{#if nextStep}
			<NextStepCard step={nextStep} onstart={handleStartNextStep} />
		{/if}

		{@const upcoming = getUpcomingLicks()}
		{#if upcoming.length > 0}
			<details class="group rounded-lg bg-[var(--color-bg-secondary)]">
				<summary
					class="flex cursor-pointer list-none items-center justify-between px-4 py-3 font-medium hover:bg-[var(--color-bg-tertiary)] rounded-lg transition-colors"
				>
					<span>Upcoming Licks <span class="text-xs text-[var(--color-text-secondary)]">({upcoming.length})</span></span>
					<span class="text-[var(--color-text-secondary)] group-open:rotate-180 transition-transform">▾</span>
				</summary>
				<div class="border-t border-[var(--color-bg-tertiary)] px-4 py-3 space-y-3">
					{#each upcoming as entry (entry.lick.id)}
						<div class="space-y-1.5">
							<div class="flex items-baseline justify-between gap-2">
								<span class="font-medium">{entry.lick.name}</span>
								<span class="text-xs text-[var(--color-text-secondary)] whitespace-nowrap">
									{formatLastPracticed(entry.lastPracticedAt)}
								</span>
							</div>
							<div class="flex flex-wrap gap-1.5">
								{#each entry.progressions as progType}
									<button
										onclick={() => handleStartProgression(progType)}
										class="rounded-md bg-[var(--color-accent)] px-2.5 py-1 text-xs font-bold text-white hover:opacity-90 transition-opacity"
									>
										{PROGRESSION_TEMPLATES[progType].shortName}
									</button>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			</details>
		{/if}

		{/if}

		<div class="flex gap-3">
			<button
				onclick={handleDone}
				class="flex-1 rounded-lg bg-[var(--color-accent)] py-3 font-bold text-white hover:opacity-90 transition-opacity"
			>
				New Session
			</button>
			<a
				href="/"
				class="flex-1 rounded-lg bg-[var(--color-bg-secondary)] py-3 text-center font-bold hover:bg-[var(--color-bg-tertiary)] transition-colors"
			>
				Home
			</a>
		</div>
		{/if}
	{:else if currentItem && currentKey}
		<!-- Timer — single-lick mode has no time budget so the countdown is
		     suppressed; everything else is identical to standard mode. -->
		{#if lickPractice.mode !== 'single-lick'}
			<SessionTimer daily={isDailyPractice()} elapsedSeconds={lickPractice.elapsedSeconds} {totalSeconds} />
		{/if}

		<!-- Lick header -->

		<LickHeader
			daily={isDailyPractice()}
			phraseNumber={currentItem.phraseNumber}
			phraseName={currentItem.phraseName}
			progressionType={currentProgressionType}
			keyIndex={lickPractice.currentKeyIndex}
			totalKeys={currentItem.keys.length}
			{substitutionLabel}
			statusLabel={rampStatusLabel}
		>
			{#snippet aside()}
				{#if micWaiting}
					<span class="text-sm font-medium" role="status">Preparing microphone…</span>
				{:else if paused}
					<span class="text-sm font-medium" role="status">{isLoading ? 'Resuming…' : 'Paused'}</span>
				{:else}
					<MicMeter />
					<MicLimitCaption />
				{/if}
			{/snippet}
		</LickHeader>

		<div class="session-workspace">
		<div class="session-music" style="--key-stack-min-height: {KEY_STACK_MIN_HEIGHT}px;">
		<!-- Stepped chord-block stack: the active row holds still for its key
		     and the stack steps up one row at each key change (a struggling
		     key's row is a lead-sheet system — chords over the staff,
		     which is why it must not drift). During the inter-lick
		     score-hold bar the frozen last-key chart cross-fades out and the
		     breather card fades in over the same reserved space, so nothing
		     below jumps. -->
		{#if retryRate}
			<p role="status">{retryRate} No score saved for this take. Resume to retry.</p>
		{/if}
		{#if micStartupError}
			<p role="alert">{micStartupError}</p>
			{#if !paused}
				<button class="pause-control text-sm font-semibold" onclick={initializeSession}>Retry microphone</button>
			{/if}
		{:else if micError}
			<div
				class="rounded-lg bg-[var(--color-error)]/15 p-3 text-sm text-[var(--color-error-text)]"
				role="alert"
				data-testid="mic-error"
			>
				<strong>Microphone unavailable</strong>
				<span>Allow microphone access in your browser, then try again.</span>
			</div>
		{:else if loadError}
			<div
				class="rounded-lg bg-[var(--color-error)]/15 p-3 text-sm text-[var(--color-error-text)]"
				role="alert"
				data-testid="load-error"
			>
				<strong>Audio setup failed</strong>
				<span>{paused ? 'Check your connection, then try Resume again.' : 'Check your connection, then reload the session.'}</span>
			</div>
		{:else}
		<div class="relative">
			<div
				class="transition-opacity duration-300"
				class:pointer-events-none={inScoreHold}
				style="opacity: {inScoreHold ? 0 : 1};"
				aria-hidden={inScoreHold}
			>
				<UpcomingKeysDisplay
					daily={isDailyPractice()}
					deep={lickPractice.mode === 'single-lick' && currentItem.kind !== 'trick'}
					plannedKeys={plannedKeysForLick}
					{nextCycleKey}
					{projectedRows}
					{precedingKey}
					{scrollFraction}
					{currentBeat}
					isPlaying={isSessionRunning}
					{isRecording}
					cue={phaseCue}
					{isArming}
					{scoreFlash}
					{instrument}
				/>
			</div>
			{#if breatherInfo}
				<div
					class="absolute inset-0 transition-opacity duration-300"
					class:pointer-events-none={!inScoreHold}
					style="opacity: {inScoreHold ? 1 : 0};"
					aria-hidden={!inScoreHold}
				>
					<LickBreatherCard {...breatherInfo} />
				</div>
			{/if}
		</div>
		{/if}

		</div>
		<aside class="session-rail" aria-label="Key progress and session controls">
		<!-- Key progress ring -->
		<div class="flex justify-center">
			<KeyProgressRing
				keys={ringKeys}
				mode={progressionMode(currentProgressionType)}
				currentKeyIndex={lickPractice.currentKeyIndex}
				currentKey={lickPractice.mode === 'single-lick' ? currentKey : undefined}
				keyResults={ringResults}
				tempo={lickPractice.currentTempo}
			/>
		</div>

		<!-- Controls -->
		<div class="grid justify-items-center gap-[12px]">
			{#if paused || isSessionRunning}
				<button
					class="pause-control text-sm font-semibold"
					onclick={paused ? resumeSession : handlePause}
					disabled={isLoading}
				>
					{paused ? 'Resume' : 'Pause'}
				</button>
			{/if}
			<button
				onclick={handleEnd}
				class="rounded-lg bg-[var(--color-bg-tertiary)] px-6 py-2 text-sm font-medium text-[var(--color-error-text)] hover:bg-[var(--color-bg-secondary)] transition-colors"
			>
				End Session
			</button>
			<SpeakerLed subtle />
		</div>
		</aside>
		</div>
	{:else}
		<div class="loading-state flex min-h-[70vh] items-center justify-center" role="status">
			<p class="text-[var(--color-text-secondary)]">Preparing your session…</p>
		</div>
	{/if}
</div>

</div>
{/if}

<style>
	.practice-desk { --studio-gap: 20px; }
	.practice-desk.keymap.report { width:100%; max-width:1280px; margin-inline:auto; }
	.practice-desk.keymap > .studio-panel { padding:0; border:0; background:none; box-shadow:none; }
	.practice-desk.keymap > .studio-panel::before,.practice-desk.keymap > .studio-panel::after { display:none; }
	.session-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 220px; gap: 24px; padding-top: 12px; }
	.session-music { min-width: 0; border: 1px solid color-mix(in srgb, var(--studio-border) 35%, transparent); border-radius: 4px; background: var(--studio-well); box-shadow: inset 0 2px 5px #0003; }
	.session-rail { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; border-left: 1px solid color-mix(in srgb, var(--studio-border) 35%, transparent); padding-left: 16px; }
	.session-rail button { min-height: 40px; border: 1px solid var(--studio-border); border-radius: 4px; background: transparent; color: var(--studio-muted); }
	.session-rail button:hover { background: var(--studio-panel-highlight); color: var(--studio-text); }
	.session-rail .pause-control { width: 100%; min-height: 44px; color: var(--studio-text); border-color: var(--color-accent); }
	.session-rail .pause-control:disabled { opacity: .6; }
	.session-music [role='alert'] { flex-direction: column; gap: 8px; text-align: center; min-height: var(--key-stack-min-height); display: flex; align-items: center; justify-content: center; padding: 24px; }
	.daily > .studio-panel { --color-phase-listen: var(--color-accent); }
	.daily.report { width: 100%; max-width: 1000px; margin-inline: auto; }
	.daily.report h1 { color: var(--studio-text); font-weight: 500; }
	.daily.report .jazz-rule { display: none; }
	.daily.report .score-chip { min-width: 43px; gap: 3px; font-variant-numeric: tabular-nums; }
	.daily.report .lick-link { font-family: var(--font-display); }
	.daily .session-workspace { padding-top: 8px; }
	.daily .session-rail button { min-height: 44px; }
	.daily .session-rail :global(svg > g text) { font-size: 14px; }
	.daily .loading-state { flex-direction: column; gap: 8px; }
	.daily .loading-state::before { content: ''; width: 24px; height: 3px; background: var(--color-brass); }
	.daily .session-music [role='alert'] strong { color: var(--studio-text); font: 500 22px var(--font-display); }

	@media (max-width: 1050px) {
		.daily .session-rail { justify-content: space-between; flex-wrap: wrap; }
		.daily .session-rail :global(svg) { width: 152px; height: 152px; }
		.session-workspace { grid-template-columns: minmax(0, 1fr); gap: 16px; }
		.session-rail { flex-direction: row; border-left: 0; border-top: 1px solid color-mix(in srgb, var(--studio-border) 35%, transparent); padding: 12px 0 0; gap: 24px; }
	}
	@media (max-width: 520px) {
		.practice-desk > .studio-panel { padding: 18px 10px; }
		.session-rail { gap: 8px; }
		.session-rail :global(svg) { width: 176px; height: 176px; }
		.session-rail button { padding: 8px 12px; }
	}
</style>
