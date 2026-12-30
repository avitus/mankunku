import type { Database } from '$lib/supabase/types';
import { INSTRUMENTS, isInstrumentId } from '$lib/types/instruments';

export type AdminDevice = Database['public']['Tables']['user_devices']['Row'];

/**
 * Pure assembly logic for the /admin dashboard: joins auth users with their
 * profile, activity summaries, content counts and sync recency, and computes
 * the headline totals. All I/O lives in the route; this module takes plain
 * row arrays so it runs in Node tests (same pattern as health.ts).
 *
 * Timezone note: daily_summaries.date is a YYYY-MM-DD string in the USER'S
 * LOCAL timezone (written client-side), compared here against a UTC cutoff —
 * visit dates are UTC. Active days unions the stored date labels, not exact
 * sign-in events: midnight activity may span two labels and older visit-only
 * days may be missing. No timezone is available to normalize historical days.
 */

/** Minimal shape of a Supabase auth user — kept local so this module stays dependency-free. */
export interface AdminAuthUser {
	id: string;
	email?: string;
	created_at?: string;
	last_sign_in_at?: string;
	email_confirmed_at?: string;
}

type EarScore = Database['public']['Functions']['admin_ear_scores']['Returns'][number];

type MajorPentatonic = Database['public']['Functions']['admin_major_pentatonic']['Returns'][number];

export interface AdminStatsInput {
	majorPentatonic?: MajorPentatonic[];
	earScores?: EarScore[];
	authUsers: AdminAuthUser[];
	devices?: AdminDevice[];
	visitDays?: { user_id: string; date: string }[];
	profiles: { id: string; display_name: string | null; is_admin: boolean }[];
	summaries: { user_id: string; date: string; session_count: number; practice_minutes: number; practice_time_unavailable?: boolean; tonal_mastery?: number | null; ear_training_sessions?: number; lick_practice_sessions?: number }[];
	/** One entry per live (deleted_at IS NULL) lick row — the query does the filtering. */
	lickOwners: string[];
	/** One entry per live tune row. */
	tuneOwners: string[];
	settings: { user_id: string; updated_at: string; instrument_id: string }[];
}

export interface AdminUserRow {
	earScore: EarScore | null;
	majorPentatonic: MajorPentatonic | null;
	practiceDays: number;
	recentEarAttempts: number;
	recentKeyAttempts: number;
	tonalMastery: number | null;
	id: string;
	email: string | null;
	displayName: string | null;
	isAdmin: boolean;
	createdAt: string | null;
	lastSignInAt: string | null;
	emailConfirmedAt: string | null;
	/** Newest recorded practice or signed-in visit date. */
	lastActiveDate: string | null;
	sessionCount: number;
	/** Distinct known practice/visit date labels; not a lifetime login count. */
	activeDayCount: number;
	visitDayCount: number;
	lastVisitDate: string | null;
	practiceMinutes: number;
	lickCount: number;
	tuneCount: number;
	lastSyncAt: string | null;
	/** Saved instrument's display name, or the raw id if unknown; null without a selection. */
	instrumentName: string | null;
	devices: AdminDevice[];
}

export interface AdminTotals {
	totalUsers: number;
	signupsThisWeek: number;
	activeThisWeek: number;
}

