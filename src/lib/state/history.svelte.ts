/**
 * Long-term progress history — daily aggregates persisted to localStorage.
 *
 * Ear-training attempts come from progress.sessions. Lick practice writes
 * cumulative reports per workout and progression. Each day's summary retains
 * their identities and counters so another browser can merge its own reports
 * even after the local detail log is pruned.
 *
 * Legacy days can have more attempts than the retained sources identify.
 * Their cached totals survive partial recomputes and cloud sync.
 */

import type {
	DailySummary,
	GradeDistribution,
	ProgressMeta,
	PeriodStats,
	PeriodComparison,
	PeriodDelta,
	SessionResult,
	UserProgress
} from '$lib/types/progress';
import type { Grade } from '$lib/types/scoring';
import type { ScaleType } from '$lib/tonality/tonality';
import {
	hasNewLickSlices, lickSlicesFromLog, lickSliceTotals, mergeLickSlices,
	type LickPracticeSessionLogEntry
} from '$lib/persistence/lick-practice-sessions';
import { getActiveUidOrNull } from '$lib/persistence/namespace';
import { createDefaultMeta, watchPracticeReset, withHistoryLock } from '$lib/persistence/practice-reset';
import { getScopeGeneration } from '$lib/persistence/user-scope';
import { save, load, remove } from '$lib/persistence/storage';
import { scoreToGrade } from '$lib/scoring/grades';
import { readPracticeTime, mergePracticeTime, practiceMinutesWithUncovered, availablePracticeMinutes } from '$lib/persistence/practice-time';

/**
 * Point-in-time values a summary carries that are NOT derivable from the
 * source tables — adaptive complexity, tonal mastery, and per-scale levels.
 * Supplied by the write path that owns them (recordAttempt); recomputes
 * without a fresh snapshot preserve whatever the stored summary already has.
 */
export interface ComplexitySnapshot {
	pitch?: number;
	rhythm?: number;
	tonalMastery?: number;
	scaleLevels?: Partial<Record<ScaleType, number>>;
}

const SUMMARIES_KEY = 'daily-summaries';
const META_KEY = 'progress-meta';
/**
 * Minutes charged per scored ear-training attempt.
 *
 * The lick side of `practiceMinutes` is real recorded time, but ear training
 * stores no duration — `SessionResult` has a timestamp and nothing else to go
 * on, and the ear-training page's active-practice clock is page-local. So its
 * attempts are still estimated; this is the size of one attempt rather than the
 * flat two minutes per *row* that used to be charged to both sides (which read
 * a six-key lick session as twelve minutes). An attempt is a phrase played, a
 * phrase answered and a score read: of the order of half a minute at normal
 * tempos, not two.
 */
const EAR_MINUTES_PER_ATTEMPT = 0.5;
const PROGRESS_KEY = 'progress';
const LICK_SESSIONS_KEY = 'lick-practice-sessions';

// ── Helpers ──────────────────────────────────────────────────────

function emptyGrades(): GradeDistribution {
	return { perfect: 0, great: 0, good: 0, fair: 0, tryAgain: 0 };
}

function gradeKey(grade: Grade): keyof GradeDistribution {
	if (grade === 'try-again') return 'tryAgain';
	return grade as keyof GradeDistribution;
}

import { localDateStr } from '$lib/util/local-date';
export { localDateStr };

function dateKey(timestamp: number): string {
	return localDateStr(new Date(timestamp));
}

// ── Pure derivation ─────────────────────────────────────────────

/**
 * Derive a single day's summary from the two source-of-truth tables.
 * Returns `null` when neither source has activity for the date.
 *
 * Caveat: `notesTotal` / `notesHit` and the `categories` breakdown reflect
 * ear-training only — the lick-practice session log stores per-key scores
 * but not per-key note counts or categories. The calendar's lick-practice
 * cell intensity comes from `lickPracticeSessions`, so this is enough; the
 * downstream readers of notes/categories already display ear-training data.
 *
 * `pitchComplexity` / `rhythmComplexity` is preserved when the caller
 * passes a snapshot — recordAttempt grabs the live adaptive state at write
 * time, since SessionResult itself doesn't carry the snapshot.
 */
