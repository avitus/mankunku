import { describe, expect, it } from 'vitest';
import { coveredMs } from '../../e2e/fixtures/covered-time';

/**
 * The schedule-lateness diagnostic's measure of how much of a stall its
 * recorded callbacks explain (`unaccountedMs` is the rest).
 */
describe('coveredMs', () => {
	it('a listener that ran inside a timer is not counted twice', () => {
		// CodeRabbit's case on PR #333: a 100 ms stall, a 60 ms timer, a 50 ms
		// listener the timer dispatched. Callbacks cover 60 ms, not 110.
		expect(coveredMs(0, 100, [[0, 60], [5, 50]])).toBe(60);
	});

	it('callbacks that overlap in part count the time either was running', () => {
		expect(coveredMs(0, 100, [[10, 30], [30, 30]])).toBe(50);
	});

	it('callbacks apart add up', () => {
		expect(coveredMs(0, 100, [[70, 20], [10, 30]])).toBe(50);
	});

	it('only the part inside the stretch counts', () => {
		// One ran into the stall from before it, one ran out past its end.
		expect(coveredMs(100, 200, [[60, 70], [180, 90]])).toBe(50);
	});

	it('a callback wholly outside covers nothing, and neither does none', () => {
		expect(coveredMs(100, 200, [[0, 50], [200, 30]])).toBe(0);
		expect(coveredMs(100, 200, [])).toBe(0);
	});

	it('never covers more than the stretch', () => {
		expect(coveredMs(0, 100, [[-50, 400], [20, 10], [90, 300]])).toBe(100);
	});
});
