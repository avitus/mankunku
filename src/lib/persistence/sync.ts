import type { VocalRanges } from '$lib/music/vocal-ranges';
import type { AudioCheck } from '$lib/scoring/frame-coverage';
import { readPracticeTime } from './practice-time';
/**
 * Sync orchestrator module.
 *
 * Provides bidirectional synchronization functions between the local browser
 * persistence layer (localStorage / IndexedDB) and the Supabase cloud
 * database / storage.  This is the central coordination point for
 * cross-device data persistence, implementing a last-write-wins conflict
 * resolution strategy via Supabase `upsert` with `updated_at` timestamps.
 *
 * Design rules:
 *  • Every function is wrapped in try/catch and logs warnings on failure.
 *  • No function ever throws — offline resilience is preserved.
 *  • Every function validates the user is authenticated via `getUser()`
 *    before attempting any cloud operation.
 *  • This module contains ONLY pure async functions — no Svelte state
 *    store imports, no side effects.
 */

// ── External type imports ────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js';

// ── Internal type imports ────────────────────────────────────────────
import type { Database, Json } from '$lib/supabase/types';
import type {
	UserProgress,
	SessionResult,
	ScaleProficiency,
	KeyProficiency,
	AdaptiveState,
	CategoryProgress,
	DailySummary,
	GradeDistribution
} from '$lib/types/progress';
import { PITCH_CLASSES, type Phrase, type PhraseCategory, type PitchClass } from '$lib/types/music';
import type { LickPracticeProgress, LickProgressHistory } from '$lib/types/lick-practice';
import type {
	TrickPracticeKeyProgress,
	TrickPracticeProgress,
	TrickProgressHistory,
	TrickProgressPoint
} from '$lib/types/tricks';
import type { LickMergeMeta } from './lick-metadata-merge';
import type { Grade, NoteResult, TimingDiagnostics } from '$lib/types/scoring';
import { SCALE_UNLOCK_ORDER, type ScaleType } from '$lib/tonality/tonality';
import { MAX_HISTORY_POINTS as MAX_TRICK_HISTORY_POINTS, MAX_SESSIONS } from './limits';
import { getUserCoalesced } from '$lib/supabase/get-user';

// ── Type alias for convenience ───────────────────────────────────────

/** Supabase client parameterized with the Mankunku database schema. */
type SupabaseDB = SupabaseClient<Database>;

/**
 * Tri-state result of a cloud load. The distinction is load-bearing: `error`
 * means the cloud truth is UNKNOWN (auth/network/query failure) and callers must
 * NOT treat local as authoritative or push/prune; `empty` means the read
 * succeeded and there is affirmatively no row (a new account); `ok` carries the
 * data. Conflating error with empty is what let a fresh / hydration-failed
 * device clobber real cloud data.
 */
export type CloudLoad<T> = { status: 'ok'; data: T } | { status: 'empty' } | { status: 'error' };

/** Minimal typed interface for settings passed to syncSettingsToCloud. */
interface SyncableSettings {
	vocalRanges?: VocalRanges;
	tuneBackingStyles?: Record<string, string>;
	tuneTempos?: Record<string, number>;
	instrumentId: string;
	defaultTempo: number;
	masterVolume: number;
	metronomeEnabled: boolean;
	metronomeVolume: number;
	backingTrackEnabled: boolean;
	backingInstrument: string;
	backingTrackVolume: number;
	swing: number;
	theme: string;
	onboardingComplete: boolean;
	tonalityOverride: unknown;
	highestNote: number | null;
	backingStyle: string;
	bleedFilterEnabled: boolean;
}

/** Exhaustive field mapping; a partial settings save must omit every untouched column. */
const SETTINGS_COLUMNS = {
	vocalRanges: 'vocal_ranges',
	instrumentId: 'instrument_id',
	defaultTempo: 'default_tempo',
	masterVolume: 'master_volume',
	metronomeEnabled: 'metronome_enabled',
	metronomeVolume: 'metronome_volume',
	backingTrackEnabled: 'backing_track_enabled',
	backingInstrument: 'backing_instrument',
	backingTrackVolume: 'backing_track_volume',
	swing: 'swing',
	theme: 'theme',
	onboardingComplete: 'onboarding_complete',
	tonalityOverride: 'tonality_override',
	highestNote: 'highest_note',
	backingStyle: 'backing_style',
	tuneBackingStyles: 'tune_backing_styles',
	tuneTempos: 'tune_tempos',
	bleedFilterEnabled: 'bleed_filter_enabled'
} as const satisfies Record<keyof SyncableSettings, keyof Database['public']['Tables']['user_settings']['Insert']>;

// ── Constants ────────────────────────────────────────────────────────

/** Pattern for allowed session ID characters (alphanumeric, hyphen, underscore). */
const SAFE_ID_RE = /^[a-zA-Z0-9_-]+$/;

/** Runtime sets for validating tonality values from the database. */
const VALID_KEYS = new Set<string>(PITCH_CLASSES);
const VALID_SCALE_TYPES = new Set<string>(SCALE_UNLOCK_ORDER);

/** Validate that a value has the expected Tonality shape ({ key, scaleType }). */
function isValidTonality(value: unknown): boolean {
	if (value == null || typeof value !== 'object') return false;
	const obj = value as Record<string, unknown>;
	return typeof obj.key === 'string' && VALID_KEYS.has(obj.key)
		&& typeof obj.scaleType === 'string' && VALID_SCALE_TYPES.has(obj.scaleType);
}

// ── Helper ───────────────────────────────────────────────────────────

/**
 * Retrieve the authenticated user ID, or `null` if not signed in.
 * Uses `getUser()` (not `getSession()`) for server-side JWT validation
 * per the server-side JWT validation rule — coalesced, so the calls a
 * page-load hydration makes at once share one request (MANKUNKU-1Q).
 */
async function getAuthUserId(supabase: SupabaseDB): Promise<string | null> {
	const {
		data: { user }
	} = await getUserCoalesced(supabase);
	return user?.id ?? null;
}

// ═════════════════════════════════════════════════════════════════════
//  Progress sync
// ═════════════════════════════════════════════════════════════════════

/**
 * Upsert the full `UserProgress` object to the cloud.
 *
 * Writes to four tables in order:
 *  1. `user_progress`   — aggregate progress row
 *  2. `session_results`  — individual session history (capped at MAX_SESSIONS)
 *  3. `scale_proficiency` — per-scale proficiency records
 *  4. `key_proficiency`   — per-key proficiency records
 *
 * If any step fails the function logs a warning and returns without
 * propagating the error.
 */
