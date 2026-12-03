import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tune } from '$lib/types/tune';
import { settings } from '$lib/state/settings.svelte';
import { TunePlayer } from '$lib/state/tune-player.svelte';

const audio = vi.hoisted(() => ({
	loadInstrument: vi.fn(), playPhrase: vi.fn(), stopPlayback: vi.fn(), getAudibleTransportSeconds: vi.fn(() => 0)
}));
vi.mock('$lib/audio/playback', () => audio);
const tune: Tune = {
	id: 'song', title: 'Song', key: 'C', timeSignature: [4, 4], tags: [], source: 'user',
	sections: [{ label: 'A', bars: 2, repeatStart: true, repeatEnd: true, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 4] }], harmony: [] }]
};
let player: TunePlayer;
beforeEach(() => {
	vi.clearAllMocks();
	audio.loadInstrument.mockResolvedValue(undefined);
	audio.playPhrase.mockResolvedValue(undefined);
	settings.backingStyle = 'swing';
	settings.swing = 0.62;
	settings.tuneTempos = {};
	player = new TunePlayer();
});
afterEach(() => { player.dispose(); vi.restoreAllMocks(); });

describe('tune desk tempo', () => {
	it('opens a tune at the tempo last chosen for it', async () => {
		settings.tuneTempos = { song: 176 };
		const saves: Array<[string, number]> = [];
		let id = 'song';
		const desk = new TunePlayer({ tuneId: () => id, save: (tuneId, tempo) => {
			saves.push([tuneId, tempo]);
			settings.tuneTempos = { ...settings.tuneTempos, [tuneId]: tempo };
		} });
		expect(desk.tempo).toBe(176);
		desk.setTempo(181);
		expect(saves).toEqual([['song', 181]]);
		// Reopening the tune (a fresh player) reads the saved choice back.
		expect(new TunePlayer({ tuneId: () => 'song', save: () => {} }).tempo).toBe(181);
		// Another tune does not inherit it.
		id = 'other';
		expect(desk.tempo).toBe(settings.defaultTempo);
		await desk.toggle(tune, 'swing');
		expect(audio.playPhrase.mock.calls[0][1]).toMatchObject({ tempo: settings.defaultTempo });
		desk.dispose();
		settings.tuneTempos = {};
	});
	it('keeps an unsaved preview tempo for the editor preview', () => {
		player.setTempo(150);
		expect(player.tempo).toBe(150);
		expect(settings.tuneTempos).toEqual({});
	});
});

