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
 * First local date (YYYY-MM-DD) a period shows, counted back from `today` on
 * the calendar. The period includes that date. `null` for All, which has no
 * lower bound.
 */
export function trendPeriodStart(period: TrendPeriod, today: Date): string | null {
	const d = new Date(today);
	switch (period) {
		case '1w': d.setDate(d.getDate() - 7); break;
		case '1m': d.setMonth(d.getMonth() - 1); break;
		case '3m': d.setMonth(d.getMonth() - 3); break;
		case '6m': d.setMonth(d.getMonth() - 6); break;
		case '1y': d.setFullYear(d.getFullYear() - 1); break;
		case 'all': return null;
	}
	return localDateStr(d);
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
