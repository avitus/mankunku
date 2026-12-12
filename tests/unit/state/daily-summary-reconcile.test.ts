/**
 * F7 — daily-summary cross-device reconcile (`reconcileCloudSummaries`).
 *
 * Daily summaries are a PURE derivation of two source-of-truth logs
 * (`progress.sessions` + `lick-practice-sessions`). The reconcile branches on
 * whether THIS device can still derive a given date:
 *
 *  - DERIVABLE (source rows present locally): the fresh local re-derivation is
 *    authoritative. A stale cloud row must NEVER modify it, and the local value
 *    is pushed up (overwrite). This is the anti-clobber guarantee that fixes the
 *    old clobber / undercount / equal-count deadlock.
 *  - AGED-OUT (no local source rows): the day is finalized, so a per-counter MAX
 *    merge is safe and monotonic — the most-complete derivation ever recorded
 *    wins and can't be lowered.
 *
 * These tests seed the two source logs directly to control which dates are
 * "derivable", then assert the reconcile's local-mutation + push-list contract.
 *
 * The module reads localStorage at import-time (module-eval `$state(load())`),
 * so each test seeds storage first, then `vi.resetModules()` + dynamic import to
 * get a fresh `dailySummaries` / `summaryMap` reflecting that seed. Storage runs
 * anonymous (bare `mankunku:` path) via `setActiveUid(null)`.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionResult, DailySummary } from '$lib/types/progress';
import type { LickPracticeSessionLogEntry } from '$lib/persistence/lick-practice-sessions';

// ─── localStorage mock (community.test.ts pattern) ─────────────────────
const store: Record<string, string> = {};
const localStorageMock = {
	getItem: vi.fn((key: string) => store[key] ?? null),
	setItem: vi.fn((key: string, value: string) => {
		store[key] = value;
	}),
	removeItem: vi.fn((key: string) => {
		delete store[key];
	}),
	clear: vi.fn(() => {
		for (const key of Object.keys(store)) delete store[key];
	}),
	get length() {
		return Object.keys(store).length;
	},
	key: vi.fn((i: number) => Object.keys(store)[i] ?? null)
};
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

beforeEach(() => {
	localStorageMock.clear();
	vi.clearAllMocks();
});

// ─── Storage keys (bare anon path) ─────────────────────────────────────
const PROGRESS_KEY = 'mankunku:progress';
const LICK_KEY = 'mankunku:lick-practice-sessions';
const SUMMARIES_KEY = 'mankunku:daily-summaries';

// ─── Fixtures ──────────────────────────────────────────────────────────

/** A safe within-the-day timestamp (noon local) so localDateStr === `date`. */
function tsForDate(date: string): number {
	return new Date(`${date}T12:00:00`).getTime();
}

let seq = 0;
function makeSession(date: string, o: Partial<SessionResult> = {}): SessionResult {
	return {
		id: `sess-${date}-${seq++}`,
		timestamp: tsForDate(date),
		phraseId: 'p1',
		phraseName: 'Phrase 1',
		category: 'user',
		key: 'C',
		tempo: 120,
		difficultyLevel: 10,
		pitchAccuracy: 0.8,
		rhythmAccuracy: 0.8,
		overall: 0.8,
		grade: 'great',
		notesHit: 8,
		notesTotal: 10,
		noteResults: [],
		...o
	} as SessionResult;
}

function makeSummary(date: string, count: number, o: Partial<DailySummary> = {}): DailySummary {
	return {
		date,
		sessionCount: count,
		earTrainingSessions: count,
		lickPracticeSessions: 0,
		practiceMinutes: count * 2,
		avgOverall: 0.8,
		avgPitch: 0.8,
		avgRhythm: 0.8,
		bestScore: 0.9,
		notesTotal: count * 10,
		notesHit: count * 8,
		grades: { perfect: 0, great: count, good: 0, fair: 0, tryAgain: 0 },
		categories: {},
		...o
	};
}

/**
 * Seed the source logs / local summary cache, then load a FRESH copy of the
 * history module (fresh `dailySummaries` + `summaryMap`) reading that seed.
 */
async function setupHistory(seed: {
	sessions?: SessionResult[];
	lick?: LickPracticeSessionLogEntry[];
	summaries?: DailySummary[];
}): Promise<typeof import('$lib/state/history.svelte')> {
	if (seed.sessions) store[PROGRESS_KEY] = JSON.stringify({ sessions: seed.sessions });
	if (seed.lick) store[LICK_KEY] = JSON.stringify(seed.lick);
	if (seed.summaries) store[SUMMARIES_KEY] = JSON.stringify(seed.summaries);

	vi.resetModules();
	const ns = await import('$lib/persistence/namespace');
	ns.__resetNamespaceCacheForTests();
	ns.setActiveUid(null); // anonymous → bare `mankunku:` storage path
	return await import('$lib/state/history.svelte');
}