export async function syncProgressToCloud(
	supabase: SupabaseDB,
	progress: UserProgress
): Promise<boolean> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return false;

		// 1. Upsert aggregate progress
		const { error: progressError } = await supabase.from('user_progress').upsert(
			{
				user_id: userId,
				adaptive_state: progress.adaptive as unknown as Json,
				category_progress: progress.categoryProgress as unknown as Json,
				key_progress: progress.keyProgress as unknown as Json,
				total_practice_time: progress.totalPracticeTime,
				streak_days: progress.streakDays,
				last_practice_date: progress.lastPracticeDate,
				updated_at: new Date().toISOString()
			},
			{ onConflict: 'user_id' }
		);

		if (progressError) {
			console.warn('Failed to sync progress to cloud:', progressError);
			return false;
		}

		// 2. Upsert session results (cap at MAX_SESSIONS)
		const sessionRows = progress.sessions.slice(0, MAX_SESSIONS).map((s) => ({
			id: s.id,
			user_id: userId,
			phrase_id: s.phraseId,
			phrase_name: s.phraseName,
			category: s.category as string,
			key: s.key as string,
			scale_type: (s.scaleType as string) ?? null,
			tempo: s.tempo,
			difficulty_level: s.difficultyLevel,
			pitch_accuracy: s.pitchAccuracy,
			rhythm_accuracy: s.rhythmAccuracy,
			overall: s.overall,
			grade: s.grade as string,
			notes_hit: s.notesHit,
			notes_total: s.notesTotal,
			note_results: s.noteResults as unknown as Json,
			timing: (s.timing ?? null) as unknown as Json,
			audio_check: (s.audioCheck ?? null) as unknown as Json,
			timestamp: s.timestamp,
			source: (s.source as string) ?? null
		}));

		// Track whether every detail row synced. If any row is left unsynced we
		// return false so the outbox retries instead of dequeuing a partial push.
		let allDetailsOk = true;

		if (sessionRows.length > 0) {
			const { error: sessionsError } = await supabase
				.from('session_results')
				.upsert(sessionRows, { onConflict: 'id' });

			if (sessionsError) {
				// A single poisoned id (e.g. a legacy global-id collision with
				// another user's row) fails the whole batch with 42501. Fall back
				// to per-row upserts so one bad row can't freeze session sync.
				// NOTE: no prune — cloud sessions are unioned across devices and are
				// only ever deleted by an explicit reset (deleteProgressDetailsFromCloud).
				console.warn('Batch session upsert failed; retrying per-row:', sessionsError);
				for (const row of sessionRows) {
					const { error: rowError } = await supabase
						.from('session_results')
						.upsert(row, { onConflict: 'id' });
					if (rowError) {
						console.warn(`Failed to sync session ${row.id}:`, rowError);
						allDetailsOk = false;
					}
				}
			}
		}

		// 3. Upsert scale proficiency entries
		const scaleRows = Object.entries(progress.scaleProficiency)
			.filter((entry): entry is [string, ScaleProficiency] => entry[1] !== undefined)
			.map(([scaleId, prof]) => ({
				user_id: userId,
				scale_id: scaleId,
				level: prof.level,
				recent_scores: prof.recentScores.map((s) => Math.round(s * 100)),
				attempts_at_level: prof.attemptsAtLevel,
				attempts_since_change: prof.attemptsSinceChange,
				total_attempts: prof.totalAttempts
			}));

		if (scaleRows.length > 0) {
			const { error: scaleError } = await supabase
				.from('scale_proficiency')
				.upsert(scaleRows, { onConflict: 'user_id,scale_id' });

			if (scaleError) {
				console.warn('Failed to sync scale proficiency to cloud:', scaleError);
				allDetailsOk = false;
			}
		}

		// 4. Upsert key proficiency entries
		const keyRows = Object.entries(progress.keyProficiency)
			.filter((entry): entry is [string, KeyProficiency] => entry[1] !== undefined)
			.map(([key, prof]) => ({
				user_id: userId,
				key,
				level: prof.level,
				recent_scores: prof.recentScores.map((s) => Math.round(s * 100)),
				attempts_at_level: prof.attemptsAtLevel,
				attempts_since_change: prof.attemptsSinceChange,
				total_attempts: prof.totalAttempts
			}));

		if (keyRows.length > 0) {
			const { error: keyError } = await supabase
				.from('key_proficiency')
				.upsert(keyRows, { onConflict: 'user_id,key' });

			if (keyError) {
				console.warn('Failed to sync key proficiency to cloud:', keyError);
				allDetailsOk = false;
			}
		}
		return allDetailsOk;
	} catch (error) {
		console.warn('Failed to sync progress to cloud:', error);
		return false;
	}
}

/**
 * Delete all detail rows (session_results, scale_proficiency, key_proficiency)
 * for the authenticated user. Called during progress reset to remove orphaned
 * rows that `syncProgressToCloud` would skip when the arrays are empty.
 */
export async function deleteProgressDetailsFromCloud(
	supabase: SupabaseDB
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		const tables = ['session_results', 'scale_proficiency', 'key_proficiency'] as const;
		for (const table of tables) {
			const { error } = await supabase.from(table).delete().eq('user_id', userId);
			if (error) {
				console.warn(`Failed to delete ${table} from cloud:`, error);
			}
		}
	} catch (error) {
		console.warn('Failed to delete progress details from cloud:', error);
	}
}

/**
 * Fetch the user's progress from Supabase and reconstruct a full
 * `UserProgress` object.
 *
 * Returns a tri-state (see CloudLoad): `error` on any auth/query failure (the
 * caller must NOT treat local as authoritative), `empty` when there is
 * affirmatively no aggregate row (a new account), `ok` with the data. A partial
 * pull (one sub-query errors) reports `error` — never an object with fewer
 * sessions than really exist, which the caller could misread and clobber cloud.
 */
