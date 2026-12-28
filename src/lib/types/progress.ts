import type { AudioCheck } from '$lib/scoring/frame-coverage';
import type { Grade, NoteResult, TimingDiagnostics } from './scoring';
import type { PhraseCategory, PitchClass } from './music';
import type { ScaleType } from '$lib/tonality/tonality';

export interface ScaleProficiency {
	level: number;              // 1-100 — the user's proficiency in this scale
	recentScores: number[];     // rolling window, last 25 scores (adaptive.ts WINDOW_SIZE); kept across level changes
	attemptsAtLevel: number;
	attemptsSinceChange: number;
	totalAttempts: number;
}

export interface KeyProficiency {
	level: number;              // 1-100
	recentScores: number[];     // rolling window, last 25 scores in this key (adaptive.ts WINDOW_SIZE)
	attemptsAtLevel: number;
	attemptsSinceChange: number;
	totalAttempts: number;
}

export interface UnlockContext {
	scaleProficiency: Partial<Record<ScaleType, { level: number }>>;
	keyProficiency: Partial<Record<PitchClass, { level: number }>>;
}

/**
 * Aggregate "how much of the tonal space you command" — the average
 * proficiency level across all 12 scale types and all 12 keys, with
 * never-attempted slots counted as 0. Computed by `computeTonalMastery`.
 */
export interface TonalMastery {
	/** 0-100, average of all 24 proficiency levels (unrounded) */
	overall: number;
	/** 0-100, average of the 12 scale-type levels */
	scaleMastery: number;
	/** 0-100, average of the 12 key levels */
	keyMastery: number;
	/** 0-12, count of scale slots the user has attempted */
	scalesStarted: number;
	/** 0-12, count of key slots the user has attempted */
	keysStarted: number;
}

export interface SessionResult {
	id: string;
	timestamp: number;
	phraseId: string;
	phraseName: string;
	category: PhraseCategory;
	key: PitchClass;
	/** Scale type for the session (e.g. 'dorian', 'major'). Optional for backward compat. */
	scaleType?: ScaleType;
	/**
	 * Which practice mode produced this session.
	 * Optional for backward compatibility — old records without this field
	 * are treated as 'ear-training' (the only mode that existed before lick
	 * practice was introduced).
	 */
	source?: 'ear-training' | 'lick-practice';
	tempo: number;
	difficultyLevel: number;
	pitchAccuracy: number;
	rhythmAccuracy: number;
	overall: number;
	grade: Grade;
	notesHit: number;
	notesTotal: number;
	/** Per-note scoring breakdown for detail view */
	noteResults: NoteResult[];
	/** Timing diagnostics (early/late bias, spread). Optional for backward compat. */
	timing?: TimingDiagnostics;
	/**
	 * The audio check shown beside the score (`scoring/frame-coverage.ts`).
	 * Optional: absent on sessions scored before 2026-10-07 and on paths that
	 * did not hand the pipeline their readings.
	 */
	audioCheck?: AudioCheck;
}

export interface LickProgress {
	attempts: number;
	averageScore: number;
	bestScore: number;
	/** Unix ms timestamp of last attempt */
	lastAttempt: number;
	/** Last tempo (BPM) used for this lick, so users can resume where they left off */
	lastTempo?: number;
}

export interface CategoryProgress {
	category: PhraseCategory;
	attemptsTotal: number;
	averageScore: number;
	bestScore: number;
	lastAttempt: number;
}

export interface AdaptiveState {
	currentLevel: number;
	pitchComplexity: number;
	rhythmComplexity: number;
	/** Circular buffer of last 25 overall scores (for display) */
	recentScores: number[];
	/** Circular buffer of last 25 pitch accuracy scores */
	recentPitchScores: number[];
	/** Circular buffer of last 25 rhythm accuracy scores */
	recentRhythmScores: number[];
	/** Total attempts at current level */
	attemptsAtLevel: number;
	/** Attempts since last difficulty change (min of pitch/rhythm cooldowns) */
	attemptsSinceChange: number;
	/** Independent cooldown for pitch complexity changes */
	pitchAttemptsSinceChange: number;
	/** Independent cooldown for rhythm complexity changes */
	rhythmAttemptsSinceChange: number;
}