// ─── Tests ─────────────────────────────────────────────────────────────

describe('reconcileCloudSummaries — DERIVABLE date MAX-merges (anti-clobber + anti-loss)', () => {
	it('local re-derivation wins when it is the higher count (same-day cross-device dedup)', async () => {
		const D = '2026-06-10';
		// Two source rows on D locally (this device + a unioned session) → derives 2.
		const history = await setupHistory({ sessions: [makeSession(D), makeSession(D)] });
		history.recomputeAllDailySummaries();
		expect(history.dailySummaries.find((s) => s.date === D)?.sessionCount).toBe(2);

		// A stale cloud row with a LOWER count must not lower the local derivation.
		const toPush = history.reconcileCloudSummaries([makeSummary(D, 1)]);

		expect(history.dailySummaries.find((s) => s.date === D)?.sessionCount).toBe(2);
		// Local wins and is pushed up.
		expect(toPush.find((s) => s.date === D)?.sessionCount).toBe(2);
	});

	it('a HIGHER cloud count is preserved for a derivable date (MAX) — sessions aged out of the 100-row window are not dropped', async () => {
		const D = '2026-06-11';
		// Only 1 of D's sessions survives in the local window; the rest aged out.
		const history = await setupHistory({ sessions: [makeSession(D)] });
		history.recomputeAllDailySummaries();
		expect(history.dailySummaries.find((s) => s.date === D)?.sessionCount).toBe(1);

		// Cloud durably holds the full count (5) from when those sessions were recent.
		history.reconcileCloudSummaries([makeSummary(D, 5)]);

		// MAX-merge keeps the complete cloud count instead of overwriting it with the
		// window-capped partial local re-derivation (the daily-summary data-loss fix).
		const after = history.dailySummaries.find((s) => s.date === D);
		expect(after?.sessionCount).toBe(5);
		expect(after?.earTrainingSessions).toBe(5);
	});

	it('treats a date derivable from the lick log (not just ear sessions) as derivable and pushes it', async () => {
		const D = '2026-06-12';
		const lickEntry: LickPracticeSessionLogEntry = {
			id: 'lick-1',
			timestamp: tsForDate(D),
			progressionType: 'ii-V-I-major',
			practiceMode: 'continuous',
			report: {
				totalAttempts: 1,
				licks: [
					{
						lickId: 'l1',
						lickName: 'L1',
						keys: [{ key: 'C', score: 0.9, pitchAccuracy: 0.9, rhythmAccuracy: 0.9 }]
					}
				]
			}
		} as unknown as LickPracticeSessionLogEntry;

		const history = await setupHistory({ lick: [lickEntry] });
		history.recomputeAllDailySummaries();
		expect(history.dailySummaries.find((s) => s.date === D)?.sessionCount).toBe(1);

		// No cloud row for D → derivable local-only day; must still be pushed so the
		// cloud learns it.
		const toPush = history.reconcileCloudSummaries([]);

		expect(history.dailySummaries.find((s) => s.date === D)?.sessionCount).toBe(1);
		expect(toPush.some((s) => s.date === D)).toBe(true);
	});
});