export async function loadProgressFromCloud(
	supabase: SupabaseDB
): Promise<CloudLoad<UserProgress>> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return { status: 'error' };

		// Fetch aggregate progress row
		const { data: progressRow, error: progressError } = await supabase
			.from('user_progress')
			.select('*')
			.eq('user_id', userId)
			.maybeSingle();

		if (progressError) {
			console.warn('Failed to load progress from cloud:', progressError);
			return { status: 'error' };
		}
		if (!progressRow) return { status: 'empty' };

		// Fetch session results (newest first, capped at MAX_SESSIONS)
		const { data: sessions, error: sessionsError } = await supabase
			.from('session_results')
			.select('*')
			.eq('user_id', userId)
			.order('timestamp', { ascending: false })
			.limit(MAX_SESSIONS);

		if (sessionsError) {
			console.warn('Failed to load session results from cloud:', sessionsError);
			return { status: 'error' };
		}

		// Fetch per-scale proficiency rows
		const { data: scales, error: scalesError } = await supabase
			.from('scale_proficiency')
			.select('*')
			.eq('user_id', userId);

		if (scalesError) {
			console.warn('Failed to load scale proficiency from cloud:', scalesError);
			return { status: 'error' };
		}

		// Fetch per-key proficiency rows
		const { data: keys, error: keysError } = await supabase
			.from('key_proficiency')
			.select('*')
			.eq('user_id', userId);

		if (keysError) {
			console.warn('Failed to load key proficiency from cloud:', keysError);
			return { status: 'error' };
		}

		// ── Map session_results rows → SessionResult[] ──
		const mappedSessions: SessionResult[] = (sessions ?? []).map((row) => ({
			id: row.id,
			timestamp: row.timestamp,
			phraseId: row.phrase_id,
			phraseName: row.phrase_name,
			category: row.category as PhraseCategory,
			key: row.key as PitchClass,
			scaleType: row.scale_type != null
				? (row.scale_type as ScaleType)
				: undefined,
			// NULL source (legacy / old-client rows) reads as ear-training.
			source: (row.source as 'ear-training' | 'lick-practice' | null) ?? 'ear-training',
			tempo: row.tempo,
			difficultyLevel: row.difficulty_level,
			pitchAccuracy: row.pitch_accuracy,
			rhythmAccuracy: row.rhythm_accuracy,
			overall: row.overall,
			grade: row.grade as Grade,
			notesHit: row.notes_hit,
			notesTotal: row.notes_total,
			noteResults: row.note_results as unknown as NoteResult[],
			timing: row.timing != null
				? (row.timing as unknown as TimingDiagnostics)
				: undefined,
			audioCheck: row.audio_check != null
				? (row.audio_check as unknown as AudioCheck)
				: undefined
		}));

		// ── Map scale_proficiency rows → Record<ScaleType, ScaleProficiency> ──
		const scaleProficiency: Partial<Record<ScaleType, ScaleProficiency>> = {};
		for (const row of scales ?? []) {
			scaleProficiency[row.scale_id as ScaleType] = {
				level: row.level,
				recentScores: row.recent_scores.map((s: number) => s / 100),
				attemptsAtLevel: row.attempts_at_level,
				attemptsSinceChange: row.attempts_since_change,
				totalAttempts: row.total_attempts
			};
		}

		// ── Map key_proficiency rows → Record<PitchClass, KeyProficiency> ──
		const keyProficiency: Partial<Record<PitchClass, KeyProficiency>> = {};
		for (const row of keys ?? []) {
			keyProficiency[row.key as PitchClass] = {
				level: row.level,
				recentScores: row.recent_scores.map((s: number) => s / 100),
				attemptsAtLevel: row.attempts_at_level,
				attemptsSinceChange: row.attempts_since_change,
				totalAttempts: row.total_attempts
			};
		}

		// ── Assemble and return UserProgress ──
		return {
			status: 'ok',
			data: {
				adaptive: progressRow.adaptive_state as unknown as AdaptiveState,
				sessions: mappedSessions,
				categoryProgress: progressRow.category_progress as unknown as Record<string, CategoryProgress>,
				keyProgress: progressRow.key_progress as unknown as Partial<
					Record<PitchClass, { attempts: number; averageScore: number }>
				>,
				scaleProficiency,
				keyProficiency,
				lickProgress: {},
				totalPracticeTime: progressRow.total_practice_time,
				streakDays: progressRow.streak_days,
				lastPracticeDate: progressRow.last_practice_date
			}
		};
	} catch (error) {
		console.warn('Failed to load progress from cloud:', error);
		return { status: 'error' };
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Daily summary sync
// ═════════════════════════════════════════════════════════════════════

// One database-clock stamp covers the read and all writes of this flush.
export async function dailyUploadStartedAt(supabase: SupabaseDB): Promise<string> {
	const { data, error } = await supabase.rpc('daily_upload_started_at');
	if (error || !data) throw new Error('Daily reset check failed — deferring push', { cause: error });
	return data;
}

/** Encode the daily aggregate and its known source identities for the owner-scoped upsert. */
function dailySummaryToRow(
	userId: string,
	s: DailySummary, startedAt: string
): Database['public']['Tables']['daily_summaries']['Insert'] {
	const row: Database['public']['Tables']['daily_summaries']['Insert'] = {
		user_id: userId,
		date: s.date,
		session_count: s.sessionCount,
		ear_training_sessions: s.earTrainingSessions ?? s.sessionCount,
		lick_practice_sessions: s.lickPracticeSessions ?? 0,
		practice_minutes: s.practiceMinutes,
		practice_time_unavailable: s.practiceTimeUnavailable ?? false,
		avg_overall: s.avgOverall,
		avg_pitch: s.avgPitch,
		avg_rhythm: s.avgRhythm,
		best_score: s.bestScore,
		notes_total: s.notesTotal,
		notes_hit: s.notesHit,
		grades: s.grades as unknown as Json,
		categories: s.categories as unknown as Json,
		updated_at: startedAt
	};
	// Snapshot columns aren't derivable, so absent means "this device never
	// knew", not "cleared" — an explicit null would ride the (user_id,date)
	// conflict update and erase another device's stored snapshot. Omit the
	// key instead; with `defaultToNull: false` the upsert leaves the stored
	// value untouched. Reset deletes rows, so nothing needs to null one here.
	if (s.lickSlices?.length) {
		row.lick_slices = s.lickSlices;
		// Explicit null lets the trigger distinguish this device's historical scalar
		// from the stored snapshot during an ON CONFLICT update.
		row.practice_time = s.practiceTime ?? null;
	} else if (s.practiceTime !== undefined) {
		row.practice_time = s.practiceTime;
	}
	if (s.pitchComplexity !== undefined) row.pitch_complexity = s.pitchComplexity;
	if (s.rhythmComplexity !== undefined) row.rhythm_complexity = s.rhythmComplexity;
	if (s.tonalMastery !== undefined) row.tonal_mastery = s.tonalMastery;
	if (s.scaleLevels !== undefined) row.scale_levels = s.scaleLevels as unknown as Json;
	return row;
}

/** Restore a cached day, including rows written before source identities were recorded. */
function rowToDailySummary(row: {
	date: string;
	session_count: number;
	ear_training_sessions: number;
	lick_practice_sessions: number;
	practice_minutes: number;
	lick_slices?: Json | null;
	practice_time?: Json | null;
	practice_time_unavailable?: boolean;
	avg_overall: number;
	avg_pitch: number;
	avg_rhythm: number;
	best_score: number;
	notes_total: number;
	notes_hit: number;
	grades: Json;
	categories: Json;
	pitch_complexity: number | null;
	rhythm_complexity: number | null;
	tonal_mastery: number | null;
	scale_levels: Json | null;
}): DailySummary {
	return {
		date: row.date,
		sessionCount: row.session_count,
		earTrainingSessions: row.ear_training_sessions,
		lickPracticeSessions: row.lick_practice_sessions,
		practiceMinutes: row.practice_minutes,
		lickSlices: (row.lick_slices ?? undefined) as DailySummary['lickSlices'],
		practiceTimeUnavailable: row.practice_time_unavailable ?? false,
		practiceTime: readPracticeTime(row.practice_time, {
			sessionCount: row.session_count,
			earTrainingSessions: row.ear_training_sessions,
			lickPracticeSessions: row.lick_practice_sessions
		}),
		avgOverall: row.avg_overall,
		avgPitch: row.avg_pitch,
		avgRhythm: row.avg_rhythm,
		bestScore: row.best_score,
		notesTotal: row.notes_total,
		notesHit: row.notes_hit,
		grades: (row.grades ?? {}) as unknown as GradeDistribution,
		categories: (row.categories ?? {}) as unknown as Record<string, number>,
		pitchComplexity: row.pitch_complexity ?? undefined,
		rhythmComplexity: row.rhythm_complexity ?? undefined,
		tonalMastery: row.tonal_mastery ?? undefined,
		scaleLevels: (row.scale_levels as DailySummary['scaleLevels']) ?? undefined
	};
}

/**
 * Upsert a single day's summary to the cloud.
 * Called after every aggregateSession() so each device's edits propagate.
 */
export async function syncDailySummaryToCloud(
	supabase: SupabaseDB,
	summary: DailySummary
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		const { error } = await supabase
			.from('daily_summaries')
			.upsert(dailySummaryToRow(userId, summary, await dailyUploadStartedAt(supabase)), {
				onConflict: 'user_id,date',
				defaultToNull: false
			});

		if (error) {
			console.warn('Failed to sync daily summary to cloud:', error);
		}
	} catch (error) {
		console.warn('Failed to sync daily summary to cloud:', error);
	}
}

