/**
 * How much of a stretch of time a set of callbacks covers, each instant
 * counted once however many callbacks were running at it.
 *
 * The schedule-lateness diagnostic records every timer, listener and frame
 * callback with its start and length, and puts each main-thread stall down
 * to the callbacks that ran in it. A callback can run inside another: a
 * timer that dispatches an event has that event's listeners recorded inside
 * its own span. Adding the lengths up counted that time twice, so a 100 ms
 * stall with a 60 ms timer holding a 50 ms listener read as fully accounted
 * for when 40 ms of it had no callback running at all (CodeRabbit on PR
 * #333, 2026-12-21).
 *
 * @param from - the stretch's start, in ms
 * @param to - the stretch's end, in ms
 * @param spans - each callback's start and length, in ms, in any order
 * @returns ms of [from, to] with at least one callback running
 */
export function coveredMs(from: number, to: number, spans: readonly (readonly [began: number, length: number])[]): number {
	const clipped = spans
		.map(([began, length]) => [Math.max(from, began), Math.min(to, began + length)] as const)
		.filter(([start, end]) => end > start)
		.sort((a, b) => a[0] - b[0]);
	let covered = 0;
	let reached = -Infinity;
	for (const [start, end] of clipped) {
		if (end <= reached) continue;
		covered += end - Math.max(start, reached);
		reached = end;
	}
	return covered;
}