export function deriveDailySummary(
	date: string,
	earSessions: SessionResult[],
	lickEntries: LickPracticeSessionLogEntry[],
	preservedComplexity?: ComplexitySnapshot
): DailySummary | null {
	const dayEar = earSessions.filter((s) => dateKey(s.timestamp) === date);
	const dayLick = lickEntries.filter((e) => dateKey(e.timestamp) === date);

	const earCount = dayEar.length;
	const lickSlices = mergeLickSlices(lickSlicesFromLog(dayLick));
	const lick = lickSliceTotals(lickSlices);
	const lickCount = lick.attempts;
	const total = earCount + lickCount;

	if (total === 0) return null;

	let overallSum = 0;
	let pitchSum = 0;
	let rhythmSum = 0;
	let bestScore = 0;
	const grades = emptyGrades();

	for (const s of dayEar) {
		overallSum += s.overall;
		pitchSum += s.pitchAccuracy;
		rhythmSum += s.rhythmAccuracy;
		bestScore = Math.max(bestScore, s.overall);
		grades[gradeKey(s.grade)]++;
	}

	for (const entry of dayLick) {
		for (const lick of entry.report.licks) {
			for (const key of lick.keys) {
				overallSum += key.score;
				pitchSum += key.pitchAccuracy;
				rhythmSum += key.rhythmAccuracy;
				bestScore = Math.max(bestScore, key.score);
				grades[gradeKey(scoreToGrade(key.score))]++;
			}
		}
	}

	const attemptCount = earCount + lickCount;

	let notesTotal = 0;
	let notesHit = 0;
	for (const s of dayEar) {
		notesTotal += s.notesTotal;
		notesHit += s.notesHit;
	}

	const categories: Record<string, number> = {};
	for (const s of dayEar) {
		categories[s.category] = (categories[s.category] ?? 0) + 1;
	}

	// Lick practice knows how long it ran; ear training doesn't (see
	// EAR_MINUTES_PER_ATTEMPT). Lick rows are grouped back into their sessions
	// before summing — a Daily session leaves one row per progression, each
	// carrying the whole session's length. Only genuine ear-training rows are
	// charged the per-attempt estimate: a legacy `source: 'lick-practice'` row
	// in progress.sessions has its time counted on the lick side already.
	const earMinutes =
		dayEar.filter((s) => (s.source ?? 'ear-training') === 'ear-training').length *
		EAR_MINUTES_PER_ATTEMPT;
	const practiceMinutes = Math.round(earMinutes + lick.minutes);

	const summary: DailySummary = {
		date,
		sessionCount: total,
		earTrainingSessions: earCount,
		lickPracticeSessions: lickCount,
		lickSlices: lickSlices.length ? lickSlices : undefined,
		practiceMinutes,
		avgOverall: overallSum / attemptCount,
		avgPitch: pitchSum / attemptCount,
		avgRhythm: rhythmSum / attemptCount,
		bestScore,
		notesTotal,
		notesHit,
		grades,
		categories
	};

	if (preservedComplexity?.pitch !== undefined) summary.pitchComplexity = preservedComplexity.pitch;
	if (preservedComplexity?.rhythm !== undefined)
		summary.rhythmComplexity = preservedComplexity.rhythm;
	if (preservedComplexity?.tonalMastery !== undefined)
		summary.tonalMastery = preservedComplexity.tonalMastery;
	if (preservedComplexity?.scaleLevels !== undefined)
		summary.scaleLevels = preservedComplexity.scaleLevels;

	return summary;
}

// ── Load ─────────────────────────────────────────────────────────

function loadHistory(): { summaries: DailySummary[]; meta: ProgressMeta } {
	const savedMeta = load<ProgressMeta>(META_KEY);
	const savedSummaries = load<DailySummary[]>(SUMMARIES_KEY);

	if (savedMeta && savedMeta.version >= 2 && savedSummaries) {
		return { summaries: savedSummaries, meta: savedMeta };
	}

	return { summaries: savedSummaries ?? [], meta: savedMeta ?? createDefaultMeta() };
}

const historyOwner = getActiveUidOrNull();
const loaded = loadHistory();
let resetRevision = 0;

// ── Reactive state ───────────────────────────────────────────────

export const dailySummaries = $state<DailySummary[]>(loaded.summaries);
export const progressMeta = $state<ProgressMeta>(loaded.meta);

// Keep the same reactive objects the calendar reads. Mutating the raw loaded
// objects bypasses Svelte's proxies, leaving rendered counts and saved caches stale.
let summaryMap = new Map<string, DailySummary>(dailySummaries.map((s) => [s.date, s]));

/** Add a new day's summary to the reactive list and index the stored proxy, not the raw input, by date. */
function appendSummary(summary: DailySummary): void {
	dailySummaries.push(summary);
	// Read back through $state before indexing; the input is still a raw object.
	summaryMap.set(summary.date, dailySummaries[dailySummaries.length - 1]);
}