/**
 * Bulk-upsert all local daily summaries. Used after a fresh login flushes
 * any offline-only days that the cloud doesn't yet know about.
 */
export async function syncAllDailySummariesToCloud(
	supabase: SupabaseDB,
	summaries: DailySummary[],
	expectedOwner?: string,
	current: () => boolean = () => true,
	startedAt?: string
): Promise<void> {
	try {
		if (summaries.length === 0) return;
		const userId = await getAuthUserId(supabase);
		if (expectedOwner && userId !== expectedOwner) throw new Error('Daily summary account changed');
		if (!userId) return;

		// Batch by identical key shape: supabase-js unions the keys of a bulk
		// payload, so batching a snapshot-less day with a snapshot-bearing one
		// would fill the missing snapshot keys back in (null or DEFAULT) and
		// erase stored values on the conflict update.
		const stamp = startedAt ?? await dailyUploadStartedAt(supabase);
		const groups = new Map<string, ReturnType<typeof dailySummaryToRow>[]>();
		for (const s of summaries) {
			const row = dailySummaryToRow(userId, s, stamp);
			const shape = Object.keys(row).sort().join(',');
			const group = groups.get(shape);
			if (group) group.push(row);
			else groups.set(shape, [row]);
		}
		for (const rows of groups.values()) {
			if (!current()) return;
			const { error } = await supabase
				.from('daily_summaries')
				.upsert(rows, { onConflict: 'user_id,date', defaultToNull: false });

			if (error) throw error;
		}
	} catch (error) {
		console.warn('Failed to bulk-sync daily summaries to cloud:', error);
		throw error;
	}
}

/**
 * Fetch every daily summary the cloud has for the current user.
 * An empty array means the authenticated account has no rows. A failed read
 * or account mismatch defers reconciliation until the owner can be verified.
 */
export async function loadDailySummariesFromCloud(
	supabase: SupabaseDB, expectedOwner?: string
): Promise<DailySummary[] | null> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId || (expectedOwner && expectedOwner !== userId)) return null;

		// PostgREST caps a response at 1,000 rows. Read every page before
		// reconciliation so a fresh device also receives the most recent days.
		const pageSize = 1000;
		const summaries: DailySummary[] = [];
		for (let from = 0; ; from += pageSize) {
			const { data, error } = await supabase
				.from('daily_summaries')
				.select('*')
				.eq('user_id', userId)
				.order('date', { ascending: true })
				.range(from, from + pageSize - 1);
			if (error) throw error;
			const rows = data ?? [];
			summaries.push(...rows.map(rowToDailySummary));
			if (rows.length < pageSize) return summaries;
		}
	} catch (error) {
		console.warn('Failed to load daily summaries from cloud:', error);
		return null;
	}
}

/**
 * Delete every daily summary for the current user — called from
 * resetProgress alongside session_results / proficiency cleanup.
 */
export async function deleteDailySummariesFromCloud(
	supabase: SupabaseDB
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		// This client already persisted a separate workout-report reset. Older
		// clients use the table DELETE, which now also resets their reports.
		const { error } = await supabase.rpc('clear_daily_practice_summaries', { p_user_id: userId });

		if (error) {
			console.warn('Failed to delete daily summaries from cloud:', error);
		}
	} catch (error) {
		console.warn('Failed to delete daily summaries from cloud:', error);
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Settings sync
// ═════════════════════════════════════════════════════════════════════

/**
 * Upsert changed user settings to the `user_settings` table. Omitted fields
 * stay untouched, including choices made on another device since hydration.
 *
 * The `settings` parameter is typed via the `SyncableSettings` interface
 * which mirrors the fields from `settings.svelte.ts` defaults.
 */
export async function syncSettingsToCloud(
	supabase: SupabaseDB,
	settings: Partial<SyncableSettings>
): Promise<boolean> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return false;

		const row = {
			user_id: userId,
			instrument_id: settings.instrumentId,
			default_tempo: settings.defaultTempo,
			master_volume: settings.masterVolume,
			metronome_enabled: settings.metronomeEnabled,
			metronome_volume: settings.metronomeVolume,
			backing_track_enabled: settings.backingTrackEnabled,
			backing_instrument: settings.backingInstrument,
			backing_track_volume: settings.backingTrackVolume,
			swing: settings.swing,
			theme: settings.theme,
			onboarding_complete: settings.onboardingComplete,
			tonality_override: (settings.tonalityOverride ?? null) as Json,
			highest_note: settings.highestNote ?? null,
			vocal_ranges: settings.vocalRanges ?? {},
			backing_style: settings.backingStyle,
			tune_backing_styles: settings.tuneBackingStyles ?? {},
			tune_tempos: settings.tuneTempos ?? {},
			bleed_filter_enabled: settings.bleedFilterEnabled,
			updated_at: new Date().toISOString()
		};
		for (const key of Object.keys(SETTINGS_COLUMNS) as (keyof SyncableSettings)[]) {
			if (!Object.hasOwn(settings, key)) Reflect.deleteProperty(row, SETTINGS_COLUMNS[key]);
		}
		const { error } = await supabase.from('user_settings').upsert(
			row,
			{ onConflict: 'user_id' }
		);

		if (error) {
			console.warn('Failed to sync settings to cloud:', error);
			return false;
		}
		return true;
	} catch (error) {
		console.warn('Failed to sync settings to cloud:', error);
		return false;
	}
}

/**
 * Fetch user settings from the `user_settings` table.
 *
 * Tri-state (see CloudLoad): `error` on auth/query failure (caller keeps local,
 * does NOT clobber), `empty` when no row (new account), `ok` with camelCase
 * values matching the Settings interface.
 */
