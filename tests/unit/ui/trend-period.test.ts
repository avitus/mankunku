import { describe, expect, it } from 'vitest';
import {
	defaultTrendPeriod,
	firstMasteryDate,
	trendPeriodStart,
	type TrendPeriod
} from '$lib/ui/trend-period';

/** Local noon, so the calendar date is the same in every timezone the suite runs in. */
const TODAY = new Date(2026, 6, 19, 12);

describe('trendPeriodStart', () => {
	it('counts each bounded period back from today on the calendar', () => {
		expect(trendPeriodStart('1w', TODAY)).toBe('2026-07-12');
		expect(trendPeriodStart('1m', TODAY)).toBe('2026-06-19');
		expect(trendPeriodStart('3m', TODAY)).toBe('2026-04-19');
		expect(trendPeriodStart('6m', TODAY)).toBe('2026-01-19');
		expect(trendPeriodStart('1y', TODAY)).toBe('2025-07-19');
	});

	it('lands on the last day of a shorter month, never in the month after it', () => {
		// setMonth() kept the 31 and overflowed: a month back from 31 March
		// read 3 March, so history starting 28 February opened on 3M.
		const march31 = new Date(2026, 2, 31, 12);
		expect(trendPeriodStart('1m', march31)).toBe('2026-02-28');
		expect(trendPeriodStart('3m', new Date(2026, 4, 31, 12))).toBe('2026-02-28');
		expect(trendPeriodStart('6m', new Date(2026, 7, 31, 12))).toBe('2026-02-28');
		expect(trendPeriodStart('1m', new Date(2028, 2, 31, 12))).toBe('2028-02-29');
		expect(trendPeriodStart('1m', new Date(2026, 11, 31, 12))).toBe('2026-11-30');
		expect(trendPeriodStart('3m', new Date(2026, 0, 31, 12))).toBe('2025-10-31');
		expect(defaultTrendPeriod('2026-02-28', march31)).toBe('1m');
	});

	it('takes a year back from 29 February to 28 February', () => {
		const leapDay = new Date(2028, 1, 29, 12);
		expect(trendPeriodStart('1y', leapDay)).toBe('2027-02-28');
		expect(defaultTrendPeriod('2027-02-28', leapDay)).toBe('1y');
		expect(defaultTrendPeriod('2027-02-27', leapDay)).toBe('all');
	});

	it('gives All no lower bound', () => {
		expect(trendPeriodStart('all', TODAY)).toBeNull();
	});

	it('leaves the date it was handed untouched', () => {
		const today = new Date(2026, 6, 19, 12);
		trendPeriodStart('1y', today);
		expect(today.getTime()).toBe(new Date(2026, 6, 19, 12).getTime());
	});
});

describe('firstMasteryDate', () => {
	it('is the first day carrying a mastery snapshot, not the first day practiced', () => {
		expect(
			firstMasteryDate([
				{ date: '2026-05-02' },
				{ date: '2026-05-09', tonalMastery: undefined },
				{ date: '2026-05-16', tonalMastery: 6 },
				{ date: '2026-05-23', tonalMastery: 9 }
			])
		).toBe('2026-05-16');
	});

	it('counts a snapshot of zero', () => {
		expect(firstMasteryDate([{ date: '2026-05-16', tonalMastery: 0 }])).toBe('2026-05-16');
	});

	it('is null when nothing can be plotted', () => {
		expect(firstMasteryDate([])).toBeNull();
		expect(firstMasteryDate([{ date: '2026-05-02' }])).toBeNull();
	});
});

describe('defaultTrendPeriod', () => {
	const cases: [first: string, expected: TrendPeriod][] = [
		// Today and yesterday fit the shortest view.
		['2026-07-19', '1w'],
		['2026-07-18', '1w'],
		// Each period includes the day it starts on; one day earlier needs the next.
		['2026-07-12', '1w'],
		['2026-07-11', '1m'],
		['2026-06-19', '1m'],
		['2026-06-18', '3m'],
		['2026-04-19', '3m'],
		['2026-04-18', '6m'],
		['2026-01-19', '6m'],
		['2026-01-18', '1y'],
		['2025-07-19', '1y'],
		['2025-07-18', 'all'],
		['2021-03-04', 'all']
	];

	it.each(cases)('data since %s opens on %s', (first, expected) => {
		expect(defaultTrendPeriod(first, TODAY)).toBe(expected);
	});

	it('opens on the shortest period whose window reaches the first data point', () => {
		for (const [first, expected] of cases) {
			const start = trendPeriodStart(expected, TODAY);
			if (start !== null) expect(start <= first).toBe(true);
		}
	});

	it('falls back to three months when there is nothing to plot', () => {
		expect(defaultTrendPeriod(null, TODAY)).toBe('3m');
	});
});
