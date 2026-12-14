import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SampleLoader, SmplrPreset } from 'smplr';
import { fakeAudioContext } from '../../helpers/fake-audio-context';

const state = vi.hoisted(() => ({ playable: false, holdIndex: null as number | null,
	release: null as (() => void) | null,
	sampleNames: ['note'], formats: ['ogg', 'm4a'],
	created: [] as Array<{ loader?: SampleLoader; disconnect: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>;
		notesToLoad?: { notes?: number[]; fallback?: string }; instrument?: string }> }));

vi.mock('$lib/audio/backing-generation', () => ({ generateBackingCached: vi.fn(), resolveBackingSwing: vi.fn() }));

vi.mock('$lib/audio/audio-context', () => ({
	initAudio: async () => ({
		...fakeAudioContext(),
		decodeAudioData: async (data: ArrayBuffer) => {
			if (!state.playable || !new TextDecoder().decode(data).endsWith('.ogg')) throw new Error('EncodingError');
			return { length: 100, duration: 1, numberOfChannels: 1 } as AudioBuffer;
		}
	}),
	getProgramGain: () => fakeAudioContext().createGain(),
	getClickGain: () => fakeAudioContext().createGain(),
	getMelodyGain: () => fakeAudioContext().createGain(),
}));

vi.mock('smplr', () => {
	class Pitched {
 output = { addInsert: vi.fn() };
		disconnect = vi.fn();
		stop = vi.fn();
		load: Promise<unknown>;
		constructor(_context: unknown, options: { loader?: SampleLoader; notesToLoad?: { notes?: number[]; fallback?: string }; instrument?: string }) {
			const index = state.created.length;
			state.created.push({ loader: options.loader, disconnect: this.disconnect, stop: this.stop,
				notesToLoad: options.notesToLoad, instrument: options.instrument });
			const preset: SmplrPreset = { samples: { baseUrl: 'https://samples.example', formats: state.formats },
				groups: [{ regions: state.sampleNames.map(sample => ({ sample })) }] };
			// The organ's SoundFont fetches for itself; only the sampled banks take the loader.
			const loaded: Promise<unknown> = options.loader ? options.loader.load(preset) : Promise.resolve();
			this.load = loaded.then((buffers) => state.holdIndex === index
				? new Promise((resolve) => { state.release = () => resolve(buffers); }) : buffers);
		}
	}
	return { Scheduler: function Scheduler() { return { schedule(event: unknown, callback: (event: unknown) => void) { callback(event); return () => {}; }, stop() {} }; }, Smolken: Pitched, SplendidGrandPiano: Pitched, Soundfont: Pitched, CacheStorage: class {},
		Sampler: class { load = Promise.resolve(); disconnect = vi.fn(); stop = vi.fn(); } };
});

