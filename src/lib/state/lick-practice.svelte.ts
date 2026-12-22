/**
 * Lick practice session state — Svelte 5 runes module.
 *
 * Flow: user picks a progression type (ii-V-I, turnaround, blues, etc.),
 * we build a plan of practice-tagged licks sorted by least-recently-practiced,
 * each lick is played through its currently-unlocked keys. A brand-new lick
 * starts with one unlocked key (its entry key) and earns each next key in
 * key-signature order — fewest sharps or flats as the player reads them,
 * sharp before flat on a tie (see `planUnlockedKeys`). The unlock gate
 * requires both a strong session (avg score ≥ `UNLOCK_AVG_THRESHOLD`) and
 * consolidation from memory on the most-recently-unlocked key
 * (`memoryPassCount >= UNLOCK_PASSES_REQUIRED`) plus a fresh unaided pass.
 * See `shouldUnlockNextKey`. Once a lick has
 * earned all 12 keys, `planLickKeys` takes over for staged variety (random
 * starts, chromatic / whole-tone orderings) keyed off the lick's current
 * tempo.
 *
 * Two practice modes, both with continuous backing (the beat never stops):
 * - 'continuous' — app plays the lick once as a demo in the first key, then
 *   the user plays every key back-to-back, each lasting `lengthBars` bars.
 *   See `buildLickSuperPhrase` for the (1 + 12) × P bar layout.
 * - 'call-response' — no upfront demo. For every key the app plays the lick
 *   for `lengthBars` bars, then the user responds for `lengthBars` bars.
 *
 * Scoring runs silently each key and appears only in the end-of-session
 * report. No retries. At the end of each lick, the average score across the
 * attempted keys is fed through `computeAutoTempoAdjustment` to produce a
 * signed BPM delta (+2/+1/−1/−3). That delta is added to the current tempo,
 * clamped to [MIN_TEMPO, MAX_TEMPO], and persisted for every key in the lick
 * so the whole set ratchets up or down together based on overall performance.
 * A per-key floor (`KEY_FLOOR_THRESHOLD`) caps the delta at 0 and blocks
 * the next-key unlock whenever any played key in the session falls below
 * the floor — a strong average can't drag a single weak key along.
 *
 * **That ratchet is standard/daily/focused only.** Single-lick Deep Practice
 * runs its own tempo rule (`deepPracticeStartTempo` / `nextCycleTempo`): it
 * opens 2% below the lick's stored tempo and climbs by `config.tempoBumpPercent`
 * per cleared rotation — 1% by default, 0.5–5% from the setup knob — entirely
 * in session state. It writes no tempo and no progress-history sample, so a
 * hard drill session can't hand Daily Practice a lick ramped far past the
 * tempo its grades were earned at. Launched from the report's weak-key
 * recommendation it runs the **focus ramp** instead (`lickPractice.ramp`,
 * policy in `lick-practice-rotation.ts`): that key alone on a tempo
 * staircase until it is back at the saved tempo, then the other keys
 * re-admitted one per clear, worst first — still no tempo written
 * (`recordKeyAttempt` records rolling score, pass count and recency per
 * attempt as always); the report's `FocusRampSummary` is logged with the
 * session.
 */

import { untrack } from 'svelte';
import { keyLabel } from '$lib/music/notation';
import type { PitchClass, Phrase, HarmonicSegment, Note, Fraction, Mode } from '$lib/types/music';
import type {
	ChordProgressionType,
	LickPracticeConfig,
	LickPracticePhase,
	LickPracticePlanItem,
	LickPracticeProgress,
	LickPracticeKeyResult,
	LickReport,
	SessionReport,
	SingleLickRoundEntry,
	FocusRamp,
	FocusRampSummary
} from '$lib/types/lick-practice';
import type { Score } from '$lib/types/scoring';
import { addFractions, multiplyFraction } from '$lib/music/intervals';
import { quarterBeatsPerBar } from '$lib/tunes/meter';
import {
	planLickKeys,
	planUnlockedKeys,
	circleOfFourthsFrom,
	lickUnlockRamp,
	type UnlockRamp
} from '$lib/music/key-ordering';
import {
	loadLickPracticeProgress,
	saveLickPracticeProgress,
	getLickTempo,
	getLickLastPracticed,
	hasLickProgress,
	updateKeyProgress,
	resetLickPersistence,
	getKeyProgress,
	getEffectivePracticeLickIds,
	getProgressionTags,
	isTaggedForProgression,
	backfillPracticeTags,
	initLickMetadataFromCloud,
	getUnlockedKeyCount,
	bumpUnlockedKeyCount,
	shouldUnlockNextKey,
	appendLickProgressPoint,
	seedProgressHistoryFromSessions,
	NEW_LICK_DEFAULT_TEMPO,
	computeAutoTempoAdjustment,
	clampTempo,
	tempoAfterKeyUnlock,
	updateRollingScore,
	getRollingScore,
	KEY_PROFICIENT_THRESHOLD,
	KEY_FLOOR_THRESHOLD,
	pruneIncompatibleProgressionTags
} from '$lib/persistence/lick-practice-store';
import {
	sortKeysWorstFirst,
	shouldDemoHeadKey,
	shouldRevealNotation,
	LEAD_SHEET_PASSES,
	LEAD_SHEET_PAUSE_BARS,
	deepPracticeStartTempo,
	nextCycleTempo,
	focusStartTempo,
	planFocusRamp,
	projectFocusTempos,
	resolveRampCycle,
	DEFAULT_TEMPO_BUMP_PERCENT
} from './lick-practice-rotation';
import {
	estimateLickSeconds,
	estimateSessionSeconds,
	lickAudioBars,
	type LickTimingSpec
} from './lick-practice-duration';
import type { SupabaseClient, Session } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase/types';
import type { Trick, TrickContext, TrickParameters } from '$lib/types/tricks';
import { trickVariantKey } from '$lib/types/tricks';
import {
	exampleStyleForRound,
	getTrickById,
	normalizeTrickPracticeParameters,
	resolveTrickPracticeBed,
	trickContextFor,
	trickEntryKey,
	trickUnlockRamp,
	trickRoundIntroducesStyle,
	transposeTrickContext
} from '$lib/tricks';
import { getVariantByKey } from '$lib/tricks/mastery';
import {
	loadTrickPracticeProgress,
	saveTrickPracticeProgress,
	getTrickKeyProgress,
	updateTrickKeyProgress,
	getTrickTempo,
	getTrickUnlockedKeyCount,
	bumpTrickUnlockedKeyCount,
	appendTrickProgressPoint
} from '$lib/persistence/trick-practice-store';
import {
	turnaroundHarmony,
	PROGRESSION_TEMPLATES,
	getProgressionsForCategory,
	getSubstitutionCategories,
	transposeProgression,
	progressionMode,
	progressionFitsLick,
	getProgressionsForLick
} from '$lib/data/progressions';
import { getAllLicks, getLickById, transposeLick } from '$lib/phrases/library-loader';
import { getLickTagOverrides } from '$lib/persistence/user-licks';
import { getInstrument, getEffectiveHighestNote } from '$lib/state/settings.svelte';
import { loadLickPracticeSessions } from '$lib/persistence/lick-practice-sessions';
import {
	selectInitialProgression,
	pickProgressionForLick,
	buildUpcomingLicks,
	findStrandedLicks,
	DEFAULT_PROGRESSION,
	type UpcomingLickEntry
} from './lick-practice-picker';
import { buildNextSteps, type RecommendationContext, type NextStep } from './lick-practice-next-steps';
import { placeLickInProgression, lickBarsInProgression, progressionHarmonyForLick } from './lick-practice-phrase';
import { concertKeyToWritten } from '$lib/music/transposition';

export type { UpcomingLickEntry };
export type { NextStep, NextStepAction } from './lick-practice-next-steps';

/**
 * Per-key pass bar — score at or above which a key counts as "passed"
 * (increments `passCount` and drives the green tier in the UI). Only
 * unaided passes also increment `memoryPassCount` for unlocking. Aliased from
 * `KEY_PROFICIENT_THRESHOLD` so the proficient bar, the pass bar, and
 * the green-tier color all share one source of truth.
 */
const PASS_THRESHOLD = KEY_PROFICIENT_THRESHOLD;

/**
 * Single-lick deep-practice mastery threshold. A key is considered mastered
 * (and dropped from the round's rotation) when one attempt scores at or
 * above this value. Matches the existing `Grade.perfect` cutoff in
 * `src/lib/scoring/grades.ts`.
 */
const MASTERY_THRESHOLD = 0.95;

/**
 * Every completed below-gold turn moves a Deep key closer to sheet support:
 * the sheet comes once the misses since the key's last gold add up to this.
 * A turn below the proficient line is one miss; a near-miss — proficient
 * (`KEY_PROFICIENT_THRESHOLD`) but short of gold — is
 * `DEEP_NEAR_MISS_WEIGHT` of one, so three turns at 75–80% still bring the
 * sheet and it takes six at 90% or better (Andy, 2026-12-12: three close
 * turns brought it when he only needed another try).
 */
const DEEP_RESCUE_MISSES = 3;
const DEEP_NEAR_MISS_WEIGHT = 0.5;

/** A key within the plan (may cross lick boundaries when looking ahead). */
export interface PlannedKey {
	/** Frozen preparation details for this key's next entrance in Deep Practice. */
	cycleEntry?: DeepCycleEntry | null;
	lickIndex: number;
	keyIndex: number;
	key: PitchClass;
	phrase: Phrase;
	harmony: HarmonicSegment[];
	lickName: string;
	lickId: string;
	/**
	 * Does this row show the sheet music? Decided ONCE, when the stack is
	 * built at lick/cycle start, from the key's persisted rolling score
	 * (`shouldRevealNotation`) — never re-derived mid-cycle, so a row's
	 * height cannot change while the stack is scrolling. Trick rows never.
	 */
	reveal: boolean;
	/**
	 * Consecutive play windows this row gets in the cycle: `LEAD_SHEET_PASSES`
	 * for a revealed row in continuous mode (all three with the sheet),
	 * otherwise 1. Deep follows the triple with a separate memory turn.
	 * Stamped with `reveal`, same lifetime.
	 */
	passes: number;
	/**
	 * The tempo this row plays at, shown on the row while the focus ramp
	 * climbs (`focusRowTempo`); absent everywhere else.
	 */
	tempo?: number;
	/**
	 * The deep-practice round this row belongs to (`roundNumber` when its
	 * stack was built). Two rows of the same key can be on screen at once in a
	 * focus ramp, so a take's score flash matches on this, not the key alone.
	 */
	cycle?: number;
}

/**
 * What follows the inter-lick pause, for the breather card. Standard/Daily
 * only — single-lick deep practice has no breather (cycles join over a
 * continuous turnaround bar).
 */
export type LickBreatherNext =
	| { kind: 'next'; name: string } // standard/daily: another lick is queued
	| { kind: 'done' }; // last lick in the plan — the completion report follows

/**
 * Snapshot of the just-finished lick, shown on the breather card during the
 * inter-lick score-hold bar. Captured at the moment the last key scores so the
 * card stays stable while it fades out (by the next bar the session state has
 * already advanced to the next lick and cleared keyResults).
 */
export interface LickBreatherInfo {
	/** Name of the lick just finished. */
	lickName: string;
	/** Average score across the finished lick's keys, 0..1. */
	scorePct: number;
	/** What the session moves on to after the pause. */
	next: LickBreatherNext;
}

// Multiple mounted routes can hydrate concurrently (for example Home → Practice).
let pendingProgressLoads = 0;

export const lickPractice = $state<{
	config: LickPracticeConfig;
	phase: LickPracticePhase;
	plan: LickPracticePlanItem[];
	/**
	 * How long the active plan will take, in seconds — the in-session
	 * countdown's total. NOT `config.durationMinutes`: a standard session plays
	 * its plan once and stops, and the plan is usually capped by how many licks
	 * are tagged rather than by the budget, so counting down from the budget
	 * left minutes on the clock at the report screen. Zero for the endless
	 * deep-practice and trick sessions, which show no countdown.
	 */
	plannedSeconds: number;
	currentLickIndex: number;
	currentKeyIndex: number;
	currentTempo: number;
	keyResults: LickPracticeKeyResult[];
	allAttempts: LickPracticeKeyResult[][];
	/**
	 * Standard sessions: the key each lick unlocked this session, indexed
	 * like `allAttempts` (= plan index). Read by the report.
	 */
	sessionUnlocks: Partial<Record<number, PitchClass>>;
	startTime: number;
	elapsedSeconds: number;
	progress: LickPracticeProgress;
	/** Keep session starts behind all pending progress hydration. */
	progressLoading: boolean;
	/** 'standard' = multi-lick rotation; 'single-lick' = endless deep practice. */
	mode: 'standard' | 'single-lick';
	/** Single-lick mode: which round of the 12-key cycle the user is on (1-based). */
	roundNumber: number;
	/** Single-lick mode: keys mastered (score ≥ 0.95) so far in the current round. */
	masteredThisRound: PitchClass[];
	/** Single-lick mode: per-round mastery log, populated at end-of-round for the report. */
	roundHistory: SingleLickRoundEntry[];
	/**
	 * Single-lick mode: should the next cycle open with the app playing the
	 * lick in the head (worst) key? True for the first cycle of every session;
	 * afterwards true only for an immediate same-key retry whose rolling
	 * score is below proficient in continuous mode. Focused drills demo only
	 * at the session opening. Tricks: true only for a round whose
	 * example STYLE is new to the session (`trickRoundIntroducesStyle`) —
	 * enclosures demo once, triad pairs once per style.
	 */
	demoNextCycle: boolean;
	/**
	 * Latest result per key at the current Deep tempo (session-wide for tricks) —
	 * survives the round boundary that clears `keyResults`, so the
	 * KeyProgressRing keeps its dots through the continuous flow.
	 */
	latestKeyResults: Partial<Record<PitchClass, LickPracticeKeyResult>>;
	/**
	 * Single-lick mode: the full unlocked circle in stable circle-of-4ths
	 * order — the ring's anchor. `plan[0].keys` shrinks as keys master out
	 * and can reorder on a refill; this doesn't (it only grows when
	 * a refill picks up a newly unlocked key).
	 */
	sessionKeys: PitchClass[];
	/**
	 * Single-lick mode: the focus ramp, when the session was launched from
	 * the report's weak-key recommendation — null for every other session.
	 * Live state, session-local and never persisted (the report keeps a
	 * `FocusRampSummary` of it); see `FocusRamp`.
	 */
	ramp: FocusRamp | null;
}>({
	config: {
		// Daily Practice is the front door: it rotates every progression the
		// user has tagged, so it needs no setup before the first Start.
		sessionType: 'daily',
		progressionType: 'ii-V-I-major',
		durationMinutes: 15,
		practiceMode: 'continuous',
		backingStyle: 'swing',
		enableSubstitutions: false
	},
	phase: 'setup',
	plan: [],
	plannedSeconds: 0,
	currentLickIndex: 0,
	currentKeyIndex: 0,
	currentTempo: 100,
	keyResults: [],
	allAttempts: [],
	sessionUnlocks: {},
	startTime: 0,
	elapsedSeconds: 0,
	progress: {},
	progressLoading: false,
	mode: 'standard',
	roundNumber: 0,
	masteredThisRound: [],
	roundHistory: [],
	demoNextCycle: true,
	latestKeyResults: {},
	sessionKeys: [],
	ramp: null
});

