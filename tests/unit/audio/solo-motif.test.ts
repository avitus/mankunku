import { describe, it, expect } from 'vitest';
import { createMotifListener } from '$lib/audio/solo-motif';

function take() {
	const ear = createMotifListener(120, .62);
	let tick = 0;
	function until(seconds: number, pitch: number | null, available = true) {
		while (tick / 100 < seconds) {
			const t = tick++ / 100;
			ear.observe({ timeSeconds: t, availableAtSeconds: t, midi: pitch, clarity: pitch ? .96 : 0,
				rms: pitch ? .12 : .0001, inputAvailable: available, nearBackingTransient: false, backingMidi: [] });
		}
	}
	function phrase(bar: number, midi = [67, 65, 64, 71], times = [0, .31, .5, 1], sustain = false) {
		for (let i = 0; i < midi.length; i++) {
			const t = 2 * bar + times[i];
			until(t, null);
			until(t + (i === 3 && sustain ? 1 : .16), midi[i]);
		}
		const end = 2 * bar + 1.75;
		until(end, null);
		return ear.claim(end);
	}
	return { ear, until, phrase };
}

describe('four-note exchange', () => {
	it('hands a delayed, lightly displaced repeat to the other player after a sounding reply', () => {
		const t = take();
		const first = t.phrase(0)!;
		expect(first.player).toBe('piano');
		t.ear.sounded(first.motif, first.player);
		const second = t.phrase(3, undefined, [.03, .30, .54, 1.04])!;
		expect(second).toMatchObject({ player: 'bass', motif: { offsets: [0, .62, 1, 2] } });
		t.ear.sounded(second.motif, second.player);
		expect(t.phrase(5)?.player).toBe('piano');
	});
	it('leaves an unsounded proposal eligible, consumes each call once and passes a held opening', () => {
		const t = take();
		expect(t.phrase(0)?.player).toBe('piano');
		t.until(2.5, null);
		expect(t.ear.claim(2.5)).toBeUndefined();
		expect(t.phrase(2, undefined, undefined, true)).toBeUndefined();
		expect(t.phrase(4)?.player).toBe('piano');
	});
	it('distinguishes a changed turn and a displaced interior attack from the previous call', () => {
		const t = take();
		const first = t.phrase(0)!;
		t.ear.sounded(first.motif, first.player);
		expect(t.phrase(2, [67, 65, 64, 60])?.player).toBe('piano');
		expect(t.phrase(4, undefined, [0, .31, .81, 1])?.motif.offsets).toEqual([0, .62, 1.62, 2]);
	});
	it('hears one attack when the reed vibrates across a MIDI rounding boundary', () => {
		const t = take();
		t.until(.025, null);
		for (let i = 1; i <= 5; i++) t.until(.025 + i * .04, i % 2 ? 71.48 : 71.58);
		t.until(.31, null);
		t.until(.47, 70);
		t.until(.51, null);
		t.until(.72, 68);
		t.until(1.03, null);
		t.until(1.24, 74);
		t.until(1.65, null);
		expect(t.ear.claim(1.65)?.motif.pitches).toEqual([72, 70, 68, 74]);
	});
	it('requires recent, available audio and exactly four attacks', () => {
		const t = take();
		t.until(2, null);
		expect(t.ear.claim(2)).toBeUndefined();
		expect(t.phrase(2, [67, 65, 64])).toBeUndefined();
		expect(t.phrase(4, [67, 65, 64, 71, 70], [0,.31,.5,.81,1.1])).toBeUndefined();
		t.until(12, null, false);
		expect(t.ear.claim(12)).toBeUndefined();
	});
});