describe('live pitched readiness', () => {
	beforeEach(() => {
		vi.resetModules();
		state.playable = false;
		state.sampleNames = ['note'];
		state.formats = ['ogg', 'm4a'];
		state.holdIndex = null;
		state.release = null;
		state.created.length = 0;
		vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(url).buffer })));
	});
	afterEach(() => vi.unstubAllGlobals());

	it('rejects an unplayable bank, disconnects it, and only becomes ready after bass and piano decode', async () => {
		const backing = await import('$lib/audio/backing-track');
		await expect(backing.loadBackingInstruments('piano')).rejects.toThrow('No playable sample');
		expect(backing.isBackingLoaded()).toBe(false);
		expect(state.created[0].disconnect).toHaveBeenCalledOnce();
		state.playable = true;
		await expect(backing.loadBackingInstruments('piano')).resolves.toBeUndefined();
		expect(backing.isBackingLoaded()).toBe(true);
		expect(state.created).toHaveLength(3);
		// Bass owns a wrapper so bank recognition cannot leak into concurrent piano loads.
		expect(state.created[1].loader).not.toBe(state.created[2].loader);
		backing.disposeBackingTrack();
	});

	it('cancels outstanding transfers when another required sample exhausts its encodings', async () => {
		const backing = await import('$lib/audio/backing-track');
		state.playable = true;
		state.formats = ['ogg'];
		state.sampleNames = Array.from({ length: 19 }, (_, index) => `note-${index}`);
		const active: AbortSignal[] = [];
		const fetch = vi.fn(async (url: string, options?: RequestInit) => {
			if (!url.startsWith('https://samples.example/') || url.endsWith('/note-0.ogg')) {
				return new Response(new TextEncoder().encode(url));
			}
			if (url.endsWith('/note-1.ogg')) return new Response(null, { status: 503 });
			const signal = options!.signal!;
			active.push(signal);
			return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
		});
		vi.stubGlobal('fetch', fetch);
		await expect(backing.loadBackingInstruments('piano')).rejects.toThrow('note-1');
		expect(active.length).toBeGreaterThan(0);
		expect(active.length).toBeLessThan(18);
		expect(active.every(signal => signal.aborted)).toBe(true);
		expect(backing.isBackingLoaded()).toBe(false);
		backing.disposeBackingTrack();
	});

	it('upgrades a listening bass for public playback and retains sounding voices until teardown', async () => {
		const backing = await import('$lib/audio/backing-track');
		state.playable = true;
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated' });
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated' });
		expect(state.created).toHaveLength(2);
		const listeningBass = state.created[0];
		expect(backing.isBackingLoaded()).toBe(false);
		expect(backing.isBackingLoaded('generated')).toBe(true);
		await backing.loadBackingInstruments('piano');
		expect(state.created).toHaveLength(3);
		expect(backing.isBackingLoaded()).toBe(true);
		expect(listeningBass.disconnect).not.toHaveBeenCalled();
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated' });
		expect(state.created).toHaveLength(3);
		backing.disposeBackingTrack();
		expect(listeningBass.disconnect).toHaveBeenCalledOnce();
		expect(state.created[2].disconnect).toHaveBeenCalledOnce();
	});

	it('loads the listening desk piano for the band\'s register and the whole bank for ordinary playback', async () => {
		const backing = await import('$lib/audio/backing-track');
		const { GENERATED_COMP_NOTES } = await import('$lib/audio/backing-piano-samples');
		state.playable = true;
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(2);
		const deskPiano = state.created[1];
		// Nearest, never silence: a note past the range plays its neighbour's file.
		expect(deskPiano.notesToLoad).toEqual({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' });
		// The same request again keeps the bank it has.
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(2);
		// A page that may play any tune needs every key at full quality, and is
		// not ready while the desk's piano is still the one published.
		state.holdIndex = 3;
		const whole = backing.loadBackingInstruments('piano');
		await vi.waitFor(() => expect(state.release).toBeTypeOf('function'));
		expect(state.created).toHaveLength(4);
		expect(backing.isBackingLoaded()).toBe(false);
		expect(backing.isBackingLoaded('generated')).toBe(true);
		expect(deskPiano.disconnect).not.toHaveBeenCalled();
		state.release!();
		await whole;
		state.holdIndex = null;
		expect(backing.isBackingLoaded()).toBe(true);
		const wholePiano = state.created[3];
		expect(wholePiano.notesToLoad).toBeUndefined();
		expect(deskPiano.stop).toHaveBeenCalled();
		expect(deskPiano.disconnect).toHaveBeenCalledOnce();
		// The whole bank holds the desk's range, so the desk never trades it back.
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(4);
		expect(wholePiano.disconnect).not.toHaveBeenCalled();
		backing.disposeBackingTrack();
		// A fresh page starts from the whole bank again unless the desk asks.
		await backing.loadBackingInstruments('piano');
		expect(state.created.at(-1)!.notesToLoad).toBeUndefined();
		backing.disposeBackingTrack();
	});

	it('loads the listening desk organ for the band\'s register and the whole bank for ordinary playback', async () => {
		const backing = await import('$lib/audio/backing-track');
		const { GENERATED_COMP_NOTES } = await import('$lib/audio/backing-piano-samples');
		state.playable = true;
		await backing.loadBackingInstruments('organ', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(2);
		const deskOrgan = state.created[1];
		expect(deskOrgan.instrument).toBe('drawbar_organ');
		// Nearest, never silence: a note past the range plays its neighbour's file.
		expect(deskOrgan.notesToLoad).toEqual({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' });
		await backing.loadBackingInstruments('organ', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(2);
		// Ordinary playback may voice any tune: it waits for every key's own file.
		state.holdIndex = 3;
		const whole = backing.loadBackingInstruments('organ');
		await vi.waitFor(() => expect(state.release).toBeTypeOf('function'));
		expect(state.created).toHaveLength(4);
		expect(backing.isBackingLoaded()).toBe(false);
		expect(backing.isBackingLoaded('generated')).toBe(true);
		expect(deskOrgan.disconnect).not.toHaveBeenCalled();
		state.release!();
		await whole;
		state.holdIndex = null;
		expect(backing.isBackingLoaded()).toBe(true);
		const wholeOrgan = state.created[3];
		expect(wholeOrgan.instrument).toBe('drawbar_organ');
		expect(wholeOrgan.notesToLoad).toBeUndefined();
		expect(deskOrgan.stop).toHaveBeenCalled();
		expect(deskOrgan.disconnect).toHaveBeenCalledOnce();
		// The whole bank holds the desk's range, so the desk never trades it back.
		await backing.loadBackingInstruments('organ', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(4);
		// Organ to piano on the desk: the piano arrives trimmed.
		await backing.loadBackingInstruments('piano', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(5);
		expect(state.created[4].notesToLoad).toEqual({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' });
		// And back: a desk organ after a desk piano is trimmed again.
		await backing.loadBackingInstruments('organ', 'swing', { bassRange: 'generated', compRange: 'generated' });
		expect(state.created).toHaveLength(6);
		expect(state.created[5].notesToLoad).toEqual({ notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' });
		backing.disposeBackingTrack();
	});

	it.each([['bass', 0], ['piano', 1]] as const)('does not publish a pending %s load after disposal', async (_name, index) => {
		state.playable = true;
		state.holdIndex = index;
		const backing = await import('$lib/audio/backing-track');
		const loading = backing.loadBackingInstruments('piano');
		await vi.waitFor(() => expect(state.release).toBeTypeOf('function'));
		backing.disposeBackingTrack();
		state.release!();
		await loading;
		expect(backing.isBackingLoaded()).toBe(false);
		expect(state.created[index].disconnect).toHaveBeenCalledOnce();
		state.holdIndex = null;
		await backing.loadBackingInstruments('piano');
		expect(backing.isBackingLoaded()).toBe(true);
		expect(state.created).toHaveLength(index + 3);
		backing.disposeBackingTrack();
	});
});
