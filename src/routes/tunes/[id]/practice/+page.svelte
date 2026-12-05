<script lang="ts">
	import { recordRecentTune } from '$lib/persistence/recent-tunes';
	import { isInPickupLeadIn } from '$lib/music/pickup';
	import { jamSheets } from '$lib/tunes/jam-sheets';
	import { onMount, onDestroy } from 'svelte';
	import { acquireScreenWakeLock, releaseScreenWakeLock } from '$lib/util/wake-lock';
	import { page } from '$app/state';
	import NotationDisplay, { type RangeMarker } from '$lib/components/notation/NotationDisplay.svelte';
	import { anticipatoryFollowPosition } from '$lib/notation/follow-scroll';
	import { tuneKeyCenters } from '$lib/tunes/key-centers';
	import { savedTuneDisplay } from '$lib/tunes/preferences';
	import KeyCenterLegend from '$lib/components/tunes/KeyCenterLegend.svelte';
	import TuneChordChart from '$lib/components/tunes/TuneChordChart.svelte';
	import SuggestionPickCard, { type PickEntry } from '$lib/components/tune-practice/SuggestionPickCard.svelte';
	import FreestyleTakes from '$lib/components/tune-practice/FreestyleTakes.svelte';
	import { prepareFreestyleTake, type FreestyleRecorder } from '$lib/audio/freestyle-take';
	import type { FreestyleTake } from '$lib/persistence/freestyle-takes';
	import TunePracticeSetup from '$lib/components/tune-practice/TunePracticeSetup.svelte';
	import { MissingPracticeSpotsError } from '$lib/tunes/practice-report';
	import TunePracticeReport from '$lib/components/tune-practice/TunePracticeReport.svelte';
	import LickCelebration from '$lib/components/tune-practice/LickCelebration.svelte';
	import { transposeTune } from '$lib/tunes/book-loader';
	import { resolveTuneRef, tunePath } from '$lib/tunes/tune-slug';
	import { awaitHydration } from '$lib/state/hydration';
	import { settings, getInstrument, saveTuneTempo } from '$lib/state/settings.svelte';
	import { savedTuneTempo } from '$lib/tunes/tune-tempo';
	import { melodySwingForStyle } from '$lib/audio/backing-styles';
	import { TUNE_BACKING_LEVEL } from '$lib/audio/backing-mix';
	import { setMasterVolume } from '$lib/audio/audio-context';
	import {
		tunePractice,
		initTunePractice,
		restoreTunePracticeChoruses,
		previewSessionPlan,
		startTunePracticeSession,
		candidatesForWindow,
		markHead,
		markRunning,
		markOutro,
		markWindowOpen,
		recordWindowResult,
		completeTunePracticeSession,
		updateElapsedTime,
		resetTunePractice,
		restoreTunePracticePlaybackPreferences,
		restoreTunePracticeSettings,
		setTunePracticeKey,
		pickSuggestion,
		suggestionNameFor,
		buildFreestyleBook,
		recordFreestyleMatch,
		clearCelebration,
		type TunePracticeAudioPlan,
		type InsertionPoint,
		type WindowCandidate
	} from '$lib/state/tune-practice.svelte';
	import {
		annotationsVisible,
		notationBarForPlaybackBar,
		playbackBarForSessionBar,
		strictnessKnobs,
		bestCandidateResult,
		insertionLabel,
		insertionMarkerCleared,
		indexResultsByInsertion
	} from '$lib/state/tune-practice-plan';
	import { createFreestyleRecognizer } from '$lib/matching/freestyle';
	import type { FreestyleBook } from '$lib/matching/book-index';
	import { runScorePipeline } from '$lib/scoring/score-pipeline';
	import { scoreFluency } from '$lib/scoring/fluency';
	import { resolveOnsets, segmentNotes, findReArticulations } from '$lib/audio/note-segmenter';
	import { resolveBleedEvidence } from '$lib/audio/bleed-evidence';
	import { filterBleed } from '$lib/audio/bleed-filter';
	import { fractionToFloat } from '$lib/music/intervals';
	import { practiceTargetColor } from '$lib/tunes/practice-target';
	import { concertKeyToWritten, writtenKeyToConcert } from '$lib/music/transposition';
	import type { PitchClass } from '$lib/types/music';
	import type { PlaybackOptions } from '$lib/types/audio';
	import type { Score } from '$lib/types/scoring';
	import type { PlaybackNoteEvent } from '$lib/audio/playback';
	import type { PitchDetectorHandle, PitchReading } from '$lib/audio/pitch-detector';
	import type { MicCapture } from '$lib/audio/capture';
	import type { OnsetDetectorHandle } from '$lib/audio/onset-detector';
	import type { BackingTrackSchedule } from '$lib/audio/backing-track-schedule';

	const session = $derived(page.data?.session ?? null);
	const supabase = $derived(page.data?.supabase ?? null);
	/**
	 * The grid the soloist plays on. Fixed-grid styles (straight, bossa,
	 * ballad) pin it; only the swing style defers to the user's knob. Used
	 * everywhere `settings.swing` would otherwise reach playback or scoring,
	 * so melody and band never disagree.
	 */
	const effectiveSwing = $derived(
		melodySwingForStyle(settings.swing, tunePractice.config.backingStyle)
	);

	// localStorage caches are non-reactive — re-read after cloud hydration
	// lands (the /tunes/[id] pattern).
	let cacheVersion = $state(0);
	$effect(() => {
		if (!session) return;
		let live = true;
		awaitHydration().then(() => {
			if (live) cacheVersion++;
		});
		return () => {
			live = false;
		};
	});

	const baseSheet = $derived.by(() => {
		void cacheVersion;
		return resolveTuneRef(page.params.id ?? '');
	});

	const recentTuneId = $derived(baseSheet?.id);
	$effect(() => {
		if (recentTuneId) recordRecentTune(recentTuneId);
	});
	$effect(() => {
		if (tunePractice.phase === 'count-in' && recentTuneId) recordRecentTune(recentTuneId);
	});

	// ── Audio modules + live handles (lick-practice session pattern) ──────────
	let audioModulesReady = $state(false);
	let playback: typeof import('$lib/audio/playback') | null = null;
	let captureModule: typeof import('$lib/audio/capture') | null = null;
	let pitchModule: typeof import('$lib/audio/pitch-detector') | null = null;
	let onsetModule: typeof import('$lib/audio/onset-detector') | null = null;
	let backingTrack: typeof import('$lib/audio/backing-track') | null = null;
	let toneModule: typeof import('tone') | null = null;

	let micCapture: MicCapture | null = null;
	let pitchDetector: PitchDetectorHandle | null = null;
	let onsetDetector: OnsetDetectorHandle | null = null;
	let sessionPitchStartMicTime = 0;
	let timerInterval: ReturnType<typeof setInterval> | null = null;
	let beatAnimFrame: number | null = null;
	let mounted = true;
	let setupGeneration = 0;
	/** Only the current mounted setup may publish resources or begin playback. */
	const setupIsCurrent = (generation: number): boolean => mounted && generation === setupGeneration;
	let showKeyCenters = $state(true);

	interface OpenWindow {
		ip: InsertionPoint;
		/**
		 * The answers the window accepts, fixed at open time: the named lick
		 * alone when the chart names licks, every fitting lick otherwise — the
		 * take is scored against each and the best match is the result.
		 */
		candidates: WindowCandidate[];
		recordingTransportSeconds: number;
		micStartTime: number;
		readingsStartCount: number;
		/** Same as `readingsStartCount`, for the detector's weak-reading stream. */
		weakReadingsStartCount: number;
		schedule: BackingTrackSchedule | null;
	}
	let recordTake = $state(false);
	let recording = $state(false);
	let takeNotice = $state('');
	let takeRevision = $state(0);
	let recorder: FreestyleRecorder | null = null;
	const canRecord = $derived(tunePractice.config.mode === 'freestyle' && tunePractice.config.backingTrackEnabled &&
		baseSheet?.timeSignature[0] === 4 && baseSheet.timeSignature[1] === 4);

	let currentWindow: OpenWindow | null = null;

	// Tick anchors (ticks, never seconds — the hard rule). barTicks is $state
	// because the freestyle report derives bar numbers from it; ppq stays a
	// plain let (audio-path only).
	let barTicksNR = $state(0);
	/** Transport ticks of the drum count-in ahead of the tune (one or two bars). */
	let countInTicksNR = $state(0);
	let ppqNR = 0;

	// Freestyle recognition (created per session; torn down in stopAll).
	let freestyleBook: FreestyleBook | null = null;
	let freestyleRecognizer: ReturnType<typeof createFreestyleRecognizer> | null = null;
	let freestyleWindowSec = 0;
	// Reading-time floor for freestyle slices: stamped when the practice
	// chorus starts, so scans never reach back into count-in or head audio
	// (the head melody through speakers would otherwise self-match).
	let freestyleFloorSec = 0;

	let isSessionRunning = $state(false);
	let isLoading = $state(false);
	let micError = $state(false);
	let loadError = $state(false);
	let audioPlan = $state<TunePracticeAudioPlan | null>(null);
	let retrySpots = $state<string[]>([]);
	let retryUnavailable = $state(false);
	let cursorIndex = $state<number | null>(null);
	/** 0-based playback bar (negative during the count-in). */
	let currentBar = $state(-1);
	/**
	 * Fractional 0-based playback bar from transport ticks (e.g. 3.42).
	 * Drives continuous chart follow-scroll; integer `currentBar` stays for
	 * playhead markers and insertion-band clearing.
	 */
	let playheadBarF = $state(-1);

	// ── Setup-screen derived state ────────────────────────────────────────────
	let selectedWrittenKey: PitchClass | null = $state(null);
	$effect(() => {
		if (baseSheet && tunePractice.phase === 'setup') {
			selectedWrittenKey = concertKeyToWritten(tunePractice.config.concertKey, getInstrument());
		}
	});
	const writtenKey = $derived(selectedWrittenKey ?? 'C');

	const preview = $derived.by(() => {
		void cacheVersion;
		return baseSheet && tunePractice.phase === 'setup'
			? previewSessionPlan(baseSheet, tunePractice.config.playHead, tunePractice.config.choruses)
			: null;
	});
	const previewSheet = $derived.by(() => {
		if (!baseSheet || tunePractice.phase !== 'setup') return null;
		const keyed = baseSheet.key === tunePractice.config.concertKey ? baseSheet : transposeTune(baseSheet, tunePractice.config.concertKey);
		const sheets = jamSheets(keyed);
		const hasHead = tunePractice.config.playHead && keyed.sections.some(section => section.notes.some(note => note.pitch !== null));
		return !hasHead && tunePractice.config.choruses === 1 ? sheets.closing : sheets.returning;
	});
	const previewMarkers = $derived<RangeMarker[]>(
		(preview?.markers ?? []).map((m) => ({
			...m,
			status: 'upcoming' as const,
			color: practiceTargetColor(m.progressionType)
		}))
	);

	const knobs = $derived(strictnessKnobs(tunePractice.config.strictness));

	const closingChart = $derived(audioPlan?.closingStartBar != null && Math.max(0, playheadBarF) >= audioPlan.closingStartBar);
	const chartSheet = $derived(audioPlan ? closingChart ? audioPlan.closingSheet : audioPlan.sheet : null);
	const chartFlat = $derived(audioPlan ? closingChart ? audioPlan.closingFlat : audioPlan.flat : null);
	const displayedSheet = $derived.by(() => {
		if (!audioPlan) return null;
		if (closingChart) return audioPlan.closingSheet;
		if (audioPlan.leadBars > 0 && (tunePractice.phase === 'count-in' || tunePractice.phase === 'head')) return audioPlan.sheet;
		return audioPlan.changesSheet;
	});

	// ── Running-screen derived state ──────────────────────────────────────────
	// Bars past an insertion's scoring window before its band clears off the chart.
	const CLEAR_AFTER_PLAYED_BARS = 1;
	// Insertion bands with on-chart lick labels (annotated ahead, cleared shortly
	// after playing), plus a moving current-bar playhead to hold the player's place.
	// Look up each plan point's score by insertionId, not array position: a
	// skipped window records no result, so a positional read would shift every
	// later grade/colour by one (see indexResultsByInsertion).
	const resultByInsertion = $derived(indexResultsByInsertion(tunePractice.results));
	// No lick prompts while the head plays: the melody sheet carries only the
	// playhead through the count-in and the head; bands, names and the pick
	// card arrive with the solo chorus (Andy, 2026-09-17).
	const showAnnotations = $derived(
		annotationsVisible({ phase: tunePractice.phase, playHead: audioPlan?.playHead ?? false })
	);
	const activeKeyCenters = $derived.by(() => {
		const sheet = showSoloChart ? chartSheet : displayedSheet;
		return sheet ? tuneKeyCenters(sheet, getInstrument(), { solo: showSoloChart }) : null;
	});
	const markers = $derived.by<RangeMarker[]>(() => {
		const byKey = new Map<string, RangeMarker>();
		const annotated = showAnnotations ? tunePractice.plan : [];
		annotated.forEach((ip, i) => {
			if (!!ip.closingPass !== !!(closingChart && audioPlan?.separateClosingChart && !audioPlan?.playHead)) return;
			const result = resultByInsertion.get(ip.id);
			// Clear a played insertion shortly after its window passes (~1 bar past
			// the window's final bar) so the chart behind the playhead stays clean
			// and the eye is drawn to what is still coming. A later repeat pass of
			// the same chart position re-annotates as its own upcoming occurrence.
			if (
				insertionMarkerCleared({
					played: !!result,
					closeTick: ip.closeTick,
					barTicks: barTicksNR,
					countInTicks: countInTicksNR,
					currentBar,
					clearAfterBars: CLEAR_AFTER_PLAYED_BARS
				})
			)
				return;

			let status: RangeMarker['status'] = 'upcoming';
			if (result) status = result.grade !== null && result.grade !== 'try-again' ? 'hit' : 'missed';
			if (tunePractice.windowOpen && tunePractice.currentIndex === i) status = 'active';
			// Annotate as far in advance as possible: whatever the strictness
			// reveals, it reveals on every still-relevant point (no short
			// countdown window). Guided names the lick, Standard the progression,
			// Solo nothing; freestyle stays unlabeled at any level.
			const label = insertionLabel({
				mode: tunePractice.config.mode,
				cueLevel: knobs.cueLevel,
				lickName: suggestionNameFor(ip),
				progressionName: ip.bandName
			});
			const existing = byKey.get(ip.markerKey);
			if (!existing) {
				byKey.set(ip.markerKey, {
					id: ip.markerKey,
					startBar: ip.notationBarRange.start,
					endBarExclusive: ip.notationBarRange.endExclusive,
					timeRange: ip.notationTimeRange,
					status,
					label,
					labelBar: ip.notationLabelBar,
					color: practiceTargetColor(ip.progressionType)
				});
			} else {
				if (status === 'active' || (existing.status === 'upcoming' && status !== 'upcoming')) {
					existing.status = status;
				}
				// The active occurrence's (pick-aware) name wins the shared band.
				if (label && (status === 'active' || !existing.label)) existing.label = label;
			}
		});
		const result: RangeMarker[] = [...(showKeyCenters ? activeKeyCenters?.markers ?? [] : []), ...byKey.values()];

		// Current-bar playhead (repeat passes land on the same chart bars).
		if (playheadBar !== null && (tunePractice.phase === 'head' || tunePractice.phase === 'running' || tunePractice.phase === 'outro')) {
			result.push({
				id: '__playhead',
				startBar: playheadBar,
				endBarExclusive: playheadBar + 1,
				status: 'playhead'
			});
		}
		return result;
	});

	/** Resolve each position against the chart belonging to that session pass. */
	function chartBarAt(sessionBar: number): number | null {
		if (!audioPlan || sessionBar >= audioPlan.playedPhrase.difficulty.lengthBars) return null;
		if (tunePractice.phase !== 'head' && tunePractice.phase !== 'running' && tunePractice.phase !== 'outro') return null;
		const closing = audioPlan.closingStartBar !== null && sessionBar >= audioPlan.closingStartBar;
		const flat = closing ? audioPlan.closingFlat : audioPlan.flat;
		const sheet = closing ? audioPlan.closingSheet : audioPlan.sheet;
		const source = playbackBarForSessionBar(sessionBar, audioPlan.flat.totalBars, audioPlan.leadBars, audioPlan.practiceStartBar, audioPlan.closingStartBar, audioPlan.outroSourceStartBar, audioPlan.sessionBarMap);
		return notationBarForPlaybackBar(flat.sectionMap, sheet.sections, source);
	}
	const playheadBarFraction = $derived(chartBarAt(playheadBarF));
	const followPosition = $derived(audioPlan
		? anticipatoryFollowPosition(playheadBarF, audioPlan.sheet.timeSignature[0] * 4 / audioPlan.sheet.timeSignature[1], chartBarAt)
		: playheadBarF);
	const followBarFraction = $derived(chartBarAt(followPosition));
	// Switch presentation at the early return without advancing audio or scoring.
	const showSoloChart = $derived(tunePractice.phase === 'running' ||
		(tunePractice.phase === 'head' && audioPlan !== null && followPosition >= audioPlan.leadBars));

	const playheadBar = $derived(playheadBarFraction === null || (chartSheet && isInPickupLeadIn(chartSheet, playheadBarFraction)) ? null : Math.floor(playheadBarFraction));


	// Points mode: the pick card always targets the NEXT window to open (the
	// open window already locked in its pick at open time).
	const pickTargetIndex = $derived.by(() => {
		if (tunePractice.config.mode !== 'points') return -1;
		if (!showAnnotations) return -1;
		if (
			tunePractice.phase !== 'count-in' &&
			tunePractice.phase !== 'head' &&
			tunePractice.phase !== 'running'
		) {
			return -1;
		}
		const idx = tunePractice.windowOpen ? tunePractice.currentIndex + 1 : tunePractice.currentIndex;
		return idx < tunePractice.plan.length ? idx : -1;
	});
	const pickEntries = $derived.by<PickEntry[]>(() => {
		if (pickTargetIndex < 0) return [];
		return tunePractice.plan[pickTargetIndex].suggestions.map((s) => ({
			name: s.lickName,
			mastery: s.masteryTier,
			writtenKey: concertKeyToWritten(s.targetKey, getInstrument())
		}));
	});

	onMount(async () => {
		restoreTunePracticeChoruses();
		if (baseSheet) restoreTunePracticeSettings(baseSheet);
		// Re-entering the same tune keeps this state module alive; reload the
		// preference here too, in case it changed on the main tune page.
		restoreTunePracticePlaybackPreferences();
		void acquireScreenWakeLock();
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
			// deploy's missing chunk), Start is inert without the modules, so the
			// audio-setup banner says why.
			if (!mounted) return;
			console.warn('[tune-practice] audio modules failed to load:', err);
			loadError = true;
			return;
		}

		// Unmounting during the dynamic imports above runs onDestroy while
		// timerInterval is still null; without this guard the continuation would
		// arm an interval nothing ever clears.
		if (!mounted) return;
		audioModulesReady = true;
		timerInterval = setInterval(() => updateElapsedTime(), 1000);
	});

	const TEMPO_KNOB_MIN = 50;

	// The tune whose knob moved on this visit; a saved tempo arriving later
	// (cloud hydration, another tab) must not snap it back under the user. Keyed
	// by tune because the route component is reused across a tune change.
	let tempoChosenFor: string | null = null;

	/** A tempo set up here is the tune's tempo next time, on this page and the desk. */
	function setPracticeTempo(tempo: number): void {
		if (baseSheet) tempoChosenFor = baseSheet.id;
		tunePractice.config.tempo = tempo;
		if (baseSheet) saveTuneTempo(baseSheet.id, tempo, supabase ?? undefined);
	}

	// A fresh tune (or a return visit) always begins at setup.
	$effect(() => {
		if (baseSheet && tunePractice.tuneId !== baseSheet.id) {
			// A new tune starts from its saved tempo, whatever moved the knob before.
			tempoChosenFor = null;
			recordTake = false;
			takeNotice = '';
			if (isLoading || isSessionRunning || micCapture) {
				stopAll();
				if (audioModulesReady) timerInterval = setInterval(() => updateElapsedTime(), 1000);
			}
			retrySpots = [];
			retryUnavailable = false;
			initTunePractice(baseSheet);
		}
	});

	// Setup shows the tempo last chosen for the tune here or on the tune desk.
	// Read on every arrival and whenever the saved value changes, not only when
	// the tune is new: the practice state outlives the route, so a client-side
	// return from the desk reaches setup for the SAME tune, and settings can
	// hydrate after mount.
	$effect(() => {
		if (!baseSheet || tunePractice.phase !== 'setup' || tempoChosenFor === baseSheet.id) return;
		const saved = savedTuneTempo(settings.tuneTempos, baseSheet.id);
		tunePractice.config.tempo = saved === undefined ? settings.defaultTempo : Math.max(TEMPO_KNOB_MIN, saved);
	});

	// The state module outlives the route, but the audio plan does not: a
	// remount that finds a mid-session phase with no plan is a zombie left by
	// navigating away mid-take — return it to setup.
	$effect(() => {
		if (
			!audioPlan &&
			(tunePractice.phase === 'count-in' ||
				tunePractice.phase === 'head' ||
				tunePractice.phase === 'running' || tunePractice.phase === 'outro')
		) {
			resetTunePractice();
		}
	});

	onDestroy(() => {
		releaseScreenWakeLock();
		mounted = false;
		stopAll();
	});

	/** Session switches drive both playback and scoring's bleed evidence. */
	function getPlaybackOptions(): PlaybackOptions {
		return {
			tempo: tunePractice.config.tempo,
			swing: effectiveSwing,
			countInBeats: 0,
			metronomeEnabled: tunePractice.config.metronomeEnabled,
			metronomeVolume: settings.metronomeVolume,
			backingTrackEnabled: tunePractice.config.backingTrackEnabled,
			backingInstrument: settings.backingInstrument,
			backingTrackVolume: settings.backingTrackVolume,
			backingOutputLevel: TUNE_BACKING_LEVEL,
			backingStyle: tunePractice.config.backingStyle
		};
	}

	async function ensureMicCapture(generation: number): Promise<boolean> {
		if (!captureModule) return false;
		if (micCapture) return true;
		try {
			const capture = await captureModule.startMicCapture();
			if (!setupIsCurrent(generation)) {
				if (micCapture !== capture && captureModule.getMicCapture() === capture) captureModule.stopMicCapture();
				return false;
			}
			micCapture = capture;
			if (onsetModule && !onsetDetector) {
				try {
					const onset = await onsetModule.createOnsetDetector(
						micCapture.context,
						micCapture.source,
						(time: number) => {
							if (tunePractice.windowOpen) pitchDetector?.resetOctaveStateAt(time);
						}
					);
					if (!setupIsCurrent(generation)) { onset.dispose(); return false; }
					onsetDetector = onset;
				} catch {
					// AudioWorklet unavailable — scoring still works from pitch data.
				}
			}
			return true;
		} catch {
			return false;
		}
	}

	async function ensurePitchDetector(generation: number): Promise<void> {
		if (!pitchModule || !micCapture || pitchDetector) return;
		const detector = await pitchModule.createPitchDetector(micCapture.analyser, () => {
			/* windows slice the readings themselves */
		});
		if (!setupIsCurrent(generation) || !micCapture) return;
		pitchDetector = detector;
		sessionPitchStartMicTime = micCapture.context.currentTime;
		pitchDetector.start();
	}

	/**
	 * Start a scored tune-practice session: open the microphone, load the
	 * instrument and backing, then hand the planned session to playback.
	 * Any setup failure unwinds `isLoading` and shows its banner.
	 */
	async function startSession() {
		if (!mounted || !playback || !toneModule || !baseSheet || isLoading) return;
		const generation = ++setupGeneration;
		takeNotice = '';
		showKeyCenters = savedTuneDisplay('key-centers', true);
		isLoading = true;
		micError = false;
		loadError = false;

		const micOk = await ensureMicCapture(generation);
		if (!setupIsCurrent(generation)) return;
		if (!micOk) {
			isLoading = false;
			micError = true;
			return;
		}
		// A rejected sample fetch or AudioWorklet error must still unwind
		// isLoading, or the Start button stays disabled on "Setting up…" forever.
		try {
			if (!playback.isInstrumentLoaded()) {
				await playback.loadInstrument(
					settings.instrumentId,
					settings.masterVolume,
					settings.backingInstrument
				);
			} else if (backingTrack) {
				await backingTrack.loadBackingInstruments(settings.backingInstrument);
			}
			if (!setupIsCurrent(generation)) return;
			setMasterVolume(settings.masterVolume);
			await ensurePitchDetector(generation);
		} catch (err) {
			if (!setupIsCurrent(generation)) return;
			stopAll();
			console.error('[tune-practice] audio setup failed:', err);
			isLoading = false;
			loadError = true;
			return;
		}
		if (!setupIsCurrent(generation)) return;
		isLoading = false;

		const transport = toneModule.getTransport();
		ppqNR = transport.PPQ;
		let plan: TunePracticeAudioPlan;
		retryUnavailable = false;
		try {
			plan = startTunePracticeSession(baseSheet, ppqNR, tunePractice.config.mode === 'freestyle' ? [] : retrySpots);
		} catch (error) {
			if (!(error instanceof MissingPracticeSpotsError)) throw error;
			stopAll();
			retryUnavailable = true;
			if (!timerInterval) timerInterval = setInterval(() => updateElapsedTime(), 1000);
			return;
		}
		audioPlan = plan;
		barTicksNR = plan.sheet.timeSignature[0] * ppqNR;
		countInTicksNR = plan.countInBars * barTicksNR;
		currentBar = -1;
		playheadBarF = -1;
		cursorIndex = null;
		freestyleFloorSec = 0;
		isSessionRunning = true;
		if (!timerInterval) timerInterval = setInterval(() => updateElapsedTime(), 1000);
		startBeatTracking();

		if (tunePractice.config.mode === 'freestyle') {
			freestyleBook = buildFreestyleBook(ppqNR);
			freestyleRecognizer = createFreestyleRecognizer({
				book: freestyleBook,
				tempo: tunePractice.config.tempo,
				barTicks: barTicksNR
			});
			// The trailing capture window must fit the longest indexed lick plus
			// a bar of headroom — a bound in musical time, not a new threshold.
			const maxDurTicks = Math.max(0, ...freestyleBook.durationTicks.values());
			freestyleWindowSec =
				((maxDurTicks + barTicksNR) / ppqNR) * (60 / tunePractice.config.tempo);
		} else {
			freestyleBook = null;
			freestyleRecognizer = null;
		}

		if (canRecord && recordTake && micCapture) {
			try {
				const band = backingTrack?.getBackingRecordingOutput();
				if (!band) throw new Error('Band output unavailable.');
				const form = plan.playedPhrase.performanceForm;
				const bars = Array.from({ length: plan.countInBars }, (_, i) => 'Count-in ' + (i + 1));
				for (let i = 0; i < plan.playedPhrase.difficulty.lengthBars; i++) {
					const chorus = form?.choruses.find(c => i >= c.startBar && i < c.endBarExclusive);
					const label = chorus?.role === 'head' ? 'Head' : 'Solo ' + (form?.choruses.filter(c => c.role === 'solo' && c.startBar <= i).length || 1);
					bars.push(label + ' · Bar ' + freestyleDisplayBar(countInTicksNR + i * barTicksNR));
				}
				const handle = await prepareFreestyleTake(micCapture, band, {
					tuneId: baseSheet.id, title: baseSheet.title, tempo: tunePractice.config.tempo,
					concertKey: tunePractice.config.concertKey, instrument: settings.instrumentId,
					style: tunePractice.config.backingStyle, swing: effectiveSwing,
					backingInstrument: settings.backingInstrument, performanceSeed: getPlaybackOptions().backingPerformanceSeed ?? 0,
					writtenKey, transpositionSemitones: getInstrument().transpositionSemitones,
					phraseId: plan.playedPhrase.id, harmony: $state.snapshot(plan.playedPhrase.harmony ?? []),
					countInBars: plan.countInBars, barSeconds: 240 / tunePractice.config.tempo, bars
				}, () => {
					if (mounted && setupGeneration === generation) {
						recording = false;
						takeNotice = 'Recording interrupted. Any saved portion is available after the take.';
					}
				});
				if (!setupIsCurrent(generation)) { void handle.stop('partial'); return; }
				recorder = handle;
			} catch {
				if (!setupIsCurrent(generation)) return;
				takeNotice = 'Recording unavailable. You can still play this session.';
			}
		}

		// Use the plan's EFFECTIVE head decision — config.playHead alone would try
		// to play a head chorus on a melody-less chart. Muting keeps the form intact.
		const skipMelody = !plan.playHead || !tunePractice.config.melodyEnabled;
		try {
			await playback.playPhrase(plan.playedPhrase, getPlaybackOptions(), false, {
				skipMelody,
				loopBacking: false,
				countIn: { bars: plan.countInBars, drums: true, pickup: plan.countInPickup },
				onStarted: scheduleInsertionWindows,
				onNote: handlePlaybackNote
			});
		} catch (err) {
			console.warn('[tune-practice] playback failed:', err);
			if (setupIsCurrent(generation) && isSessionRunning) finishSession('partial');
			return;
		}
		// The transport announces the ending during lookahead. Include the last attack and a short release.
		if (recorder && setupIsCurrent(generation)) await new Promise(resolve => setTimeout(resolve, 500));
		// Natural end of the tune (or a stop that resolved the promise).
		if (setupIsCurrent(generation) && isSessionRunning) finishSession('complete');
	}

	/** Registered via onStarted so the events survive playPhrase's internal cancel. */
	function scheduleInsertionWindows() {
		if (!toneModule || !audioPlan) return;
		const transport = toneModule.getTransport();
		const capture = recorder;
		if (capture) toneModule.getTransport().scheduleOnce(time => {
			if (recorder === capture) recording = capture.start(time);
		}, '0i');
		const leadBars = audioPlan.leadBars;
		const practiceStartTick = countInTicksNR + leadBars * barTicksNR;
		if (leadBars > 0) {
			transport.scheduleOnce(() => {
				if (isSessionRunning) markHead();
			}, `${countInTicksNR}i`);
		}
		transport.scheduleOnce(() => {
			if (!isSessionRunning) return;
			markRunning();
			if (micCapture) {
				freestyleFloorSec = micCapture.context.currentTime - sessionPitchStartMicTime;
			}
		}, `${practiceStartTick}i`);
		if (audioPlan.outroStartBar !== null) {
			transport.scheduleOnce(() => { if (isSessionRunning) { markOutro(); cursorIndex = null; } }, `${countInTicksNR + audioPlan.outroStartBar * barTicksNR}i`);
		}
		if (tunePractice.config.mode === 'freestyle') {
			// No pre-scheduled windows — a bar-cadence scan recognizes known
			// licks from the live stream instead, starting once the head is
			// done. transport.cancel() (via stopPlayback) clears every event below.
			transport.scheduleRepeat(() => runFreestyleScan(), `${barTicksNR}i`, `${practiceStartTick}i`);
			return;
		}
		tunePractice.plan.forEach((ip, i) => {
			transport.scheduleOnce(() => openInsertionWindow(i), `${ip.openTick}i`);
			transport.scheduleOnce(() => closeInsertionWindow(), `${ip.closeTick}i`);
		});
	}

	/**
	 * One freestyle scan: re-segment the trailing readings slice (pure batch —
	 * pitch-derived onsets only; worklet/bleed refinement is scored-mode
	 * machinery) and ask the recognizer. Runs on the audio clock per bar.
	 */
	function runFreestyleScan() {
		if (!isSessionRunning || tunePractice.phase !== 'running' || !pitchDetector || !freestyleRecognizer || !toneModule) return;
		const readings = pitchDetector.getReadings();
		if (readings.length === 0) return;
		const nowSec = readings[readings.length - 1].time;
		const sliceStart = Math.max(0, nowSec - freestyleWindowSec, freestyleFloorSec);
		const slice: PitchReading[] = [];
		for (let i = readings.length - 1; i >= 0; i--) {
			if (readings[i].time < sliceStart) break;
			slice.push({ ...readings[i], time: readings[i].time - sliceStart });
		}
		slice.reverse();
		if (slice.length === 0) return;
		const onsets = resolveOnsets([], slice);
		const detected = segmentNotes(slice, onsets, nowSec - sliceStart);
		const match = freestyleRecognizer.scan(detected, toneModule.getTransport().ticks);
		if (match) recordFreestyleMatch(match);
	}

	/**
	 * Transport callback at an insertion point's open tick: snapshot the
	 * window — its accepted answers, the transport time, the mic clock and the
	 * readings count to slice from — and reset the onset detector to it.
	 */
	function openInsertionWindow(index: number) {
		// A cancelled event can still fire if already dequeued when End ran.
		if (!isSessionRunning || !playback || !pitchDetector || !micCapture) return;
		const ip = tunePractice.plan[index];
		if (!ip) return;
		currentWindow = {
			ip,
			candidates: candidatesForWindow(ip, knobs.cueLevel),
			recordingTransportSeconds: playback.getTransportSeconds(),
			micStartTime: micCapture.context.currentTime,
			readingsStartCount: pitchDetector.getReadings().length,
			weakReadingsStartCount: pitchDetector.getWeakReadings().length,
			schedule: backingTrack?.getActiveSchedule() ?? null
		};
		markWindowOpen(index);
		onsetDetector?.reset(currentWindow.micStartTime);
	}

	/**
	 * Transport callback at the window's close tick: rebase the readings
	 * collected since it opened into window-local seconds, run the shared
	 * segmentation (worklet + re-articulation onsets, with the bleed grid),
	 * score the take against every accepted answer and record the best match.
	 * Nothing played is a skipped window, not a fail.
	 */
	function closeInsertionWindow() {
		if (!currentWindow || !pitchDetector) return;
		const win = currentWindow;
		currentWindow = null;

		// Rebase readings collected since the window opened into window-local
		// seconds (PitchReading.time is relative to detector start).
		const windowOffset = win.micStartTime - sessionPitchStartMicTime;
		const allReadings = pitchDetector.getReadings();
		const rebased: PitchReading[] = [];
		for (let i = win.readingsStartCount; i < allReadings.length; i++) {
			const r = allReadings[i];
			rebased.push({ ...r, time: r.time - windowOffset });
		}
		// The sub-threshold frames the ghost-note pass reads, sliced and
		// rebased the same way.
		const rebasedWeak = pitchDetector
			.getWeakReadings()
			.slice(win.weakReadingsStartCount)
			.map((r) => ({ ...r, time: r.time - windowOffset }));

		if (win.candidates.length === 0) {
			recordWindowResult(win.ip.id, null, null);
			return;
		}

		const tempo = tunePractice.config.tempo;
		const windowSeconds = ((win.ip.closeTick - win.ip.openTick) / ppqNR) * (60 / tempo);
		const workletOnsets = onsetDetector?.getOnsets() ?? [];
		const baseOnsets = resolveOnsets(workletOnsets, rebased);
		const bleedOnsets = resolveBleedEvidence({
			schedule: win.schedule,
			backingTrackEnabled: tunePractice.config.backingTrackEnabled,
			metronomeEnabled: tunePractice.config.metronomeEnabled,
			recordingTransportSeconds: win.recordingTransportSeconds,
			tempo,
			recordingDuration: windowSeconds
		});
		const articulationOnsets = findReArticulations(rebased, baseOnsets, bleedOnsets);
		const onsets = [...baseOnsets, ...articulationOnsets].sort((a, b) => a - b);
		const detected = segmentNotes(
			rebased,
			onsets,
			windowSeconds,
			undefined,
			undefined,
			undefined,
			workletOnsets,
			bleedOnsets,
			articulationOnsets,
			rebasedWeak
		);

		if (detected.length === 0) {
			// Nothing played — a skipped insertion point, not a fail.
			recordWindowResult(win.ip.id, win.candidates[0].lickName, null);
			return;
		}

		const bleedResult = win.schedule
			? filterBleed(detected, win.schedule, win.recordingTransportSeconds)
			: null;
		/**
		 * Score the take against one accepted answer: a trick window judges
		 * fluency (onsets rebased to its aligned bar), a lick window runs the
		 * full score pipeline; null when the candidate has no phrase.
		 */
		const scoreCandidate = (candidate: WindowCandidate): Score | null => {
			if (candidate.trickInfo) {
				// Trick windows judge FLUENCY (conformance to the device's formula),
				// not exact reproduction — route around runScorePipeline. Bleed
				// handling collapses to the chosen-notes rule: filtered notes when
				// the knob is on and a schedule produced them, raw notes otherwise.
				let played = knobs.bleedFilterEnabled && bleedResult ? bleedResult.kept : detected;
				// The window opens at the progression start but the trick is aligned
				// to a later bar; Fluency slots start at 0, so played onsets must be
				// rebased to the aligned bar (notes before it go negative and
				// correctly fail to match).
				const shiftSeconds = fractionToFloat(candidate.trickInfo.shift) * 4 * (60 / tempo);
				if (shiftSeconds !== 0) {
					played = played.map((n) => ({ ...n, onsetTime: n.onsetTime - shiftSeconds }));
				}
				return scoreFluency({
					played,
					trick: candidate.trickInfo.trick,
					parameters: candidate.trickInfo.parameters,
					context: { ...candidate.trickInfo.context, tempo, swing: effectiveSwing }
				});
			}
			if (!candidate.phrase) return null;
			return runScorePipeline({
				detected,
				phrase: candidate.phrase,
				tempo,
				transportSeconds: win.recordingTransportSeconds,
				swing: effectiveSwing,
				bleedFilterEnabled: knobs.bleedFilterEnabled,
				bleedResult,
				octaveInsensitive: knobs.octaveInsensitive,
				readings: rebased
			}).chosen;
		};
		// One take, every accepted answer: the best match is the window's result,
		// so a Standard/Solo player is graded on the lick they chose to play.
		const best = bestCandidateResult(
			win.candidates.map((c) => ({ lickName: c.lickName, score: scoreCandidate(c) }))
		);
		recordWindowResult(win.ip.id, best.lickName, best.score);
	}

	function handlePlaybackNote(event: PlaybackNoteEvent) {
		cursorIndex = audioPlan?.noteSourceIndices[event.sourceIndex] ?? null;
	}

	function startBeatTracking() {
		stopBeatTracking();
		const loop = () => {
			if (toneModule && barTicksNR > 0) {
				// Fractional bar from ticks (tempo-independent) — same discipline
				// as lick-practice scrollFraction. Integer floor feeds markers;
				// the fraction feeds continuous chart follow-scroll.
				const formBarF = (toneModule.getTransport().ticks - countInTicksNR) / barTicksNR;
				playheadBarF = formBarF;
				const bar = Math.floor(formBarF);
				if (bar !== currentBar) currentBar = bar;
			}
			beatAnimFrame = requestAnimationFrame(loop);
		};
		beatAnimFrame = requestAnimationFrame(loop);
	}

	function stopBeatTracking() {
		if (beatAnimFrame !== null) {
			cancelAnimationFrame(beatAnimFrame);
			beatAnimFrame = null;
		}
	}

	function stopAll(takeStatus: FreestyleTake['status'] = 'partial') {
		const capture = recorder;
		recorder = null;
		recording = false;
		const generation = ++setupGeneration;
		if (capture) void capture.stop(takeStatus).then(saved => {
			if (!mounted) return;
			takeRevision++;
			if (!saved && generation === setupGeneration && takeStatus !== 'partial') {
				takeNotice = 'Recording ended before the take could be saved in full.';
			}
		});
		isLoading = false;
		const wasRunning = isSessionRunning;
		isSessionRunning = false;
		currentWindow = null;
		stopBeatTracking();
		pitchDetector?.stop();
		pitchDetector = null;
		if (wasRunning) {
			void playback?.stopPlayback();
		}
		if (timerInterval) {
			clearInterval(timerInterval);
			timerInterval = null;
		}
		onsetDetector?.dispose();
		onsetDetector = null;
		if (micCapture) {
			captureModule?.stopMicCapture();
			micCapture = null;
		}
		freestyleRecognizer = null;
		freestyleBook = null;
		cursorIndex = null;
	}

	function finishSession(status: FreestyleTake['status'] = 'ended') {
		stopAll(status);
		completeTunePracticeSession();
	}

	function practiceAgain(spots: string[] = []) {
		retrySpots = spots;
		retryUnavailable = false;
		resetTunePractice();
		audioPlan = null;
		// The teardown cleared the elapsed-time interval; re-arm for the next run.
		if (!timerInterval) timerInterval = setInterval(() => updateElapsedTime(), 1000);
	}

	/** Chart bar (1-based) for a freestyle match's transport tick. */
	function freestyleDisplayBar(atTick: number): number {
		if (!audioPlan || barTicksNR <= 0) return 1;
		const playBar = Math.floor((atTick - countInTicksNR) / barTicksNR);
		const formBar =
			playbackBarForSessionBar(playBar, audioPlan.flat.totalBars, audioPlan.leadBars, audioPlan.practiceStartBar, audioPlan.closingStartBar, audioPlan.outroSourceStartBar, audioPlan.sessionBarMap);
		const closing = audioPlan.closingStartBar !== null && playBar >= audioPlan.closingStartBar;
		const flat = closing ? audioPlan.closingFlat : audioPlan.flat;
		const sheet = closing ? audioPlan.closingSheet : audioPlan.sheet;
		const chartBar = notationBarForPlaybackBar(
			flat.sectionMap,
			sheet.sections,
			Math.max(0, Math.min(formBar, flat.totalBars - 1))
		);
		return (chartBar ?? 0) + 1;
	}

	function formatElapsed(seconds: number): string {
		const m = Math.floor(seconds / 60);
		const s = seconds % 60;
		return `${m}:${s.toString().padStart(2, '0')}`;
	}

	/** Convert the visible key to concert pitch before saving it for this tune. */
	function selectWrittenKey(pc: PitchClass) {
		selectedWrittenKey = pc;
		setTunePracticeKey(writtenKeyToConcert(pc, getInstrument()));
	}