/**
 * Load persisted progress into state and backfill legacy practice tags.
 *
 * When a Supabase client is provided, also hydrates lick metadata from
 * the cloud (practice tags, progression tags, per-key progress, curated
 * lick overrides). This ensures cross-device sync on first visit.
 *
 * Cloud-backed mode requires BOTH a client and a session — the gate lives
 * here (not at call sites) so no route can forget it; anonymous users
 * always get the local-only path (and skip a wasted network round-trip).
 * In cloud mode, the tag-writing maintenance below is gated on the hydration
 * succeeding: `backfillPracticeTags` writes to the tags blob and triggers a
 * debounced WHOLE-COLUMN push to `user_lick_metadata.lick_tags`, so running it
 * over a store that failed to hydrate would sync a partial/empty blob over the
 * intact cloud row (the 2026-07-13 incident class). In local-only mode it always
 * runs — there is no cloud counterpart to clobber and no hydration to wait for.
 */
export async function hydrateLickPracticeProgress(
	supabase?: SupabaseClient<Database> | null,
	session?: Session | null
): Promise<void> {
	// Populate cards immediately from the cache. Previously the first await
	// left progress at {}, so a fast Start captured the new-lick 60 BPM even
	// while unlock counts already supplied all 12 keys. Finishing hydration
	// later could not change that captured session tempo; scoring saved it.
	pendingProgressLoads++;
	lickPractice.progressLoading = true;
	try {
		lickPractice.progress = loadLickPracticeProgress();
		const client = session ? (supabase ?? null) : null;

		// Merge cloud metadata before enabling session starts. The loader reports
		// success/failure, and the app proceeds with local-only data either way —
		// local-first, cloud sync is best-effort.
		let cloudOk = true;
		if (client) {
			cloudOk = await initLickMetadataFromCloud(client);
		}

		lickPractice.progress = loadLickPracticeProgress();
		if (cloudOk) {
			// Migrate legacy 'practice' markers from lick.tags + tag overrides
			// into the new user-lick-tags store so getPracticeLicks can find them.
			backfillPracticeTags(getAllLicks(), getLickTagOverrides());
			// Drop `prog:*` tags the lick's own harmony doesn't fit (a 3-bar ii-V-i
			// tagged for the half-bar short template, a cadence lick on a vamp).
			// Idempotent and write-on-change only, so it can run on every successful
			// hydrate — per-id LWW can resurrect a stale tag from an old-code
			// device, and re-pruning folds it. Same cloudOk gate as the backfill.
			pruneIncompatibleProgressionTags(
				getAllLicks(),
				(l: Phrase, t: ChordProgressionType): boolean => progressionFitsLick(l, t).fits
			);
			// One-time: seed the per-lick progress-history graph from the local
			// session log. Gated on cloud success for the same reason as the
			// backfill above (don't push a partial blob over the intact cloud row).
			seedProgressHistoryFromSessions();
		} else {
			console.warn(
				'[lick-practice] cloud hydration failed — skipping tag backfill this mount'
			);
		}

		// `pickInitialProgression` reads `lickPractice.progress`, which this function
		// has just *written* a fresh object to. Called from an `$effect` (the library
		// and lick-practice pages both do), that read is tracked, so the write
		// re-invalidates the effect and it re-runs forever.
		//
		// It only bites signed-out users: with a client, the `await` above splits the
		// function and these writes land outside the effect's tracking window. And it
		// needs a non-empty practice set, since `pickInitialProgression` early-returns
		// before touching `lickPractice.progress` when nothing is tagged — which is
		// why it stayed invisible for so long.
		//
		// Hydration should never establish reactive dependencies in the first place;
		// it runs *because* auth changed, not because the state it writes changed.
		lickPractice.config.progressionType = untrack(pickInitialProgression);
	} finally {
		pendingProgressLoads--;
		lickPractice.progressLoading = pendingProgressLoads > 0;
	}
}

/**
 * Get all licks tagged for practice that match the selected progression.
 * A lick must have the 'practice' tag, and matches if either:
 *   1. It has a user-assigned progression tag for the selected progression type, OR
 *   2. Its category is a substitution source for the progression and
 *      `enableSubstitutions` is on (e.g. `minor-chord` over a `7` chord).
 *
 * Category compatibility alone is no longer an inclusion path — every lick
 * is expected to carry an explicit `prog:*` tag for every progression it
 * should play under. `updateLickCategory` seeds them from the templates the
 * lick's own harmony FITS (`getProgressionsForLick`), the hydrate-time prune
 * drops misfits, and this filter re-checks fit at read time.
 */
export function getPracticeLicks(): Phrase[] {
	const allLicks = getAllLicks();
	const taggedIds = getEffectivePracticeLickIds(allLicks);
	if (taggedIds.size === 0) return [];

	const progressionType = lickPractice.config.progressionType;
	const substitutionCategories = getSubstitutionCategories(
		progressionType,
		lickPractice.config.enableSubstitutions ?? false
	);

	return allLicks.filter(lick => {
		if (!taggedIds.has(lick.id)) return false;
		// The read-time safety net: a tag that survived a cloud merge from an
		// old-code device is inert unless the lick actually fits the template.
		const matchesByProgressionTag =
			isTaggedForProgression(lick.id, progressionType) &&
			progressionFitsLick(lick, progressionType).fits;
		const matchesBySubstitution = substitutionCategories.includes(lick.category);
		return matchesByProgressionTag || matchesBySubstitution;
	});
}

/**
 * Practice-tagged licks with no progression mapping at all — they have
 * neither a `prog:*` tag nor a category listed in any progression. Surfaced
 * on the setup screen so the user can finish configuring them in the
 * library; otherwise they sit invisibly in the practice set forever.
 */
export function getStrandedPracticeLicks(): Phrase[] {
	const allLicks = getAllLicks();
	const taggedIds = getEffectivePracticeLickIds(allLicks);
	if (taggedIds.size === 0) return [];

	const candidates = allLicks.filter((l) => taggedIds.has(l.id));
	return findStrandedLicks({ candidates, getProgressionTags });
}

/**
 * Build the "Upcoming Licks" list for the session-complete screen — runes
 * wrapper that resolves dependencies and delegates to `buildUpcomingLicks`.
 */
export function getUpcomingLicks(): UpcomingLickEntry[] {
	const allLicks = getAllLicks();
	const taggedIds = getEffectivePracticeLickIds(allLicks);
	if (taggedIds.size === 0) return [];

	const candidates = allLicks.filter((l) => taggedIds.has(l.id));
	return buildUpcomingLicks({
		candidates,
		progress: lickPractice.progress,
		getProgressionTags
	});
}

/**
 * Resolve the report's next step using current unlock counts and session history.
 * Recommended Deep follow-ups retain the original Daily plan and candidates;
 * the latest displayed report still supplies current evidence and the rest veto.
 * The base session id prevents incremental log slices counting this sitting twice.
 */
export function getNextStep(
	report: SessionReport,
	currentSessionId: string,
	recommendationContext?: RecommendationContext
): NextStep | null {
	return getNextSteps(report, currentSessionId, recommendationContext)[0] ?? null;
}

export function getNextSteps(
	report: SessionReport,
	currentSessionId: string,
	recommendationContext?: RecommendationContext
): NextStep[] {
	const instrument = getInstrument();
	const plan = recommendationContext?.plan ?? lickPractice.plan;
	return buildNextSteps({
		report,
		plan,
		recommendationContext,
		unlockedKeyCounts: Object.fromEntries(
			plan.filter((item) => item.kind !== 'trick').map((item) => [
				item.phraseId, getUnlockedKeyCount(lickPractice.progress, item.phraseId)
			])
		),
		sessionLog: loadLickPracticeSessions(),
		currentSessionId,
		formatKey: (key: PitchClass, mode: Mode): string => keyLabel(concertKeyToWritten(key, instrument), mode)
	});
}

/**
 * Thin wrapper around `selectInitialProgression` (in lick-practice-picker.ts)
 * that resolves the runtime dependencies — practice-tagged ids, full lick
 * library, current progress, session log, progression-tags lookup. The
 * algorithm itself lives in the pure helper so it can be unit-tested
 * without the runes runtime.
 */
export function pickInitialProgression(): ChordProgressionType {
	const allLicks = getAllLicks();
	const taggedIds = getEffectivePracticeLickIds(allLicks);
	if (taggedIds.size === 0) return DEFAULT_PROGRESSION;

	const candidates = allLicks.filter(l => taggedIds.has(l.id));
	return selectInitialProgression({
		candidates,
		progress: lickPractice.progress,
		sessionLog: loadLickPracticeSessions(),
		getProgressionTags
	});
}

/**
 * Resolve the starting tempo for a lick at session setup:
 *   - New lick (no practice history) → NEW_LICK_DEFAULT_TEMPO (60).
 *   - Known lick → the minimum stored tempo across its 12 keys.
 * Always clamped into the MIN_TEMPO / MAX_TEMPO range.
 */
export function resolveLickTempo(progress: LickPracticeProgress, phraseId: string): number {
	if (!hasLickProgress(progress, phraseId)) {
		return clampTempo(NEW_LICK_DEFAULT_TEMPO);
	}
	return clampTempo(getLickTempo(progress, phraseId));
}

/**
 * Cost one plan item on the session timeline: the bars its super phrase spans
 * plus the lead-in and score-hold bars around it, at the lick's own tempo and
 * time signature. Returns null when the lick can't be resolved (a plan item
 * pointing at a lick that has since been deleted) so the caller can skip it
 * rather than charge a guessed cost.
 */
function timingSpecForItem(item: LickPracticePlanItem): LickTimingSpec | null {
	const lick = resolveLickFor(item);
	if (!lick) return null;
	const lickBars = barsForItem(item, lick);
	return {
		audioBars: lickAudioBars({
			keyCount: item.keys.length,
			lickBars,
			mode: lickPractice.config.practiceMode,
			...leadSheetExtras(item.phraseId, lickUnlockRamp(lick, getInstrument()), item.keys)
		}),
		beatsPerBar: quarterBeatsPerBar(lick.timeSignature),
		tempo: resolveLickTempo(lickPractice.progress, item.phraseId)
	};
}

/**
 * How long a standard / Daily Practice plan will actually take, in seconds.
 *
 * This is THE session estimate: a standard session plays its plan once and
 * stops, so the plan — not `config.durationMinutes` — determines the length.
 * Costed with the same helpers the plan builders use to fill the budget, so
 * the number the user is shown and the number the planner budgets against can
 * never drift apart.
 *
 * Deep-practice and trick sessions are endless by design and have no
 * meaningful total; they don't call this.
 */
export function estimatePlanSeconds(plan: readonly LickPracticePlanItem[]): number {
	const specs: LickTimingSpec[] = [];
	for (const item of plan) {
		const spec = timingSpecForItem(item);
		if (spec) specs.push(spec);
	}
	return estimateSessionSeconds(specs);
}

/**
 * Compute a Focused-session plan sorted by least-recently-practiced, filling
 * the time budget. Pure with respect to session state (it reads config +
 * progress but writes nothing), so the setup screen can price a session
 * without starting one — see `previewSessionSeconds`.
 */
export function computeSessionPlan(): LickPracticePlanItem[] {
	const licks = getPracticeLicks();
	const progress = lickPractice.progress;
	const progressionType = lickPractice.config.progressionType;
	const enableSubstitutions = lickPractice.config.enableSubstitutions ?? false;

	const sorted = [...licks].sort((a, b) => {
		const aTime = getLickLastPracticed(progress, a.id);
		const bTime = getLickLastPracticed(progress, b.id);
		return aTime - bTime;
	});

	const totalSeconds = lickPractice.config.durationMinutes * 60;
	const plan: LickPracticePlanItem[] = [];
	let estimatedTime = 0;

	for (let i = 0; i < sorted.length; i++) {
		const lick = sorted[i];
		const tempo = resolveLickTempo(progress, lick.id);
		const unlockedCount = getUnlockedKeyCount(progress, lick.id);
		const ramp = lickUnlockRamp(lick, getInstrument());
		// Below the 12-key cap, ramp predictably from the lick's entry key in
		// key-signature order, so each session adds the easiest key left as
		// the player reads it. Once the lick has earned all 12 keys, hand off
		// to planLickKeys for staged variety (random starts, chromatic /
		// whole-tone orderings).
		const keys = unlockedCount < 12
			? planUnlockedKeys(ramp, unlockedCount)
			: planLickKeys({
					tempo,
					minBpm: NEW_LICK_DEFAULT_TEMPO,
					instrument: getInstrument()
				});
		// Cost the lick before appending, on the same model
		// `estimatePlanSeconds` reports to the user — see
		// lick-practice-duration.ts for the bar layout it mirrors. Costing
		// after the append (and gating only the NEXT iteration) is what used
		// to let one over-budget lick through.
		const lickSeconds = estimateLickSeconds({
			audioBars: lickAudioBars({
				keyCount: keys.length,
				lickBars: getLickBars(lick, progressionType, enableSubstitutions),
				mode: lickPractice.config.practiceMode,
				...leadSheetExtras(lick.id, ramp, keys)
			}),
			beatsPerBar: quarterBeatsPerBar(lick.timeSignature),
			tempo
		});
		// A lick that alone outruns the budget still gets planned when it would
		// otherwise leave the plan empty — an empty plan makes Start a no-op.
		if (plan.length > 0 && estimatedTime + lickSeconds > totalSeconds) break;

		plan.push({
			phraseId: lick.id,
			phraseName: lick.name,
			phraseNumber: plan.length + 1,
			category: lick.category,
			keys,
			progressionType
		});
		estimatedTime += lickSeconds;
	}

	return plan;
}