describe('reconcileCloudSummaries — AGED-OUT date MAX-merges', () => {
	it('adopts a cloud-only aged-out date when there is no local summary or source row', async () => {
		const E = '2026-05-01';
		const history = await setupHistory({}); // no sources, no local summary
		expect(history.dailySummaries.find((s) => s.date === E)).toBeUndefined();

		const toPush = history.reconcileCloudSummaries([makeSummary(E, 5)]);

		// Cloud row is adopted verbatim into local.
		expect(history.dailySummaries.find((s) => s.date === E)?.sessionCount).toBe(5);
		// Nothing to push back — cloud already holds this exact value.
		expect(toPush.some((s) => s.date === E)).toBe(false);
	});

	it('higher cloud count wins over a lower aged-out local count (MAX), and is not re-pushed', async () => {
		const E = '2026-05-02';
		// Aged-out: local summary exists but NO source rows for E → not derivable.
		const history = await setupHistory({ summaries: [makeSummary(E, 2)] });

		const toPush = history.reconcileCloudSummaries([makeSummary(E, 5)]);

		const merged = history.dailySummaries.find((s) => s.date === E);
		expect(merged?.earTrainingSessions).toBe(5); // MAX chose the higher (cloud)
		expect(merged?.sessionCount).toBe(5);
		expect(toPush.some((s) => s.date === E)).toBe(false); // cloud won → no push
	});

	it('higher aged-out local count wins over a lower cloud count (MAX), and is returned for push', async () => {
		const E = '2026-05-03';
		const history = await setupHistory({ summaries: [makeSummary(E, 7)] });

		const toPush = history.reconcileCloudSummaries([makeSummary(E, 3)]);

		const merged = history.dailySummaries.find((s) => s.date === E);
		expect(merged?.sessionCount).toBe(7); // local retained (higher)
		expect(merged?.earTrainingSessions).toBe(7);
		// Local is authoritative for this date → must be pushed so cloud catches up.
		expect(toPush.some((s) => s.date === E)).toBe(true);
	});

	it('pushes a date whose only richer field is the minutes', async () => {
		// Minutes stopped being a function of the counters when lick practice
		// started reporting its real length, so a day can be identical on every
		// count and still hold more practice time on one side — the cloud has to
		// learn that, or it sits on the shorter figure forever.
		const E = '2026-05-09';
		const history = await setupHistory({ summaries: [makeSummary(E, 4, { practiceMinutes: 19 })] });

		const toPush = history.reconcileCloudSummaries([makeSummary(E, 4, { practiceMinutes: 8 })]);

		const merged = history.dailySummaries.find((s) => s.date === E);
		expect(merged?.practiceMinutes).toBe(19);
		expect(toPush.some((s) => s.date === E)).toBe(true);
	});

	it('bestScore is the max of both sides even when the other side has more attempts', async () => {
		const E = '2026-05-04';
		// Aged-out local summary: fewer sessions (2) but a HIGHER bestScore (0.95).
		const history = await setupHistory({ summaries: [makeSummary(E, 2, { bestScore: 0.95 })] });
		// Cloud: more sessions (5) but a LOWER bestScore (0.7).
		history.reconcileCloudSummaries([makeSummary(E, 5, { bestScore: 0.7 })]);

		const merged = history.dailySummaries.find((s) => s.date === E);
		expect(merged?.sessionCount).toBe(5); // cloud's higher count wins
		expect(merged?.bestScore).toBe(0.95); // local's higher personal best preserved
	});
});

describe('reconcileCloudSummaries — no deadlock on equal counts', () => {
	it('converges on an aged-out date with equal local/cloud counts and retains local (idempotent re-run)', async () => {
		const F = '2026-04-04';
		const history = await setupHistory({ summaries: [makeSummary(F, 4)] });
		const cloud = [makeSummary(F, 4)];

		const first = history.reconcileCloudSummaries(cloud);
		expect(Array.isArray(first)).toBe(true);
		expect(history.dailySummaries.find((s) => s.date === F)?.sessionCount).toBe(4);
		const lenAfterFirst = history.dailySummaries.length;

		// Re-running against the same cloud must not loop, throw, duplicate the
		// date, or drift the count — the equal-count case simply converges.
		const second = history.reconcileCloudSummaries(cloud);
		expect(Array.isArray(second)).toBe(true);
		expect(history.dailySummaries.length).toBe(lenAfterFirst);
		expect(history.dailySummaries.filter((s) => s.date === F)).toHaveLength(1);
		expect(history.dailySummaries.find((s) => s.date === F)?.sessionCount).toBe(4);
	});
});

describe('reconcileCloudSummaries — local-only dates', () => {
	it('returns a local date that the cloud lacks for push', async () => {
		const G = '2026-03-03';
		const history = await setupHistory({ summaries: [makeSummary(G, 3)] });

		// Cloud has nothing → G is local-only and must be pushed up.
		const toPush = history.reconcileCloudSummaries([]);
		const pushed = toPush.find((s) => s.date === G);
		expect(pushed).toBeDefined();
		expect(pushed?.sessionCount).toBe(3);
	});
});


