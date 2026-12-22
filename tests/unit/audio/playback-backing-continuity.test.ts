import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Phrase } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import { createHeadlessTransport } from '../../helpers/headless-tone';
import { guardTickRedelivery } from '$lib/audio/tick-redelivery';

// Real Tone clock and real backing generation; only sample rendering is inert.
const melodyBus = {};
const hits: { voice: string; note: unknown; time: number; destination: unknown; preset?: string; kit?: string }[] = [];
beforeAll(() => vi.stubGlobal('cancelAnimationFrame', () => {}));
afterAll(() => vi.unstubAllGlobals());
vi.mock('smplr', () => {
	class Instrument {
		constructor(_context: unknown, private options: { destination: unknown; instrument?: string; kit?: string }) {}
		load = Promise.resolve();
		output = { addInsert() {} };
		start(hit: { note: unknown; time: number }) {
			hits.push({ destination: this.options.destination, preset: this.options.instrument, kit: this.options.kit, voice: this.constructor.name, note: hit.note, time: hit.time });
		}
		stop() {}
		disconnect() {}
	}
	return {
		Scheduler: () => ({ schedule(event: unknown, callback: (event: unknown) => void) { callback(event); return () => {}; }, stop() {} }),
		Soundfont: class Soundfont extends Instrument {},
		Smolken: class Smolken extends Instrument {},
		SplendidGrandPiano: class SplendidGrandPiano extends Instrument {},
		Sampler: class Sampler extends Instrument {},
		CacheStorage: class {}
	};
});
vi.mock('$lib/audio/metronome', () => ({
	warmUpMetronome() {}, disposeMetronome() {}
}));
vi.mock('$lib/audio/audio-context', async () => {
	const { fakeAudioContext } = await import('../../helpers/fake-audio-context');
	const param = () => ({ value: 0, setTargetAtTime(value: number) { this.value = value; }, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} });
	const node = () => ({ connect() {}, disconnect() {} });
	const ctx = {
		...fakeAudioContext(),
		createGain: () => ({ ...node(), gain: param() }),
		createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
		createDelay: () => ({ ...node(), delayTime: param() }),
		createOscillator: () => ({ ...node(), frequency: param(), start() {}, stop() {} })
	};
	return { initAudio: async () => ctx, getAudioContext: () => ctx, getMasterGain: node, getProgramGain: node, getClickGain: node, getMelodyGain: () => melodyBus, setMasterVolume() {} };
});

const phrase: Phrase = {
	id: 'ear-training-continuity', name: 'One-bar call', timeSignature: [4, 4], key: 'C',
	notes: [{ pitch: 60, duration: [1, 4], offset: [0, 1] }],
	harmony: [{ chord: { root: 'C', quality: 'maj7' }, scaleId: 'major.ionian', startOffset: [0, 1], duration: [1, 1] }],
	difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 1 },
	category: 'bebop-lines', tags: [], source: 'curated'
};
const options: PlaybackOptions = {
	tempo: 120, swing: 0.5, countInBeats: 0, metronomeEnabled: false,
	metronomeVolume: 0.5, backingTrackEnabled: true, backingInstrument: 'piano', backingPerformanceSeed: 256
};