/** UTC YYYY-MM-DD of `now` minus 6 days — 7 calendar days including today. */
export function weekCutoffDateStr(now: Date): string {
	return new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Count live content records by owner for the admin summary. */
function countByOwner(owners: string[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const id of owners) counts.set(id, (counts.get(id) ?? 0) + 1);
	return counts;
}

/** Join account activity and browser observations into admin rows, newest devices first. */
export function buildAdminUserRows(input: AdminStatsInput, now = new Date()): AdminUserRow[] {
	const profiles = new Map(input.profiles.map((p) => [p.id, p]));
	const settings = new Map(input.settings.map((s) => [s.user_id, s]));
	const devicesByUser = new Map<string, AdminDevice[]>();
	for (const device of input.devices ?? []) {
		const rows = devicesByUser.get(device.user_id) ?? [];
		rows.push(device);
		devicesByUser.set(device.user_id, rows);
	}
	for (const rows of devicesByUser.values()) {
		rows.sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at));
	}
	const lickCounts = countByOwner(input.lickOwners);
	const tuneCounts = countByOwner(input.tuneOwners);

	const visits = new Map<string, Set<string>>();
	for (const visit of input.visitDays ?? []) {
		const dates = visits.get(visit.user_id) ?? new Set<string>();
		dates.add(visit.date);
		visits.set(visit.user_id, dates);
	}

	// Anchor the two-week window to UTC today unless the player's own practice
	// already falls on tomorrow's valid local date (as far east as UTC+14).
	const today = now.toISOString().slice(0, 10);
	const latestLocalTime = now.getTime() + 14 * 3600000;
	const latestLocalDate = new Date(latestLocalTime).toISOString().slice(0, 10);
	const playersOnNextDay = new Set<string>();
	const activeDates = new Map([...visits].map(([id, dates]) => [id, new Set(dates)]));
	const activity = new Map<
		string,
		{ sessionCount: number; practiceMinutes: number }
	>();
	for (const s of input.summaries) {
		// A summary with no attempts is not evidence of practice. Historical
		// days still count when their practice duration is unavailable.
		if (s.session_count > 0) {
			if (s.date === latestLocalDate && s.date > today) playersOnNextDay.add(s.user_id);
			const dates = activeDates.get(s.user_id) ?? new Set<string>();
			dates.add(s.date);
			activeDates.set(s.user_id, dates);
		}
		const entry = activity.get(s.user_id);
		if (!entry) {
			activity.set(s.user_id, {
				sessionCount: s.session_count,
				practiceMinutes: s.practice_time_unavailable ? 0 : s.practice_minutes
			});
		} else {
			entry.sessionCount += s.session_count;
			entry.practiceMinutes += s.practice_time_unavailable ? 0 : s.practice_minutes;
		}
	}

	const windowSpan = 13 * 86400000;
	const cutoffToday = new Date(now.getTime() - windowSpan).toISOString().slice(0, 10);
	const cutoffLatest = new Date(latestLocalTime - windowSpan).toISOString().slice(0, 10);
	const majorPentatonic = new Map(input.majorPentatonic?.map(s => [s.user_id, s]));
	const earScores = new Map(input.earScores?.map(s => [s.user_id, s]));
	const recent = new Map<string, { days: number; ear: number; keys: number }>();
	const mastery = new Map<string, { date: string; value: number }>();
	for (const s of input.summaries) {
		if (s.tonal_mastery != null && s.date > (mastery.get(s.user_id)?.date ?? '')) {
			mastery.set(s.user_id, { date: s.date, value: s.tonal_mastery });
		}
		const cutoff = playersOnNextDay.has(s.user_id) ? cutoffLatest : cutoffToday;
		if (s.date < cutoff || s.date > latestLocalDate || s.session_count <= 0) continue;
		const stats = recent.get(s.user_id) ?? { days: 0, ear: 0, keys: 0 };
		stats.days++;
		stats.ear += s.ear_training_sessions ?? 0;
		stats.keys += s.lick_practice_sessions ?? 0;
		recent.set(s.user_id, stats);
	}

	const rows = input.authUsers.map((u): AdminUserRow => {
		const profile = profiles.get(u.id);
		const act = activity.get(u.id);
		const instrumentId = settings.get(u.id)?.instrument_id;
		return {
			id: u.id,
			earScore: earScores.get(u.id) ?? null,
			majorPentatonic: majorPentatonic.get(u.id) ?? null,
			practiceDays: recent.get(u.id)?.days ?? 0,
			recentEarAttempts: recent.get(u.id)?.ear ?? 0,
			recentKeyAttempts: recent.get(u.id)?.keys ?? 0,
			tonalMastery: mastery.get(u.id)?.value ?? null,
			email: u.email ?? null,
			displayName: profile?.display_name ?? null,
			isAdmin: profile?.is_admin ?? false,
			createdAt: u.created_at ?? null,
			lastSignInAt: u.last_sign_in_at ?? null,
			emailConfirmedAt: u.email_confirmed_at ?? null,
			lastActiveDate: [...(activeDates.get(u.id) ?? [])].sort().at(-1) ?? null,
			activeDayCount: activeDates.get(u.id)?.size ?? 0,
			sessionCount: act?.sessionCount ?? 0,
			visitDayCount: visits.get(u.id)?.size ?? 0,
			lastVisitDate: [...(visits.get(u.id) ?? [])].sort().at(-1) ?? null,
			practiceMinutes: act?.practiceMinutes ?? 0,
			lickCount: lickCounts.get(u.id) ?? 0,
			tuneCount: tuneCounts.get(u.id) ?? 0,
			lastSyncAt: settings.get(u.id)?.updated_at ?? null,
			instrumentName: instrumentId ? (isInstrumentId(instrumentId) ? INSTRUMENTS[instrumentId].name : instrumentId) : null,
			devices: devicesByUser.get(u.id) ?? []
		};
	});

	// Newest signup first; undated rows sink to the end.
	return rows.sort((a, b) => {
		const ta = a.createdAt ? Date.parse(a.createdAt) : Number.NEGATIVE_INFINITY;
		const tb = b.createdAt ? Date.parse(b.createdAt) : Number.NEGATIVE_INFINITY;
		return tb - ta;
	});
}

/** Count total accounts, recent signups and recently active users in one UTC window. */
export function buildAdminTotals(rows: AdminUserRow[], now: Date): AdminTotals {
	// Compare both counts to the same 7-calendar-day UTC cutoff. Historical
	// practice uses local dates (see the timezone note above).
	const cutoff = weekCutoffDateStr(now);

	let signupsThisWeek = 0;
	let activeThisWeek = 0;
	for (const row of rows) {
		if (row.createdAt && row.createdAt.slice(0, 10) >= cutoff) signupsThisWeek++;
		if (row.lastActiveDate && row.lastActiveDate >= cutoff) activeThisWeek++;
	}

	return { totalUsers: rows.length, signupsThisWeek, activeThisWeek };
}