function saveAll(): void {
	save(SUMMARIES_KEY, dailySummaries);
	// Only cached totals wait for the lock. The summary above and the
	// underlying score are already persisted. Never let a queued cache write
	// restore metadata after reset or publish it in a different account.
	const revision = resetRevision;
	const generation = getScopeGeneration();
	const reset = watchPracticeReset();
	withHistoryLock((): void => {
		if (revision !== resetRevision || generation !== getScopeGeneration() ||
			historyOwner !== getActiveUidOrNull() || reset()) return;
		const historyId = load<ProgressMeta>(META_KEY)?.historyId;
		save(META_KEY, { ...progressMeta, historyId });
	});
}

// ── Public write API ────────────────────────────────────────────

/**
 * Take the per-counter max of derived (from current sources) and any
 * existing cached summary. Counters within a day are monotonic — you
 * can't undo a session — so max protects the cached value against
 * source-table pruning: if the lick log has aged a day's entries out,
 * `derived.lickPracticeSessions` would be 0 but `existing.lickPracticeSessions`
 * still carries the real count. Reset explicitly clears the cache, so
 * cached counters survive until an explicit reset.
 */
function mergeWithExisting(
	existing: DailySummary | undefined, derived: DailySummary, source: 'log' | 'cloud'
): DailySummary {
	if (!existing) return derived;
	const ear = Math.max(
		existing.earTrainingSessions ?? existing.sessionCount,
		derived.earTrainingSessions ?? derived.sessionCount
	);
	const lick = Math.max(existing.lickPracticeSessions ?? 0, derived.lickPracticeSessions ?? 0);
	let practiceTime = mergePracticeTime(
		readPracticeTime(existing.practiceTime, existing),
		readPracticeTime(derived.practiceTime, derived)
	);
	const lickSlices = mergeLickSlices(existing.lickSlices, derived.lickSlices);
	// A timed subset cannot replace a historical scalar covering more workouts.
	// Once the identities cover that floor the recorded durations can correct it.
	let legacy: DailySummary | undefined;
	if (lickSlices.length) {
		const totals = lickSliceTotals(lickSlices);
		const coverage = Math.max(totals.complete ? totals.attempts : 0, practiceTime?.lickPracticeSessions ?? 0);
		for (const day of source === 'cloud' ? [existing, derived] : [existing]) {
			const missingLick = (day.lickPracticeSessions ?? 0) > coverage ||
				((day.lickPracticeSessions ?? 0) === coverage && availablePracticeMinutes(day) !== undefined &&
					day.practiceMinutes > (practiceTime?.minutes ?? totals.minutes));
			if (!day.practiceTime && missingLick && (!legacy || day.practiceMinutes > legacy.practiceMinutes)) {
				legacy = day;
			}
		}
		if (legacy) practiceTime = undefined;
	}
	const existingUnavailable = availablePracticeMinutes(existing) === undefined;
	const derivedUnavailable = availablePracticeMinutes(derived) === undefined;
	// A pruned subset can coincidentally match the retired formula. It cannot
	// invalidate a usable duration covering at least as much of both sources.
	const keepCachedTime = !existingUnavailable && derivedUnavailable &&
		(derived.earTrainingSessions ?? derived.sessionCount) <= (existing.earTrainingSessions ?? existing.sessionCount) &&
		(derived.lickPracticeSessions ?? 0) <= (existing.lickPracticeSessions ?? 0);
	const fallbackMinutes = keepCachedTime ? existing.practiceMinutes : Math.max(existing.practiceMinutes, derived.practiceMinutes);
	const merged: DailySummary = {
		...derived,
		lickSlices,
		earTrainingSessions: ear,
		lickPracticeSessions: lick,
		sessionCount: ear + lick,
		// Preserve time from pruned records here. reconcileDailyActivity replaces
		// this fallback when complete source logs can repair an inflated estimate.
		practiceMinutes: legacy ? Math.max(legacy.practiceMinutes, lickSliceTotals(lickSlices).minutes,
			existing.practiceTime?.minutes ?? 0, derived.practiceTime?.minutes ?? 0) : practiceTime?.minutes ?? fallbackMinutes,
		practiceTime,
		practiceTimeUnavailable: legacy
			? availablePracticeMinutes(legacy) === undefined
			: existingUnavailable || (!keepCachedTime && derivedUnavailable),
		// bestScore is a personal best — always the max of both sides, independent
		// of which side has more attempts (a higher best can live on the side with
		// fewer sessions).
		bestScore: Math.max(existing.bestScore, derived.bestScore),
		// Snapshot fields aren't derivable, so an absent value means "this side
		// never knew", not "cleared" — a cloud row mapped from NULL columns
		// carries them as present-but-undefined, which a plain spread would copy
		// over a real local snapshot. Reset clears the whole cache, so nothing
		// legitimate ever needs to erase one here.
		pitchComplexity: derived.pitchComplexity ?? existing.pitchComplexity,
		rhythmComplexity: derived.rhythmComplexity ?? existing.rhythmComplexity,
		tonalMastery: derived.tonalMastery ?? existing.tonalMastery,
		// Per-scale maps are partial per device (each device only snapshots
		// the scales it practiced), so union by key — replacing the whole map
		// would erase the other device's trend points for that date. Shared
		// keys keep the derived side, like the scalar snapshots above.
		scaleLevels:
			derived.scaleLevels === undefined
				? existing.scaleLevels
				: { ...existing.scaleLevels, ...derived.scaleLevels }
	};
	// Notes / averages prefer the source with more total attempts on record.
	const derivedTotal =
		(derived.earTrainingSessions ?? derived.sessionCount) + (derived.lickPracticeSessions ?? 0);
	const existingTotal =
		(existing.earTrainingSessions ?? existing.sessionCount) + (existing.lickPracticeSessions ?? 0);
	if (existingTotal > derivedTotal) {
		merged.notesTotal = existing.notesTotal;
		merged.notesHit = existing.notesHit;
		merged.avgOverall = existing.avgOverall;
		merged.avgPitch = existing.avgPitch;
		merged.avgRhythm = existing.avgRhythm;
		merged.grades = existing.grades;
		merged.categories = existing.categories;
	}
	// Recover the ear-only portion from one complete day before adding the
	// deduplicated workouts. Both devices may have pruned the ear details.
	const attempts = lickSliceTotals(lickSlices).attempts;
	if (ear > 0 && attempts >= lick && attempts > 0) {
		for (const day of [derived, existing]) {
			if (day.earTrainingSessions !== ear) continue;
			const prior = day.lickSlices ?? [];
			const priorCount = day.lickPracticeSessions ?? 0;
			if (lickSliceTotals(prior).attempts !== priorCount) continue;
			const earScores = { overall: day.avgOverall * day.sessionCount, pitch: day.avgPitch * day.sessionCount,
				rhythm: day.avgRhythm * day.sessionCount, grades: { ...day.grades } };
			if (!accumulateScores(earScores, prior, -1) || !accumulateScores(earScores, lickSlices, 1)) continue;
			const total = ear + attempts;
			merged.avgOverall = earScores.overall / total;
			merged.avgPitch = earScores.pitch / total;
			merged.avgRhythm = earScores.rhythm / total;
			merged.grades = earScores.grades;
			break;
		}
	}
	return merged;
}