/** Build a Focused-session plan and install it as the active plan. */
export function buildSessionPlan(): void {
	lickPractice.plan = computeSessionPlan();
}

/** Start the practice session */
export function startSession(): void {
	if (lickPractice.progressLoading) return;
	// Defensive: clear single-lick state in case the user toggled into Focused
	// from a single-lick configuration. Mirrors startDailyPracticeSession.
	lickPractice.config.singleLickId = undefined;

	buildSessionPlan();
	if (lickPractice.plan.length === 0) return;

	lickPractice.plannedSeconds = estimatePlanSeconds(lickPractice.plan);
	lickPractice.mode = 'standard';
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.sessionUnlocks = {};
	lickPractice.startTime = Date.now();
	lickPractice.elapsedSeconds = 0;
	lickPractice.roundNumber = 0;
	lickPractice.masteredThisRound = [];
	lickPractice.roundHistory = [];

	const firstItem = lickPractice.plan[0];
	lickPractice.currentTempo = resolveLickTempo(lickPractice.progress, firstItem.phraseId);

	lickPractice.phase = 'count-in';
}

/**
 * Practice-tagged licks eligible for Daily Practice: every lick with at least
 * one `prog:*` tag, regardless of which progression. Stranded licks (no tags)
 * are excluded the same way they are from the standard session filter.
 */
export function getDailyPracticeLicks(): Phrase[] {
	const allLicks = getAllLicks();
	const taggedIds = getEffectivePracticeLickIds(allLicks);
	if (taggedIds.size === 0) return [];

	return allLicks.filter(
		(lick) => taggedIds.has(lick.id) && getProgressionTags(lick.id).length > 0
	);
}

/**
 * Build a Daily Practice plan: pool every eligible lick across all tagged
 * progressions, prioritize learning licks (<12 unlocked keys), then sort
 * least-recently-practiced within each group. Assign each lick its
 * least-recently-practiced compatible progression and greedily fill the
 * duration budget. Mirrors `buildSessionPlan` but rotates progressions
 * across the lick set instead of pinning to a single one.
 *
 * Pure with respect to session state, so the setup screen can price a Daily
 * session without starting one — see `previewSessionSeconds`.
 */
export function computeDailyPracticePlan(): LickPracticePlanItem[] {
	const licks = getDailyPracticeLicks();
	const progress = lickPractice.progress;
	const enableSubstitutions = lickPractice.config.enableSubstitutions ?? false;
	const sessionLog = loadLickPracticeSessions();

	const sorted = [...licks].sort((a, b) => {
		const aLearning = getUnlockedKeyCount(progress, a.id) < 12;
		const bLearning = getUnlockedKeyCount(progress, b.id) < 12;
		if (aLearning !== bLearning) return aLearning ? -1 : 1;
		const aTime = getLickLastPracticed(progress, a.id);
		const bTime = getLickLastPracticed(progress, b.id);
		return aTime - bTime;
	});

	const totalSeconds = lickPractice.config.durationMinutes * 60;
	const plan: LickPracticePlanItem[] = [];
	let estimatedTime = 0;

	for (let i = 0; i < sorted.length; i++) {
		const lick = sorted[i];
		const progressionType = pickProgressionForLick({
			lickId: lick.id,
			lick,
			progressionTags: getProgressionTags(lick.id),
			sessionLog
		});
		// Defensive: `getDailyPracticeLicks` already filters out stranded licks,
		// but if the tag store drifts mid-build (e.g. another tab clears tags)
		// the picker can still return null. Skip the lick rather than crash.
		if (!progressionType) continue;

		const tempo = resolveLickTempo(progress, lick.id);
		const unlockedCount = getUnlockedKeyCount(progress, lick.id);
		const ramp = lickUnlockRamp(lick, getInstrument());
		const keys = unlockedCount < 12
			? planUnlockedKeys(ramp, unlockedCount)
			: planLickKeys({
					tempo,
					minBpm: NEW_LICK_DEFAULT_TEMPO,
					instrument: getInstrument()
				});

		// Cost the lick *before* appending so the plan never overshoots the
		// configured duration budget by an extra lick, on the same model
		// `estimatePlanSeconds` reports to the user (lick-practice-duration.ts).
		const lickSeconds = estimateLickSeconds({
			audioBars: lickAudioBars({
				keyCount: keys.length,
				lickBars: getLickBars(lick, progressionType, enableSubstitutions),
				mode: lickPractice.config.practiceMode,
				...leadSheetExtras(lick.id, ramp, keys)
			}),
			beatsPerBar: quarterBeatsPerBar(lick.timeSignature),
			tempo
		});
		// A lick that alone outruns the budget still gets planned when it would
		// otherwise leave the plan empty — an empty plan makes Start a no-op.
		if (plan.length > 0 && estimatedTime + lickSeconds > totalSeconds) break;

		plan.push({
			phraseId: lick.id,
			phraseName: lick.name,
			phraseNumber: plan.length + 1,
			category: lick.category,
			keys,
			progressionType
		});
		estimatedTime += lickSeconds;
	}

	return plan;
}

/** Build a Daily Practice plan and install it as the active plan. */
export function buildDailyPracticePlan(): void {
	lickPractice.plan = computeDailyPracticePlan();
}

/**
 * Preview what a session of `config.sessionType` would cost right now, without
 * touching session state: the licks that would actually be planned and how
 * long playing them takes. The setup screen shows this instead of the duration
 * knob, because the plan is normally capped by how many licks the user has
 * tagged rather than by the budget — a 13-lick book runs ~7 minutes however
 * high the knob is set.
 *
 * Only meaningful for the two multi-lick session types; deep practice and
 * trick drills are endless and return zero.
 */
export function previewSessionSeconds(): { lickCount: number; seconds: number } {
	const sessionType = lickPractice.config.sessionType;
	if (sessionType !== 'daily' && sessionType !== 'focused') {
		return { lickCount: 0, seconds: 0 };
	}
	const plan = sessionType === 'daily' ? computeDailyPracticePlan() : computeSessionPlan();
	return { lickCount: plan.length, seconds: estimatePlanSeconds(plan) };
}

/**
 * Start a Daily Practice session: rotates across every progression the user
 * has tagged licks for, filling the configured time budget. Otherwise
 * identical to `startSession` — same playback, same scoring, same unlock
 * gate. The user's selected `progressionType` on the setup page is ignored
 * for plan construction (each plan item carries its own).
 */
export function startDailyPracticeSession(): void {
	if (lickPractice.progressLoading) return;
	// Defensive: clear single-lick state in case the user toggled into Daily
	// Practice from a single-lick configuration.
	lickPractice.config.singleLickId = undefined;

	buildDailyPracticePlan();
	if (lickPractice.plan.length === 0) return;

	lickPractice.plannedSeconds = estimatePlanSeconds(lickPractice.plan);
	lickPractice.mode = 'standard';
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.sessionUnlocks = {};
	lickPractice.startTime = Date.now();
	lickPractice.elapsedSeconds = 0;
	lickPractice.roundNumber = 0;
	lickPractice.masteredThisRound = [];
	lickPractice.roundHistory = [];

	const firstItem = lickPractice.plan[0];
	lickPractice.currentTempo = resolveLickTempo(lickPractice.progress, firstItem.phraseId);

	lickPractice.phase = 'count-in';
}

/**
 * Circle-of-4ths rotation starting at the ramp's entry key, restricted to
 * the lick's per-lick unlocked-key set (the same `planUnlockedKeys` ramp
 * Standard mode uses). Used by single-lick Deep Practice so a brand-new lick starts at its
 * entry key only and grows as the per-lick unlock count bumps — Deep Practice
 * used to draw from the global tonality unlock pool, which gave new licks
 * unearned keys.
 *
 * Falls back to the full circle if the filter would yield an empty set
 * (defensive — `entryKey` is always in the unlocked set, so this only
 * triggers if `planUnlockedKeys` is somehow malformed).
 */
function unlockedCircleFrom(ramp: UnlockRamp, unlockedCount: number): PitchClass[] {
	const unlocked = new Set(planUnlockedKeys(ramp, unlockedCount));
	const filtered = circleOfFourthsFrom(ramp.entryKey).filter(k => unlocked.has(k));
	return filtered.length > 0 ? filtered : circleOfFourthsFrom(ramp.entryKey);
}

/**
 * Choose the chord progression a single-lick Deep Practice session plays the
 * lick over. Unlike the rest of the setup flow, Deep Practice targets one
 * user-chosen lick, so the progression must be derived from *that* lick — not
 * inherited from `config.progressionType`, which `pickInitialProgression`
 * selected for the most-neglected lick and which may be harmonically
 * incompatible (e.g. a minor progression under a `major-chord` lick).
 *
 * Resolution order, each step guaranteeing compatibility with the lick:
 *   1. The lick's own `prog:*` tags, least-recently-practiced first — mirrors
 *      Daily Practice's `pickProgressionForLick`. Auto-seeded tags already
 *      track the lick's category, so a Major lick resolves to a major
 *      progression; an explicit cross-progression tag is honoured as intent.
 *   2. Category-compatible progressions, when the lick carries no `prog:*`
 *      tag at all (e.g. a library lick the user never configured).
 *   3. `DEFAULT_PROGRESSION`, only if the category maps to no progression.
 */
function resolveSingleLickProgression(lick: Phrase): ChordProgressionType {
	const tagged = pickProgressionForLick({
		lickId: lick.id,
		lick,
		progressionTags: getProgressionTags(lick.id),
		sessionLog: loadLickPracticeSessions()
	});
	if (tagged) return tagged;

	const compatible = getProgressionsForLick(lick);
	return compatible[0] ?? DEFAULT_PROGRESSION;
}

/**
 * Start a single-lick deep-practice session: cycle the chosen lick through
 * its per-lick unlocked keys (in circle-of-4ths order from the lick's home
 * key), drop keys at score ≥ 0.95, bump tempo by `tempoBumpPercent` once the
 * set is cleared, and repeat until the user ends the session.
 *
 * The session has no time budget — `durationMinutes` is ignored. Mastery
 * does NOT persist between sessions (each visit re-starts with the unlocked
 * set). Refills re-read the per-lick unlock count, so any unlocks earned in
 * a Standard-mode session between rounds join on the next cycle.
 *
 * **The tempo ramp is session-local and deliberately unpersisted.** The
 * session opens `DEEP_PRACTICE_START_DISCOUNT` below the lick's stored tempo
 * and climbs from there, but nothing here writes that tempo back to
 * `LickPracticeKeyProgress.currentTempo` — see the guard in
 * `recordKeyAttempt` and the lick branch of `advanceSingleLickRound`. Deep
 * practice is one lick with a demo and a worst-first rotation; Daily
 * Practice is a dozen licks cold. Letting the drill's ramp set the daily
 * tempo hands the user a materially harder exercise than the one their
 * progress was graded on.
 *
 * With `options.focusKey` (the report's weak-key recommendation) the session
 * runs the **focus ramp** instead: that key alone, `focusStartTempo` under
 * the saved tempo, staircased back up to it, then the other keys re-admitted
 * one per clear — see `FocusRamp`. A focus key the lick hasn't unlocked is
 * ignored and the ordinary start runs.
 */
export interface SingleLickSessionOptions {
	/**
	 * Percent added per cleared rotation (and the focus staircase's step
	 * size). Omitted → the setup knob (`config.tempoBumpPercent`), else
	 * `DEFAULT_TEMPO_BUMP_PERCENT` — so a caller that doesn't know about the
	 * knob doesn't reset it.
	 */
	tempoBumpPercent?: number;
	/** Open on this key alone and run the focus ramp. */
	focusKey?: PitchClass;
}

/**
 * Open a Deep Practice session on one lick: its currently-unlocked keys in
 * circle-of-4ths order from the entry key (`unlockedCircleFrom`), sorted
 * worst-first, at a tempo eased in below the lick's saved one — or, with a
 * `focusKey`, that key alone behind a focus ramp. Returns false while saved
 * progress is still loading or the lick cannot be resolved.
 */
