/**
 * Unit tests for the pure admin-stats assembly module.
 *
 * All inputs are plain row arrays (the route does the I/O); a fixed `now`
 * keeps the week-window assertions deterministic.
 */

import { describe, it, expect } from 'vitest';
import {
	buildAdminUserRows,
	buildAdminTotals,
	weekCutoffDateStr,
	type AdminStatsInput
} from '../../../src/lib/server/admin-stats';

// Fixed reference instant: 2026-08-18T12:00:00Z.
const NOW = new Date('2026-08-18T12:00:00.000Z');

function emptyInput(): AdminStatsInput {
	return {
		authUsers: [],
		profiles: [],
		summaries: [],
		lickOwners: [],
		tuneOwners: [],
		settings: []
	};
}

describe('buildAdminUserRows', () => {
	it('includes practice already logged on the next local calendar day', () => {
		const [row] = buildAdminUserRows({
			...emptyInput(), authUsers: [{ id: 'player' }],
			summaries: ['2026-11-29', '2026-11-30'].map(date => ({
				user_id: 'player', date, session_count: 5, practice_minutes: 10,
				ear_training_sessions: 2, lick_practice_sessions: 3
			}))
		}, new Date('2026-11-28T16:00:00Z'));
		expect(row).toMatchObject({ practiceDays: 1, recentEarAttempts: 2, recentKeyAttempts: 3 });
	});

	it('uses exactly fourteen date labels per player across the UTC+14 boundary', () => {
		const authUsers = [{ id: 'utc' }, { id: 'ahead' }];
		const summaries = authUsers.flatMap(({ id }) => Array.from({ length: 16 }, (_, i) => {
			const day = 15 + i;
			const count = id === 'utc' && day === 29 ? 0 : 1;
			return {
				user_id: id, date: `2026-11-${day}`, session_count: count, practice_minutes: count,
				ear_training_sessions: day === 15 ? 10 : 0, lick_practice_sessions: day === 29 ? 7 : 0
			};
		}));
		const [utc, ahead] = buildAdminUserRows({ ...emptyInput(), authUsers, summaries }, new Date('2026-11-28T16:00:00Z'));
		expect(utc).toMatchObject({ practiceDays: 14, recentEarAttempts: 10, recentKeyAttempts: 0 });
		expect(ahead).toMatchObject({ practiceDays: 14, recentEarAttempts: 0, recentKeyAttempts: 7 });
	});

	it('includes historical practice instead of reporting only four recent visit days', () => {
		const summaries = Array.from({ length: 133 }, (_, index) => ({
			user_id: 'longtime',
			date: new Date(Date.UTC(2026, 9, 13 - index)).toISOString().slice(0, 10),
			session_count: 25,
			practice_minutes: 13,
			practice_time_unavailable: true
		}));
		const [row] = buildAdminUserRows({
			...emptyInput(), authUsers: [{ id: 'longtime' }], summaries,
			visitDays: ['2026-10-01', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-14']
				.map(date => ({ user_id: 'longtime', date }))
		});
		expect(row.activeDayCount).toBe(134);
		expect(row.visitDayCount).toBe(4);
		expect(row.lastActiveDate).toBe('2026-10-14');
		expect(row.practiceMinutes).toBe(0);
	});

	it('ignores empty summaries and keeps different users activity separate', () => {
		const [row] = buildAdminUserRows({
			...emptyInput(), authUsers: [{ id: 'u1' }],
			summaries: [
				{ user_id: 'u1', date: '2026-08-01', session_count: 1, practice_minutes: 0 },
				{ user_id: 'u1', date: '2026-08-18', session_count: 0, practice_minutes: 0 },
				{ user_id: 'other', date: '2026-08-19', session_count: 25, practice_minutes: 13 }
			],
			visitDays: [{ user_id: 'other', date: '2026-08-20' }]
		});
		expect(row.activeDayCount).toBe(1);
		expect(row.lastActiveDate).toBe('2026-08-01');
		expect(buildAdminTotals([row], NOW).activeThisWeek).toBe(0);
	});

	it('counts distinct recorded visit dates, not practice attempts or devices', () => {
		const [row] = buildAdminUserRows({
			...emptyInput(),
			authUsers: [{ id: 'u1' }],
			summaries: [{ user_id: 'u1', date: '2026-09-22', session_count: 25, practice_minutes: 13 }],
			visitDays: [
				{ user_id: 'u1', date: '2026-09-22' },
				{ user_id: 'u1', date: '2026-09-22' },
				{ user_id: 'u1', date: '2026-09-25' }
			]
		});
		expect(row.visitDayCount).toBe(2);
		expect(row.activeDayCount).toBe(2);
		expect(row.lastVisitDate).toBe('2026-09-25');
	});

	it('joins profile, summaries, content counts and settings by user id', () => {
		const rows = buildAdminUserRows({
			authUsers: [
				{
					id: 'u1',
					email: 'one@example.com',
					created_at: '2026-08-01T10:00:00Z',
					last_sign_in_at: '2026-08-15T09:00:00Z',
					email_confirmed_at: '2026-08-01T10:05:00Z'
				}
			],
			profiles: [{ id: 'u1', display_name: 'One', is_admin: true }],
			earScores: [{ user_id: 'u1', samples: 3, recent: 0, prior: null }],
			majorPentatonic: [{ user_id: 'u1', level: 10, samples: 2, recent: 0.9 }],
			summaries: [
				{ user_id: 'u1', date: '2026-08-10', session_count: 3, practice_minutes: 25, ear_training_sessions: 3, tonal_mastery: 3 },
				{ user_id: 'u1', date: '2026-08-14', session_count: 2, practice_minutes: 10, lick_practice_sessions: 2, tonal_mastery: 4 }
			],
			lickOwners: ['u1', 'u1', 'u1'],
			tuneOwners: ['u1'],
			settings: [{ user_id: 'u1', updated_at: '2026-08-16T08:00:00Z', instrument_id: 'tenor-sax' }]
		}, NOW);

		expect(rows).toEqual([
			{
				id: 'u1',
				email: 'one@example.com',
				displayName: 'One',
				earScore: { user_id: 'u1', samples: 3, recent: 0, prior: null },
				majorPentatonic: { user_id: 'u1', level: 10, samples: 2, recent: 0.9 },
				practiceDays: 2, recentEarAttempts: 3, recentKeyAttempts: 2, tonalMastery: 4,
				isAdmin: true,
				createdAt: '2026-08-01T10:00:00Z',
				lastSignInAt: '2026-08-15T09:00:00Z',
				emailConfirmedAt: '2026-08-01T10:05:00Z',
				lastActiveDate: '2026-08-14',
				sessionCount: 5,
				activeDayCount: 2,
				visitDayCount: 0,
				lastVisitDate: null,
				practiceMinutes: 35,
				lickCount: 3,
				tuneCount: 1,
				lastSyncAt: '2026-08-16T08:00:00Z',
				instrumentName: 'Tenor Saxophone',
				devices: []
			}
		]);
	});

	it('tolerates missing profile, summaries and settings (nulls and zeros)', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [{ id: 'u2', email: 'two@example.com', created_at: '2026-08-02T00:00:00Z' }]
		});

		expect(rows).toEqual([
			{
				id: 'u2',
				email: 'two@example.com',
				displayName: null,
				earScore: null, majorPentatonic: null, practiceDays: 0, recentEarAttempts: 0, recentKeyAttempts: 0, tonalMastery: null,
				isAdmin: false,
				createdAt: '2026-08-02T00:00:00Z',
				lastSignInAt: null,
				emailConfirmedAt: null,
				lastActiveDate: null,
				sessionCount: 0,
				activeDayCount: 0,
				visitDayCount: 0,
				lastVisitDate: null,
				practiceMinutes: 0,
				lickCount: 0,
				tuneCount: 0,
				lastSyncAt: null,
				instrumentName: null,
				devices: []
			}
		]);
	});

	it('joins each saved instrument by owner and preserves unknown instrument ids', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }],
			settings: [
				{ user_id: 'u2', instrument_id: 'concert', updated_at: '2026-08-16T08:00:00Z' },
				{ user_id: 'u1', instrument_id: 'vibraphone', updated_at: '2026-08-16T08:00:00Z' },
				{ user_id: 'u3', instrument_id: 'future-instrument', updated_at: '2026-08-16T08:00:00Z' }
			]
		});
		expect(rows.map(row => [row.id, row.instrumentName])).toEqual([
			['u1', 'Vibraphone'], ['u2', 'Other C Instrument'], ['u3', 'future-instrument']
		]);
	});

	it('groups devices by owner, newest first, without treating a visit as practice', () => {
		const device = { browser_name: 'Safari', browser_version: '18', os_name: 'iOS', device_type: 'phone', first_seen_at: '2026-10-01T10:00:00Z' };
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [{ id: 'u1' }, { id: 'u2' }],
			devices: [
				{ ...device, user_id: 'u1', device_id: 'old', last_seen_at: '2026-10-01T10:00:00Z' },
				{ ...device, user_id: 'u2', device_id: 'other', last_seen_at: '2026-10-01T12:00:00Z' },
				{ ...device, user_id: 'u1', device_id: 'new', last_seen_at: '2026-10-01T13:00:00Z' }
			]
		});
		expect(rows.find(r => r.id === 'u1')?.devices.map(d => d.device_id)).toEqual(['new', 'old']);
		expect(rows.find(r => r.id === 'u2')?.devices.map(d => d.device_id)).toEqual(['other']);
		expect(rows.every(r => r.lastActiveDate === null && r.sessionCount === 0)).toBe(true);
	});

	it('sorts newest signup first', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [
				{ id: 'old', created_at: '2026-07-01T00:00:00Z' },
				{ id: 'new', created_at: '2026-08-15T00:00:00Z' },
				{ id: 'mid', created_at: '2026-08-01T00:00:00Z' }
			]
		});

		expect(rows.map((r) => r.id)).toEqual(['new', 'mid', 'old']);
	});

	it('only counts rows the caller supplied (deleted_at filtering is the query`s job)', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [
				{ id: 'u1', created_at: '2026-08-01T00:00:00Z' },
				{ id: 'u2', created_at: '2026-08-02T00:00:00Z' }
			],
			lickOwners: ['u1', 'u2', 'u2'],
			tuneOwners: ['u2']
		});

		const byId = new Map(rows.map((r) => [r.id, r]));
		expect(byId.get('u1')?.lickCount).toBe(1);
		expect(byId.get('u2')?.lickCount).toBe(2);
		expect(byId.get('u1')?.tuneCount).toBe(0);
		expect(byId.get('u2')?.tuneCount).toBe(1);
	});
});