export interface UserProgress {
	adaptive: AdaptiveState;
	sessions: SessionResult[];
	categoryProgress: Record<string, CategoryProgress>;
	/** Per-key accuracy tracking */
	keyProgress: Partial<Record<PitchClass, { attempts: number; averageScore: number }>>;
	/** Per-scale proficiency levels (1-100) */
	scaleProficiency: Partial<Record<ScaleType, ScaleProficiency>>;
	/** Per-key proficiency levels (1-100) */
	keyProficiency: Partial<Record<PitchClass, KeyProficiency>>;
	/** Per-lick progress tracking, keyed by phraseId */
	lickProgress: Partial<Record<string, LickProgress>>;
	totalPracticeTime: number;
	streakDays: number;
	lastPracticeDate: string;
}

// ── Long-term tracking types ─────────────────────────────────────

export interface GradeDistribution {
	perfect: number;
	great: number;
	good: number;
	fair: number;
	tryAgain: number;
}

/** A cumulative progression slice of a workout. All slices share its elapsed time. */
export type DailyLickSlice = {
	workout: string;
	progression: string;
	attempts: number;
	minutes: number | null;
	scores?: { overall: number; pitch: number; rhythm: number; grades: Record<keyof GradeDistribution, number> };
};

/** Compact daily summary — persists indefinitely, never pruned */
export interface DailySummary {
	date: string;                          // "YYYY-MM-DD"
	sessionCount: number;                  // total = ear + lick
	/**
	 * Scored ear-training attempts on this date. Optional only for backward
	 * compatibility with summaries written before the split was introduced;
	 * when reading, treat undefined as `sessionCount` (pre-split summaries
	 * came from the ear-training-only era).
	 */
	earTrainingSessions?: number;
	/**
	 * Scored lick-practice key-attempts on this date. Optional for backward
	 * compatibility with pre-split summaries (treat undefined as 0).
	 */
	lickPracticeSessions?: number;
	/** Compact source identities survive detailed session-log pruning. */
	lickSlices?: DailyLickSlice[];
	/**
	 * Lick practice's own recorded length plus an estimate for ear-training
	 * attempts, which record none — see EAR_MINUTES_PER_ATTEMPT. Whole
	 * minutes. Complete source logs correct historical estimates; verified
	 * snapshots survive pruning and take precedence over unverified totals.
	 */
	practiceMinutes: number;
	/** The cached scalar came from the obsolete attempt-count formula, not elapsed time. */
	practiceTimeUnavailable?: boolean;
	/** Source-derived time and its coverage, kept together so old clients cannot
	 * turn a stale practiceMinutes overwrite into a verified correction. */
	practiceTime?: {
		minutes: number; earTrainingSessions: number; lickPracticeSessions: number;
		/** Absent only in the first provenance format; present on new corrections. */
		earMinutes?: number; lickMinutes?: number;
	};
	avgOverall: number;                    // 0-1
	avgPitch: number;                      // 0-1
	avgRhythm: number;                     // 0-1
	bestScore: number;                     // 0-1
	notesTotal: number;
	notesHit: number;
	grades: GradeDistribution;
	categories: Record<string, number>;    // category → session count
	/** Snapshot of adaptive pitchComplexity at end of day. Set on ear-training only. */
	pitchComplexity?: number;
	/** Snapshot of adaptive rhythmComplexity at end of day. Set on ear-training only. */
	rhythmComplexity?: number;
	/**
	 * Snapshot of Tonal Mastery (avg proficiency across all scales + keys, 0-100)
	 * at end of day. Set on ear-training only; the primary line in the trend chart.
	 */
	tonalMastery?: number;
	/**
	 * Snapshot of every attempted scale's proficiency level (1-100) at end of
	 * day. Set on ear-training only; drives the per-scale trend chart, which
	 * needs a durable series because `progress.sessions` is pruned at
	 * MAX_SESSIONS while proficiency accumulates forever.
	 */
	scaleLevels?: Partial<Record<ScaleType, number>>;
}

export interface ProgressMeta {
	/** Local cache identity, discarded when practice history is reset. */
	historyId?: string;
	version: number;
	lastAggregationTimestamp: number;
	longestStreak: number;
	longestStreakEndDate: string;
	allTimeSessionCount: number;
}

export interface PeriodStats {
	/** Days excluded from practiceMinutes because their duration cannot be recovered. */
	missingPracticeTimeDays?: number;
	sessionCount: number;
	avgOverall: number;
	avgPitch: number;
	avgRhythm: number;
	practiceMinutes: number;
	practiceDays: number;
}

export interface PeriodComparison {
	current: PeriodStats;
	previous: PeriodStats;
	delta: PeriodDelta;
}

export interface PeriodDelta {
	sessionCount: number;
	avgOverall: number;
	avgPitch: number;
	avgRhythm: number;
	practiceMinutes: number;
	practiceDays: number;
}
