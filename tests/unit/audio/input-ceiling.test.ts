/**
 * The microphone sitting at its limit.
 *
 * 2026-12-14: in Andy's loud takes the microphone signal sits on a ceiling at
 * full scale. Soprano, 87–92% of the loud 4 ms blocks within 1 dB of the rail;
 * tenor on 12-12 and 12-13, 10–22%; tenor on 12-14, none in 117 takes. The
 * webcam's microphone turns itself down when the horn is loud, and whatever
 * the player does above that level (a light tongue, most of all) leaves
 * almost nothing in the recording. The app could not see it and said nothing.
 *
 * Thresholds from those 300 tenor takes, judged one take at a time: 0.3 s on
 * the ceiling and a tenth of the loud time flags 11 of 73 and 33 of 110 on
 * the two affected days and none of the 117 on the clean one, where no take
 * holds even 50 ms there.
 */
import { describe, it, expect, vi } from 'vitest';
import {
	createCeilingMonitor,
	createFreshSampleReader,
	CEILING_PEAK,
	CEILING_ON_SECONDS,
	CEILING_MEMORY_SECONDS,
	CEILING_CLEAR_SECONDS,
	LOUD_RMS,
	PLAYED_RMS
} from '$lib/audio/input-ceiling';
import { loadWavFixture } from '../../helpers/audio-fixtures';

const SR = 44100;

/** A tone of `seconds` at a peak of `amplitude`. */
function tone(seconds: number, amplitude: number, hz = 440): Float32Array {
	const out = new Float32Array(Math.round(seconds * SR));
	for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / SR);
	return out;
}