</script>

<svelte:head>
	<title>{baseSheet ? `Practice — ${baseSheet.title}` : 'Tune Practice'} — Mankunku</title>
</svelte:head>

<div class="space-y-6">
	{#if !baseSheet}
		<div class="rounded-lg bg-[var(--color-bg-secondary)] p-8 text-center">
			<p class="text-[var(--color-text-secondary)]">Tune not found: {page.params.id}</p>
			<a href="/tunes" class="mt-2 inline-block text-sm text-[var(--color-accent)]">Back to Tunes</a>
		</div>
	{:else if tunePractice.phase === 'setup'}
		{#if retryUnavailable && retrySpots.length}<p role="alert">Selected spots no longer match these settings. Restore the previous setup or practice all spots.</p>{/if}
		{#if retrySpots.length && tunePractice.config.mode !== 'freestyle'}
			<div class="flex items-center justify-between gap-3 rounded-lg bg-[var(--color-bg-secondary)] px-4 py-3 text-sm">
				<span>{retrySpots.length} selected {retrySpots.length === 1 ? 'spot' : 'spots'} · full tune backing</span>
				<button class="text-[var(--color-brass)]" onclick={() => retrySpots = []}>Practice all spots</button>
			</div>
		{/if}
		<TunePracticeSetup
			tune={baseSheet}
			{previewSheet}
			{preview}
			markers={previewMarkers}
			{writtenKey}
			{isLoading}
			{audioModulesReady}
			{micError}
			{loadError}
			{canRecord}
			bind:recordTake
			onstart={startSession}
			ontempo={setPracticeTempo}
			onkey={selectWrittenKey}
		/>
	{:else if tunePractice.phase === 'count-in' || tunePractice.phase === 'head' || tunePractice.phase === 'running' || tunePractice.phase === 'outro'}
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div>
				<h1 class="text-xl font-bold">{tunePractice.tuneTitle}</h1>
				<p class="text-sm text-[var(--color-text-secondary)]">
					{#if tunePractice.phase === 'running' && audioPlan}<span>Solo {Math.min(tunePractice.config.choruses, 1 + Math.max(0, Math.floor((playheadBarF - audioPlan.leadBars) / Math.max(1, audioPlan.soloBars ?? (audioPlan.flat.totalBars - audioPlan.practiceStartBar)))))} of {tunePractice.config.choruses}</span> · {/if}
					{#if tunePractice.phase === 'count-in'}
						Count-in…
					{:else if tunePractice.phase === 'head'}
						<span class="font-medium text-[var(--color-phase-listen)]">Head</span> — melody once
						through, then it's yours
					{:else if tunePractice.phase === 'outro'}
						<span class="font-medium text-[var(--color-phase-listen)]">Outro</span> — the head again
					{:else if tunePractice.config.mode === 'freestyle'}
						<span class="font-medium text-[var(--color-phase-play)]">Your solo</span> —
						{tunePractice.freestyleMatches.length} known lick{tunePractice.freestyleMatches.length === 1
							? ''
							: 's'} heard
					{:else if tunePractice.windowOpen}
						<span class="font-medium text-[var(--color-phase-play)]">Your turn — play the lick!</span>
					{:else}
						Comping — insertion {Math.min(tunePractice.currentIndex + 1, tunePractice.plan.length)}
						of {tunePractice.plan.length} coming up
					{/if}
				</p>
			</div>
			<div class="flex items-center gap-3">
				{#if recording}<span class="text-sm font-medium text-[var(--color-phase-play)]">Recording take</span>{/if}
				{#if tunePractice.config.mode === 'points'}
					<span class="rounded-full bg-[var(--color-bg-tertiary)] px-3 py-1 text-sm font-medium">
						{tunePractice.totalPoints} pts
						{#if tunePractice.streak > 1}
							<span class="text-[var(--color-brass)]">&middot; {tunePractice.streak}🔥</span>
						{/if}
					</span>
				{/if}
				<span class="font-mono text-sm text-[var(--color-text-secondary)]">
					{formatElapsed(tunePractice.elapsedSeconds)}
				</span>
				<button
					onclick={() => finishSession()}
					class="rounded-full bg-[var(--color-bg-tertiary)] px-3 py-1.5 text-sm font-medium transition-colors hover:bg-[var(--color-bg-secondary)]"
				>
					End
				</button>
			</div>
		</div>

		{#if tunePractice.config.mode === 'freestyle' && tunePractice.phase === 'running'}
			<LickCelebration celebration={tunePractice.celebration} onDismiss={clearCelebration} />
		{/if}

		{#if pickTargetIndex >= 0 && knobs.cueLevel === 'lick'}
			<SuggestionPickCard
				entries={pickEntries}
				picked={tunePractice.pickedSuggestion[tunePractice.plan[pickTargetIndex].id] ?? 0}
				onPick={(i) => pickSuggestion(tunePractice.plan[pickTargetIndex].id, i)}
			/>
		{/if}

		{#if showKeyCenters && activeKeyCenters}<KeyCenterLegend display={activeKeyCenters} />{/if}
		{#if displayedSheet && showSoloChart}
			<TuneChordChart keyCenterLaneCount={activeKeyCenters?.laneCount ?? 0} tune={chartSheet!} instrument={getInstrument()} currentBar={playheadBarFraction} followBar={followBarFraction} {markers} />
		{:else if displayedSheet}
			<!-- The chart follows the playhead by translating within its own clipped
			     viewport (no scrollbar), so the status/pick header above stays put. -->
			<NotationDisplay
				keyCenterRails keyCenterLaneCount={activeKeyCenters?.laneCount ?? 0}
				tune={displayedSheet}
				instrument={getInstrument()}
				tuneOptions={audioPlan?.chartOptions}
				{cursorIndex}
				rangeMarkers={markers}
				autoScrollPlayhead
				playheadBarFraction={followBarFraction}
			/>
		{/if}
	{:else if tunePractice.config.mode !== 'freestyle' && audioPlan}
		<TunePracticeReport returnHref={tunePath(baseSheet)} tune={audioPlan.sheet} phrase={audioPlan.playedPhrase} plan={tunePractice.plan}
			clock={{ barTicks: barTicksNR, countInTicks: countInTicksNR }}
			results={tunePractice.results} picked={tunePractice.pickedSuggestion} instrument={getInstrument()}
			tempo={tunePractice.config.tempo} elapsed={formatElapsed(tunePractice.elapsedSeconds)}
			points={tunePractice.config.mode === 'points' ? { total: tunePractice.totalPoints, streak: tunePractice.bestStreak } : null}
			onretry={practiceAgain} />
	{:else}
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h1 class="text-2xl font-bold">Take complete</h1>
			<span class="font-mono text-sm text-[var(--color-text-secondary)]">
				{formatElapsed(tunePractice.elapsedSeconds)}
			</span>
		</div>

		{#if tunePractice.config.mode === 'freestyle'}
			<div class="rounded-lg bg-[var(--color-bg-secondary)] p-4">
				{#if tunePractice.freestyleMatches.length === 0}
					<!-- The consolation only lands if there WAS a band. -->
					<p class="text-sm text-[var(--color-text-secondary)]">
						No known licks recognized this take{tunePractice.config.backingTrackEnabled
							? ' — the band was listening, though.'
							: '.'}
					</p>
				{:else}
					<p class="text-sm text-[var(--color-text-secondary)]">
						{tunePractice.freestyleMatches.length} known lick{tunePractice.freestyleMatches.length === 1
							? ''
							: 's'} landed in the solo
					</p>
					<div class="mt-3 space-y-2">
						{#each tunePractice.freestyleMatches as match, i (i)}
							<div class="flex items-center gap-3 rounded bg-[var(--color-bg-tertiary)] px-3 py-2 text-sm">
								<span class="w-8 shrink-0 font-mono text-xs text-[var(--color-text-secondary)]">
									b{freestyleDisplayBar(match.atTick)}
								</span>
								<span class="min-w-0 flex-1 truncate">{match.name}</span>
								<span class="shrink-0 text-xs font-medium text-[var(--color-brass)]">
									{Math.round(match.score * 100)}%
								</span>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		{/if}

		<div class="flex gap-3">
			<button
				onclick={() => practiceAgain()}
				class="flex-1 rounded-lg bg-[var(--color-accent)] py-2.5 font-medium text-white transition-opacity hover:opacity-90"
			>
				Practice again
			</button>
			<a
				href={tunePath(baseSheet)}
				class="flex-1 rounded-lg bg-[var(--color-bg-tertiary)] py-2.5 text-center font-medium transition-colors hover:bg-[var(--color-bg-secondary)]"
			>
				Back to tune
			</a>
		</div>
	{/if}
	{#if takeNotice}<p role="status">{takeNotice}</p>{/if}
	{#if baseSheet && tunePractice.config.mode === 'freestyle' && !isSessionRunning && !isLoading}
		{#key baseSheet.id}<FreestyleTakes tuneId={baseSheet.id} revision={takeRevision} />{/key}
	{/if}
</div>
