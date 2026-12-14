/**
 * Time periods for the Tonal Mastery trend chart on /progress: where each
 * one starts, and which one the chart opens on.
 */
import { localDateStr } from '$lib/util/local-date';

export type TrendPeriod = '1w' | '1m' | '3m' | '6m' | '1y' | 'all';

/** Shortest first; `defaultTrendPeriod` walks them in this order. */
const BOUNDED_PERIODS = ['1w', '1m', '3m', '6m', '1y'] as const satisfies readonly TrendPeriod[];

/** What the chart opens on with nothing to plot. */
const EMPTY_DEFAULT: TrendPeriod = '3m';

/**
 * `today` moved back a number of calendar months, on the same day of the
 * month or, where the target month is shorter, on its last day: a month back
 * from 31 March is 28 February (29 in a leap year). `setMonth` alone keeps the
 * 31 and overflows to 3 March, which is LATER than the date a month back and
 * hid a first data point from the period that should have held it.
 */
function monthsBack(today: Date, months: number): Date {
	const d = new Date(today);
	const day = d.getDate();
	d.setDate(1);
	d.setMonth(d.getMonth() - months);
	d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
	return d;
}

/**
 * First local date (YYYY-MM-DD) a period shows, counted back from `today` on
 * the calendar. The period includes that date. `null` for All, which has no
 * lower bound.
 */
export function trendPeriodStart(period: TrendPeriod, today: Date): string | null {
	switch (period) {
		case '1w': {
			const d = new Date(today);
			d.setDate(d.getDate() - 7);
			return localDateStr(d);
		}
		case '1m': return localDateStr(monthsBack(today, 1));
		case '3m': return localDateStr(monthsBack(today, 3));
		case '6m': return localDateStr(monthsBack(today, 6));
		// Twelve months, so 29 February goes back to 28 February, not 1 March.
		case '1y': return localDateStr(monthsBack(today, 12));
		case 'all': return null;
	}
}

/**
 * Date of the first point the chart can plot: the first summary carrying a
 * mastery snapshot. Earlier days have nothing to forward-fill from and are
 * never drawn. Expects `summaries` in chronological order.
 */
export function firstMasteryDate(
	summaries: readonly { date: string; tonalMastery?: number }[]
): string | null {
	return summaries.find(s => s.tonalMastery != null)?.date ?? null;
}

/**
 * The period the chart opens on: the shortest one that reaches back to the
 * first data point, so all the data is on screen at the finest grouping that
 * holds it (days up to a month, weeks up to six, months beyond). All when the
 * data is more than a year old.
 */
export function defaultTrendPeriod(firstDate: string | null, today: Date): TrendPeriod {
	if (firstDate === null) return EMPTY_DEFAULT;
	for (const period of BOUNDED_PERIODS) {
		const start = trendPeriodStart(period, today);
		if (start !== null && start <= firstDate) return period;
	}
	return 'all';
}