function accumulateScores(target: { overall: number; pitch: number; rhythm: number; grades: GradeDistribution },
	slices: NonNullable<DailySummary['lickSlices']>, sign: 1 | -1): boolean {
	for (const { scores } of slices) {
		if (!scores?.grades) return false;
		target.overall += sign * scores.overall;
		target.pitch += sign * scores.pitch;
		target.rhythm += sign * scores.rhythm;
		for (const key of Object.keys(target.grades) as (keyof GradeDistribution)[]) target.grades[key] += sign * scores.grades[key];
	}
	return true;
}

/** Only replace historical aggregates when every attempt has a known score. */
function combinedScores(slices: NonNullable<DailySummary['lickSlices']>, count: number,
	ear: SessionResult[], earCount: number): Partial<DailySummary> {
	if (!count || ear.length !== earCount || lickSliceTotals(slices).attempts !== count) return {};
	const grades = emptyGrades();
	let overall = 0, pitch = 0, rhythm = 0;
	for (const { scores } of slices) {
		if (!scores?.grades) return {};
		overall += scores.overall;
		pitch += scores.pitch;
		rhythm += scores.rhythm;
		for (const grade of Object.keys(grades) as (keyof GradeDistribution)[]) grades[grade] += scores.grades[grade];
	}
	for (const session of ear) {
		overall += session.overall;
		pitch += session.pitchAccuracy;
		rhythm += session.rhythmAccuracy;
		grades[gradeKey(session.grade)]++;
	}
	const total = earCount + count;
	return { avgOverall: overall / total, avgPitch: pitch / total, avgRhythm: rhythm / total, grades };
}

/**
 * Reconcile identified lick attempts and recorded time. Start a time
 * correction only when retained evidence covers both sources, then
 * refresh each source independently when its own retained coverage is complete.
 * A capped log may contain just part of a day; it must never replace
 * the full day's time. Old lick reports without a duration cannot repair it.
 * Apply after cloud merging too, so a stale two-minutes-per-attempt estimate
 * cannot resurrect the inflated total on the next sync.
 */