export function startSingleLickSession(
	lickOrId: string | Phrase,
	options: SingleLickSessionOptions = {}
): boolean {
	if (lickPractice.progressLoading) return false;
	const lick = typeof lickOrId === 'string' ? getLickById(lickOrId) : lickOrId;
	if (!lick) return false;

	lickPractice.config.singleLickId = lick.id;
	lickPractice.config.tempoBumpPercent =
		options.tempoBumpPercent ??
		lickPractice.config.tempoBumpPercent ??
		DEFAULT_TEMPO_BUMP_PERCENT;

	// Deep Practice drills one chosen lick, so the backing progression must be
	// derived from that lick rather than inherited from `config.progressionType`
	// (which was picked for the most-neglected lick and may be incompatible —
	// e.g. a minor progression under a Major lick).
	const progressionType = resolveSingleLickProgression(lick);

	const unlockedCount = getUnlockedKeyCount(lickPractice.progress, lick.id);
	const circle = unlockedCircleFrom(lickUnlockRamp(lick, getInstrument()), unlockedCount);
	const rollingFor = (k: PitchClass) => getRollingScore(lickPractice.progress, lick.id, k);
	const savedTempo = resolveLickTempo(lickPractice.progress, lick.id);
	// The focus ramp opens on ONE key (the other unlocked keys queue up
	// worst-first behind it); everything else opens on the whole circle.
	const ramp = options.focusKey
		? planFocusRamp(circle, options.focusKey, savedTempo, rollingFor)
		: null;
	lickPractice.plan = [
		{
			phraseId: lick.id,
			phraseName: lick.name,
			phraseNumber: 1,
			category: lick.category,
			// Worst-first from the persisted rolling scores, so keys[0] — the
			// key the demo plays and the user answers first — is the one the
			// user struggles with most. No rolling data → stable circle order.
			keys: ramp ? [ramp.focusKey] : sortKeysWorstFirst(circle, rollingFor),
			progressionType,
			// Persist the resolved Phrase so the helpers below survive a
			// `getLickById` miss for user/community licks not (yet) indexed
			// in the global library.
			phrase: lick
		}
	];

	lickPractice.plannedSeconds = 0;
	lickPractice.mode = 'single-lick';
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.sessionUnlocks = {};
	lickPractice.startTime = Date.now();
	lickPractice.elapsedSeconds = 0;
	lickPractice.roundNumber = 1;
	lickPractice.masteredThisRound = [];
	lickPractice.roundHistory = [];
	// First cycle always demos (a session-start reminder of the lick), even
	// when every key is already proficient.
	lickPractice.demoNextCycle = true;
	lickPractice.latestKeyResults = {};
	// The ring's anchor is the full circle either way: in a focus ramp the
	// not-yet-admitted keys sit as empty dots, which is the picture.
	lickPractice.sessionKeys = circle;
	lickPractice.ramp = ramp;
	// Ease in below the stored tempo. Applied HERE and not inside
	// `resolveLickTempo`, which every other session type also calls — a
	// discount buried in the shared resolver would quietly slow Daily too.
	lickPractice.currentTempo = ramp
		? focusStartTempo(savedTempo)
		: deepPracticeStartTempo(savedTempo);

	lickPractice.phase = 'count-in';
	return true;
}

/**
 * Stable progress identity shared by setup and the session. Single-chord
 * drills retain their exact catalog keys. Multi-chord drills use a separate
 * `trick-progression:<bed>:<variant>` namespace in the existing trick store,
 * so passes, tempo and key unlocks persist without earning family mastery.
 * The canonical parameters prevent remembered chord-family settings from
 * splitting the same progression exercise into several progress records.
 */
export function trickPracticeProgressKey(
	trick: Trick,
	parameters: TrickParameters,
	requestedBed?: ChordProgressionType
): string {
	const bed = resolveTrickPracticeBed(trick, parameters, requestedBed);
	const normalized = normalizeTrickPracticeParameters(trick, parameters, bed);
	const variantKey = trickVariantKey(trick.id, normalized);
	return PROGRESSION_TEMPLATES[bed].harmony.length > 1
		? `trick-progression:${bed}:${variantKey}`
		: variantKey;
}

/** Catalog names stay familiar; custom practice uses the setup's human labels. */
export function trickPracticeLabel(trick: Trick, parameters: TrickParameters): string {
	const catalogLabel = getVariantByKey(trickVariantKey(trick.id, parameters))?.label;
	if (catalogLabel) return catalogLabel;
	return trick.parameters
		.flatMap((parameter) => {
			const value = parameters[parameter.name];
			if (value === undefined) return [];
			const label = parameter.valueLabels?.[value] ?? value.replaceAll('-', ' ');
			if (parameter.name === 'noteCount') {
				return [`${label} approach ${value === '1' ? 'note' : 'notes'}`];
			}
			if (parameter.name === 'targetTone') return [`Target ${label.toLowerCase()}`];
			return [label];
		})
		.join(' · ');
}

/**
 * Start a trick drill session: one melodic-device variant (from
 * `config.trickId` + `config.trickParameters`) cycled through its unlocked
 * keys, reusing the whole single-lick round loop (mastery at ≥ 0.95,
 * refill + tempo bump when the rotation clears).
 *
 * The plan item's `phraseId` is its stable practice-progress key. Its
 * generated example uses concert C and either the device's preferred vamp
 * or an explicitly selected progression. Progression figures already carry
 * their complete harmony and pickup, so they transpose as one phrase. The KEY
 * ROTATION anchors elsewhere: at `trickEntryKey`, the player's written C in
 * concert pitch, so the drill starts on the key the player reads as C and
 * grows outward exactly like a lick entered in written C (a lick's anchor is
 * its stored concert `key`; tricks have none, so it is derived here). All progress reads/writes go to the TRICK store
 * (recordKeyAttempt / advanceSingleLickRound branch on `kind`); tricks never
 * touch `lickPractice.progress`.
 *
 * Returns false when the config is incomplete, the trick is unknown, or
 * example generation fails for the C context.
 */
export function startTrickSession(): boolean {
	const { trickId, trickParameters: selectedParameters, trickProgressionType } = lickPractice.config;
	if (!trickId || !selectedParameters) return false;
	const trick = getTrickById(trickId);
	if (!trick) return false;
	const trickParameters = normalizeTrickPracticeParameters(trick, selectedParameters, trickProgressionType);

	// Defensive: clear single-lick state in case the user toggled into Tricks
	// from a deep-practice configuration. Mirrors the other start functions.
	lickPractice.config.singleLickId = undefined;

	const progressKey = trickPracticeProgressKey(trick, trickParameters, trickProgressionType);
	const tempo = clampTempo(getTrickTempo(loadTrickPracticeProgress(), progressKey));

	// Explicit supported beds override the device default. Other tricks keep
	// their own family bed even if the setup retains an enclosure selection.
	const progressionType = resolveTrickPracticeBed(trick, trickParameters, trickProgressionType);

	// Share the tonic-C context with setup previews so the expected formula
	// and the backing track use the same chords and scale choices.
	const cContext: TrickContext = trickContextFor(trick, trickParameters, 'C', tempo, progressionType);

	const phrase = trick.generateExample(trickParameters, {
		...cContext,
		exampleStyle: exampleStyleForRound(trick, 1)
	});
	if (!phrase) return false;
	lickPractice.config.trickParameters = trickParameters;

	const variantLabel = trickPracticeLabel(trick, trickParameters);

	const trickCircle = unlockedCircleFrom(
		trickUnlockRamp(getInstrument()),
		getTrickUnlockedKeyCount(progressKey)
	);
	lickPractice.plan = [
		{
			kind: 'trick',
			// Progression drills persist independently of single-chord mastery.
			// Both kinds of practice key miss the lick library by design.
			phraseId: progressKey,
			phraseName: `${trick.name} · ${variantLabel}`,
			phraseNumber: 1,
			category: trick.category,
			keys: trickCircle,
			progressionType,
			phrase,
			trickId,
			trickParameters,
			trickContext: cContext
		}
	];

	lickPractice.plannedSeconds = 0;
	lickPractice.mode = 'single-lick';
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.sessionUnlocks = {};
	lickPractice.startTime = Date.now();
	lickPractice.elapsedSeconds = 0;
	lickPractice.roundNumber = 1;
	lickPractice.masteredThisRound = [];
	lickPractice.roundHistory = [];
	// First cycle always demos — the session's one ear reference for the
	// figure. Later cycles demo only when the round's example style is new
	// to the session (see the trick branch of advanceSingleLickRound).
	lickPractice.demoNextCycle = true;
	lickPractice.latestKeyResults = {};
	lickPractice.sessionKeys = trickCircle;
	lickPractice.ramp = null;
	lickPractice.currentTempo = tempo;

	lickPractice.phase = 'count-in';
	return true;
}

/** Get the current plan item */
export function getCurrentPlanItem(): LickPracticePlanItem | null {
	return lickPractice.plan[lickPractice.currentLickIndex] ?? null;
}

/**
 * Progression in play right now. Daily Practice sessions mix progressions
 * across plan items, so the UI (header label, substitution detection, chord
 * chart) must read from the active plan item rather than `config.progressionType`,
 * which only reflects the user's setup-page selection for standard sessions.
 * Falls back to the config value when no plan is loaded yet (e.g. setup phase).
 */
export function getCurrentProgressionType(): ChordProgressionType {
	return getCurrentPlanItem()?.progressionType ?? lickPractice.config.progressionType;
}

/**
 * Resolve the underlying Phrase for a plan item, preferring the live library
 * lookup so curated edits propagate, and falling back to the Phrase persisted
 * on the item at plan-build time. The fallback matters for user/community
 * licks that may not be in `getAllLicks()` when a helper runs.
 */
function resolveLickFor(item: LickPracticePlanItem): Phrase | undefined {
	return getLickById(item.phraseId) ?? item.phrase;
}

/**
 * The unlock ramp a plan item grows along: a trick's written-C anchor, or
 * the lick's own key, mode and the player's instrument. A lick that can no
 * longer be resolved (deleted mid-plan) ramps from its first planned key —
 * its entry key — read as major.
 */
function rampForItem(item: LickPracticePlanItem): UnlockRamp {
	if (item.kind === 'trick') return trickUnlockRamp(getInstrument());
	const lick = resolveLickFor(item);
	return lick
		? lickUnlockRamp(lick, getInstrument())
		: { entryKey: item.keys[0] ?? 'C', mode: 'major', instrument: getInstrument() };
}

/** The generated progression figure already includes its pickup and harmony. */
function hasTrickProgression(item: LickPracticePlanItem): boolean {
	return item.kind === 'trick' && !!item.trickContext?.harmony?.length;
}

/** Keep full progression figures at their generated span; align ordinary licks to their bed. */
function barsForItem(item: LickPracticePlanItem, phrase: Phrase): number {
	return hasTrickProgression(item)
		? phrase.difficulty.lengthBars
		: getLickBars(phrase, item.progressionType, lickPractice.config.enableSubstitutions ?? false);
}

/** Get the current key being practiced */
export function getCurrentKey(): PitchClass | null {
	const item = getCurrentPlanItem();
	if (!item) return null;
	return item.keys[lickPractice.currentKeyIndex] ?? null;
}

/**
 * Get the current phrase: the lick transposed to the current key, with
 * the progression template's harmony substituted in (transposed to the key).
 * This way the chord chart, backing track, and scored phrase all agree.
 */
export function getCurrentPhrase(): Phrase | null {
	const item = getCurrentPlanItem();
	const key = getCurrentKey();
	if (!item || !key) return null;
	return buildPhraseFor(item, key);
}

/**
 * Pure variant of getCurrentPhrase that takes explicit indices instead
 * of reading currentLickIndex/currentKeyIndex.  Use this when scoring
 * a key that has just finished — the "current" indices may have already
 * advanced to the next key by the time scoring runs.
 */
export function getPhraseFor(lickIdx: number, keyIdx: number): Phrase | null {
	const item = lickPractice.plan[lickIdx];
	if (!item) return null;
	const key = item.keys[keyIdx];
	if (!key) return null;
	return buildPhraseFor(item, key);
}

/** Get the transposed harmony for the current key (for ChordChart). Includes
 *  the per-lick tail extension if the current lick stretches the cycle. */
export function getCurrentHarmony(): HarmonicSegment[] {
	const key = getCurrentKey();
	if (!key) return [];
	const item = getCurrentPlanItem();
	if (item && hasTrickProgression(item)) return buildPhraseFor(item, key)?.harmony ?? [];
	const itemProgression = item?.progressionType ?? lickPractice.config.progressionType;
	const lick = item ? resolveLickFor(item) : undefined;
	if (!lick) {
		const template = PROGRESSION_TEMPLATES[itemProgression];
		return transposeProgression(template.harmony, key);
	}
	return harmonyForLick(
		lick,
		key,
		itemProgression,
		lickPractice.config.enableSubstitutions ?? false
	);
}

/**
 * Build the transposed phrase + harmony for a given lick/key combo.
 * Shared by getCurrentPhrase and the lookahead accessors so they all
 * transpose identically.
 *
 * If the lick's category has an alignment offset configured for the given
 * progression (e.g. a 2-bar V-I lick inside a 4-bar ii-V-I long), every
 * melody note is shifted by that offset so it lands on the matching bar of
 * the parent progression. Lick harmony comes from the progression template.
 * A progression-aware trick instead supplies a complete figure whose notes
 * and harmony must stay aligned, including its generated pickup bar.
 *
 * The progression comes from the passed plan item rather than config.
 * Daily Practice sessions assign
 * each lick its own progression, so it can change from one plan item to the
 * next within a single session.
 */
function buildPhraseFor(item: LickPracticePlanItem, key: PitchClass): Phrase | null {
	const baseLick = resolveLickFor(item);
	if (!baseLick) return null;
	const progressionType = item.progressionType;
	const instrument = getInstrument();
	if (hasTrickProgression(item) && item.trickContext) {
		// This is a complete ii–V–I figure, not a chord-quality lick that
		// should be moved to just one compatible chord of the template.
		return {
			...transposeLick(baseLick, key, instrument.concertRangeLow, getEffectiveHighestNote(), instrument.transpositionSemitones),
			key,
			mode: progressionMode(progressionType),
			// transposeLick preserves literal chord symbols. Rebuild those
			// along with every harmonic root for the practiced key.
			harmony: transposeTrickContext({ ...item.trickContext, harmony: baseLick.harmony }, key).harmony!
		};
	}

	// The ONE placement rule, shared with the lick detail page's chart
	// (`lick-practice-phrase.ts`): a chord-quality lick is rooted on its slot
	// chord (a Cm7 lick on the ii of an F ii-V-I plays in G, not F), the
	// melody is aligned into the cycle with its pickup pulled back, the
	// template's chords replace the lick's own, and the phrase reads in the
	// PROGRESSION's key and mode (a D-minor ii-V-i prints K:Dm even for a
	// major lick drilled over it).
	return placeLickInProgression(baseLick, key, progressionType, {
		enableSubstitutions: lickPractice.config.enableSubstitutions ?? false,
		rangeLow: instrument.concertRangeLow,
		rangeHigh: getEffectiveHighestNote(),
		transposition: instrument.transpositionSemitones
	});
}