describe('weekCutoffDateStr', () => {
	it('returns the UTC date string of now minus 6 days (7 calendar days incl. today)', () => {
		expect(weekCutoffDateStr(NOW)).toBe('2026-08-12');
	});

	it('crosses month boundaries correctly', () => {
		expect(weekCutoffDateStr(new Date('2026-09-03T01:00:00.000Z'))).toBe('2026-08-28');
	});
});

describe('buildAdminTotals', () => {
	it('returns zeros for no users', () => {
		expect(buildAdminTotals([], NOW)).toEqual({
			totalUsers: 0,
			signupsThisWeek: 0,
			activeThisWeek: 0
		});
	});

	it('counts signups in the same 7-calendar-day UTC window as activity', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [
				{ id: 'in', created_at: '2026-08-12T00:00:01Z' }, // on the cutoff day
				{ id: 'out', created_at: '2026-08-11T23:59:59Z' }, // the day before
				{ id: 'undated' }
			]
		});

		const totals = buildAdminTotals(rows, NOW);
		expect(totals.totalUsers).toBe(3);
		expect(totals.signupsThisWeek).toBe(1);
	});

	it('counts a user as active this week iff their newest practice or visit date reaches the cutoff', () => {
		const rows = buildAdminUserRows({
			...emptyInput(),
			authUsers: [
				{ id: 'active', created_at: '2026-01-01T00:00:00Z' },
				{ id: 'boundary', created_at: '2026-01-01T00:00:00Z' },
				{ id: 'stale', created_at: '2026-01-01T00:00:00Z' },
				{ id: 'never', created_at: '2026-01-01T00:00:00Z' }
			],
			visitDays: [{ user_id: 'boundary', date: '2026-08-12' }, { user_id: 'stale', date: '2026-08-11' }],
			summaries: [
				{ user_id: 'active', date: '2026-08-17', session_count: 1, practice_minutes: 5 },
				{ user_id: 'stale', date: '2026-08-11', session_count: 1, practice_minutes: 5 }
			]
		});

		expect(buildAdminTotals(rows, NOW).activeThisWeek).toBe(2);
	});
});