function reconcileDailyActivity(
	summary: DailySummary,
	earSessions: SessionResult[],
	lickEntries?: LickPracticeSessionLogEntry[]
): DailySummary {
	let practiceTime = readPracticeTime(summary.practiceTime, summary);
	const dayEar = earSessions.filter(s => dateKey(s.timestamp) === summary.date);
	const dayLick = lickEntries?.filter(entry => dateKey(entry.timestamp) === summary.date);
	const slices = dayLick?.length
		? mergeLickSlices(summary.lickSlices, lickSlicesFromLog(dayLick))
		: summary.lickSlices ?? [];
	const lick = lickSliceTotals(slices);
	const lickCount = Math.max(summary.lickPracticeSessions ?? 0, lick.attempts);
	const earCount = Math.max(dayEar.length, summary.earTrainingSessions ?? summary.sessionCount);
	const earComplete = dayEar.length >= earCount;
	const lickComplete = lick.attempts === lickCount && lick.complete;
	if ((dayEar.length || lick.attempts) && (practiceTime || (earComplete && lickComplete))) {
		const earMinutes = earComplete
			? dayEar.filter(s => (s.source ?? 'ear-training') === 'ear-training').length * EAR_MINUTES_PER_ATTEMPT
			: practiceTime!.earMinutes;
		const lickMinutes = lickComplete
			? Math.max(lick.minutes, practiceTime?.lickMinutes ?? 0)
			: practiceTime!.lickMinutes;
		practiceTime = {
			minutes: Math.round(earMinutes + lickMinutes), earMinutes, lickMinutes,
			earTrainingSessions: earComplete ? dayEar.length : practiceTime!.earTrainingSessions,
			lickPracticeSessions: lickComplete ? lickCount : practiceTime!.lickPracticeSessions
		};
	}
	const merged = {
		...summary,
		...combinedScores(slices, lickCount, dayEar, earCount),
		sessionCount: earCount + lickCount,
		earTrainingSessions: earCount,
		lickPracticeSessions: lickCount,
		lickSlices: slices.length ? slices : undefined,
		practiceTime,
		practiceTimeUnavailable: practiceTime ? false : availablePracticeMinutes(summary) === undefined
	};
	if (practiceTime) {
		const measured = practiceMinutesWithUncovered(practiceTime, merged);
		if (!summary.practiceTime && slices.length && (availablePracticeMinutes(summary) ?? 0) > measured) {
			return { ...merged, practiceTime: undefined, practiceMinutes: summary.practiceMinutes };
		}
		merged.practiceMinutes = measured;
	}
	return merged;
}

/**
 * Re-derive daily summaries for every date present in the source tables.
 * Idempotent: safe to call after any write. Past days outside the source
 * window (older than the most recent MAX_SESSIONS attempts) are left
 * untouched — their data lives in the persisted cache until cloud merge
 * brings in newer information.
 *
 * @param complexitySnapshots optional date→{pitch,rhythm} map for adaptive
 *   level snapshots. Caller supplies these at write time because
 *   SessionResult doesn't carry adaptive complexity; supplied values
 *   override any preserved value for that date.
 */
export function recomputeAllDailySummaries(
	complexitySnapshots?: Map<string, ComplexitySnapshot>
): DailySummary[] {
	const earSessions = load<UserProgress>(PROGRESS_KEY)?.sessions ?? [];
	const lickEntries = load<LickPracticeSessionLogEntry[]>(LICK_SESSIONS_KEY) ?? [];

	const dates = new Set<string>();
	for (const s of earSessions) dates.add(dateKey(s.timestamp));
	for (const e of lickEntries) dates.add(dateKey(e.timestamp));

	const touched: DailySummary[] = [];

	for (const date of dates) {
		const existing = summaryMap.get(date);
		const snapshot =
			complexitySnapshots?.get(date) ??
			(existing
				? {
						pitch: existing.pitchComplexity,
						rhythm: existing.rhythmComplexity,
						tonalMastery: existing.tonalMastery,
						scaleLevels: existing.scaleLevels
					}
				: undefined);

		const derived = deriveDailySummary(date, earSessions, lickEntries, snapshot);
		if (derived === null) continue;
		const merged = reconcileDailyActivity(mergeWithExisting(existing, derived, 'log'), earSessions);

		if (existing) {
			Object.assign(existing, merged);
			touched.push(existing);
		} else {
			appendSummary(merged);
			touched.push(merged);
		}
	}

	if (touched.length > 0) {
		dailySummaries.sort((a, b) => a.date.localeCompare(b.date));
	}

	const allTime = Math.max(
		progressMeta.allTimeSessionCount,
		dailySummaries.reduce((sum, s) => sum + s.sessionCount, 0)
	);
	if (allTime !== progressMeta.allTimeSessionCount) {
		progressMeta.allTimeSessionCount = allTime;
	}
	progressMeta.lastAggregationTimestamp = Date.now();
	updateLongestStreak();
	saveAll();

	return touched;
}