/**
 * Return the nth planned key (lookahead by `offset`) from the current
 * position, crossing lick boundaries as needed. Returns null when past
 * the end of the plan.
 */
export function getPlannedKey(offset: number): PlannedKey | null {
	let lickIdx = lickPractice.currentLickIndex;
	let keyIdx = lickPractice.currentKeyIndex + offset;

	while (lickIdx < lickPractice.plan.length) {
		const item = lickPractice.plan[lickIdx];
		if (keyIdx < item.keys.length) {
			const key = item.keys[keyIdx];
			const phrase = buildPhraseFor(item, key);
			if (!phrase) return null;
			return {
				lickIndex: lickIdx,
				keyIndex: keyIdx,
				key,
				phrase,
				harmony: phrase.harmony,
				lickName: item.phraseName,
				lickId: item.phraseId,
				reveal: revealFor(item, key),
				passes: passesFor(item, key)
			};
		}
		keyIdx -= item.keys.length;
		lickIdx++;
	}
	return null;
}

/**
 * Return all planned keys for a given lick — used by the continuous-scroll
 * preview to render the entire lick's chord charts as a tall stack that
 * the scroll animation glides through.
 */
export function getPlannedKeysForLick(lickIdx: number): PlannedKey[] {
	const item = lickPractice.plan[lickIdx];
	if (!item) return [];

	const result: PlannedKey[] = [];
	for (let i = 0; i < item.keys.length; i++) {
		const key = item.keys[i];
		const phrase = buildPhraseFor(item, key);
		if (!phrase) continue;
		result.push({
			lickIndex: lickIdx,
			keyIndex: i,
			key,
			phrase,
			harmony: phrase.harmony,
			lickName: item.phraseName,
			lickId: item.phraseId,
			reveal: revealFor(item, key),
			passes: passesFor(item, key),
			cycleEntry: getDeepCycleEntry(lickIdx, key),
			tempo: focusRowTempo(key),
			cycle: lickPractice.roundNumber
		});
	}
	return result;
}

/**
 * Is the next cycle a focus-ramp take in continuous mode? Those join on the
 * downbeat with no bar, the stack draws the takes still to come under them,
 * and a take of the same key scrolls in like a new key.
 */
export function isFocusTake(): boolean {
	return lickPractice.mode === 'single-lick' &&
		lickPractice.config.practiceMode === 'continuous' &&
		lickPractice.ramp?.phase === 'focus';
}

/**
 * The tempo tag for a row of `key`: the session tempo on the focus key while
 * the header reads "Focus" — the staircase, and the once-more repeat that
 * follows its target clear. Continuous mode only; undefined everywhere else.
 */
function focusRowTempo(key: PitchClass): number | undefined {
	const ramp = lickPractice.ramp;
	if (lickPractice.mode !== 'single-lick' || lickPractice.config.practiceMode !== 'continuous') return undefined;
	if (!ramp || key !== ramp.focusKey) return undefined;
	const focusing = ramp.phase === 'focus' || (ramp.phase === 'handoff' && ramp.admitted.length === 1);
	return focusing ? lickPractice.currentTempo : undefined;
}

/**
 * The focus takes still to come if every one clears, drawn under the current
 * take while the ramp climbs: one row per `projectFocusTempos` step, each
 * tagged with its tempo and shown as chords. A sheet triple commits to a
 * memory turn regardless of its score; later projected clears stay on
 * chords too. Rescue after a memory miss still gets its preparation bar.
 * Display only, like the handoff preview: no
 * audio, no recording window, re-projected at every boundary from the take
 * just scored.
 *
 * Never empty: a focus take joins on the downbeat on the strength of this
 * row being on screen. At the target the climb is done, but the focus key
 * still comes next at that tempo — the once-more after a clear, another try
 * after a miss — so that one row is drawn. An empty stack under a missed
 * target take let the next take appear on the downbeat it had to be played
 * on (Andy, 2026-10-25).
 */
export function getFocusProjectionRows(lickIdx: number): PlannedKey[] {
	const ramp = lickPractice.ramp;
	const item = lickPractice.plan[lickIdx];
	if (!isFocusTake() || !ramp || !item || item.kind === 'trick') return [];
	const key = ramp.focusKey;
	if (item.keys[0] !== key) return [];
	const phrase = buildPhraseFor(item, key);
	if (!phrase) return [];
	const climb = projectFocusTempos(
		lickPractice.currentTempo,
		ramp.targetTempo,
		lickPractice.config.tempoBumpPercent ?? DEFAULT_TEMPO_BUMP_PERCENT
	);
	const tempos = climb.length > 0 ? climb : [lickPractice.currentTempo];
	return tempos.map((tempo, i) => ({
		lickIndex: lickIdx,
		keyIndex: item.keys.length + i,
		key,
		phrase,
		harmony: phrase.harmony,
		lickName: item.phraseName,
		lickId: item.phraseId,
		reveal: false,
		passes: 1,
		tempo,
		cycle: lickPractice.roundNumber + 1 + i
	}));
}

/** The promised next-cycle chart; display only, never part of this cycle's audio/windows. */
export function getHandoffPreviewKey(lickIdx: number): PlannedKey | null {
	const ramp = lickPractice.ramp;
	const item = lickPractice.plan[lickIdx];
	if (lickPractice.mode !== 'single-lick' || ramp?.phase !== 'handoff' || !item) return null;
	const key = ramp.queue[0];
	if (!key) return null;
	const phrase = buildPhraseFor(item, key);
	if (!phrase) return null;
	return {
		lickIndex: lickIdx, keyIndex: item.keys.length, key, phrase,
		harmony: phrase.harmony, lickName: item.phraseName, lickId: item.phraseId,
		reveal: revealFor(item, key), passes: 1
	};
}

/**
 * Reveal decisions, keyed by the rotation array they were taken for. A
 * rotation (`item.keys`) is REPLACED — never mutated — whenever it is rebuilt
 * (plan build, worst-first re-sort, mastered-key drop, refill, ramp
 * admission), so decisions live exactly one cycle: `recordKeyAttempt` writes
 * the rolling score before the key advances, and a getter that re-read live
 * progress would flip a row's notation — and its height — while the stack is
 * on screen. Session-local; nothing to reset, the arrays are garbage-collected
 * with the plan.
 */
const revealDecisions = new WeakMap<readonly PitchClass[], Map<PitchClass, boolean>>();

/** A resolved cycle entrance, frozen with the rotation until its audible start. */
export interface DeepCycleEntry {
	repeat: boolean;
	fromMemory: boolean;
	/** Only a changed tempo needs an extra cue. */
	tempo?: number;
	/** Embedded preparation; ordinary Deep already has a turnaround bar. */
	prepareBars: number;
}

const cycleEntries = new WeakMap<readonly PitchClass[], Map<PitchClass, DeepCycleEntry>>();
type PlayedTurn = Pick<PlannedKey, 'reveal' | 'passes'>;
const lastPlayedTurns = new WeakMap<LickPracticePlanItem, Map<PitchClass, PlayedTurn>>();

/** A completed sheet triple commits the key's next turn to memory, even after a miss. */
function owesMemoryTurn(item: LickPracticePlanItem, key: PitchClass): boolean {
	return lickPractice.mode === 'single-lick' && lickPractice.config.practiceMode === 'continuous' &&
		lastPlayedTurns.get(item)?.get(key)?.passes === LEAD_SHEET_PASSES;
}

/** Snapshot for the chart; null outside lick Deep Practice. */
export function getDeepCycleEntry(lickIdx: number, key?: PitchClass): DeepCycleEntry | null {
	const item = lickPractice.plan[lickIdx];
	if (lickPractice.mode !== 'single-lick' || !item || item.kind === 'trick') return null;
	return cycleEntries.get(item.keys)?.get(key ?? item.keys[0]) ?? { repeat: false, fromMemory: false, prepareBars: 0 };
}

/**
 * The reveal rule applied to one lick's key list — the single place
 * `shouldRevealNotation` is fed from progress: the lick's own unlock ramp
 * is passed in, the unlock count is read ONCE per call (it parses storage),
 * and each key's persisted rolling score is looked up. Shared by the
 * per-rotation decisions below and the plan-time cost model, so the session
 * and its estimate can never disagree about which key reveals.
 */
function decideReveals(
	phraseId: string,
	ramp: UnlockRamp,
	keys: readonly PitchClass[]
): Map<PitchClass, boolean> {
	const unlockedCount = getUnlockedKeyCount(lickPractice.progress, phraseId);
	const decisions = new Map<PitchClass, boolean>();
	for (const key of keys) {
		decisions.set(
			key,
			shouldRevealNotation({
				key,
				ramp,
				unlockedCount,
				rolling: getRollingScore(lickPractice.progress, phraseId, key)
			})
		);
	}
	return decisions;
}

/** Use the same next-turn notation for the queued preview and the scheduled retry. */
function deepReveal(
	key: PitchClass, baseline: boolean, owesMemory: boolean, attempts: readonly LickPracticeKeyResult[]
): boolean {
	if (owesMemory) return false;
	const keyAttempts = attempts.filter((attempt) => attempt.key === key);
	// A successful final turn earns memory playing next time, even when
	// older scores still depress the EWMA. Only fresh difficulty after
	// that success may restore support; rehearsal scores never enter here.
	const lastClear = keyAttempts.findLastIndex((attempt) => attempt.score >= MASTERY_THRESHOLD);
	const recent = keyAttempts.slice(lastClear + 1);
	const latestTwo = recent.slice(-2);
	// Bound memory retries even when scores plateau above the early
	// rescue thresholds; a near-miss counts for less, never for nothing.
	// A triple always yields one memory turn before these thresholds can
	// restore support.
	const misses = recent.reduce(
		(sum, attempt) => sum + (attempt.score >= KEY_PROFICIENT_THRESHOLD ? DEEP_NEAR_MISS_WEIGHT : 1), 0
	);
	const struggling = misses >= DEEP_RESCUE_MISSES || (latestTwo.length === 1
		? latestTwo[0].score < 0.5
		: latestTwo.length === 2 && (latestTwo[0].score + latestTwo[1].score) / 2 < 0.7);
	return lastClear >= 0 || struggling ? struggling : baseline;
}

/** During the focus staircase and its promised handoff the ramp owns the next key. */
export function usesDeepRetryQueue(): boolean {
	const phase = lickPractice.ramp?.phase;
	const item = getCurrentPlanItem();
	return !!item && lickPractice.mode === 'single-lick' && item.kind !== 'trick' &&
		phase !== 'focus' && phase !== 'handoff';
}

/** The just-scored row goes behind every waiting key, with its next turn's notation. */
export function queuedRetryRow(row: PlannedKey): PlannedKey | null {
	if (!usesDeepRetryQueue() || lickPractice.masteredThisRound.includes(row.key)) return null;
	const item = lickPractice.plan[row.lickIndex];
	const lick = resolveLickFor(item);
	if (!lick) return null;
	const baseline = decideReveals(item.phraseId, lickUnlockRamp(lick, getInstrument()), [row.key]);
	const reveal = deepReveal(
		row.key, baseline.get(row.key) ?? false, row.passes === LEAD_SHEET_PASSES,
		lickPractice.allAttempts.flat().concat(lickPractice.keyResults)
	);
	return {
		...row,
		reveal,
		passes: reveal && lickPractice.config.practiceMode === 'continuous' ? LEAD_SHEET_PASSES : 1,
		cycle: lickPractice.roundNumber + 1,
		cycleEntry: null
	};
}

/**
 * The rotation's reveal decisions, taken the first time the rotation is
 * asked about and held until it is replaced. A trick's regenerated figure is
 * drilled for fluency, not read, so trick rows never reveal; a lick that can
 * no longer be resolved (deleted mid-plan) has no unlock ramp and never
 * reveals either.
 */
function revealDecisionsFor(item: LickPracticePlanItem): Map<PitchClass, boolean> {
	let decisions = revealDecisions.get(item.keys);
	if (decisions) return decisions;
	const lick = item.kind === 'trick' ? undefined : resolveLickFor(item);
	const ramp = lick ? lickUnlockRamp(lick, getInstrument()) : undefined;
	// Freeze the promised preview with the current stack too. It remains
	// display-only; including its reveal decision creates no audio window.
	const previewKey = lickPractice.mode === 'single-lick' && lickPractice.ramp?.phase === 'handoff'
		? lickPractice.ramp.queue[0] : undefined;
	const keys = previewKey ? [...item.keys, previewKey] : item.keys;
	decisions = ramp ? decideReveals(item.phraseId, ramp, keys) : new Map();
	// Deep practice can revisit an unfamiliar older key, including after all
	// twelve have unlocked. Recent attempts must override the unlock gate.
	// Only completed, scored turns count; rehearsal passes are not recorded.
	if (ramp && lickPractice.mode === 'single-lick') {
		const attempts = lickPractice.allAttempts.flat();
		for (const key of keys) {
			decisions.set(key, deepReveal(key, decisions.get(key) ?? false, owesMemoryTurn(item, key), attempts));
		}
	}
	revealDecisions.set(item.keys, decisions);
	return decisions;
}

/** Does a row for `key` engrave the sheet music? See `revealDecisionsFor`. */
function revealFor(item: LickPracticePlanItem, key: PitchClass): boolean {
	return revealDecisionsFor(item).get(key) ?? false;
}

/**
 * Play windows a key gets in the cycle: `LEAD_SHEET_PASSES` for a revealed
 * key in continuous mode, else one. Call-response keeps one — each of its
 * windows already replays the app's half, so three would be three demos.
 */
function passesFor(item: LickPracticePlanItem, key: PitchClass): number {
	if (lickPractice.mode === 'single-lick' && lickPractice.ramp?.phase === 'handoff') return 1;
	return revealFor(item, key) && lickPractice.config.practiceMode === 'continuous'
		? LEAD_SHEET_PASSES
		: 1;
}

/**
 * Pass counts for the plan item at `lickIdx`, one per rotation slot (indexed
 * like `item.keys`, NOT like the planned rows, which skip a key whose phrase
 * fails to build) — the single source `buildLickSuperPhrase` and the session
 * page's window scheduler share, so the backing and the windows stay in
 * lockstep, exactly as `getDemoBars` does for the demo block.
 */
