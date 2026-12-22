import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SILENCE_SECONDS, silenceLimitSeconds, startListeningTimer } from '$lib/audio/listening-timer';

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
		const timer = startListeningTimer(0.95, 3.6, finish, { listenFrom: 0.8925 });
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

// A player may rest a bar before answering (237 of the 524 answers after a
// call that runs to its bar line, in the takes saved to 2026-12-19). A faint
// trace of the band can begin a take first, and a bar is longer than two
// seconds under 120 BPM. Andy, 2026-12-21: "Yes, a full bar".
describe('the silence that ends a take', () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => { vi.useRealTimers(); });

	it('is two seconds where a bar is no longer than that, and the bar where it is', () => {
		expect(SILENCE_SECONDS).toBe(2);
		expect(silenceLimitSeconds(4 * 60 / 140)).toBe(2);
		expect(silenceLimitSeconds(4 * 60 / 120)).toBe(2);
		expect(silenceLimitSeconds(4 * 60 / 100)).toBeCloseTo(2.4, 9);
		expect(silenceLimitSeconds(4 * 60 / 60)).toBe(4);
		// A bar of three at 60 BPM.
		expect(silenceLimitSeconds(3 * 60 / 60)).toBe(3);
	});

	it('is two seconds when the bar is unknown', () => {
		expect(silenceLimitSeconds(Number.NaN)).toBe(2);
		expect(silenceLimitSeconds(Number.POSITIVE_INFINITY)).toBe(2);
		expect(silenceLimitSeconds(-1)).toBe(2);
	});

	// 80 BPM, a one-bar line held to its bar line: a bar is 3 s, a beat 0.75 s.
	// On the capture's clock the bar line falls at 0.2 s, so the entrance is
	// listened for from 0.2 + 0.75 + 0.07 = 1.02 s. A trace of the band is
	// read at that first instant, and the player comes in a bar after the bar
	// line, heard at 3.35 s: 2.33 s of silence.
	it('a trace as the entrance is first listened for, then a bar\'s rest at 80 BPM: the take is open when the player comes in', () => {
		const finish = vi.fn();
		const bar = 3;
		const allowed = bar + 2 * 0.75;
		const frames = [reading(1.02, 0.002)];
		vi.advanceTimersByTime(1020);
		const timer = startListeningTimer(1.02, allowed, finish, { listenFrom: 1.02, silenceSeconds: silenceLimitSeconds(bar) });
		vi.advanceTimersByTime(3350 - 1020);
		// Two seconds of silence ran out at 3.02 s, a third of a second before the player.
		expect(finish).not.toHaveBeenCalled();
		frames.push(reading(3.35, 0.2));
		timer.hear(3.35, () => frames);
		for (const t of [4.5, 5.5, 6.3]) {
			vi.advanceTimersByTime(Math.round((t - frames.at(-1)!.time) * 1000));
			frames.push(reading(t, 0.2));
			timer.hear(t, () => frames);
		}
		// The take's time is the player's: the line and two beats from 3.35 s.
		vi.advanceTimersByTime(3350 + 4500 - 6300 - 1);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('a take given up after its first note ends a bar later at a slow tempo, and no sooner', () => {
		const finish = vi.fn();
		// 60 BPM: a bar is 4 s; a two-bar line is allowed 8 s and two beats.
		startListeningTimer(0, 10, finish, { silenceSeconds: silenceLimitSeconds(4) });
		vi.advanceTimersByTime(3999);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('the ceiling allows one such silence past the line\'s time, however long readings keep arriving', () => {
		const finish = vi.fn();
		// A line allowed 6 s, with a 4 s bar: the ceiling is at 10 s.
		const timer = startListeningTimer(0, 6, finish, { silenceSeconds: 4 });
		const frames = [reading(0, 0.001)];
		// A faint reading every half second, then the player at 5.5 s: the
		// phrase timer is moved once, to 11.5 s, past the ceiling.
		for (let t = 0.5; t <= 9.5; t += 0.5) {
			vi.advanceTimersByTime(500);
			frames.push(reading(t, t < 5.5 ? 0.001 : 0.2));
			timer.hear(t, () => frames);
		}
		vi.advanceTimersByTime(499);
		expect(finish).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(finish).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});
});

it('Ear Training gives its timer the bar it is playing and the instant it listened for the entrance', () => {
	const page = readFileSync('src/routes/ear-training/+page.svelte', 'utf8');
	expect(page).toMatch(/const barSeconds = quarterBeatsPerBar\(session\.phrase\.timeSignature\) \* beat;/);
	expect(page).toMatch(/startListeningTimer\(firstTime, phraseDuration \+ graceTime, finishRecording, \{\s*listenFrom: entranceFrom,\s*silenceSeconds: silenceLimitSeconds\(barSeconds\)\s*\}\)/);
});