export async function loadSettingsFromCloud(
	supabase: SupabaseDB
): Promise<CloudLoad<Record<string, unknown>>> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return { status: 'error' };

		const { data, error } = await supabase
			.from('user_settings')
			.select('*')
			.eq('user_id', userId)
			.maybeSingle();

		if (error) {
			console.warn('Failed to load settings from cloud:', error);
			return { status: 'error' };
		}
		if (!data) return { status: 'empty' };

		return {
			status: 'ok',
			data: {
				instrumentId: data.instrument_id,
				defaultTempo: data.default_tempo,
				masterVolume: data.master_volume,
				metronomeEnabled: data.metronome_enabled,
				metronomeVolume: data.metronome_volume,
				backingTrackEnabled: data.backing_track_enabled ?? false,
				backingInstrument: data.backing_instrument ?? 'piano',
				backingTrackVolume: data.backing_track_volume ?? 0.6,
				swing: data.swing,
				theme: data.theme,
				onboardingComplete: data.onboarding_complete,
				tonalityOverride: isValidTonality(data.tonality_override) ? data.tonality_override : null,
				highestNote: data.highest_note ?? null,
				vocalRanges: data.vocal_ranges ?? {},
				backingStyle: data.backing_style ?? 'swing',
				tuneBackingStyles: data.tune_backing_styles ?? {},
				tuneTempos: data.tune_tempos ?? {},
				bleedFilterEnabled: data.bleed_filter_enabled ?? false
			}
		};
	} catch (error) {
		console.warn('Failed to load settings from cloud:', error);
		return { status: 'error' };
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Tour state sync
// ═════════════════════════════════════════════════════════════════════

/**
 * Shape of the `tour_state` JSONB column on user_settings.
 * Both arrays are deduplicated lists of tour identifiers.
 */
export interface SyncableTourState {
	completed: string[];
	dismissed: string[];
}

/**
 * Tri-state read of the tour_state column for an already-verified user. The
 * distinction is load-bearing for `syncTourStateToCloud`: `error` means the
 * cloud set is UNKNOWN and must not be merged against (the union would be
 * local-only and overwrite another device's completions), `missing` is an
 * affirmative no-row (a fresh account), `ok` carries the narrowed column — an
 * existing row whose column was never written reads `ok` with empty sets.
 */
type TourStateRead =
	| { status: 'ok'; data: SyncableTourState }
	| { status: 'missing' }
	| { status: 'error' };

/**
 * Read one user's `tour_state` column as a `TourStateRead`: a query error is
 * `error`, no row is `missing`, and a present row is narrowed to its string
 * arrays — a NULL or malformed column reads `ok` with empty sets, which is
 * safe to merge against.
 */
async function readTourStateRow(supabase: SupabaseDB, userId: string): Promise<TourStateRead> {
	const { data, error } = await supabase
		.from('user_settings')
		.select('tour_state')
		.eq('user_id', userId)
		.maybeSingle();

	if (error) {
		console.warn('Failed to load tour state from cloud:', error);
		return { status: 'error' };
	}
	if (!data) return { status: 'missing' };

	const raw = data.tour_state as unknown;
	if (!raw || typeof raw !== 'object') return { status: 'ok', data: { completed: [], dismissed: [] } };
	const obj = raw as Record<string, unknown>;
	const completed = Array.isArray(obj.completed)
		? (obj.completed.filter((v) => typeof v === 'string') as string[])
		: [];
	const dismissed = Array.isArray(obj.dismissed)
		? (obj.dismissed.filter((v) => typeof v === 'string') as string[])
		: [];
	return { status: 'ok', data: { completed, dismissed } };
}

/**
 * Upsert tour completion state into the user_settings.tour_state column.
 *
 * Uses a partial upsert keyed on user_id so we don't clobber the rest of the
 * settings row. If the user has no settings row yet (rare — onboarding writes
 * one), the upsert creates a default-row with only tour_state populated.
 *
 * A FAILED remote read skips the write entirely: the merge below unions with
 * the remote set, so merging against "nothing" would push the local-only set
 * wholesale over a row holding another device's completions (the 2026-07-13
 * read-failure clobber class). The caller is fire-and-forget; the next local
 * tour event retries the push.
 */
export async function syncTourStateToCloud(
	supabase: SupabaseDB,
	state: SyncableTourState
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		// Tour completion is a set, not a snapshot: completing tour A on one
		// device while another device completes tour B should produce the
		// union, not whichever wrote last. Read remote first and merge before
		// upserting.
		const remote = await readTourStateRow(supabase, userId);
		if (remote.status === 'error') {
			console.warn('Skipping tour state push: remote read failed, cloud set unknown');
			return;
		}
		const base = remote.status === 'ok' ? remote.data : { completed: [], dismissed: [] };
		const merged: SyncableTourState = {
			completed: [...new Set([...base.completed, ...state.completed])],
			dismissed: [...new Set([...base.dismissed, ...state.dismissed])]
		};

		const { error } = await supabase.from('user_settings').upsert(
			{
				user_id: userId,
				tour_state: merged as unknown as Json,
				updated_at: new Date().toISOString()
			},
			{ onConflict: 'user_id' }
		);

		if (error) {
			console.warn('Failed to sync tour state to cloud:', error);
		}
	} catch (error) {
		console.warn('Failed to sync tour state to cloud:', error);
	}
}

/**
 * Fetch tour completion state for the current user.
 * Returns null when unauthenticated, or an empty object when the column has
 * never been written.
 */
export async function loadTourStateFromCloud(
	supabase: SupabaseDB
): Promise<SyncableTourState | null> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return null;

		const read = await readTourStateRow(supabase, userId);
		return read.status === 'ok' ? read.data : null;
	} catch (error) {
		console.warn('Failed to load tour state from cloud:', error);
		return null;
	}
}

/**
 * REPLACE the cloud tour_state with an empty set — the deliberate destructive
 * path for `resetTours`. `syncTourStateToCloud` unions with the remote row, so
 * pushing a cleared set through it would be a no-op; this overwrites instead.
 */
export async function clearTourStateInCloud(supabase: SupabaseDB): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		const empty: SyncableTourState = { completed: [], dismissed: [] };
		const { error } = await supabase.from('user_settings').upsert(
			{
				user_id: userId,
				tour_state: empty as unknown as Json,
				updated_at: new Date().toISOString()
			},
			{ onConflict: 'user_id' }
		);

		if (error) {
			console.warn('Failed to clear tour state in cloud:', error);
		}
	} catch (error) {
		console.warn('Failed to clear tour state in cloud:', error);
	}
}

// ═════════════════════════════════════════════════════════════════════
//  User licks sync
// ═════════════════════════════════════════════════════════════════════

/**
 * Sync the full set of user-recorded licks to the `user_licks` table.
 *
 * Each `Phrase` object is mapped from camelCase TypeScript fields to
 * the snake_case database columns.  Complex nested objects (notes,
 * harmony, difficulty) are stored as JSONB.
 */