export function getKeyPasses(lickIdx: number): number[] {
	const item = lickPractice.plan[lickIdx];
	if (!item) return [];
	return item.keys.map((key) => passesFor(item, key));
}

/** Daily presentation applies only to the multi-lick Daily session, never its recommended Deep drill. */
export function isDailyPractice(): boolean {
	return lickPractice.mode === 'standard' && lickPractice.config.sessionType === 'daily';
}

/**
 * Bars of preparation laid before the key at rotation slot `slot`:
 * Daily and Deep show notation ahead, so a sheet alone adds no pause.
 * Deep retains one bar for a resolved result or sheet graduation (ordinary
 * Deep's head uses its existing turnaround; a focus-ramp take stops only when
 * the sheet comes or goes — see `advanceSingleLickRound`). Focused retains its two-bar
 * sheet preparation. A demo or call already prepares its response.
 */
function pauseBarsFor(item: LickPracticePlanItem, key: PitchClass, slot: number): number {
	if (lickPractice.config.practiceMode !== 'continuous' || isDailyPractice()) return 0;
	if (slot === 0 && cycleDemos()) return 0;
	const entryBars = lickPractice.mode === 'single-lick'
		? cycleEntries.get(item.keys)?.get(key)?.prepareBars ?? 0 : 0;
	if (lickPractice.mode === 'single-lick') return entryBars;
	return Math.max(entryBars, revealFor(item, key) ? LEAD_SHEET_PAUSE_BARS : 0);
}

/**
 * Preparation bars for the plan item at `lickIdx`, one per rotation slot
 * (indexed like `item.keys`, like `getKeyPasses`) — the single source
 * `buildLickSuperPhrase` lays the vamp bars from and the session page
 * schedules the windows and the `read` phase from.
 */
export function getKeyPauses(lickIdx: number): number[] {
	const item = lickPractice.plan[lickIdx];
	if (!item) return [];
	return item.keys.map((key, slot) => pauseBarsFor(item, key, slot));
}

export interface LickCycle {
	demoBars: number;
	passes: number[];
	pauses: number[];
	/** Zero-based rotation slot and rehearsal to start after the count-in. */
	firstKey: number;
	firstPass: number;
}

/** Keep the original pass counts as the resume point moves through a rotation. */
export function getLickCycle(lickIdx: number): LickCycle {
	return {
		demoBars: getDemoBars(lickIdx),
		passes: getKeyPasses(lickIdx),
		pauses: getKeyPauses(lickIdx),
		firstKey: 0,
		firstPass: 0
	};
}

/**
 * What the lead-sheet reveal adds to a lick's cycle at PLAN time, before a
 * plan item exists: `LEAD_SHEET_PASSES − 1` extra windows for each key that
 * reveals (at most one — the newest), and its `LEAD_SHEET_PAUSE_BARS` reading
 * pause outside Daily when that key does not open the cycle (the sessions planned here —
 * standard and Daily — always demo, so an opening key never pauses). Feeds
 * `lickAudioBars` so the Daily budget fill and the setup estimate charge
 * what the session plays.
 */
function leadSheetExtras(
	phraseId: string,
	ramp: UnlockRamp,
	keys: readonly PitchClass[]
): { extraWindows: number; pauseBars: number } {
	if (lickPractice.config.practiceMode !== 'continuous') return { extraWindows: 0, pauseBars: 0 };
	let extraWindows = 0;
	let pauseBars = 0;
	let slot = 0;
	for (const reveal of decideReveals(phraseId, ramp, keys).values()) {
		if (reveal) {
			extraWindows += LEAD_SHEET_PASSES - 1;
			if (slot > 0 && lickPractice.config.sessionType !== 'daily') pauseBars += LEAD_SHEET_PAUSE_BARS;
		}
		slot++;
	}
	return { extraWindows, pauseBars };
}

/**
 * Build a "super phrase" for an entire lick — all 12 keys' harmony
 * (and melody, for call-response mode) concatenated into one phrase.
 *
 * This lets us schedule the whole lick's backing track in one shot via
 * playPhrase / scheduleNextPhrase, avoiding the mid-bar reschedule problem
 * that would arise from per-key scheduling.
 *
 * Layout (`P` = bars in the chord progression cycle, e.g. 2 for short
 * ii-V-I, 4 for long ii-V-I-long, 12 for blues):
 *   - Continuous: (1 + 12) × P bars. The first P bars are a DEMO of the
 *     lick in keys[0] — the app plays the lick once so the user knows what
 *     they'll be playing. Then 12 user cycles where the user plays each
 *     key in turn (harmony only, no melody).
 *   - Call-response: 12 × 2P bars. Each key i has app bars [i*2P, i*2P+P)
 *     and user bars [i*2P+P, (i+1)*2P). The app melody plays during the
 *     app bars of each key; no melody during user bars.
 *
 * Note: We use the progression's bars, not the lick's `difficulty.lengthBars`.
 * Short licks (e.g. lengthBars=1) on a longer progression (e.g. 2-bar
 * ii-V-I) play the melody during the first portion and let the chord
 * progression resolve over the remainder.
 */
export function buildLickSuperPhrase(lickIdx: number, cycle = getLickCycle(lickIdx)): Phrase | null {
	const item = lickPractice.plan[lickIdx];
	if (!item) return null;

	const baseLick = resolveLickFor(item);
	if (!baseLick) return null;

	const progressionType = item.progressionType;
	const practiceMode = lickPractice.config.practiceMode;
	// Per-lick cycle length: equals the progression's bar count for licks
	// that fit, otherwise extends to host a long lick's pickup + tail.
	const lickBars = barsForItem(item, baseLick);
	const keyBars = practiceMode === 'call-response' ? lickBars * 2 : lickBars;
	const { demoBars, passes, pauses, firstKey, firstPass } = cycle;

	const superHarmony: HarmonicSegment[] = [];
	const superNotes: Note[] = [];

	// Continuous-mode demo: the app plays the lick once in keys[0] before
	// the user starts. The lick's notes go in at offset [0, lengthBars] and
	// the harmony for keys[0] goes in at offset [0, P]. The user phase below
	// is then shifted by `demoBars`. Skipped (demoBars = 0) on deep-practice
	// cycles whose head key is already proficient — see demoBarsForItem.
	if (demoBars > 0) {
		const firstKey = item.keys[0];
		const demoPhrase = buildPhraseFor(item, firstKey);
		if (!demoPhrase) return null;
		for (const seg of demoPhrase.harmony) {
			// startOffset is already in [0, P) for a single progression cycle,
			// so the demo segments land directly at the start of the phrase.
			superHarmony.push({ ...seg });
		}
		for (const note of demoPhrase.notes) {
			superNotes.push({ ...note });
		}
	}

	// One slot per PASS: a revealed key (the newest, under the floor) runs
	// `LEAD_SHEET_PASSES` windows back to back, so its changes — and in C&R
	// its call — are laid out once per pass, behind its reading pause when it
	// has one. `getKeyPasses`/`getKeyPauses` are the same sources the session
	// page schedules the recording windows from. Bar offsets are whole-note
	// fractions, with one full printed measure per bar.
	const barsToWhole = (bars: number): Fraction => multiplyFraction(baseLick.timeSignature, bars);
	// Bars laid out so far — the demo, then each key's pause and passes.
	let barCursor = demoBars;
	for (let i = firstKey; i < item.keys.length; i++) {
		const key = item.keys[i];
		// Use the same per-key melody and harmony as notation and scoring.
		// Progression-aware tricks must retain their generated pickup bar.
		const keyPhrase = buildPhraseFor(item, key);
		if (!keyPhrase) return null;
		const keyHarmony = keyPhrase.harmony;

		// Reading pause: the band vamps the cycle-join turnaround (a bar of
		// ii-V into this key) once per pause bar — "vamp till ready" — so the
		// player hears where the sheet they are now reading resolves to.
		for (let bar = 0; bar < (pauses[i] ?? 0); bar++, barCursor++) {
			for (const seg of turnaroundHarmony(progressionType, key, ...baseLick.timeSignature)) {
				superHarmony.push({
					...seg,
					startOffset: addFractions(seg.startOffset, barsToWhole(barCursor))
				});
			}
		}

		// Melody: in call-response mode the app plays the lick during the
		// first half of each key's window. In continuous mode the only melody
		// notes are the demo notes added above the loop — the user keys here
		// don't emit notes because the user plays them.
		const callNotes =
			practiceMode === 'call-response'
				? keyPhrase.notes
				: [];
		for (let pass = i === firstKey ? firstPass : 0; pass < (passes[i] ?? 1); pass++, barCursor += keyBars) {
			const keyOffsetWhole = barsToWhole(barCursor);

			// Harmony for the full keyBars span of this slot. In continuous mode
			// this is just the transposed progression. In call-response mode we
			// need harmony for both the app bars AND the user bars, so the
			// backing keeps playing — we add the progression twice.
			for (const seg of keyHarmony) {
				superHarmony.push({
					...seg,
					startOffset: addFractions(seg.startOffset, keyOffsetWhole)
				});
			}
			if (practiceMode === 'call-response') {
				const userBarsOffset = barsToWhole(barCursor + lickBars);
				for (const seg of keyHarmony) {
					superHarmony.push({
						...seg,
						startOffset: addFractions(seg.startOffset, userBarsOffset)
					});
				}
			}
			for (const note of callNotes) {
				superNotes.push({
					...note,
					offset: addFractions(note.offset, keyOffsetWhole)
				});
			}
		}
	}

	return {
		id: `${baseLick.id}:super:${practiceMode}`,
		name: `${baseLick.name} (all keys)`,
		timeSignature: baseLick.timeSignature,
		key: item.keys[firstKey],
		notes: superNotes,
		harmony: superHarmony,
		difficulty: {
			...baseLick.difficulty,
			lengthBars: barCursor
		},
		category: baseLick.category,
		tags: baseLick.tags,
		source: baseLick.source
	};
}

/**
 * Number of bars one cycle of this lick occupies in the current progression.
 * Equals `progressionBars` for licks that fit inside the cycle, otherwise
 * extends to `alignmentBars + lengthBars` so the lick's resolution note fits.
 *
 * Call sites use this to (a) stretch the per-key window when a lick is
 * longer than the progression cycle, and (b) lengthen the progression's
 * final chord through the tail so the harmony underneath stays consistent.
 */
export function getLickBars(
	lick: Phrase,
	progressionType: ChordProgressionType,
	enableSubstitutions: boolean
): number {
	return lickBarsInProgression(lick, progressionType, enableSubstitutions);
}

/** lickBars for the lick currently at the head of the plan, or progressionBars
 *  when no plan exists yet. */
function getCurrentLickBars(): number {
	const item = getCurrentPlanItem();
	const progressionType = item?.progressionType ?? lickPractice.config.progressionType;
	const template = PROGRESSION_TEMPLATES[progressionType];
	if (!item) return template.bars;
	const lick = resolveLickFor(item);
	if (!lick) return template.bars;
	return barsForItem(item, lick);
}

/**
 * Transpose the current progression's harmony to the given key, with the
 * lick-specific tail extension applied (final chord sustained through any
 * extra bars the lick needs).
 */
function harmonyForLick(
	lick: Phrase,
	key: PitchClass,
	progressionType: ChordProgressionType,
	enableSubstitutions: boolean
): HarmonicSegment[] {
	return progressionHarmonyForLick(lick, key, progressionType, enableSubstitutions);
}

/**
 * Does the current plan item's next cycle open with the app playing the
 * lick? Continuous mode normally opens every lick/round with a demo of
 * keys[0]; single-lick cycles drop it when `demoNextCycle` is false — for
 * licks once the head key is proficient or the cycle is a refill, for
 * tricks once the round's example style has already been heard — so strong
 * cycles flow back-to-back. Standard sessions always demo; call-response
 * never does (each key embeds its own app half). The demo block and the
 * reading pause both read this, so a skipped demo hands the herald over to
 * the pause (`pauseBarsFor`).
 */
function cycleDemos(): boolean {
	if (lickPractice.config.practiceMode !== 'continuous') return false;
	if (lickPractice.mode === 'single-lick' && !lickPractice.demoNextCycle) return false;
	return true;
}

/**
 * How many demo bars a plan item's next cycle carries: `lickBars` when the
 * cycle demos (`cycleDemos`), else 0.
 */
function demoBarsForItem(_item: LickPracticePlanItem, lickBars: number): number {
	return cycleDemos() ? lickBars : 0;
}

/**
 * Demo-bar count for the plan item at `lickIdx` — the single source the
 * session page's anchors/window scheduler and `buildLickSuperPhrase` share,
 * so a skipped demo shortens the audio and the recording windows in
 * lockstep.
 */
export function getDemoBars(lickIdx: number): number {
	const item = lickPractice.plan[lickIdx];
	if (!item) return 0;
	const lick = resolveLickFor(item);
	if (!lick) return 0;
	const lickBars = barsForItem(item, lick);
	return demoBarsForItem(item, lickBars);
}

/**
 * Number of bars each key occupies for the current lick + practice mode.
 * Continuous: lickBars (the lick's effective cycle, ≥ progressionBars).
 * Call-response: 2 × lickBars (app phase + user response).
 */
export function getKeyBars(): number {
	const lickBars = getCurrentLickBars();
	return lickPractice.config.practiceMode === 'call-response'
		? lickBars * 2
		: lickBars;
}

/**
 * Number of bars in the chord progression cycle. Used in call-response
 * mode as the offset between the app's playing bars and the user's
 * response bars within a single key.
 */
export function getProgressionBars(): number {
	const item = getCurrentPlanItem();
	const progressionType = item?.progressionType ?? lickPractice.config.progressionType;
	return PROGRESSION_TEMPLATES[progressionType].bars;
}

/**
 * Record the result of the current key attempt silently — does not change
 * the session phase. The bar-aligned scheduler in the session page drives
 * phase transitions; this function only updates keyResults and writes
 * per-key progress for every attempt.
 */