describe('tune desk playback', () => {
	it('returns the chart two beats early while the sounding bar stays at the end', async () => {
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120);
		player.playHead = false;
		player.playOutro = false;
		const started = player.toggle(tune, 'swing', 2);
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		const at = (bar: number) => { audio.getAudibleTransportSeconds.mockReturnValue(2 + bar * 2); callbacks.onStarted(); };
		at(1.49);
		expect(player.followBar).toBeCloseTo(1.49);
		at(1.5);
		expect(player.followBar).toBe(0);
		expect(player.chartBar).toBe(1.5);
		expect(player.soloChorus).toBe(1);
		at(1.99);
		expect(player.followBar).toBe(0);
		at(2.1);
		expect(player.followBar).toBeCloseTo(.1);
		at(3.5); // Final chorus: there is no next form to preview.
		expect(player.followBar).toBe(1.5);
		finish(); await started;
		expect(player.followBar).toBeNull();
	});

	it('starts directly on solo one when head and outro are disabled', async () => {
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120);
		player.playHead = false;
		player.playOutro = false;
		const started = player.toggle(tune, 'swing', 2);
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		expect(audio.playPhrase.mock.calls[0][0].notes).toEqual([]);
		expect(audio.playPhrase.mock.calls[0][0].difficulty.lengthBars).toBe(4);
		const callbacks = audio.playPhrase.mock.calls[0][3];
		audio.getAudibleTransportSeconds.mockReturnValue(2.2);
		callbacks.onStarted();
		expect(player.phase).toBe('solo');
		expect(player.soloChorus).toBe(1);
		expect(player.chartBar).toBeCloseTo(.1);
		audio.getAudibleTransportSeconds.mockReturnValue(6.2);
		callbacks.onStarted();
		expect(player.phase).toBe('solo');
		expect(player.soloChorus).toBe(2);
		finish();
		await started;
	});
	it('skips head-only bars on the chart and counts the shorter solo choruses', async () => {
		const annotated: Tune = { ...tune, sections: [
			{ ...tune.sections[0], repeatStart: undefined, repeatEnd: undefined },
			{ label: 'B', bars: 2, omitFromSolos: true, notes: [{ pitch: 62, offset: [0, 1], duration: [1, 1] }], harmony: [] },
			{ label: 'C', bars: 2, notes: [{ pitch: 64, offset: [0, 1], duration: [1, 1] }], harmony: [] }
		] };
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120);
		const started = player.toggle(annotated, 'swing', 2);
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		const at = (bar: number) => { audio.getAudibleTransportSeconds.mockReturnValue(2 + bar * 2); callbacks.onStarted(); };
		at(8.25); // six-bar head + two bars of A, then straight to C
		expect(player.chartBar).toBeCloseTo(4.25);
		expect(player.soloChorus).toBe(1);
		at(10.25);
		expect(player.chartBar).toBeCloseTo(.25);
		expect(player.soloChorus).toBe(2);
		at(16.25); // outro includes B again
		expect(player.phase).toBe('outro');
		expect(player.showSoloChart).toBe(false);
		expect(player.chartBar).toBeCloseTo(2.25);
		finish(); await started;
	});
	it('tracks two solo choruses and the closing melody on one finite playback', async () => {
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120); // Two seconds per bar, with one count-in bar.
		const started = player.toggle(tune, 'swing', 2);
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		expect(callbacks.loop).toBeUndefined();
		expect(callbacks.loopBacking).toBe(false);
		const at = (seconds: number) => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
		};
		at(0.5);
		expect(player.countingIn).toBe(true);
		at(2.2);
		expect(player.countingIn).toBe(false);
		expect(player.phase).toBe('head');
		at(4.98); // Just before the two-beat return.
		expect(player.showSoloChart).toBe(false);
		at(5); // Return begins while the head still sounds.
		expect(player.phase).toBe('head');
		expect(player.followBar).toBe(0);
		expect(player.showSoloChart).toBe(true);
		at(6.2);
		expect(player.phase).toBe('solo');
		expect(player.showSoloChart).toBe(true);
		expect(player.soloChorus).toBe(1);
		at(10.2);
		expect(player.soloChorus).toBe(2);
		at(14.2);
		expect(player.phase).toBe('outro');
		expect(player.showSoloChart).toBe(false);
		expect(player.chartBar).toBeCloseTo(.1);
		callbacks.onNote({ sourceIndex: 1 });
		expect(player.cursorIndex).toBe(0); // Closing head points to the original chart.
		finish();
		await started;
		expect(player.busy).toBe(false);
		expect(audio.playPhrase).toHaveBeenCalledTimes(1);
	});
	// 2026-10-22: Loop re-ran the phrase per pass, so every return to the top
	// stopped the transport, sat through a fresh lead-in bar and a trailing
	// beat, and replayed the pickup bar. The engine now loops the form on one
	// transport; the player hands it the region once and answers each pass.
	it('hands the engine one looping form that skips the pickup on the way round', async () => {
		const pickupTune: Tune = {
			...tune,
			sections: [
				{ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }], harmony: [] },
				{ label: 'A', bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }], harmony: [] }
			]
		};
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.loop = true;
		const started = player.toggle(pickupTune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const { loop } = audio.playPhrase.mock.calls[0][3];
		expect(loop).toMatchObject({ startBar: 1, endBar: 3 });
		expect(loop.shouldContinue()).toBe(true);
		player.loop = false; // turning Loop off mid-pass ends at this pass's last bar
		expect(loop.shouldContinue()).toBe(false);
		player.loop = true;
		player.stop();
		expect(loop.shouldContinue()).toBe(false);
		finish();
		await started;
		expect(audio.playPhrase).toHaveBeenCalledTimes(1);
		expect(player.busy).toBe(false);
	});
	it('plays once and ends when Loop is off', async () => {
		await player.toggle(tune, 'swing');
		expect(audio.playPhrase).toHaveBeenCalledTimes(1);
		expect(audio.playPhrase.mock.calls[0][3].loop.shouldContinue()).toBe(false);
		expect(player.busy).toBe(false);
	});
	it('marks the top of the form, not the pickup, after looping round', async () => {
		const pickupTune: Tune = {
			...tune,
			sections: [
				{ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }], harmony: [] },
				{ label: 'A', bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }], harmony: [] }
			]
		};
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120); // one 4/4 bar = 2 s; the form starts after a 2 s lead-in
		player.loop = true;
		const started = player.toggle(pickupTune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		/** The chart bar the marker shows when the audible transport reads `seconds`. */
		const at = (seconds: number): number | null => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
			return player.chartBar;
		};
		expect(at(7.8)).toBeCloseTo(2.9); // the form's last bar
		callbacks.loop.shouldContinue(); // the engine takes the return
		expect(at(8.2)).toBeCloseTo(1.1); // straight back to its first, never the pickup
		callbacks.loop.shouldContinue();
		expect(at(12.2)).toBeCloseTo(1.1); // and again
		finish();
		await started;
	});
	// 2026-10-22, Andy: a whole-tune repeat loops A + first ending; with Loop
	// off at a top, the tune goes out on A + second ending.
	it('loops the first ending and marks the second on the way out', async () => {
		const endings: Tune = {
			...tune,
			sections: [
				{ label: 'A', bars: 2, repeatStart: true, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }], harmony: [] },
				{ label: '', bars: 1, ending: 1, repeatEnd: true, notes: [], harmony: [] },
				{ label: '', bars: 1, ending: 2, notes: [], harmony: [] }
			]
		};
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120); // one 4/4 bar = 2 s; the form starts after a 2 s lead-in
		player.loop = true;
		const started = player.toggle(endings, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		expect(callbacks.loop).toMatchObject({ startBar: 0, endBar: 3, coda: { startBar: 3, endBar: 6 } });
		/** The chart bar the marker shows when the audible transport reads `seconds`. */
		const at = (seconds: number): number | null => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
			return player.chartBar;
		};
		expect(at(6.2)).toBeCloseTo(2.1); // first ending
		expect(callbacks.loop.shouldContinue()).toBe(true);
		expect(at(8.2)).toBeCloseTo(0.1); // back to A
		expect(at(12.2)).toBeCloseTo(2.1); // first ending again
		player.loop = false;
		expect(callbacks.loop.shouldContinue()).toBe(false);
		expect(at(14.2)).toBeCloseTo(0.1); // A, on the way out
		expect(at(18.2)).toBeCloseTo(3.1); // the second ending
		finish();
		await started;
	});
	it('uses the selected melody feel without the band and restores the style grid with backing', () => {
		const player = new TunePlayer();
		player.toggleFeel('bossa-nova');
		expect(player.swingFor('bossa-nova')).toBe(settings.swing);
		player.setBacking(true);
		expect(player.swingFor('bossa-nova')).toBe(0.5);
		player.setBacking(false);
		expect(player.swingFor('bossa-nova')).toBe(settings.swing);
	});

	it.each([['bossa-nova', 0.5], ['ballad', 0.53], ['straight', 0.5], ['swing', 0.62]] as const)(
		'passes saved %s to the production engine with matching melody feel', async (style, swing) => {
			player.backing = true;
			player.melody = true;
			await player.toggle(tune, style);
			expect(audio.playPhrase).toHaveBeenCalledWith(
				expect.objectContaining({ notes: expect.any(Array) }),
				expect.objectContaining({ backingStyle: style, swing, backingTrackEnabled: true }),
				false, expect.objectContaining({ skipMelody: false })
			);
			expect(audio.playPhrase.mock.calls[0][0].notes).toHaveLength(2); // expanded repeat
			expect(settings.backingStyle).toBe('swing');
		}
	);
	it.each([true, false])('uses melody and metronome switches without removing the jam head (%s)', async (enabled) => {
		player.melody = enabled;
		player.metronome = enabled;
		await expect(player.toggle(tune, 'swing', 1)).resolves.toBe(true);
		expect(audio.playPhrase.mock.calls[0][1]).toMatchObject({ metronomeEnabled: enabled });
		expect(audio.playPhrase.mock.calls[0][3]).toMatchObject({ skipMelody: !enabled });
		// Notes for both heads remain in the plan even when their audio is muted.
		expect(audio.playPhrase.mock.calls[0][0].notes).toHaveLength(2);
	});
	it.each([true, false])('keeps tune melody at normal demo level (backing %s)', async (backing) => {
		player.backing = backing;
		player.melody = true;
		await player.toggle(tune, 'swing');
		expect(audio.playPhrase.mock.calls[0][1]).not.toHaveProperty('backingOutputLevel');
 expect(audio.playPhrase.mock.calls[0][3]).not.toHaveProperty('melodyLevel');
		expect(audio.playPhrase.mock.calls[0][1]).toMatchObject({ backingTrackVolume: settings.backingTrackVolume });
	});
	it('keeps the saved feel with backing off and supports a backing-only pass', async () => {
		player.melody = false;
		await player.toggle(tune, 'bossa-nova');
		expect(audio.playPhrase.mock.calls[0][1]).toMatchObject({ backingStyle: 'bossa-nova', backingTrackEnabled: false, swing: 0.5 });
		expect(audio.playPhrase.mock.calls[0][3].skipMelody).toBe(true);
	});
	it('cancels a pending load without starting audio after navigation', async () => {
		let loaded!: () => void;
		audio.loadInstrument.mockImplementation(() => new Promise<void>(resolve => loaded = resolve));
		const started = player.toggle(tune, 'straight');
		await vi.waitFor(() => expect(audio.loadInstrument).toHaveBeenCalled());
		player.dispose();
		loaded();
		await expect(started).resolves.toBe(false);
		expect(audio.playPhrase).not.toHaveBeenCalled();
		expect(player.busy).toBe(false);
	});
	// 2026-10-21, Black Orpheus: the gold bar ran one bar ahead of the melody.
	// playPhrase starts the form one bar into the transport, and the marker
	// read the raw transport bar. Not the pickup: it maps to chart bar 0.
	it('marks the bar the melody is in, not the transport bar', async () => {
		const pickupTune: Tune = {
			...tune,
			sections: [
				{ label: '', bars: 1, pickupLength: [1, 4], notes: [{ pitch: 64, offset: [3, 4], duration: [1, 4] }], harmony: [] },
				{ label: 'A', bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [1, 1] }], harmony: [] }
			]
		};
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120); // one 4/4 bar = 2 s
		const started = player.toggle(pickupTune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		/** The chart bar the marker shows when the audible transport reads `seconds`. */
		const at = (seconds: number): number | null => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
			return player.chartBar;
		};
		expect(at(1)).toBeNull(); // the engine's silent lead-in bar
		// 2026-10-25: the marker lit the pickup on beat 1 of its bar. The bar's
		// first three beats print nothing and the drummer is still counting.
		expect(callbacks.countIn).toEqual({ bars: 1, drums: true, pickup: true });
		expect(at(2.2)).toBeNull();
		expect(at(3.4)).toBeNull();
		expect(at(3.6)).toBeCloseTo(0.8); // the pickup note, beat 4 of the pickup bar
		expect(at(4.2)).toBeCloseTo(1.1); // the first full bar's downbeat
		expect(at(6.2)).toBeCloseTo(2.1); // A's second bar
		finish();
		await started;
	});
	// A count-in now follows the printed meter: six eighths, three quarters.
	it('waits out the whole lead-in in compound meter', async () => {
		const sixEight: Tune = {
			...tune, timeSignature: [6, 8],
			sections: [{ label: 'A', bars: 2, notes: [{ pitch: 60, offset: [0, 1], duration: [3, 8] }], harmony: [] }]
		};
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(120); // lead-in = 3 quarters = 1.5 s; a 6/8 bar = 1.5 s
		const started = player.toggle(sixEight, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		/** The chart bar the marker shows when the audible transport reads `seconds`. */
		const at = (seconds: number): number | null => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
			return player.chartBar;
		};
		expect(at(1.4)).toBeNull();
		expect(at(1.8)).toBeCloseTo(0.2);
		expect(at(3.1)).toBeCloseTo(1.0667, 3);
		finish();
		await started;
	});
	// 2026-10-22: the drummer counts the tune in — one bar, two above 150 BPM —
	// and the marker waits out whichever count the engine was handed.
	it('asks the drummer for a count-in by tempo and waits it out', async () => {
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		player.setTempo(150);
		void player.toggle(tune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		expect(audio.playPhrase.mock.calls[0][3].countIn).toEqual({ bars: 1, drums: true, pickup: false });
		finish();
		await vi.waitFor(() => expect(player.busy).toBe(false));

		player.setTempo(180); // one 4/4 bar = 4/3 s; a two-bar count = 8/3 s
		const started = player.toggle(tune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalledTimes(2));
		const callbacks = audio.playPhrase.mock.calls[1][3];
		expect(callbacks.countIn).toEqual({ bars: 2, drums: true, pickup: false });
		/** The chart bar the marker shows when the audible transport reads `seconds`. */
		const at = (seconds: number): number | null => {
			audio.getAudibleTransportSeconds.mockReturnValue(seconds);
			callbacks.onStarted();
			return player.chartBar;
		};
		expect(at(1.4)).toBeNull(); // still in the second count bar
		expect(at(8 / 3 + 0.4)).toBeCloseTo(0.3); // the form's first bar
		finish();
		await started;
	});
	it('maps repeated notes and reports cancellation when changing Melody stops the pass', async () => {
		let finish!: () => void;
		audio.playPhrase.mockImplementation(() => new Promise<void>(resolve => finish = resolve));
		const started = player.toggle(tune, 'swing');
		await vi.waitFor(() => expect(audio.playPhrase).toHaveBeenCalled());
		const callbacks = audio.playPhrase.mock.calls[0][3];
		callbacks.onNote({ sourceIndex: 1 });
		expect(player.cursorIndex).toBe(0);
		player.setMelody(false);
		callbacks.onNote({ sourceIndex: 1 });
		expect(player.cursorIndex).toBeNull();
		finish();
		await expect(started).resolves.toBe(false);
	});
});