export async function syncUserLicksToCloud(
	supabase: SupabaseDB,
	licks: Phrase[]
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;
		if (licks.length === 0) return;

		const toRow = (lick: Phrase) => ({
			id: lick.id,
			user_id: userId,
			name: lick.name,
			key: lick.key as string,
			time_signature: lick.timeSignature as number[],
			notes: lick.notes as unknown as Json,
			harmony: lick.harmony as unknown as Json,
			difficulty: lick.difficulty as unknown as Json,
			category: lick.category as string,
			tags: lick.tags,
			source: lick.source as string,
			mode: lick.mode ?? null,
			audio_url: null as string | null,
			updated_at: new Date().toISOString()
		});

		// Discover which local IDs already exist in the cloud and belong to us.
		// The SELECT policy on user_licks is open to any authenticated user
		// (migration 00013, for community browse), so we must filter by user_id
		// ourselves — otherwise a collision with another user's lick id would be
		// misclassified as owned, and the ON CONFLICT DO UPDATE path would fail
		// the RLS USING policy with error 42501.
		const ids = licks.map((l) => l.id);
		const { data: existing, error: selectError } = await supabase
			.from('user_licks')
			.select('id')
			.eq('user_id', userId)
			.in('id', ids);
		if (selectError) {
			console.warn('Failed to check existing licks for sync:', selectError);
			return;
		}
		const ownedIds = new Set((existing ?? []).map((r) => r.id));

		const ownedRows: ReturnType<typeof toRow>[] = [];
		const unknownRows: ReturnType<typeof toRow>[] = [];
		for (const lick of licks) {
			(ownedIds.has(lick.id) ? ownedRows : unknownRows).push(toRow(lick));
		}

		// Owned rows: normal upsert — UPDATE is safe because we own them, and
		// this is how offline edits get flushed to the cloud at startup.
		if (ownedRows.length > 0) {
			const { error } = await supabase
				.from('user_licks')
				.upsert(ownedRows, { onConflict: 'id' });
			if (error) {
				console.warn('Failed to sync owned user licks to cloud:', error);
			}
		}

		// Unknown rows: either truly new (INSERT) or IDs already taken by
		// another user. Use ignoreDuplicates so conflicts become DO NOTHING —
		// this avoids engaging the RLS USING policy on rows we don't own.
		if (unknownRows.length > 0) {
			const { error } = await supabase
				.from('user_licks')
				.upsert(unknownRows, { onConflict: 'id', ignoreDuplicates: true });
			if (error) {
				console.warn('Failed to insert new user licks to cloud:', error);
			}
		}
	} catch (error) {
		console.warn('Failed to sync user licks to cloud:', error);
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Audio recording sync (Supabase Storage)
// ═════════════════════════════════════════════════════════════════════

/**
 * Upload an audio recording blob to the Supabase Storage `recordings`
 * bucket.
 *
 * Files are stored under the path `{userId}/{sessionId}.webm` so each
 * user's recordings are namespaced and individually addressable.
 */
export async function uploadRecording(
	supabase: SupabaseDB,
	sessionId: string,
	blob: Blob
): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		if (!SAFE_ID_RE.test(sessionId)) {
			console.warn('Invalid sessionId for upload — rejected:', sessionId);
			return;
		}

		const path = `${userId}/${sessionId}.webm`;
		const { error } = await supabase.storage
			.from('recordings')
			.upload(path, blob, { contentType: 'audio/webm', upsert: true });

		if (error) {
			console.warn('Failed to upload recording to cloud:', error);
		}
	} catch (error) {
		console.warn('Failed to upload recording to cloud:', error);
	}
}

/**
 * Download an audio recording blob from the Supabase Storage `recordings`
 * bucket.
 *
 * Returns `null` when the user is unauthenticated, the file does not
 * exist, or a network error occurs.
 */
export async function downloadRecording(
	supabase: SupabaseDB,
	sessionId: string
): Promise<Blob | null> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return null;

		if (!SAFE_ID_RE.test(sessionId)) {
			console.warn('Invalid sessionId for download — rejected:', sessionId);
			return null;
		}

		const path = `${userId}/${sessionId}.webm`;
		const { data, error } = await supabase.storage
			.from('recordings')
			.download(path);

		if (error) {
			console.warn('Failed to download recording from cloud:', error);
			return null;
		}

		return data;
	} catch (error) {
		console.warn('Failed to download recording from cloud:', error);
		return null;
	}
}

/**
 * Delete every recording blob under `recordings/{userId}/` — called from the
 * "reset everything" path so cloud audio isn't orphaned. Paginated by ALWAYS
 * listing offset 0 (each pass deletes what it listed, so the folder shrinks to
 * empty), with a pass cap + break-on-error to avoid an infinite re-list.
 */