describe('createCeilingMonitor', () => {
	it('flags a note held at full scale', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(1, 0.99));
		expect(monitor.state().atLimit).toBe(true);
		expect(monitor.state().share).toBeGreaterThan(0.95);
	});

	it('does not flag a loud note with room above it', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(5, 0.8)); // 1.9 dB under full scale
		expect(0.8).toBeLessThan(CEILING_PEAK);
		expect(monitor.state().atLimit).toBe(false);
		// Remembered loud time, fading with CEILING_MEMORY_SECONDS: 3.9 s of the 5.
		expect(monitor.state().loudSeconds).toBeGreaterThan(3.5);
		expect(monitor.state().ceilingSeconds).toBe(0);
	});

	it('ignores the room: quiet sound is not playing, whatever its peaks', () => {
		const monitor = createCeilingMonitor(SR);
		const room = tone(5, 0.02);
		for (let i = 0; i < room.length; i += 4410) room[i] = 1; // clicks
		monitor.push(room);
		expect(monitor.state().loudSeconds).toBe(0);
		expect(monitor.state().atLimit).toBe(false);
	});

	it('needs a real stretch on the ceiling, not one loud attack', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(CEILING_ON_SECONDS - 0.1, 0.99));
		monitor.push(tone(1, 0.6));
		expect(monitor.state().atLimit).toBe(false);
	});

	it('flags one pinned note in an otherwise free line (Fats Navarro - Wail, 2026-12-13)', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(2.2, 0.6));
		monitor.push(tone(0.6, 0.99));
		expect(monitor.state().atLimit).toBe(true);
		expect(monitor.state().share).toBeGreaterThan(0.15);
		expect(monitor.state().share).toBeLessThan(0.3);
	});

	it('lets go once the player has backed off for a while', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(2, 0.99));
		expect(monitor.state().atLimit).toBe(true);
		monitor.push(tone(3, 0.6));
		expect(monitor.state().atLimit).toBe(true); // not yet: one clean note proves little
		monitor.push(tone(4 * CEILING_MEMORY_SECONDS, 0.6));
		expect(monitor.state().atLimit).toBe(false);
	});

	// 2026-12-16: Andy stepped back and played softer, and the notice stayed on
	// for the whole session. Only playing over LOUD_RMS moved the count, so the
	// softer he played the less of it was heard, and 9 dB down nothing was.
	it('lets go when the player steps back or plays softer, however much softer', () => {
		for (const amplitude of [0.8, 0.5, 0.35, 0.2, 0.1]) {
			const monitor = createCeilingMonitor(SR);
			monitor.push(tone(20, 0.99));
			expect(monitor.state().atLimit).toBe(true);
			monitor.push(tone(CEILING_CLEAR_SECONDS + 0.1, amplitude));
			expect(monitor.state().atLimit, `at ${amplitude}`).toBe(false);
		}
		expect(0.35 / Math.SQRT2).toBeLessThan(LOUD_RMS);
	});

	it('is not cleared by the room: a rest proves nothing about the level', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(2, 0.99));
		monitor.push(tone(60, 0.05)); // 29 dB under full scale
		expect(0.05 / Math.SQRT2).toBeLessThan(PLAYED_RMS);
		expect(monitor.state().atLimit).toBe(true);
	});

	it('stays on while the playing keeps returning to the ceiling', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(2, 0.99));
		for (let i = 0; i < 20; i++) {
			monitor.push(tone(1.9, 0.3));
			monitor.push(tone(0.1, 0.99)); // a twentieth of the playing
			expect(monitor.state().atLimit).toBe(true);
		}
	});

	it('is not cleared by playing whose peaks still reach the ceiling, however low its level', () => {
		// Blocks that hold one peak at full scale over a soft tone: above the
		// level that counts as playing, under the one that counts as loud.
		const spiky = tone(CEILING_CLEAR_SECONDS * 2, 0.14);
		for (let i = 0; i < spiky.length; i += 80) spiky[i] = 0.99;
		const rms = Math.sqrt(spiky.reduce((sum, v) => sum + v * v, 0) / spiky.length);
		expect(rms).toBeGreaterThan(PLAYED_RMS);
		expect(rms).toBeLessThan(LOUD_RMS);
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(2, 0.99));
		monitor.push(spiky);
		expect(monitor.state().atLimit).toBe(true);
	});

	it('comes back when the player is at the limit again', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(20, 0.99));
		monitor.push(tone(CEILING_CLEAR_SECONDS + 0.1, 0.3));
		expect(monitor.state().atLimit).toBe(false);
		monitor.push(tone(0.2, 0.99)); // one attack is still not it
		expect(monitor.state().atLimit).toBe(false);
		monitor.push(tone(1.5, 0.99));
		expect(monitor.state().atLimit).toBe(true);
	});

	it('reports each change once', () => {
		const onChange = vi.fn();
		const monitor = createCeilingMonitor(SR, onChange);
		monitor.push(tone(1, 0.99));
		monitor.push(tone(1, 0.99));
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange.mock.calls[0][0].atLimit).toBe(true);
		monitor.push(tone(4 * CEILING_MEMORY_SECONDS, 0.6));
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange.mock.calls[1][0].atLimit).toBe(false);
	});

	it('gives the same answer however the samples arrive', () => {
		const signal = new Float32Array([...tone(1.3, 0.6), ...tone(0.5, 0.99), ...tone(0.7, 0.6)]);
		const whole = createCeilingMonitor(SR);
		whole.push(signal);
		const pieces = createCeilingMonitor(SR);
		for (let i = 0; i < signal.length; i += 733) pieces.push(signal.subarray(i, i + 733));
		expect(pieces.state().ceilingSeconds).toBeCloseTo(whole.state().ceilingSeconds, 6);
		expect(pieces.state().loudSeconds).toBeCloseTo(whole.state().loudSeconds, 6);
	});

	it('starts again from nothing on reset', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(1, 0.99));
		monitor.reset();
		expect(monitor.state()).toEqual({ atLimit: false, share: 0, loudSeconds: 0, ceilingSeconds: 0 });
		expect(monitor.blocks()).toBe(0);
	});
});

describe('recorded takes', () => {
	/** The monitor's verdict after hearing a whole recorded take. */
	const verdict = (file: string) => {
		const { channel, sampleRate } = loadWavFixture(`recordings/${file}.wav`);
		const monitor = createCeilingMonitor(sampleRate);
		monitor.push(channel);
		return monitor.state();
	};

	it('soprano, 2026-12-14 Blue Note Step-Up: at the limit for most of the take', () => {
		const state = verdict('2026-12-14-blue-note-step-up');
		expect(state.atLimit).toBe(true);
		expect(state.share).toBeGreaterThan(0.8);
	});

	it('tenor, 2026-12-12 Up to the Seventh: at the limit', () => {
		expect(verdict('2026-12-12-up-to-the-seventh').atLimit).toBe(true);
	});

	it('tenor, 2026-11-25 Climb to Five: loud, with room above it', () => {
		const state = verdict('2026-11-25-climb-to-five');
		expect(state.loudSeconds).toBeGreaterThan(1);
		expect(state.atLimit).toBe(false);
		expect(state.share).toBeLessThan(0.03);
	});
});