/**
 * Recompute the summary for a single date. Equivalent to
 * `recomputeAllDailySummaries` filtered to one day; offered as a hot-path
 * helper for callers that know exactly which date they touched.
 */
export function recomputeDailySummary(
	date: string,
	complexitySnapshot?: ComplexitySnapshot
): DailySummary | null {
	const earSessions = load<UserProgress>(PROGRESS_KEY)?.sessions ?? [];
	const lickEntries = load<LickPracticeSessionLogEntry[]>(LICK_SESSIONS_KEY) ?? [];

	const existing = summaryMap.get(date);
	const snapshot =
		complexitySnapshot ??
		(existing
			? {
					pitch: existing.pitchComplexity,
					rhythm: existing.rhythmComplexity,
					tonalMastery: existing.tonalMastery,
					scaleLevels: existing.scaleLevels
				}
			: undefined);

	const derived = deriveDailySummary(date, earSessions, lickEntries, snapshot);
	if (derived === null) return existing ?? null;
	const merged = reconcileDailyActivity(mergeWithExisting(existing, derived, 'log'), earSessions);

	if (existing) {
		Object.assign(existing, merged);
	} else {
		appendSummary(merged);
		dailySummaries.sort((a, b) => a.date.localeCompare(b.date));
	}

	const allTime = Math.max(
		progressMeta.allTimeSessionCount,
		dailySummaries.reduce((sum, s) => sum + s.sessionCount, 0)
	);
	if (allTime !== progressMeta.allTimeSessionCount) {
		progressMeta.allTimeSessionCount = allTime;
	}
	progressMeta.lastAggregationTimestamp = Date.now();
	updateLongestStreak();
	saveAll();

	return existing ?? merged;
}

/**
 * Recompute longest streak from current daily summaries. Only grows —
 * historical peaks survive even after pruning.
 */
export function updateLongestStreak(): void {
	const dates = dailySummaries.filter((s) => s.sessionCount > 0).map((s) => s.date);
	const info = computeStreakInfo(dates);
	if (info.longest > progressMeta.longestStreak) {
		progressMeta.longestStreak = info.longest;
		progressMeta.longestStreakEndDate = info.longestEndDate;
	}
}

function computeStreakInfo(dates: string[]): { longest: number; longestEndDate: string } {
	if (dates.length === 0) return { longest: 0, longestEndDate: '' };

	const sorted = [...dates].sort();
	let longest = 1;
	let longestEnd = sorted[0];
	let current = 1;

	for (let i = 1; i < sorted.length; i++) {
		const prev = new Date(sorted[i - 1]);
		const curr = new Date(sorted[i]);
		const diffDays = (curr.getTime() - prev.getTime()) / 86400000;

		if (Math.abs(diffDays - 1) < 0.01) {
			current++;
			if (current > longest) {
				longest = current;
				longestEnd = sorted[i];
			}
		} else {
			current = 1;
		}
	}

	return { longest, longestEndDate: longestEnd };
}

/**
 * Clear all aggregation data — called from resetProgress.
 */
export function clearHistory(): void {
	resetRevision++;
	dailySummaries.length = 0;
	summaryMap = new Map();
	Object.assign(progressMeta, createDefaultMeta());
	remove(SUMMARIES_KEY);
	remove(META_KEY);
}

// ── Cloud merge ────────────────────────────────────────────────

/**
 * Reconcile cached and cloud summaries. Lick workout identities form a union
 * even when the devices practiced independently. Legacy counts remain a floor
 * because a retained log may cover only part of a historical date.
 * Return locally derivable dates, local-only dates and dates enriched by the merge.
 */