export async function deleteAllRecordingsFromCloud(supabase: SupabaseDB): Promise<void> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return;

		const PAGE_SIZE = 100;
		const MAX_PASSES = 1000;
		for (let pass = 0; pass < MAX_PASSES; pass++) {
			const { data: files, error: listError } = await supabase.storage
				.from('recordings')
				.list(userId, { limit: PAGE_SIZE, offset: 0 });
			if (listError) {
				console.warn('Failed to list recordings for deletion:', listError);
				return;
			}
			if (!files || files.length === 0) return;
			const paths = files.map((f) => `${userId}/${f.name}`);
			const { error: removeError } = await supabase.storage.from('recordings').remove(paths);
			if (removeError) {
				console.warn('Failed to remove recordings from cloud:', removeError);
				return;
			}
		}
	} catch (error) {
		console.warn('Failed to delete recordings from cloud:', error);
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Lick practice metadata sync
// ═════════════════════════════════════════════════════════════════════

/** Shape of the JSONB columns in user_lick_metadata. */
export interface LickMetadata {
	lickTags: Record<string, string[]>;
	practiceProgress: LickPracticeProgress;
	tagOverrides: Record<string, string[]>;
	categoryOverrides: Record<string, PhraseCategory>;
	unlockCounts: Record<string, number>;
	progressHistory: LickProgressHistory;
}

/**
 * Upsert the FULL lick-metadata row (all blobs + the per-entry merge_meta).
 *
 * This is the merge-aware write path: callers first read the current cloud row,
 * run `mergeLickMetadata(local, cloud)` (per-entry, non-destructive), and write
 * the merged result here — so a device can no longer replace another device's
 * entire column. Writing the whole row is safe because the merge already folded
 * in the cloud's contents.
 */
export async function upsertLickMetadataRow(
	supabase: SupabaseDB,
	data: LickMetadata,
	mergeMeta: LickMergeMeta
): Promise<void> {
	const userId = await getAuthUserId(supabase);
	if (!userId) throw new Error('not authenticated');

	const row: Database['public']['Tables']['user_lick_metadata']['Insert'] = {
		user_id: userId,
		lick_tags: data.lickTags as unknown as Json,
		practice_progress: data.practiceProgress as unknown as Json,
		tag_overrides: data.tagOverrides as unknown as Json,
		category_overrides: data.categoryOverrides as unknown as Json,
		unlock_counts: data.unlockCounts as unknown as Json,
		progress_history: data.progressHistory as unknown as Json,
		merge_meta: mergeMeta as unknown as Json,
		updated_at: new Date().toISOString()
	};

	const { error } = await supabase
		.from('user_lick_metadata')
		.upsert(row, { onConflict: 'user_id' });

	if (error) {
		// Surface to the outbox so it retries; do not silently swallow.
		throw new Error(`Failed to upsert lick metadata: ${error.message}`);
	}
}

/**
 * Result of a cloud lick-metadata load. The three states matter because
 * consumers gate destructive maintenance (the legacy practice-tag migration,
 * progression-tag pruning) on hydration health:
 *
 *  - `ok`    — a cloud row exists and was read successfully.
 *  - `empty` — the read succeeded and there is affirmatively no row
 *              (a brand-new account). Safe to treat as hydrated.
 *  - `error` — auth could not be verified or the query failed. The local
 *              store may NOT reflect cloud truth; treating this like
 *              `empty` is what lets whole-column syncs clobber cloud data.
 */
export type LickMetadataLoadResult =
	| { status: 'ok'; data: LickMetadata; mergeMeta: LickMergeMeta }
	| { status: 'empty' }
	| { status: 'error' };

/**
 * Fetch lick practice metadata from the `user_lick_metadata` table.
 *
 * Unauthenticated / unverifiable sessions report `error` rather than
 * `empty`: callers only reach this with a session in hand, so a missing
 * user here means verification failed, not that the account has no data.
 */
export async function loadLickMetadataFromCloud(
	supabase: SupabaseDB
): Promise<LickMetadataLoadResult> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return { status: 'error' };

		const { data, error } = await supabase
			.from('user_lick_metadata')
			.select('*')
			.eq('user_id', userId)
			.maybeSingle();

		if (error) {
			console.warn('Failed to load lick metadata from cloud:', error);
			return { status: 'error' };
		}
		if (!data) return { status: 'empty' };

		const metadata: LickMetadata = {
			lickTags: (data.lick_tags ?? {}) as unknown as Record<string, string[]>,
			practiceProgress: (data.practice_progress ?? {}) as unknown as LickPracticeProgress,
			tagOverrides: (data.tag_overrides ?? {}) as unknown as Record<string, string[]>,
			categoryOverrides: (data.category_overrides ?? {}) as unknown as Record<string, PhraseCategory>,
			// `unlock_counts` is a column added in migration 00015; older cloud
			// rows (pre-migration deploy) won't have it, so coalesce missing /
			// null values to {} to keep loads resilient against schema drift.
			unlockCounts: (data.unlock_counts ?? {}) as unknown as Record<string, number>,
			// `progress_history` is a later column; coalesce for older rows too.
			progressHistory: (data.progress_history ?? {}) as unknown as LickProgressHistory
		};
		const mergeMeta = (data.merge_meta ?? {}) as unknown as LickMergeMeta;
		return { status: 'ok', data: metadata, mergeMeta };
	} catch (error) {
		console.warn('Failed to load lick metadata from cloud:', error);
		return { status: 'error' };
	}
}

// ═════════════════════════════════════════════════════════════════════
//  Trick state sync
// ═════════════════════════════════════════════════════════════════════

/**
 * Shape of the `trick_state` JSONB column on user_settings.
 *
 * Deliberately SIMPLE (single-user app — no per-record mtimes, no
 * tombstones): every sub-field carries its own conflict rule in
 * `mergeTrickState`, so a read-merge-write never destroys either side.
 */
export interface SyncableTrickState {
	/** Composite variant keys the user has selected for practice (a set). */
	selectedVariants: string[];
	/**
	 * Wall-clock ms of the last local selection edit — drives the LWW rule for
	 * `selectedVariants` in `mergeTrickState`. 0 on legacy rows (pre-mtime).
	 */
	selectedUpdatedAt: number;
	/** One-time migration markers — ALWAYS unioned, never last-writer-wins. */
	migrations: string[];
	/** Per-variant, per-key practice progress. */
	progress: TrickPracticeProgress;
	/** Per-variant unlocked-key counts (1-12). */
	unlockCounts: Record<string, number>;
	/** Per-variant BPM/keys time series, capped at 500 points per variant. */
	history: TrickProgressHistory;
}

function emptySyncableTrickState(): SyncableTrickState {
	return {
		selectedVariants: [],
		selectedUpdatedAt: 0,
		migrations: [],
		progress: {},
		unlockCounts: {},
		history: {}
	};
}

/**
 * Merge two trick-state blobs. Pure and symmetric in coverage (nothing on
 * either side is dropped), biased to LOCAL on exact ties:
 *
 *  - `selectedVariants` — last-writer-wins WHOLESALE by `selectedUpdatedAt`
 *                         (union defeats removal — the same reason
 *                         `resetTours` bypasses the unioning
 *                         `syncTourStateToCloud` for `clearTourStateInCloud`:
 *                         a deselected variant would be resurrected by every
 *                         merge). Ties — including legacy both-0 rows —
 *                         fall back to set union so pre-mtime data is never
 *                         dropped; `selectedUpdatedAt` merges as the max.
 *  - `migrations`       — set union (a completed migration is never undone).
 *  - `progress`         — per (variantKey, PitchClass): the entry with the
 *                         later `lastPracticedAt` wins; only canonical
 *                         PITCH_CLASSES spellings are kept (phantom keys from
 *                         legacy/corrupt data stay inert, as in the lick store).
 *  - `unlockCounts`     — per variant: max (an unlock is never revoked).
 *  - `history`          — per variant: union by `t` (local wins a duplicate
 *                         timestamp), sorted oldest→newest, capped at 500
 *                         newest points.
 */
export function mergeTrickState(
	local: SyncableTrickState,
	remote: SyncableTrickState
): SyncableTrickState {
	const selectedVariants =
		remote.selectedUpdatedAt > local.selectedUpdatedAt
			? [...new Set(remote.selectedVariants)]
			: local.selectedUpdatedAt > remote.selectedUpdatedAt
				? [...new Set(local.selectedVariants)]
				: [...new Set([...local.selectedVariants, ...remote.selectedVariants])];
	const selectedUpdatedAt = Math.max(local.selectedUpdatedAt, remote.selectedUpdatedAt);
	const migrations = [...new Set([...local.migrations, ...remote.migrations])];

	const progress: TrickPracticeProgress = {};
	const variantKeys = new Set([...Object.keys(local.progress), ...Object.keys(remote.progress)]);
	for (const variantKey of variantKeys) {
		const merged: Partial<Record<PitchClass, TrickPracticeKeyProgress>> = {};
		for (const key of PITCH_CLASSES) {
			const l = local.progress[variantKey]?.[key];
			const r = remote.progress[variantKey]?.[key];
			const winner = !l ? r : !r ? l : r.lastPracticedAt > l.lastPracticedAt ? r : l;
			if (winner) merged[key] = winner;
		}
		progress[variantKey] = merged;
	}

	const unlockCounts: Record<string, number> = {};
	const unlockKeys = new Set([...Object.keys(local.unlockCounts), ...Object.keys(remote.unlockCounts)]);
	for (const k of unlockKeys) {
		unlockCounts[k] = Math.max(local.unlockCounts[k] ?? 0, remote.unlockCounts[k] ?? 0);
	}

	const history: TrickProgressHistory = {};
	const historyKeys = new Set([...Object.keys(local.history), ...Object.keys(remote.history)]);
	for (const k of historyKeys) {
		const byT = new Map<number, TrickProgressPoint>();
		for (const p of [...(local.history[k] ?? []), ...(remote.history[k] ?? [])]) {
			if (!byT.has(p.t)) byT.set(p.t, p);
		}
		const points = [...byT.values()].sort((a, b) => a.t - b.t);
		history[k] =
			points.length > MAX_TRICK_HISTORY_POINTS
				? points.slice(points.length - MAX_TRICK_HISTORY_POINTS)
				: points;
	}

	return { selectedVariants, selectedUpdatedAt, migrations, progress, unlockCounts, history };
}