describe('practice-time correction from complete source records', () => {
	const date = '2026-09-11';
	function lickEntry(attempts = 120): LickPracticeSessionLogEntry {
		return {
			id: 'lp-timed-blues', timestamp: tsForDate(date), progressionType: 'blues',
			practiceMode: 'continuous',
			report: { totalAttempts: attempts, totalPassed: attempts, overallAverage: 0.8,
				elapsedMinutes: 25, licks: [] }
		};
	}
	function oldSummary() {
		return makeSummary(date, 120, { earTrainingSessions: 0, lickPracticeSessions: 120 });
	}

	it('replaces a four-hour estimate with the recorded 25 minutes on recompute', async () => {
		const history = await setupHistory({ lick: [lickEntry()], summaries: [oldSummary()] });
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(25);
		expect(history.recomputeDailySummary(date)?.practiceMinutes).toBe(25);
	});

	it('repairs a cloud-only estimate and does not let stale cloud values resurrect it', async () => {
		const history = await setupHistory({ lick: [lickEntry()] });
		for (let i = 0; i < 2; i++) {
			const pushed = history.reconcileCloudSummaries([oldSummary()]);
			expect(pushed.find((s) => s.date === date)?.practiceMinutes).toBe(25);
			expect(history.allTimePracticeMinutes()).toBe(25);
		}
	});

	it('preserves a usable cached duration when a pruned report coincidentally matches the old formula', async () => {
		const partial = lickEntry(2);
		partial.report.elapsedMinutes = 4;
		const history = await setupHistory({ lick: [partial], summaries: [{ ...oldSummary(), practiceMinutes: 25 }] });
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(25);
		expect(history.allTimePracticeTimeCoverage().missingDays).toBe(0);
		history.reconcileCloudSummaries([{ ...oldSummary(), sessionCount: 2, lickPracticeSessions: 2, practiceMinutes: 4, practiceTimeUnavailable: true }]);
		expect(history.allTimePracticeMinutes()).toBe(25);
	});

	it('preserves a legacy day while syncing richer identities for its retained subset', async () => {
		const legacy = { ...oldSummary(), practiceMinutes: 87 };
		const partial = lickEntry(2);
		partial.report.elapsedMinutes = 3;
		const history = await setupHistory({ lick: [partial] });
		const [timed] = history.recomputeAllDailySummaries();
		const prior = JSON.parse(JSON.stringify(timed)) as DailySummary;
		history.reconcileCloudSummaries([legacy]);
		expect(history.dailySummaries[0]).toMatchObject({ sessionCount: 120, practiceMinutes: 87 });
		expect(history.allTimePracticeMinutes()).toBe(87);
		localStorage.removeItem(LICK_KEY);
		const olderSlice = { ...prior.lickSlices![0], attempts: 1 };
		const [push] = history.reconcileCloudSummaries([{ ...legacy, lickSlices: [olderSlice] }]);
		expect(push?.lickSlices).toEqual(prior.lickSlices);
		expect(history.allTimePracticeMinutes()).toBe(87);
	});

	it('excludes unsupported time when some lick attempts have been pruned', async () => {
		const history = await setupHistory({ lick: [lickEntry(100)], summaries: [oldSummary()] });
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(0);
		expect(history.allTimePracticeTimeCoverage().missingDays).toBe(1);
	});

	it('checks each source separately even when the total count matches', async () => {
		const history = await setupHistory({
			lick: [lickEntry(119)], sessions: [makeSession(date)], summaries: [oldSummary()]
		});
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(0);
		expect(history.allTimePracticeTimeCoverage().missingDays).toBe(1);
	});

	it('does not turn legacy reports without a duration into zero minutes', async () => {
		const entry = lickEntry();
		delete (entry.report as Partial<typeof entry.report>).elapsedMinutes;
		const history = await setupHistory({ lick: [entry], summaries: [oldSummary()] });
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(0);
		expect(history.allTimePracticeTimeCoverage().missingDays).toBe(1);
	});

	it('respects pre-split ear counts when checking source completeness', async () => {
		const stored = makeSummary(date, 10);
		delete stored.earTrainingSessions;
		delete stored.lickPracticeSessions;
		const history = await setupHistory({ sessions: [makeSession(date)], summaries: [stored] });
		history.recomputeAllDailySummaries();
		expect(history.allTimePracticeMinutes()).toBe(0);
		expect(history.allTimePracticeTimeCoverage().missingDays).toBe(1);
	});
});