export function recordKeyAttempt(score: Score, sessionId?: string): void {
	const item = getCurrentPlanItem();
	const key = getCurrentKey();
	if (!item || !key) return;

	const passed = score.overall >= PASS_THRESHOLD;
	// Freeze the same reveal decision the chart uses BEFORE updating EWMA.
	// A successful sheet take may hide notation next cycle, never retroactively.
	const revealed = revealFor(item, key);
	const passedFromMemory = passed && !revealed;

	const result: LickPracticeKeyResult = {
		key,
		passed,
		score: score.overall,
		pitchAccuracy: score.pitchAccuracy,
		rhythmAccuracy: score.rhythmAccuracy,
		attempts: 1,
		tempo: lickPractice.currentTempo,
		sessionId
	};
	lickPractice.keyResults.push(result);
	if (lickPractice.mode === 'single-lick') {
		// Latest result for the live ring — feeds the KeyProgressRing across
		// round boundaries (keyResults itself is cleared every cycle).
		lickPractice.latestKeyResults = { ...lickPractice.latestKeyResults, [key]: result };
	}

	if (item.kind === 'trick') {
		// The stable practice key isolates progression drills from family
		// mastery. Both live in the trick store, never lickPractice.progress.
		if (passed) {
			const trickProgress = loadTrickPracticeProgress();
			const prevPasses = getTrickKeyProgress(trickProgress, item.phraseId, key).passCount;
			saveTrickPracticeProgress(
				updateTrickKeyProgress(trickProgress, item.phraseId, key, {
					lastPracticedAt: Date.now(),
					passCount: prevPasses + 1,
					currentTempo: lickPractice.currentTempo
				})
			);
		}
	} else {
		// Persist on EVERY attempt — the rolling score must see failures (it
		// ranks keys worst-first for the deep-practice demo), and an attempt
		// is practice for recency purposes. currentTempo is written explicitly
		// because updateKeyProgress merges over getKeyProgress's 100-BPM
		// default: an implicit write on a failed first attempt would seed a
		// brand-new lick at 100 and override the 60-BPM new-lick tempo.
		// Total passes and unaided passes have separate counters.
		const prev = lickPractice.progress[item.phraseId]?.[key];
		// Deep practice must not ratchet the lick's stored tempo: the session
		// opens below it and ramps, and resuming Daily Practice at that ramped
		// BPM is a different exercise from the one the user's progress was
		// graded on. Keep whatever the key already held — a first-ever entry
		// is seeded from the lick's own baseline rather than the ramped
		// session value, so the 100-BPM default-leak the explicit write exists
		// to prevent stays shut. `mode === 'single-lick'` means deep LICK
		// practice here; trick items took the branch above.
		const persistedTempo =
			lickPractice.mode === 'single-lick'
				? prev?.currentTempo ?? resolveLickTempo(lickPractice.progress, item.phraseId)
				: lickPractice.currentTempo;
		lickPractice.progress = updateKeyProgress(
			lickPractice.progress,
			item.phraseId,
			key,
			{
				lastPracticedAt: Date.now(),
				currentTempo: persistedTempo,
				rollingScore: updateRollingScore(prev?.rollingScore, score.overall),
				...(passed ? { passCount: (prev?.passCount ?? 0) + 1 } : {}),
				...(passedFromMemory ? { memoryPassCount: (prev?.memoryPassCount ?? 0) + 1 } : {})
			}
		);
		saveLickPracticeProgress(lickPractice.progress);
	}

	// Single-lick deep practice: track keys cleared at "close to perfect" so
	// they can be removed from the rotation at end-of-round.
	if (
		lickPractice.mode === 'single-lick' &&
		score.overall >= MASTERY_THRESHOLD &&
		!lickPractice.masteredThisRound.includes(key)
	) {
		lickPractice.masteredThisRound = [...lickPractice.masteredThisRound, key];
	}
}

/**
 * Advance to the next key within the current lick. Returns 'next-key'
 * when another key remains in the current lick, 'end-of-lick' when all
 * keys in the current lick are done (the scheduler should then trigger
 * the inter-lick rest transition).
 */
export function advance(): 'next-key' | 'end-of-lick' {
	const item = getCurrentPlanItem();
	if (!item) return 'end-of-lick';

	if (lickPractice.currentKeyIndex < item.keys.length - 1) {
		lickPractice.currentKeyIndex++;
		return 'next-key';
	}
	return 'end-of-lick';
}

/**
 * Transition from the current lick to the next (or complete the session).
 * Archives the lick's results, applies the always-on score-weighted tempo
 * adjustment (average score across attempted keys → signed delta via
 * computeAutoTempoAdjustment, clamped, persisted to every key in the lick),
 * and either advances currentLickIndex or marks the session complete.
 * A session that unlocks a new key skips the score-weighted delta and drops
 * the tempo 10% instead (tempoAfterKeyUnlock) — the new key starts with
 * headroom rather than at the speed that earned it.
 * Called by the scheduler at the start of the 2-bar inter-lick rest.
 *
 * If the lick had no scored keys (e.g. session ended before any attempt
 * landed), the tempo is left unchanged — an empty result set carries no
 * signal about how the user performed.
 */
export function startInterLickTransition(): 'next-lick' | 'complete' {
	const item = getCurrentPlanItem();
	if (item) {
		// Archive results for session report
		lickPractice.allAttempts.push([...lickPractice.keyResults]);

		// Score-weighted tempo adjustment. Skipped when keyResults is empty
		// because avgScore would default to 0 and produce a spurious -3 BPM
		// nudge for a lick the user didn't actually play.
		if (lickPractice.keyResults.length > 0) {
			const totalScore = lickPractice.keyResults.reduce((s, r) => s + r.score, 0);
			const avgScore = totalScore / lickPractice.keyResults.length;
			const worstScore = Math.min(...lickPractice.keyResults.map(r => r.score));
			// Per-key floor: if the weakest played key fell below KEY_FLOOR_THRESHOLD,
			// advancement (both tempo bump and key unlock) is blocked. The avg can't
			// drag a single weak key along — the user has to bring it up first.
			// Tempo decreases are still allowed so a genuinely bad session still slows.
			const floorBreached = worstScore < KEY_FLOOR_THRESHOLD;
			const rawDelta = computeAutoTempoAdjustment(avgScore);
			const delta = floorBreached ? Math.min(0, rawDelta) : rawDelta;

			// Unlock only after consolidation from memory on the actual newest
			// unlocked key, plus a fresh unaided pass on it in this session.
			// Scores on older keys cannot substitute for that final proof.
			const unlockedCount = getUnlockedKeyCount(lickPractice.progress, item.phraseId);
			const newestKey = planUnlockedKeys(rampForItem(item), unlockedCount)[unlockedCount - 1];
			const newestResult = lickPractice.keyResults.findLast(result => result.key === newestKey);
			const newestPassedFromMemory = newestResult !== undefined &&
				newestResult.score >= PASS_THRESHOLD && !revealFor(item, newestKey);
			const newestKeyPassCount = getKeyProgress(
				lickPractice.progress,
				item.phraseId,
				newestKey
			).memoryPassCount ?? 0;
			const unlocked =
				!floorBreached && newestPassedFromMemory &&
				shouldUnlockNextKey({ avgScore, newestKeyPassCount, unlockedCount });
			if (unlocked) {
				bumpUnlockedKeyCount(lickPractice.progress, item.phraseId);
				const added = planUnlockedKeys(rampForItem(item), unlockedCount + 1)[unlockedCount];
				if (added) lickPractice.sessionUnlocks[lickPractice.allAttempts.length - 1] = added;
			}

			// An unlock trades the score-weighted bump for a 10% drop: the gate
			// only opens on a strong session, so the delta would otherwise be
			// +1/+2 and the brand-new key would arrive faster than the session
			// just played. The drop gives the unfamiliar key headroom instead.
			const newTempo = unlocked
				? tempoAfterKeyUnlock(lickPractice.currentTempo)
				: clampTempo(lickPractice.currentTempo + delta);
			const now = Date.now();
			for (const key of item.keys) {
				lickPractice.progress = updateKeyProgress(
					lickPractice.progress,
					item.phraseId,
					key,
					{ currentTempo: newTempo, lastPracticedAt: now }
				);
			}
			saveLickPracticeProgress(lickPractice.progress);

			// Record a progress-history sample. Read the unlock count AFTER the
			// possible bump above so a key just earned this session registers on
			// the keys-unlocked graph.
			appendLickProgressPoint(item.phraseId, {
				t: now,
				bpm: newTempo,
				keys: getUnlockedKeyCount(lickPractice.progress, item.phraseId)
			});
		}

		// Clear on both paths so getSessionReport's "include in-progress lick"
		// fallback (which reads from keyResults) doesn't phantom-attribute
		// this lick's results to a plan slot that was never started — matters
		// when the complete path is taken mid-plan due to time-up.
		lickPractice.keyResults = [];
	}

	const timeUp = lickPractice.elapsedSeconds >= lickPractice.config.durationMinutes * 60;

	if (lickPractice.currentLickIndex < lickPractice.plan.length - 1 && !timeUp) {
		lickPractice.currentLickIndex++;
		lickPractice.currentKeyIndex = 0;

		const nextItem = getCurrentPlanItem();
		if (nextItem) {
			lickPractice.currentTempo = resolveLickTempo(lickPractice.progress, nextItem.phraseId);
		}
		lickPractice.phase = 'inter-lick-rest';
		return 'next-lick';
	}

	lickPractice.phase = 'complete';
	return 'complete';
}

/**
 * Single-lick deep-practice end-of-round transition.
 *
 * Drops keys mastered (score ≥ 0.95) during this round from the rotation,
 * archives the round's results to `allAttempts`, and:
 *   - If any keys remain, the next round cycles through the survivors at
 *     the same tempo.
 *   - If all active keys cleared, the tempo bumps by `config.tempoBumpPercent`
 *     (default 1%, rounded up to a whole BPM), the rotation refills with a
 *     fresh circle of 4ths from the lick's home key, and a new round begins.
 *
 * The two branches diverge on persistence, and the asymmetry is deliberate.
 * Tricks write the bumped tempo to the trick store because clearing the
 * rotation IS the trick unlock — there is no other advancement path, and no
 * daily session to hand a surprise tempo to. The lick branch writes nothing:
 * the ramp is session-local so returning to Daily Practice finds the lick at
 * the tempo it was actually graded at.
 *
 * A lick session launched with a focus key takes a third arm while its
 * ramp is live: `resolveRampCycle` decides the next rotation and tempo
 * (focus staircase, then one-key-per-clear rebuild at a held tempo) and the
 * clear-bump-refill rule only resumes once the ramp is `complete`. Same
 * persistence contract — this arm writes nothing; the attempt's rolling
 * score and recency were already recorded by `recordKeyAttempt`, the tempo
 * never is, and the report's `FocusRampSummary` is the ramp's only trace.
 *
 * Mutates `plan[0].keys` so `buildLickSuperPhrase` and `getCurrentPhrase`
 * see the updated active-key list on the next cycle. Returns true when its
 * entrance can join the outgoing downbeat without a turnaround.
 */