/** Compare a retry's band against the same vamp left running without a handoff. */
async function runSession(
	continuation: 'none' | 'retry' | 'stop' | 'disabled', arrangement: 'coordinated' = 'coordinated',
	/** When the retry is queued, and how long after the scheduler's last pass (a browser runs one every 25 ms). */
	handoff: { at: number; sincePass: number } = { at: 3.3, sincePass: 0 }
) {
	const sessionOptions = { ...options };
	const nextOptions = { ...sessionOptions, backingPerformanceSeed: undefined };
	const h = await createHeadlessTransport({ sampleRate: 48000, bpm: 120, startQuantum: 1 });
	h.Tone.setContext(h.context);
	guardTickRedelivery(h.transport);
	const playback = await import('$lib/audio/playback');
	const backing = await import('$lib/audio/backing-track');
	try {
		await playback.loadInstrument('trumpet', 1, 'piano');
		const started = vi.fn();
		const first = playback.playPhrase(phrase, sessionOptions, true, { resolveAtMelodyEnd: true, onStarted: started });
		await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
		hits.length = 0;
		h.run(handoff.at); // Call has ended; band is still playing during the response.
		await first;
		if (handoff.sincePass > 0) h.idle(handoff.sincePass);
		let next: Promise<void> | undefined;
		if (continuation !== 'none') {
			started.mockClear();
			next = playback.scheduleNextPhrase(phrase, {
				...nextOptions, backingTrackEnabled: continuation !== 'disabled'
			}, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
		}
		const beforeStop = hits.length;
		if (continuation === 'stop') await playback.stopPlayback();
		h.run(4 + 3.3 - handoff.at - handoff.sincePass);
		await next;
		if (continuation === 'retry') {
			// A later retry also reclaims the first outgoing band. It must not
			// cut the currently playing one or leave an older loop sounding.
			started.mockClear();
			next = playback.scheduleNextPhrase(phrase, nextOptions, { resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
		}
		h.run(3);
		await next;
		const after = hits.slice(beforeStop).filter(hit => hit.voice !== 'Soundfont');
		const band = hits.filter(hit => hit.voice !== 'Soundfont').map(hit => ({
			voice: hit.voice, note: hit.note, time: Math.round(hit.time * 1e6) / 1e6
		}));
		return { band, after };
	} finally {
		await playback.stopPlayback();
		backing.disposeBackingTrack();
		h.context.dispose();
	}
}

describe('Concert Pitch calls with backing off', () => {
	it.each([
		['piano', 'SplendidGrandPiano', undefined], ['concert', 'SplendidGrandPiano', undefined],
		['bass', 'Smolken', 'Pizzicato'], ['guitar', 'Soundfont', 'electric_guitar_jazz'],
		['trombone', 'Soundfont', 'trombone'], ['flute', 'Soundfont', 'flute'],
		['vibraphone', 'Soundfont', 'vibraphone'], ['violin', 'Soundfont', 'violin'],
		['voice', 'Soundfont', 'voice_oohs']
	] as const)('%s plays the call on Melody', async (id, voice, preset) => {
		const h = await createHeadlessTransport({ sampleRate: 48000, bpm: 120, startQuantum: 1 });
		h.Tone.setContext(h.context);
		const playback = await import('$lib/audio/playback');
		try {
			await playback.loadInstrument(id, 1);
			expect(playback.isInstrumentLoaded(id)).toBe(true);
			expect(playback.isInstrumentLoaded('tenor-sax')).toBe(false);
			const started = vi.fn();
			hits.length = 0;
			const call = playback.playPhrase(phrase, { ...options, backingTrackEnabled: false }, true,
				{ resolveAtMelodyEnd: true, onStarted: started });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			h.run(3.3);
			await call;
			expect(hits).toHaveLength(1);
			expect(hits[0]).toMatchObject({ voice, preset, note: 60 });
			expect(hits[0].destination).toBe(melodyBus);
			if (voice === 'Soundfont') expect(hits[0].kit).toBe(id === 'violin' ? 'FluidR3_GM' : 'MusyngKite');
		} finally {
			await playback.stopPlayback();
			h.context.dispose();
		}
	});
});

describe('ear-training handoff', () => {
	// 2026-12-19 Triplet Blues Up: the call's last note ran to the bar line,
	// the promise resolved a beat after it, and the microphone opened on beat
	// 2 of the bar the player answered in.
	it.each(['first call', 'next call', 'a call that stops after it'] as const)('%s: a call held to the bar line hands off before that bar line', async which => {
		const held: Phrase = { ...phrase, id: 'held-to-the-bar-line', notes: [{ pitch: 60, duration: [1, 1], offset: [0, 1] }] };
		const h = await createHeadlessTransport({ sampleRate: 48000, bpm: 120, startQuantum: 1 });
		h.Tone.setContext(h.context);
		const playback = await import('$lib/audio/playback');
		try {
			await playback.loadInstrument('trumpet', 1);
			const quiet = { ...options, backingTrackEnabled: false };
			const started = vi.fn();
			// The last case plays without keeping the metronome: playback stops at
			// the call's end, and the promise still resolves at the handoff.
			const onDemonstration = vi.fn();
			let call = playback.playPhrase(held, quiet, which !== 'a call that stops after it', { resolveAtMelodyEnd: true, onStarted: started, onDemonstration });
			await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
			// The transport starts 0.1 s in and the call follows a one-bar
			// lead-in, so its bar runs from 2.1 s to 4.1 s and half a beat
			// before its end is 3.85 s. The next call takes the bar after.
			let handedOff = false;
			/** Note in `handedOff` when this call's promise resolves. */
			const watch = (promise: Promise<void>) => { handedOff = false; void promise.then(() => { handedOff = true; }); };
			/** Let pending promise callbacks run. */
			const settle = () => new Promise(resolve => setTimeout(resolve, 0));
			watch(call);
			h.run(3.6);
			await settle();
			expect(handedOff).toBe(false);
			h.run(0.35);
			await settle();
			if (which === 'next call') {
				expect(handedOff).toBe(true);
				// Scheduled at 4.2 s, past the bar line: the next call takes the
				// bar from 6.1 s to 8.1 s.
				h.run(0.25);
				call = playback.scheduleNextPhrase(held, quiet, { resolveAtMelodyEnd: true, onDemonstration });
				watch(call);
				await settle();
				h.run(3.4);
				await settle();
				expect(handedOff).toBe(false);
				h.run(0.35);
				await settle();
			}
			expect(handedOff).toBe(true);
			// The speaker check is told the whole call, a beat past its last note
			// (2.5 s), not the 1.75 s to the handoff: told the handoff, it stopped
			// verifying a room whose delay had moved.
			expect(onDemonstration.mock.calls.map(([, seconds]) => seconds)).toEqual(which === 'next call' ? [2.5, 2.5] : [2.5]);
		} finally {
			await playback.stopPlayback();
			h.context.dispose();
		}
	});
});

describe('ear-training backing continuity', () => {
	it.each(['coordinated'] as const)('%s keeps every attack and the session seed through successive retry downbeats', async arrangement => {
		const uninterrupted = await runSession('none', arrangement);
		const retry = await runSession('retry', arrangement);
		expect(uninterrupted.band.length).toBeGreaterThan(30);
		expect(retry.band).toEqual(uninterrupted.band);
	});

	// 2026-12-21, "a stutter in the count-in, between 3 and 4": the retry is
	// queued from a timer, some milliseconds after the scheduler last ran, and
	// the outgoing band was ended with Tone's `Part.stop(barLine)`. Tone then
	// rebuilds every looping hit from the transport's position NOW, so a hit
	// due between the scheduler's last pass and now was never played. The
	// other retry test queues on a scheduler pass and could not see it.
	it('keeps the hit that is due between the scheduler\'s last pass and the moment a retry is queued', async () => {
		const uninterrupted = await runSession('none');
		// Every instant the outgoing band sounds from the call's handoff (3.1 s)
		// to its bar line (4.1 s). Queue the retry 12 ms after a pass that
		// stopped 4 ms short of each: the scheduler works 0.1 s ahead of the
		// audio clock. A retry queued within a beat of the bar line takes the
		// bar after it, and the vamp must be whole then too.
		const instants = [...new Set(uninterrupted.band.map(hit => hit.time))].filter(time => time > 3.12 && time < 4.05);
		expect(instants.length).toBeGreaterThanOrEqual(2);
		for (const instant of instants) {
			const retry = await runSession('retry', 'coordinated', { at: instant - 0.1 - 0.004, sincePass: 0.012 });
			expect(retry.band, `the retry queued across the hit at ${instant} s`).toEqual(uninterrupted.band);
		}
	});

	it('stops both the outgoing vamp and the queued band when stopped before the downbeat', async () => {
		expect((await runSession('stop')).after).toEqual([]);
	});

	it('removes the previous band when the next phrase disables backing', async () => {
		expect((await runSession('disabled')).after).toEqual([]);
	});
});

it('plays the opening call exactly once on a joined Deep Practice downbeat', async () => {
	const h = await createHeadlessTransport({ sampleRate: 48000, bpm: 120, startQuantum: 1 });
	h.Tone.setContext(h.context);
	guardTickRedelivery(h.transport);
	const playback = await import('$lib/audio/playback');
	try {
		await playback.loadInstrument('trumpet', 1, 'piano');
		hits.length = 0;
		const startTick = h.transport.PPQ * 4;
		const onDemonstration = vi.fn();
		const started = vi.fn();
		let next: Promise<void> | undefined;
		let downbeat = 0;
		h.transport.scheduleOnce(time => {
			downbeat = time;
			next = playback.scheduleNextPhrase(phrase, { ...options, backingTrackEnabled: false }, {
				startTick, boundaryTime: time, loopBacking: false, performed: true, onStarted: started, onDemonstration
			});
		}, `${startTick}i`);
		h.transport.start();
		h.run(2.05);
		await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
		h.run(3); // One bar plus the playback completion beat.
		await next;
		expect(hits).toMatchObject([{ voice: 'Soundfont', note: 60, time: downbeat }]);
		expect(onDemonstration.mock.calls).toEqual([[downbeat, 2.5]]);
	} finally {
		await playback.stopPlayback();
		h.context.dispose();
	}
});