export function reconcileCloudSummaries(cloudSummaries: DailySummary[]): DailySummary[] {
	const earSessions = load<UserProgress>(PROGRESS_KEY)?.sessions ?? [];
	const lickEntries = load<LickPracticeSessionLogEntry[]>(LICK_SESSIONS_KEY) ?? [];
	const derivable = new Set<string>();
	for (const s of earSessions) derivable.add(dateKey(s.timestamp));
	for (const e of lickEntries) derivable.add(dateKey(e.timestamp));

	const cloudDates = new Set<string>();
	const localWinners = new Set<string>();
	let changed = false;

	for (const cs of cloudSummaries) {
		cloudDates.add(cs.date);
		const existing = summaryMap.get(cs.date);
		if (!existing) {
			const corrected = reconcileDailyActivity(cs, earSessions, lickEntries);
			appendSummary(corrected);
			if (corrected.practiceMinutes !== cs.practiceMinutes) localWinners.add(cs.date);
			changed = true;
			continue;
		}
		const merged = reconcileDailyActivity(mergeWithExisting(existing, cs, 'cloud'), earSessions, lickEntries);
		Object.assign(existing, merged);
		changed = true;
		// Push when the merged result exceeds cloud on ANY counter — not just
		// when aggregate session totals differ. Minutes are on that list in
		// their own right since they stopped being a function of the counts:
		// two devices can agree on every count and still disagree on how long
		// the day was. Two devices' same-day activity
		// can net equal totals while the per-source decomposition (or notes/best)
		// is richer locally, which the cloud must still learn.
		//
		// Snapshot fields ride the same push: the merge keeps local snapshot
		// values the cloud row predates (a local-only scale key, a scalar the
		// cloud lacks), and equal counters would otherwise filter the date out
		// so the cloud never learns them. Shared keys hold the cloud's value
		// after the merge, so these checks fire only on genuine local-only
		// enrichment and go quiet once the union has been pushed.
		const scaleLevelsEnriched = Object.entries(merged.scaleLevels ?? {}).some(
			([scale, level]) => cs.scaleLevels?.[scale as ScaleType] !== level
		);
		if (
			hasNewLickSlices(merged.lickSlices, cs.lickSlices) ||
			merged.sessionCount > cs.sessionCount ||
			(merged.earTrainingSessions ?? 0) > (cs.earTrainingSessions ?? 0) ||
			(merged.lickPracticeSessions ?? 0) > (cs.lickPracticeSessions ?? 0) ||
			(merged.practiceTimeUnavailable ?? false) !== (availablePracticeMinutes(cs) === undefined) ||
			merged.practiceMinutes !== cs.practiceMinutes ||
			merged.practiceTime?.minutes !== cs.practiceTime?.minutes ||
			merged.practiceTime?.earMinutes !== cs.practiceTime?.earMinutes ||
			merged.practiceTime?.lickMinutes !== cs.practiceTime?.lickMinutes ||
			merged.practiceTime?.earTrainingSessions !== cs.practiceTime?.earTrainingSessions ||
			merged.practiceTime?.lickPracticeSessions !== cs.practiceTime?.lickPracticeSessions ||
			merged.bestScore > cs.bestScore ||
			merged.notesTotal > cs.notesTotal ||
			merged.notesHit > cs.notesHit ||
			scaleLevelsEnriched ||
			merged.pitchComplexity !== cs.pitchComplexity ||
			merged.rhythmComplexity !== cs.rhythmComplexity ||
			merged.tonalMastery !== cs.tonalMastery
		) {
			localWinners.add(existing.date);
		}
	}

	if (changed) {
		dailySummaries.sort((a, b) => a.date.localeCompare(b.date));
		saveAll();
	}

	return dailySummaries.filter(
		(s) => derivable.has(s.date) || !cloudDates.has(s.date) || localWinners.has(s.date)
	);
}

/**
 * Hydration and outbox writes share one account-bound read/merge/push path.
 * A failed read or write leaves the outbox intent available for retry.
 */
export async function flushDailySummariesToCloud(
	supabase: import('@supabase/supabase-js').SupabaseClient<import('$lib/supabase/types').Database>
): Promise<void> {
	if (!historyOwner || getActiveUidOrNull() !== historyOwner) return;
	const generation = getScopeGeneration();
	const revision = resetRevision;
	const current = () => generation === getScopeGeneration() && revision === resetRevision &&
		getActiveUidOrNull() === historyOwner;
	const { dailyUploadStartedAt, loadDailySummariesFromCloud, syncAllDailySummariesToCloud } = await import('$lib/persistence/sync');
	const startedAt = await dailyUploadStartedAt(supabase);
	if (!current()) return;
	const cloud = await loadDailySummariesFromCloud(supabase, historyOwner);
	if (!current()) return;
	if (cloud == null) throw new Error('daily summaries load failed — deferring push');
	const toPush = reconcileCloudSummaries(cloud);
	if (toPush.length > 0) await syncAllDailySummariesToCloud(supabase, toPush, historyOwner, current, startedAt);
}

// ── Query functions ──────────────────────────────────────────────

/** Sum available time and explicitly count days whose historical duration is unknown. */
export function allTimePracticeTimeCoverage(): { minutes: number; missingDays: number; availableDays: number } {
	let minutes = 0;
	let missingDays = 0;
	for (const summary of dailySummaries) {
		const available = availablePracticeMinutes(summary);
		if (available === undefined) missingDays++;
		else minutes += available;
	}
	return { minutes, missingDays, availableDays: dailySummaries.length - missingDays };
}

