import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Phrase } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import { createHeadlessTransport, type HeadlessTransport } from '../../helpers/headless-tone';

// Real Tone clock; only sample rendering is inert.
beforeAll(() => vi.stubGlobal('cancelAnimationFrame', () => {}));
afterAll(() => vi.unstubAllGlobals());
vi.mock('smplr', () => {
	/** An instrument that loads at once and renders nothing. */
	class Instrument {
		load = Promise.resolve();
		output = { addInsert: vi.fn() };
		start = vi.fn();
		stop = vi.fn();
		disconnect = vi.fn();
	}
	return {
		Scheduler: () => ({
			schedule: vi.fn((event: unknown, callback: (event: unknown) => void) => { callback(event); return vi.fn(); }),
			stop: vi.fn()
		}),
		Soundfont: class Soundfont extends Instrument {},
		Smolken: class Smolken extends Instrument {},
		SplendidGrandPiano: class SplendidGrandPiano extends Instrument {},
		Sampler: class Sampler extends Instrument {},
		CacheStorage: class {}
	};
});
vi.mock('$lib/audio/metronome', () => ({ warmUpMetronome: vi.fn(), disposeMetronome: vi.fn() }));
vi.mock('$lib/audio/audio-context', async () => {
	const { fakeAudioContext } = await import('../../helpers/fake-audio-context');
	/** An AudioParam that accepts automation and renders nothing. */
	const param = (): Record<string, unknown> => ({ value: 0, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
	/** A node that connects to nothing. */
	const node = (): Record<string, unknown> => ({ connect: vi.fn(), disconnect: vi.fn() });
	const ctx = {
		...fakeAudioContext(),
		createGain: () => ({ ...node(), gain: param() }),
		createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
		createDelay: () => ({ ...node(), delayTime: param() }),
		createOscillator: () => ({ ...node(), frequency: param(), start: vi.fn(), stop: vi.fn() })
	};
	return { initAudio: async () => ctx, getAudioContext: () => ctx, getMasterGain: node, getProgramGain: node, getClickGain: node, getMelodyGain: node, setMasterVolume: vi.fn() };
});

const TEMPO = 100;
const BEAT = 60 / TEMPO;
const BAR = 4 * BEAT;

/** A one-bar call in concert Bb with the given melody. */
function call(id: string, notes: Phrase['notes']): Phrase {
	return {
		id, name: id, timeSignature: [4, 4], key: 'Bb', notes,
		harmony: [{ chord: { root: 'Bb', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [0, 1], duration: [1, 1] }],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 },
		category: 'pentatonic', tags: [], source: 'curated'
	};
}

/** 2026-12-22 Pent 1-3-5 Up / Half Then Quarters: the last note is held to the bar line. */
const fillsItsBar = call('pent-1-3-5-up', [
	{ pitch: 58, duration: [1, 2], offset: [0, 1] },
	{ pitch: 62, duration: [1, 4], offset: [1, 2] },
	{ pitch: 65, duration: [1, 4], offset: [3, 4] }
]);
/** A call that is over with three beats of its bar left. */
const endsEarly = call('one-quarter', [{ pitch: 58, duration: [1, 4], offset: [0, 1] }]);

const options: PlaybackOptions = {
	tempo: TEMPO, swing: 0.5, countInBeats: 0, metronomeEnabled: false,
	metronomeVolume: 0.5, backingTrackEnabled: false
};

/** Advance the audio clock until `promise` settles, and say when on that clock it did. */
async function runUntil(h: HeadlessTransport, promise: Promise<void>): Promise<number> {
	let settled = false;
	void promise.then(() => { settled = true; });
	const raw = h.context.rawContext as unknown as { currentTime: number };
	const limit = raw.currentTime + 30;
	while (!settled) {
		if (raw.currentTime > limit) throw new Error('the call never handed off');
		h.run(0.005);
		await Promise.resolve();
		await Promise.resolve();
	}
	return raw.currentTime;
}

/** Run `run` against the real playback module on a fresh headless transport, and stop it afterwards. */
async function withPlayback(run: (h: HeadlessTransport, playback: typeof import('$lib/audio/playback')) => Promise<void>): Promise<void> {
	const h = await createHeadlessTransport({ sampleRate: 44100, bpm: TEMPO, startQuantum: 1 });
	h.Tone.setContext(h.context);
	const playback = await import('$lib/audio/playback');
	try {
		await playback.loadInstrument('tenor-sax', 1);
		await run(h, playback);
	} finally {
		await playback.stopPlayback();
		h.context.dispose();
	}
}

describe('getSecondsToCallEnd', () => {
	it('is null before any call has played', async () => {
		await withPlayback(async (_h, playback) => {
			expect(playback.getSecondsToCallEnd(0)).toBeNull();
		});
	});

	it('a call that fills its bar hands off with a beat and a half of the call still to go', async () => {
		await withPlayback(async (h, playback) => {
			const started = vi.fn();
			const first = playback.playPhrase(fillsItsBar, options, true, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			const handoff = await runUntil(h, first);
			const toEnd = playback.getSecondsToCallEnd(handoff)!;
			// The time it names is the call's end on the transport: the lead-in
			// bar, the call's bar, and the beat its last note is given to decay.
			expect(h.transport.getSecondsAtTime(handoff + toEnd)).toBeCloseTo(BAR + BAR + BEAT, 3);
			// The handoff is half a beat before the bar line, and Tone runs its
			// callbacks one lookahead (0.1 s) before they sound.
			expect(toEnd).toBeGreaterThan(1.5 * BEAT + 0.05);
			expect(toEnd).toBeLessThan(1.5 * BEAT + 0.15);
			// It counts down on the audio clock.
			expect(playback.getSecondsToCallEnd(handoff + 0.5)!).toBeCloseTo(toEnd - 0.5, 6);
		});
	});

	it('the next call in the loop is timed the same way, from its own bar', async () => {
		await withPlayback(async (h, playback) => {
			const started = vi.fn();
			const first = playback.playPhrase(fillsItsBar, options, true, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			const firstHandoff = await runUntil(h, first);
			const firstEnd = h.transport.getSecondsAtTime(firstHandoff + playback.getSecondsToCallEnd(firstHandoff)!);
			h.run(BAR + 2 * BEAT);
			started.mockClear();
			const next = playback.scheduleNextPhrase(fillsItsBar, options, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			const handoff = await runUntil(h, next);
			const toEnd = playback.getSecondsToCallEnd(handoff)!;
			const end = h.transport.getSecondsAtTime(handoff + toEnd);
			// A beat after a bar line, in a later bar than the first call's.
			expect(end).toBeGreaterThan(firstEnd + BAR - 1e-6);
			const barsIn = (end - BEAT) / BAR;
			expect(Math.abs(barsIn - Math.round(barsIn))).toBeLessThan(1e-3);
			expect(toEnd).toBeGreaterThan(1.5 * BEAT + 0.05);
			expect(toEnd).toBeLessThan(1.5 * BEAT + 0.15);
		});
	});

	it('a call that ends early in its bar is over when it hands off, less the lookahead', async () => {
		await withPlayback(async (h, playback) => {
			const started = vi.fn();
			const first = playback.playPhrase(endsEarly, options, true, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			const handoff = await runUntil(h, first);
			const toEnd = playback.getSecondsToCallEnd(handoff)!;
			expect(h.transport.getSecondsAtTime(handoff + toEnd)).toBeCloseTo(BAR + 2 * BEAT, 3);
			expect(toEnd).toBeGreaterThan(0.05);
			expect(toEnd).toBeLessThan(0.15);
		});
	});

	it('is null once playback has stopped, and for a phrase that is no call', async () => {
		await withPlayback(async (h, playback) => {
			const started = vi.fn();
			const first = playback.playPhrase(fillsItsBar, options, true, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			const handoff = await runUntil(h, first);
			expect(playback.getSecondsToCallEnd(handoff)).not.toBeNull();
			await playback.stopPlayback();
			expect(playback.getSecondsToCallEnd(handoff)).toBeNull();
			// A preview runs to its bar line and hands nothing to a microphone.
			started.mockClear();
			const preview = playback.playPhrase(fillsItsBar, options, false, { onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			expect(playback.getSecondsToCallEnd(handoff)).toBeNull();
			await runUntil(h, preview);
		});
	});
});