describe('a recorded take at the limit, then the same line played softer', () => {
	for (const file of ['2026-11-17-third-fifth-rise', '2026-12-12-up-to-the-seventh', '2026-12-14-blue-note-step-up', '2026-12-14-cry-on-the-blue']) {
		it(`${file}: clears within a few takes, 3 to 15 dB down`, () => {
			// Three takes, but for Third-Fifth Rise from 9 dB down: it is the softest
			// line of the four (median -13 dBFS) and takes four, five and six.
			const { channel, sampleRate } = loadWavFixture(`recordings/${file}.wav`);
			for (const db of [-3, -6, -9, -12, -15]) {
				const monitor = createCeilingMonitor(sampleRate);
				for (let i = 0; i < 5; i++) monitor.push(channel);
				expect(monitor.state().atLimit).toBe(true);
				const softer = channel.map((v) => v * 10 ** (db / 20));
				const takes = file.includes('third-fifth') && db <= -9 ? 6 : 3;
				for (let i = 0; i < takes; i++) monitor.push(softer);
				expect(monitor.state().atLimit, `${db} dB`).toBe(false);
			}
		});

		it(`${file}: stays on when nothing changes`, () => {
			const { channel, sampleRate } = loadWavFixture(`recordings/${file}.wav`);
			const monitor = createCeilingMonitor(sampleRate);
			for (let i = 0; i < 10; i++) {
				monitor.push(channel);
				expect(monitor.state().atLimit).toBe(true);
			}
		});
	}
});

describe('the live level, for the meter', () => {
	it('reads the peak of what is coming in, in dB below full scale', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(0.2, 0.5));
		expect(monitor.levelDb()).toBeCloseTo(-6, 0);
		monitor.push(tone(0.2, 0.99));
		expect(monitor.levelDb()).toBeGreaterThan(-0.5);
	});

	it('falls back when the sound stops, fast enough to read as a meter', () => {
		const monitor = createCeilingMonitor(SR);
		monitor.push(tone(0.2, 0.99));
		monitor.push(new Float32Array(Math.round(0.5 * SR)));
		expect(monitor.levelDb()).toBeLessThan(-12);
		monitor.push(new Float32Array(Math.round(3 * SR)));
		expect(monitor.levelDb()).toBeLessThan(-60);
	});

	it('is silent before anything arrives and after a reset', () => {
		const monitor = createCeilingMonitor(SR);
		expect(monitor.levelDb()).toBe(-Infinity);
		monitor.push(tone(0.2, 0.5));
		monitor.reset();
		expect(monitor.levelDb()).toBe(-Infinity);
	});

	it('counts the blocks it has seen, so a reader can tell a stopped stream from silence', () => {
		const monitor = createCeilingMonitor(SR);
		expect(monitor.blocks()).toBe(0);
		monitor.push(tone(0.1, 0.5));
		const after = monitor.blocks();
		expect(after).toBeGreaterThan(20);
		monitor.push(new Float32Array(10)); // less than a block
		expect(monitor.blocks()).toBe(after);
	});
});

describe('reading an analyser without counting a sample twice', () => {
	// An analyser returns its newest window on every call and the calls
	// overlap. The reader hands back only what arrived since the last one.
	/** An analyser window whose samples count up from zero. */
	const window = (size: number) => Float32Array.from({ length: size }, (_, i) => i);

	it('gives nothing on the first call and then the newest samples', () => {
		const fresh = createFreshSampleReader(48000, 2048);
		expect(fresh(window(2048), 1)).toBeNull();
		const next = fresh(window(2048), 1.01)!; // 480 samples later
		expect(next).toHaveLength(480);
		expect(next[0]).toBe(2048 - 480);
		expect(next[479]).toBe(2047);
	});

	it('gives the whole window, no more, after a stall longer than it', () => {
		const fresh = createFreshSampleReader(48000, 2048);
		fresh(window(2048), 1);
		expect(fresh(window(2048), 3)).toHaveLength(2048);
	});

	it('gives nothing when no time has passed, or the clock went back', () => {
		const fresh = createFreshSampleReader(48000, 2048);
		fresh(window(2048), 1);
		expect(fresh(window(2048), 1)).toBeNull();
		expect(fresh(window(2048), 0.5)).toBeNull();
	});

	it('starts over after a restart', () => {
		const fresh = createFreshSampleReader(48000, 2048);
		fresh(window(2048), 1);
		fresh.restart();
		expect(fresh(window(2048), 5)).toBeNull();
	});
});