// ── Defensive narrowing of the trick_state column ────────────────────
// The column is attacker-and-legacy-shaped JSON as far as we're concerned:
// narrow every sub-field individually and drop anything malformed rather
// than trusting the stored blob.

function narrowStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function narrowTrickKeyProgress(value: unknown): TrickPracticeKeyProgress | null {
	if (!isPlainObject(value)) return null;
	if (
		!isFiniteNumber(value.currentTempo) ||
		!isFiniteNumber(value.lastPracticedAt) ||
		!isFiniteNumber(value.passCount)
	) {
		return null;
	}
	return {
		currentTempo: value.currentTempo,
		lastPracticedAt: value.lastPracticedAt,
		passCount: value.passCount
	};
}

function narrowTrickProgress(value: unknown): TrickPracticeProgress {
	if (!isPlainObject(value)) return {};
	const out: TrickPracticeProgress = {};
	for (const [variantKey, perKey] of Object.entries(value)) {
		if (!isPlainObject(perKey)) continue;
		const entry: Partial<Record<PitchClass, TrickPracticeKeyProgress>> = {};
		for (const [key, kp] of Object.entries(perKey)) {
			if (!VALID_KEYS.has(key)) continue;
			const narrowed = narrowTrickKeyProgress(kp);
			if (narrowed) entry[key as PitchClass] = narrowed;
		}
		out[variantKey] = entry;
	}
	return out;
}

function narrowTrickUnlockCounts(value: unknown): Record<string, number> {
	if (!isPlainObject(value)) return {};
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(value)) {
		if (isFiniteNumber(v)) out[k] = v;
	}
	return out;
}

function narrowTrickHistory(value: unknown): TrickProgressHistory {
	if (!isPlainObject(value)) return {};
	const out: TrickProgressHistory = {};
	for (const [k, pts] of Object.entries(value)) {
		if (!Array.isArray(pts)) continue;
		const narrowed: TrickProgressPoint[] = [];
		for (const p of pts) {
			if (!isPlainObject(p)) continue;
			if (isFiniteNumber(p.t) && isFiniteNumber(p.bpm) && isFiniteNumber(p.keys)) {
				narrowed.push({ t: p.t, bpm: p.bpm, keys: p.keys });
			}
		}
		out[k] = narrowed;
	}
	return out;
}

/**
 * Upsert trick practice state into the user_settings.trick_state column.
 *
 * Uses a partial upsert keyed on user_id so we don't clobber the rest of the
 * settings row. Writes the column WHOLESALE — callers MUST fold the current
 * cloud row in first (`loadTrickStateFromCloud` + `mergeTrickState`); both
 * `initTrickStateFromCloud` and `flushTrickStateToCloud` in
 * trick-practice-store.ts do exactly that.
 *
 * Unlike `syncTourStateToCloud` this THROWS on failure (unauthenticated or
 * upsert error): it is the durable-outbox write path, and the drainer needs
 * the throw to back off and retry — same contract as `upsertLickMetadataRow`.
 */
export async function syncTrickStateToCloud(
	supabase: SupabaseDB,
	state: SyncableTrickState
): Promise<void> {
	const userId = await getAuthUserId(supabase);
	if (!userId) throw new Error('not authenticated — deferring trick state push');

	const { error } = await supabase.from('user_settings').upsert(
		{
			user_id: userId,
			trick_state: state as unknown as Json,
			updated_at: new Date().toISOString()
		},
		{ onConflict: 'user_id' }
	);

	if (error) {
		// Surface to the outbox so it retries; do not silently swallow.
		throw new Error(`Failed to sync trick state to cloud: ${error.message}`);
	}
}

/**
 * Tri-state trick-state read result (the `LickMetadataLoadResult` convention):
 *
 *  - `ok`      — a settings row exists and was read successfully.
 *  - `missing` — the read succeeded and there is affirmatively no row
 *                (a brand-new account). Safe to merge against empty.
 *  - `error`   — auth could not be verified or the query failed. The local
 *                store may NOT reflect cloud truth; treating this like
 *                `missing` is what lets a merge-against-empty clobber the
 *                cloud column.
 */
export type TrickStateLoadResult =
	| { status: 'ok'; data: SyncableTrickState }
	| { status: 'missing' }
	| { status: 'error' };

/**
 * Fetch trick practice state for the current user.
 *
 * Unauthenticated / unverifiable sessions report `error` rather than
 * `missing` (the lick-metadata rule: callers only reach this with a session
 * in hand, so a missing user here means verification failed, not that the
 * account has no data). An existing row whose column has never been written
 * reads `ok` with an all-empty state. Every sub-field is runtime-narrowed —
 * the column is never trusted.
 */
export async function loadTrickStateFromCloud(
	supabase: SupabaseDB
): Promise<TrickStateLoadResult> {
	try {
		const userId = await getAuthUserId(supabase);
		if (!userId) return { status: 'error' };

		const { data, error } = await supabase
			.from('user_settings')
			.select('trick_state')
			.eq('user_id', userId)
			.maybeSingle();

		if (error) {
			console.warn('Failed to load trick state from cloud:', error);
			return { status: 'error' };
		}
		if (!data) return { status: 'missing' };

		const raw = data.trick_state as unknown;
		if (!isPlainObject(raw)) return { status: 'ok', data: emptySyncableTrickState() };
		return {
			status: 'ok',
			data: {
				selectedVariants: narrowStringArray(raw.selectedVariants),
				selectedUpdatedAt: isFiniteNumber(raw.selectedUpdatedAt) ? raw.selectedUpdatedAt : 0,
				migrations: narrowStringArray(raw.migrations),
				progress: narrowTrickProgress(raw.progress),
				unlockCounts: narrowTrickUnlockCounts(raw.unlockCounts),
				history: narrowTrickHistory(raw.history)
			}
		};
	} catch (error) {
		console.warn('Failed to load trick state from cloud:', error);
		return { status: 'error' };
	}
}
