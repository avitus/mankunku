/**
 * Persistent log of lick-practice sessions, written incrementally by id.
 *
 * Each session generates a stable id at start; the session page calls
 * `upsertLickPracticeSession` after every scored key with the current
 * report. This gives per-key durability (browser crash mid-session keeps
 * the keys recorded so far) without a separate per-key write path —
 * `daily-summaries` then derives from this log as its source of truth for
 * lick activity.
 *
 * Entries are bounded to MAX_SESSIONS so the localStorage blob doesn't
 * grow unbounded; pruning keeps the newest by timestamp.
 */

import type {
	ChordProgressionType,
	LickPracticeMode,
	LickPracticePlanItem,
	LickReport,
	SessionReport
} from '$lib/types/lick-practice';
import { scoreToGrade } from '$lib/scoring/grades';
import type { DailyLickSlice } from '$lib/types/progress';
import { save, load } from './storage';
import { MAX_SESSIONS } from './limits';

const STORAGE_KEY = 'lick-practice-sessions';

export interface LickPracticeSessionLogEntry {
	/** Absent on workouts saved before account-wide report resets. */
	reportGeneration?: string | null;
	id: string;
	timestamp: number;
	progressionType: ChordProgressionType;
	practiceMode: LickPracticeMode;
	report: SessionReport;
}

export function loadLickPracticeSessions(): LickPracticeSessionLogEntry[] {
	return load<LickPracticeSessionLogEntry[]>(STORAGE_KEY) ?? [];
}

export function saveLickPracticeSessions(entries: LickPracticeSessionLogEntry[]): void {
	save(STORAGE_KEY, entries);
}

/**
 * Insert or replace a session log entry by id. Called incrementally during
 * a session — once per scored key — so the persisted entry's
 * `report.totalAttempts` always reflects the keys completed so far. The
 * final call (at session end) is just the last in the sequence.
 *
 * Returns the saved entry, or `null` when `totalAttempts === 0` (an
 * upsert before any key has scored is a no-op so the log isn't littered
 * with empty placeholders).
 */
export function upsertLickPracticeSession(
	entry: LickPracticeSessionLogEntry
): LickPracticeSessionLogEntry | null {
	if (entry.report.totalAttempts === 0) return null;

	const existing = loadLickPracticeSessions();
	const idx = existing.findIndex((e) => e.id === entry.id);
	let next: LickPracticeSessionLogEntry[];
	if (idx >= 0) {
		next = [...existing];
		next[idx] = entry;
	} else {
		next = [entry, ...existing];
	}
	// Sort newest-first by timestamp before trimming so a late upsert on an
	// older session can't evict newer sessions when MAX_SESSIONS is hit.
	next.sort((a, b) => b.timestamp - a.timestamp);
	if (next.length > MAX_SESSIONS) next = next.slice(0, MAX_SESSIONS);

	saveLickPracticeSessions(next);
	return entry;
}

/**
 * The session a log entry belongs to.
 *
 * The session page mints one base id per session and upserts one entry per
 * practiced progression under `${base}-${progressionType}`, so a Daily session
 * across three progressions leaves three entries of one session. Progression
 * names never collide with the base's own `lp-<ms>-<4 chars>` shape, and an
 * entry whose id predates the composite scheme is its own session.
 */
export function baseSessionId(entry: LickPracticeSessionLogEntry): string {
	const suffix = `-${entry.progressionType}`;
	return entry.id.endsWith(suffix) ? entry.id.slice(0, -suffix.length) : entry.id;
}

/** Encode both ID components without relying on a delimiter in legacy workout names. */
function sliceKey(slice: DailyLickSlice): string {
	return JSON.stringify([slice.workout, slice.progression]);
}

/** Keep the most complete observation of each cumulative progression slice. */
export function mergeLickSlices(...sources: (DailyLickSlice[] | undefined)[]): DailyLickSlice[] {
	const merged = new Map<string, DailyLickSlice>();
	for (const source of sources) {
		for (const slice of source ?? []) {
			const key = sliceKey(slice);
			const prior = merged.get(key);
			const minutes = Math.max(prior?.minutes ?? -1, slice.minutes ?? -1);
			merged.set(key, {
				...(prior && (prior.attempts > slice.attempts || (prior.attempts === slice.attempts && prior.scores)) ? prior : slice),
				attempts: Math.max(prior?.attempts ?? 0, slice.attempts),
				minutes: minutes < 0 ? null : minutes
			});
		}
	}
	return [...merged.values()];
}

/** Even with unchanged historical totals, a newer partial slice should reach the cloud. */
export function hasNewLickSlices(merged: DailyLickSlice[] = [], cloud: DailyLickSlice[] = []): boolean {
	const remote = new Map(cloud.map(slice => [sliceKey(slice), slice]));
	return merged.some(slice => {
		const prior = remote.get(sliceKey(slice));
		return !prior || (!!slice.scores && !prior.scores) || slice.attempts > prior.attempts || (slice.minutes ?? -1) > (prior.minutes ?? -1);
	});
}