/** Available practice time; obsolete attempt-count estimates are excluded. */
export function allTimePracticeMinutes(): number {
	return allTimePracticeTimeCoverage().minutes;
}

export function getSummariesInRange(start: string, end: string): DailySummary[] {
	return dailySummaries.filter((s) => s.date >= start && s.date <= end);
}

function computePeriodStats(start: string, end: string): PeriodStats {
	const summaries = getSummariesInRange(start, end);
	if (summaries.length === 0) {
		return { sessionCount: 0, avgOverall: 0, avgPitch: 0, avgRhythm: 0, practiceMinutes: 0, practiceDays: 0 };
	}

	let totalSessions = 0;
	let weightedOverall = 0;
	let weightedPitch = 0;
	let weightedRhythm = 0;
	let totalMinutes = 0;
	let missingPracticeTimeDays = 0;

	for (const s of summaries) {
		totalSessions += s.sessionCount;
		weightedOverall += s.avgOverall * s.sessionCount;
		weightedPitch += s.avgPitch * s.sessionCount;
		weightedRhythm += s.avgRhythm * s.sessionCount;
		const available = availablePracticeMinutes(s);
		if (available === undefined) missingPracticeTimeDays++;
		else totalMinutes += available;
	}

	return {
		sessionCount: totalSessions,
		avgOverall: weightedOverall / totalSessions,
		avgPitch: weightedPitch / totalSessions,
		avgRhythm: weightedRhythm / totalSessions,
		practiceMinutes: totalMinutes,
		missingPracticeTimeDays,
		practiceDays: summaries.length
	};
}

export function comparePeriods(
	currentStart: string,
	currentEnd: string,
	previousStart: string,
	previousEnd: string
): PeriodComparison {
	const current = computePeriodStats(currentStart, currentEnd);
	const previous = computePeriodStats(previousStart, previousEnd);

	const delta: PeriodDelta = {
		sessionCount: current.sessionCount - previous.sessionCount,
		avgOverall: current.avgOverall - previous.avgOverall,
		avgPitch: current.avgPitch - previous.avgPitch,
		avgRhythm: current.avgRhythm - previous.avgRhythm,
		practiceMinutes: current.practiceMinutes - previous.practiceMinutes,
		practiceDays: current.practiceDays - previous.practiceDays
	};

	return { current, previous, delta };
}

/**
 * Get year heatmap data — one entry per day with practice data.
 */
export function getYearHeatmap(): Map<string, { sessionCount: number; avgOverall: number }> {
	const now = new Date();
	const yearAgo = new Date(now);
	yearAgo.setFullYear(yearAgo.getFullYear() - 1);
	const start = localDateStr(yearAgo);
	const end = localDateStr(now);

	const result = new Map<string, { sessionCount: number; avgOverall: number }>();
	for (const s of getSummariesInRange(start, end)) {
		result.set(s.date, { sessionCount: s.sessionCount, avgOverall: s.avgOverall });
	}
	return result;
}

// ── Date helpers ─────────────────────────────────────────────────

function getWeekStart(date: Date): Date {
	const d = new Date(date);
	const day = d.getDay();
	const diff = day === 0 ? -6 : 1 - day;
	d.setDate(d.getDate() + diff);
	d.setHours(0, 0, 0, 0);
	return d;
}

function toDateStr(d: Date): string {
	return localDateStr(d);
}

export function getWeekRanges(): {
	currentStart: string;
	currentEnd: string;
	previousStart: string;
	previousEnd: string;
} {
	const now = new Date();
	const thisMonday = getWeekStart(now);
	const lastMonday = new Date(thisMonday);
	lastMonday.setDate(lastMonday.getDate() - 7);
	const lastSunday = new Date(thisMonday);
	lastSunday.setDate(lastSunday.getDate() - 1);

	return {
		currentStart: toDateStr(thisMonday),
		currentEnd: toDateStr(now),
		previousStart: toDateStr(lastMonday),
		previousEnd: toDateStr(lastSunday)
	};
}

export function getMonthRanges(): {
	currentStart: string;
	currentEnd: string;
	previousStart: string;
	previousEnd: string;
} {
	const now = new Date();
	const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
	const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
	const lastMonthEnd = new Date(thisMonthStart);
	lastMonthEnd.setDate(lastMonthEnd.getDate() - 1);

	return {
		currentStart: toDateStr(thisMonthStart),
		currentEnd: toDateStr(now),
		previousStart: toDateStr(lastMonthStart),
		previousEnd: toDateStr(lastMonthEnd)
	};
}