export function advanceSingleLickRound(): boolean {
	const item = lickPractice.plan[0];
	if (!item) return false;
	const previousLastKey = item.keys.at(-1);
	const previousReveals = revealDecisionsFor(item);
	const previousTempo = lickPractice.currentTempo;
	const playedTurns = item.keys.map((key) => ({
		key, reveal: previousReveals.get(key) ?? false, passes: passesFor(item, key)
	}));
	const lastTurns = lastPlayedTurns.get(item) ?? new Map<PitchClass, PlayedTurn>();
	for (const { key, reveal, passes } of playedTurns) lastTurns.set(key, { reveal, passes });
	lastPlayedTurns.set(item, lastTurns);

	// Snapshot this round's results before archiving — the focus ramp reads
	// the focus key's score from it, and `keyResults` is reassigned below.
	const roundResults = [...lickPractice.keyResults];

	// Archive results for the session report.
	lickPractice.allAttempts.push(roundResults);
	lickPractice.keyResults = [];

	// Capture which keys cleared this round (in their original rotation order)
	// so the report can show the per-round breakdown.
	const masteredInOrder = item.keys.filter(k => lickPractice.masteredThisRound.includes(k));
	lickPractice.roundHistory.push({
		round: lickPractice.roundNumber,
		tempo: lickPractice.currentTempo,
		keys: masteredInOrder
	});

	// Drop mastered keys from the active rotation.
	const survivors = item.keys.filter(k => !lickPractice.masteredThisRound.includes(k));
	const ramp = item.kind === 'trick' ? null : lickPractice.ramp;
	const queuedRetry = usesDeepRetryQueue() && survivors.length > 0;
	const joinRetry = queuedRetry && survivors[0] !== previousLastKey;
	const promisedKey = ramp?.phase === 'handoff' ? ramp.queue[0] : undefined;

	if (ramp && ramp.phase !== 'complete') {
		// Focus ramp: the rotation and tempo follow the staircase / rebuild
		// policy instead of clear-bump-refill. Session-local like the rest of
		// deep practice — `recordKeyAttempt` already wrote rolling scores and
		// recency for every key played; nothing else is persisted here.
		const focusResult = [...roundResults].reverse().find((r) => r.key === ramp.focusKey);
		const next = resolveRampCycle({
			ramp,
			lastKey: item.keys.at(-1) ?? ramp.focusKey,
			survivors,
			tempo: lickPractice.currentTempo,
			bumpPercent: lickPractice.config.tempoBumpPercent ?? DEFAULT_TEMPO_BUMP_PERCENT,
			focusScore: focusResult?.score,
			round: lickPractice.roundNumber
		});
		lickPractice.ramp = next.ramp;
		lickPractice.currentTempo = next.tempo;
		item.keys = next.rotation;
	} else if (survivors.length === 0) {
		// Whole unlocked set cleared at the current tempo — bump and refill.
		const bumpPercent = lickPractice.config.tempoBumpPercent ?? DEFAULT_TEMPO_BUMP_PERCENT;
		const newTempo = nextCycleTempo(lickPractice.currentTempo, bumpPercent);
		const now = Date.now();

		if (item.kind === 'trick') {
			// Tricks have no other unlock path: clearing the whole rotation IS
			// the unlock. Bump the count FIRST so the refilled circle includes
			// the newly earned key, then persist the elevated tempo per key to
			// the TRICK store — item.phraseId is a practice key, so the lick
			// store must never see it.
			const newCount = bumpTrickUnlockedKeyCount(item.phraseId);
			const fullCircle = unlockedCircleFrom(trickUnlockRamp(getInstrument()), newCount);
			let trickProgress = loadTrickPracticeProgress();
			for (const key of fullCircle) {
				trickProgress = updateTrickKeyProgress(trickProgress, item.phraseId, key, {
					currentTempo: newTempo,
					lastPracticedAt: now
				});
			}
			saveTrickPracticeProgress(trickProgress);
			appendTrickProgressPoint(item.phraseId, {
				t: now,
				bpm: newTempo,
				keys: fullCircle.length
			});

			lickPractice.currentTempo = newTempo;
			item.keys = fullCircle;
			lickPractice.sessionKeys = fullCircle;
		} else {
			// Re-read the per-lick unlock count so any keys earned in a Standard
			// session between rounds join on this cycle.
			const unlockedCount = getUnlockedKeyCount(lickPractice.progress, item.phraseId);
			const fullCircle = unlockedCircleFrom(rampForItem(item), unlockedCount);

			// Nothing is persisted here. The bumped tempo stays in session state
			// so the report can show what the user reached, but it never reaches
			// `LickPracticeKeyProgress.currentTempo` — Daily Practice must resume
			// the lick where it left it. No `appendLickProgressPoint` either: a
			// history sample at a BPM the lick never actually holds would promote
			// it across the display-only `lick-phase.ts` thresholds while Daily
			// still runs it slower. `recordKeyAttempt` already wrote the rolling
			// score and lastPracticedAt for every key actually played.

			lickPractice.currentTempo = newTempo;
			item.keys = fullCircle;
			// Refresh the ring anchor — the refill may have picked up a key
			// unlocked elsewhere since the session started.
			lickPractice.sessionKeys = fullCircle;
		}
	} else {
		item.keys = survivors;
	}

	if (item.kind === 'trick') {
		// Tricks keep their rotation order — worst-first is a lick concept —
		// and demo only when the next round has something NEW to hear: an
		// example style the session hasn't demoed yet (enclosures: never
		// after round 1; triad pairs: once per style). A regenerated
		// realization of the same figure is not new to the ear. Call-response
		// has its own per-key call, so never demos here either.
		const trick = item.trickId ? getTrickById(item.trickId) : undefined;
		lickPractice.demoNextCycle =
			lickPractice.config.practiceMode === 'continuous' &&
			trick !== undefined &&
			trickRoundIntroducesStyle(trick, lickPractice.roundNumber + 1);
	} else {
		// A retry keeps the order the misses reached the bottom of the chart.
		// New rotations and focus admissions still start worst-first.
		if (!queuedRetry) {
			item.keys = sortKeysWorstFirst(item.keys, (k) =>
				getRollingScore(lickPractice.progress, item.phraseId, k)
			);
		}
		// A handoff preview promises the very next key, even if the repeat's
		// score made an older key weaker. Resume worst-first after that entrance.
		if (promisedKey && item.keys.includes(promisedKey)) {
			item.keys = [promisedKey, ...item.keys.filter((key) => key !== promisedKey)];
		}
		lickPractice.demoNextCycle =
			lickPractice.config.practiceMode === 'continuous' &&
			lickPractice.ramp === null && !joinRetry &&
			survivors.length > 0 &&
			!owesMemoryTurn(item, item.keys[0]) &&
			shouldDemoHeadKey(getRollingScore(lickPractice.progress, item.phraseId, item.keys[0]));
	}

	// Tricks drill a formula, not a fixed phrase — regenerate the example on
	// EVERY round boundary (refill and survivor paths alike) so successive
	// rounds present fresh realizations at the current tempo. On a rare
	// generation failure, keep last round's example rather than derail.
	if (item.kind === 'trick' && item.trickId && item.trickParameters && item.trickContext) {
		const trick = getTrickById(item.trickId);
		if (trick) {
			item.phrase =
				trick.generateExample(item.trickParameters, {
					...item.trickContext,
					tempo: lickPractice.currentTempo,
					// roundNumber increments just below — the regenerated demo
					// belongs to the round being entered.
					exampleStyle: exampleStyleForRound(trick, lickPractice.roundNumber + 1)
				}) ?? item.phrase;
		}
	}

	if (item.kind !== 'trick' && lickPractice.currentTempo !== previousTempo) {
		lickPractice.latestKeyResults = {};
	}
	lickPractice.masteredThisRound = [];
	lickPractice.currentKeyIndex = 0;
	lickPractice.roundNumber += 1;
	lickPractice.phase = 'inter-lick-rest';
	if (item.kind !== 'trick') {
		const entries = new Map<PitchClass, DeepCycleEntry>();
		// The staircase plays on: a focus take joins on the downbeat, its tempo
		// and the takes still to come already drawn on the stack.
		const focusTake = isFocusTake();
		for (const [slot, key] of item.keys.entries()) {
			const wasSheet = lastTurns.get(key)?.reveal === true;
			const sheet = revealFor(item, key);
			const fromMemory = wasSheet && !sheet;
			entries.set(key, {
				repeat: slot === 0 && key === previousLastKey,
				fromMemory,
				tempo: slot === 0 && lickPractice.currentTempo !== previousTempo ? lickPractice.currentTempo : undefined,
				// A resolved head needs a bar unless its handoff already promised
				// it (ordinary Deep has a turnaround) or it is the next focus
				// take, which only stops for the sheet coming or going. Later
				// sheet graduations need their own bar, even when rejoining after
				// sitting out a round.
				prepareBars: queuedRetry ? 0 : slot === 0
					? (focusTake ? (sheet !== wasSheet ? 1 : 0) : ramp && (!promisedKey || fromMemory) ? 1 : 0)
					: (fromMemory ? 1 : 0)
			});
		}
		cycleEntries.set(item.keys, entries);
	}
	// Distinct queued keys have already been previewed. A consecutive retry
	// needs the turnaround even when the rotation started with several keys.
	if (queuedRetry) return joinRetry;
	return !!ramp && lickPractice.config.practiceMode === 'continuous';
}

/**
 * Re-origin the session clock on the transport's first bar.
 *
 * The session's `startTime` is stamped when the user presses Start, which is
 * a page navigation, a mic prompt and an instrument load (307 samples on the
 * Daily path) before the count-in. The clock it feeds is compared against
 * `plannedSeconds`, which is pure bars-and-beats (lick-practice-duration.ts
 * excludes everything off the transport on purpose), so leaving the load in
 * charges it to the session twice over: the countdown runs fast — it can
 * reach zero and show overtime with licks still to play — and the time-up
 * check in `startInterLickTransition` can drop the last lick of a plan that
 * fills the duration budget. Called from the route when the transport
 * actually starts (playPhrase's `onStarted`, tick 0 = the count-in bar the
 * cost model's first charged bar).
 */
export function markSessionTransportStart(elapsedMs = 0): void {
	// Preserve fractional seconds across repeated pauses, excluding mic setup.
	lickPractice.startTime = Date.now() - elapsedMs;
	lickPractice.elapsedSeconds = Math.floor(elapsedMs / 1000);
}

/** Check if time budget is exceeded */
export function updateElapsedTime(): void {
	if (lickPractice.startTime > 0) {
		lickPractice.elapsedSeconds = Math.floor((Date.now() - lickPractice.startTime) / 1000);
	}
}

/** Reset to setup phase */
export function resetSession(): void {
	lickPractice.phase = 'setup';
	lickPractice.plan = [];
	lickPractice.plannedSeconds = 0;
	lickPractice.currentLickIndex = 0;
	lickPractice.currentKeyIndex = 0;
	lickPractice.keyResults = [];
	lickPractice.allAttempts = [];
	lickPractice.sessionUnlocks = {};
	lickPractice.startTime = 0;
	lickPractice.elapsedSeconds = 0;
	lickPractice.mode = 'standard';
	lickPractice.roundNumber = 0;
	lickPractice.masteredThisRound = [];
	lickPractice.roundHistory = [];
	lickPractice.demoNextCycle = true;
	lickPractice.latestKeyResults = {};
	lickPractice.sessionKeys = [];
	lickPractice.ramp = null;
	lickPractice.config.singleLickId = undefined;
}

/**
 * Full-reset a single lick's practice progress back to never-practiced:
 * clears its per-key progress and unlock count (tempo → 60, passCounts → 0,
 * one unlocked key). Reassigns the reactive `progress` rune so both the report
 * and the library detail page re-render. `phraseId` must be the base lick id.
 */
export function resetLick(phraseId: string): void {
	lickPractice.progress = resetLickPersistence(lickPractice.progress, phraseId);
}

/** Build the end-of-session report from archived attempts */
export function getSessionReport(): SessionReport {
	// Include in-progress results (when session ends mid-lick / mid-round)
	const allLickResults: LickPracticeKeyResult[][] = [...lickPractice.allAttempts];
	if (lickPractice.keyResults.length > 0) {
		allLickResults.push([...lickPractice.keyResults]);
	}

	if (lickPractice.mode === 'single-lick') {
		return buildSingleLickReport(allLickResults);
	}

	const licks: LickReport[] = [];
	for (let i = 0; i < allLickResults.length; i++) {
		const results = allLickResults[i];
		const item = lickPractice.plan[i];
		if (!item) continue;

		const keys = results.map(r => ({
			key: r.key,
			score: r.score,
			pitchAccuracy: r.pitchAccuracy,
			rhythmAccuracy: r.rhythmAccuracy,
			passed: r.passed,
			sessionId: r.sessionId
		}));

		const totalScore = keys.reduce((s, k) => s + k.score, 0);
		const averageScore = keys.length > 0 ? totalScore / keys.length : 0;
		const passedCount = keys.filter(k => k.passed).length;
		// Tempo is the one used for the first attempt (all keys share it within a lick)
		const tempo = results[0]?.tempo ?? lickPractice.currentTempo;

		// Read the persisted tempo to detect if it was adjusted.
		// Only compare when progress exists — getLickTempo returns a store
		// default for brand-new licks which would produce a bogus delta.
		const hasProgress = hasLickProgress(lickPractice.progress, item.phraseId);
		const persistedTempo = hasProgress ? getLickTempo(lickPractice.progress, item.phraseId) : tempo;
		const newTempo = persistedTempo !== tempo ? persistedTempo : null;

		licks.push({
			lickId: item.phraseId,
			lickName: item.phraseName,
			progressionType: item.progressionType,
			tempo,
			newTempo,
			unlockedKey: lickPractice.sessionUnlocks[i],
			keys,
			averageScore,
			passedCount
		});
	}

	const allKeys = licks.flatMap(l => l.keys);
	const totalAttempts = allKeys.length;
	const totalPassed = allKeys.filter(k => k.passed).length;
	const overallAverage = totalAttempts > 0
		? allKeys.reduce((s, k) => s + k.score, 0) / totalAttempts
		: 0;

	return {
		licks,
		overallAverage,
		totalAttempts,
		totalPassed,
		elapsedMinutes: Math.round(lickPractice.elapsedSeconds / 60)
	};
}

/**
 * Single-lick mode report: every round's attempts roll up into a single
 * `LickReport`, and the round-level breakdown rides on the new
 * `roundsCompleted` / `finalTempo` / `keysMasteredByRound` fields so the UI
 * can render a per-round summary without conflating rounds with separate
 * licks.
 */
function buildSingleLickReport(allLickResults: LickPracticeKeyResult[][]): SessionReport {
	const item = lickPractice.plan[0];
	const flat: LickPracticeKeyResult[] = allLickResults.flat();
	const keys = flat.map(r => ({
		key: r.key,
		score: r.score,
		pitchAccuracy: r.pitchAccuracy,
		rhythmAccuracy: r.rhythmAccuracy,
		passed: r.passed,
		sessionId: r.sessionId
	}));

	const totalScore = keys.reduce((s, k) => s + k.score, 0);
	const averageScore = keys.length > 0 ? totalScore / keys.length : 0;
	const passedCount = keys.filter(k => k.passed).length;
	const startTempo = flat[0]?.tempo ?? lickPractice.currentTempo;
	const finalTempo = lickPractice.currentTempo;

	// Always set newTempo when it changed during the session so the UI can
	// surface the delta — single-lick is the rare flow where tempo can rise
	// mid-session, not just between licks.
	const licks: LickReport[] = item
		? [
				{
					lickId: item.phraseId,
					lickName: item.phraseName,
					progressionType: item.progressionType,
					tempo: startTempo,
					newTempo: finalTempo !== startTempo ? finalTempo : null,
					keys,
					averageScore,
					passedCount
				}
			]
		: [];

	// roundNumber points at the next-round-to-start, so completed = roundNumber - 1
	// (clamped at 0 if the user exits before the first round wraps).
	const roundsCompleted = Math.max(0, lickPractice.roundNumber - 1);

	// A focus ramp's story: the key, the target, how low the staircase went,
	// and which rounds hit the two milestones (null while still ahead).
	const ramp = lickPractice.ramp;
	const rampSummary: FocusRampSummary | undefined = ramp
		? {
				focusKey: ramp.focusKey,
				targetTempo: ramp.targetTempo,
				lowestTempo: Math.min(
					startTempo,
					finalTempo,
					...lickPractice.roundHistory.map((r) => r.tempo)
				),
				upToSpeedRound: ramp.upToSpeedRound,
				rebuiltRound: ramp.rebuiltRound
			}
		: undefined;

	return {
		licks,
		overallAverage: averageScore,
		totalAttempts: keys.length,
		totalPassed: passedCount,
		elapsedMinutes: Math.round(lickPractice.elapsedSeconds / 60),
		roundsCompleted,
		finalTempo,
		keysMasteredByRound: [...lickPractice.roundHistory],
		...(rampSummary ? { ramp: rampSummary } : {})
	};
}