function workoutScores(entry: LickPracticeSessionLogEntry): DailyLickSlice['scores'] {
	const keys = entry.report.licks.flatMap(lick => lick.keys);
	if (keys.length !== entry.report.totalAttempts) return undefined;
	const grades = { perfect: 0, great: 0, good: 0, fair: 0, tryAgain: 0 };
	let overall = 0, pitch = 0, rhythm = 0;
	for (const key of keys) {
		overall += key.score;
		pitch += key.pitchAccuracy;
		rhythm += key.rhythmAccuracy;
		const grade = scoreToGrade(key.score);
		grades[grade === 'try-again' ? 'tryAgain' : grade]++;
	}
	return { overall, pitch, rhythm, grades };
}

/** Project the retained report log onto its compact daily summary contributions. */
export function lickSlicesFromLog(entries: readonly LickPracticeSessionLogEntry[]): DailyLickSlice[] {
	return entries.filter(entry => entry.report.totalAttempts > 0).map(entry => ({
		workout: baseSessionId(entry), progression: entry.progressionType,
		attempts: entry.report.totalAttempts,
		scores: workoutScores(entry),
		minutes: Number.isFinite(entry.report.elapsedMinutes) && entry.report.elapsedMinutes >= 0 ? entry.report.elapsedMinutes : null
	}));
}

/** Attempts belong to slices, elapsed time belongs to the whole workout. */
export function lickSliceTotals(slices: DailyLickSlice[]) {
	const durations = new Map<string, number>();
	let attempts = 0;
	for (const slice of slices) {
		attempts += slice.attempts;
		durations.set(slice.workout, Math.max(durations.get(slice.workout) ?? -1, slice.minutes ?? -1));
	}
	let minutes = 0;
	let complete = true;
	for (const duration of durations.values()) {
		if (duration < 0) complete = false;
		else minutes += duration;
	}
	return { attempts, minutes, complete };
}

export function clearLickPracticeSessions(): void {
	saveLickPracticeSessions([]);
}

/**
 * Split a SessionReport into per-progression slices, one per distinct
 * `progressionType` in the plan. Each slice carries only the LickReports
 * whose plan item used that progression, with aggregates recomputed for
 * the subset (overallAverage, totalAttempts, totalPassed). Session-wide
 * fields (elapsedMinutes, single-lick round metadata) are preserved on
 * every slice — they describe the whole session, so a consumer that adds them
 * up has to group the slices back into their session first
 * (`lickSliceTotals`).
 *
 * Daily Practice sessions need this so the session log records each
 * progression actually practiced, rather than collapsing the whole
 * session under one `config.progressionType`. Standard sessions, where
 * every plan item shares one progression, produce a single-entry array
 * equivalent to the unsplit report.
 *
 * Plan items not represented in the report's licks are still surfaced
 * with an empty slice so callers (e.g. the per-progression upsert at
 * session start, before any key has scored) can iterate every distinct
 * progression without an extra membership check. Upsert's
 * `totalAttempts === 0` guard then no-ops the empty entries.
 */
export function splitReportByProgression(
	report: SessionReport,
	plan: LickPracticePlanItem[]
): Array<{ progressionType: ChordProgressionType; report: SessionReport }> {
	const lickIdToProgression = new Map<string, ChordProgressionType>();
	const distinctProgressions: ChordProgressionType[] = [];
	for (const item of plan) {
		if (!lickIdToProgression.has(item.phraseId)) {
			lickIdToProgression.set(item.phraseId, item.progressionType);
		}
		if (!distinctProgressions.includes(item.progressionType)) {
			distinctProgressions.push(item.progressionType);
		}
	}

	const licksByProgression = new Map<ChordProgressionType, LickReport[]>();
	for (const progressionType of distinctProgressions) {
		licksByProgression.set(progressionType, []);
	}
	for (const lick of report.licks) {
		const progressionType = lickIdToProgression.get(lick.lickId);
		if (!progressionType) continue;
		licksByProgression.get(progressionType)!.push(lick);
	}

	const slices: Array<{ progressionType: ChordProgressionType; report: SessionReport }> = [];
	for (const progressionType of distinctProgressions) {
		const licks = licksByProgression.get(progressionType)!;
		let totalAttempts = 0;
		let totalPassed = 0;
		let overallSum = 0;
		let keyCount = 0;
		for (const lick of licks) {
			for (const key of lick.keys) {
				overallSum += key.score;
				keyCount++;
				totalAttempts++;
				if (key.passed) totalPassed++;
			}
		}
		const sliced: SessionReport = {
			licks,
			overallAverage: keyCount > 0 ? overallSum / keyCount : 0,
			totalAttempts,
			totalPassed,
			elapsedMinutes: report.elapsedMinutes
		};
		if (report.roundsCompleted !== undefined) sliced.roundsCompleted = report.roundsCompleted;
		if (report.finalTempo !== undefined) sliced.finalTempo = report.finalTempo;
		if (report.keysMasteredByRound !== undefined)
			sliced.keysMasteredByRound = report.keysMasteredByRound;
		if (report.ramp !== undefined) sliced.ramp = report.ramp;
		slices.push({ progressionType, report: sliced });
	}

	return slices;
}