describe('corrected practice time across devices', () => {
	const date = '2026-09-11';
	const correction = { minutes: 25, earTrainingSessions: 0, lickPracticeSessions: 120, earMinutes: 0, lickMinutes: 25 };
	const stale = () => makeSummary(date, 120, { earTrainingSessions: 0, lickPracticeSessions: 120 });
	const corrected = () => ({ ...stale(), practiceMinutes: 25, practiceTime: correction });

	it('accepts a corrected cloud total with no remaining local source records', async () => {
		const history = await setupHistory({ summaries: [stale()] });
		const pushed = history.reconcileCloudSummaries([corrected()]);
		expect(history.allTimePracticeMinutes()).toBe(25);
		expect(pushed).toHaveLength(0);
	});


	it('keeps a local correction after pruning and pushes it over a stale cloud estimate', async () => {
		const history = await setupHistory({ summaries: [corrected()] });
		const pushed = history.reconcileCloudSummaries([stale()]);
		expect(pushed[0]?.practiceMinutes).toBe(25);
		expect(pushed[0]?.practiceTime).toEqual(correction);
	});

	it('repairs an old-client scalar overwrite without trusting the estimate as corrected', async () => {
		const history = await setupHistory({});
		const pushed = history.reconcileCloudSummaries([{ ...stale(), practiceTime: correction }]);
		expect(history.allTimePracticeMinutes()).toBe(25);
		expect(pushed[0]?.practiceMinutes).toBe(25);
	});

	it('does not lose provenance when the corrected and unverified minutes happen to match', async () => {
		const history = await setupHistory({ summaries: [corrected()] });
		const pushed = history.reconcileCloudSummaries([{ ...stale(), practiceMinutes: 25 }]);
		expect(pushed[0]?.practiceTime).toEqual(correction);
	});

	it('does not replace a complete correction with an older partial correction', async () => {
		const history = await setupHistory({ summaries: [corrected()] });
		history.reconcileCloudSummaries([makeSummary(date, 50, {
			earTrainingSessions: 0, lickPracticeSessions: 50, practiceMinutes: 12,
			practiceTime: { ...correction, minutes: 12, lickMinutes: 12, lickPracticeSessions: 50 }
		})]);
		expect(history.allTimePracticeMinutes()).toBe(25);
	});
});


it('adds new ear practice after corrected lick history has been pruned', async () => {
	const date = '2026-09-11';
	const history = await setupHistory({ sessions: [makeSession(date)], summaries: [makeSummary(date, 120, {
		earTrainingSessions: 0, lickPracticeSessions: 120, practiceMinutes: 25,
		practiceTime: { minutes: 25, earTrainingSessions: 0, lickPracticeSessions: 120, earMinutes: 0, lickMinutes: 25 }
	})] });
	history.recomputeAllDailySummaries();
	expect(history.allTimePracticeMinutes()).toBe(26);
	history.recomputeAllDailySummaries();
	expect(history.allTimePracticeMinutes()).toBe(26);
	expect(history.dailySummaries[0].practiceTime?.earMinutes).toBe(0.5);
});

it('combines scores and grades once per workout across repeated syncs', async () => {
	const day = (workout: string, score: number) => {
		const grades = { perfect: score, great: 0, good: 0, fair: 0, tryAgain: 1 - score };
		return makeSummary('2026-12-10', 1, {
			earTrainingSessions: 0, lickPracticeSessions: 1, grades,
			avgOverall: score, avgPitch: score, avgRhythm: score,
			lickSlices: [{ workout, progression: 'blues', attempts: 1, minutes: 1,
				scores: { overall: score, pitch: score, rhythm: score, grades } }]
		});
	};
	const history = await setupHistory({ summaries: [day('a', 1)] });
	for (const remote of [day('b', 0), day('b', 0), day('a', 1)]) {
		history.reconcileCloudSummaries([remote]);
		expect(history.dailySummaries[0]).toMatchObject({
			sessionCount: 2, avgOverall: 0.5, avgPitch: 0.5, avgRhythm: 0.5,
			grades: { perfect: 1, tryAgain: 1 }
		});
	}
});

it('retains the shared ear score once after the ear details have aged out', async () => {
	const day = (workout: string, score: number) => {
		const grades = { perfect: score, great: 0, good: 0, fair: 0, tryAgain: 1 - score };
		const average = (0.5 + score) / 2;
		return makeSummary('2026-12-11', 2, {
			earTrainingSessions: 1, lickPracticeSessions: 1, grades: { ...grades, fair: 1 },
			avgOverall: average, avgPitch: average, avgRhythm: average,
			lickSlices: [{ workout, progression: 'blues', attempts: 1, minutes: 1,
				scores: { overall: score, pitch: score, rhythm: score, grades } }]
		});
	};
	const history = await setupHistory({ summaries: [day('a', 1)] });
	history.reconcileCloudSummaries([day('b', 0)]);
	expect(history.dailySummaries[0]).toMatchObject({
		sessionCount: 3, avgOverall: 0.5, avgPitch: 0.5, avgRhythm: 0.5,
		grades: { perfect: 1, fair: 1, tryAgain: 1 }
	});
});
