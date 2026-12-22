import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startListeningTimer } from '$lib/audio/listening-timer';

/** A confident reading on the detector clock at the given microphone level. */
function reading(time: number, rms: number) {
	return { time, rms, midi: 60, midiFloat: 60, clarity: 0.99, cents: 0, frequency: 262 };
}

describe('Ear Training recording limits', () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it('corrects a faint trigger once even as successively louder notes refresh silence', () => {
		const finish = vi.fn();
		const timer = startListeningTimer(0, 3.6, finish);
		const frames = [reading(0, 0.0001)];
		for (const [ms, rms] of [[1900, 0.01], [3000, 0.8], [4500, 0.8]]) {
			vi.advanceTimersByTime(ms - frames.at(-1)!.time * 1000);
			frames.push(reading(ms / 1000, rms));
			timer.hear(ms / 1000, () => frames);
		}
		vi.advanceTimersByTime(999);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	// 2026-12-22: the capture opens on the call's own last note (0 to 0.3 s,
	// 26 dB under this player). A band trace begins the take at 0.95 s and the
	// player comes in a bar later, at 2.62 s. Counting from the tail, the phrase
	// timer was never moved and the take ended at 4.55 s, inside the line.
	it('moves the phrase timer to the player when the capture opened on the call\'s tail', () => {
		const finish = vi.fn();
		const frames = [reading(0, 0.008), reading(0.15, 0.008), reading(0.3, 0.008), reading(0.95, 0.002)];
		vi.advanceTimersByTime(950);
		const timer = startListeningTimer(0.95, 3.6, finish, 0.8925);
		for (const [ms, rms] of [[2620, 0.16], [3600, 0.16], [4500, 0.16], [5000, 0.16]]) {
			vi.advanceTimersByTime(ms - frames.at(-1)!.time * 1000);
			frames.push(reading(ms / 1000, rms));
			timer.hear(ms / 1000, () => frames);
		}
		// Past 0.95 + 3.6, where the uncorrected timer ran out.
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(2620 + 3600 - 5000 - 1);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('stops at the absolute ceiling even if the first correction comes late', () => {
		const finish = vi.fn();
		const timer = startListeningTimer(0, 3, finish);
		const frames = [reading(0, 0.001)];
		for (const t of [1, 2.5, 4]) {
			vi.advanceTimersByTime((t - frames.at(-1)!.time) * 1000);
			frames.push(reading(t, t < 2 ? 0.001 : 0.15));
			timer.hear(t, () => frames);
		}
		vi.advanceTimersByTime(999);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('honors silence and manual cancellation', () => {
		const finish = vi.fn();
		const timer = startListeningTimer(0, 3, finish);
		timer.stop();
		timer.hear(1, () => []);
		vi.advanceTimersByTime(6000);
		expect(finish).not.toHaveBeenCalled();
		startListeningTimer(0, 3, finish);
		vi.advanceTimersByTime(2000);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
});
