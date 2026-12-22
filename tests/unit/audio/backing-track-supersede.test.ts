import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Phrase } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import { scriptedSoloFeatures } from '$lib/audio/backing-lab-scenarios';

/**
 * Supersession safety for `scheduleBackingTrack`.
 *
 * The function has an `isStillCurrent()` bailout because a newer schedule can
 * take over while it is awaiting. The invariant that matters is that the bailout
 * is ATOMIC with respect to audible output: if a schedule is superseded, it must
 * not have started ANY part. Bass and comp used to be created *and started*
 * before `await ensureDrums()`, so a supersession during the drum await left
 * them playing with no drums — audible bass and comp over silence.
 */

// ── Mocks ────────────────────────────────────────────────────────────────────

/** Every Part/Sequence the module constructs, so we can inspect start() calls. */
interface FakePart {
	kind: 'part' | 'sequence';
	events: Array<{ time: string }>;
	started: boolean;
	disposed: boolean;
	loop: boolean;
	start: (when?: unknown) => FakePart;
	stop: () => FakePart;
	dispose: () => FakePart;
}

const parts: FakePart[] = [];
const instrumentHits: Array<{ time?: number }> = [];

/** Track scheduled events and lifecycle calls without a live audio context. */
function makePart(kind: 'part' | 'sequence', events: Array<{ time: string }> = []): FakePart {
	const p: FakePart = {
		kind,
		events,
		started: false,
		disposed: false,
		loop: false,
		start(_when?: unknown) {
			p.started = true;
			return p;
		},
		stop() {
			return p;
		},
		dispose() {
			p.disposed = true;
			return p;
		}
	};
	parts.push(p);
	return p;
}

vi.mock('tone', () => ({
	Part: class {
		constructor(_cb: unknown, _events: unknown) {
			return makePart('part', _events as Array<{ time: string }>) as unknown as never;
		}
	},
	Sequence: class {
		constructor(_cb: unknown, _events: unknown, _sub: unknown) {
			return makePart('sequence') as unknown as never;
		}
	},
	getTransport: () => ({ PPQ: 480, ticks: 490 })
}));

/** Count constructed samplers to detect duplicate kit loads. */
let drumKitLoads = 0;
/** When true the kit load rejects, so the kit stays unloaded after preload. */
let failDrumLoad = false;

class FakeInstrument {
 output = { addInsert: vi.fn() };
	load = Promise.resolve();
	start = vi.fn((hit: { time?: number }) => { instrumentHits.push(hit); });
	stop = vi.fn();
	disconnect = vi.fn();
}

vi.mock('smplr', () => ({
	Scheduler: function Scheduler() { return { schedule(event: unknown, callback: (event: unknown) => void) { callback(event); return () => {}; }, stop() {} }; },
	Sampler: class {
		load: Promise<void>;
		constructor() {
			drumKitLoads++;
			this.load = failDrumLoad
				? Promise.reject(new Error('kit unavailable'))
				: Promise.resolve();
		}
		start = vi.fn((hit: { time?: number }) => { instrumentHits.push(hit); });
		stop = vi.fn();
		disconnect = vi.fn();
	},
	Smolken: class extends FakeInstrument {},
	SplendidGrandPiano: class extends FakeInstrument {},
	Soundfont: class extends FakeInstrument {},
	CacheStorage: class {}
}));

/**
 * Supersession that trips at the Nth `isStillCurrent()` check, independent of
 * how long any load actually takes. `scheduleBackingTrack` checks after
 * `getTone()` and again after `ensureDrums()`; tripping the second models "a
 * newer schedule took over while we were awaiting the kit". Driving it by
 * checkpoint rather than by timing keeps the test pinned to the invariant
 * rather than to whichever await happens to be slow today.
 */
function supersedeAtCheck(n: number): () => boolean {
	let calls = 0;
	return () => ++calls < n;
}

function fakeGain() {
	return { gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() };
}

/** Which sample URLs decode; null keeps the stub's decode-nothing default. */
const decoding = vi.hoisted(() => ({ accepts: null as ((url: string) => boolean) | null }));

vi.mock('$lib/audio/audio-context', async () => {
	const { fakeAudioContext } = await import('../../helpers/fake-audio-context');
	return {
		initAudio: async () => ({
			...fakeAudioContext(),
			// The fetch stub hands back its URL as the "array buffer".
			decodeAudioData: async (data: { url?: string }) => {
				if (decoding.accepts?.(data.url ?? '')) return {} as AudioBuffer;
				throw new Error('undecodable');
			}
		}),
		getAudioContext: () => fakeAudioContext(),
		getProgramGain: () => fakeGain(),
		getClickGain: () => fakeGain(),
		getMelodyGain: () => fakeGain(),
	};
});

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PHRASE: Phrase = {
	id: 'p1',
	name: 'Supersede Probe',
	timeSignature: [4, 4],
	key: 'C',
	notes: [{ pitch: 60, duration: [1, 4], offset: [0, 1] }],
	harmony: [
		{
			chord: { root: 'C', quality: 'maj7' },
			scaleId: 'major.ionian',
			startOffset: [0, 1],
			duration: [1, 1]
		}
	],
	difficulty: { level: 20, pitchComplexity: 20, rhythmComplexity: 20, lengthBars: 1 },
	category: 'ii-V-I-major',
	tags: [],
	source: 'user-entered'
};

const OPTIONS: PlaybackOptions = {
	tempo: 120,
	swing: 0,
	countInBeats: 0,
	backingTrackEnabled: true,
	backingStyle: 'swing',
	backingInstrument: 'piano',
	backingTrackVolume: 0.5
} as PlaybackOptions;

describe('scheduleBackingTrack supersession', () => {
	beforeEach(async () => {
		vi.resetModules();
		parts.length = 0;
		instrumentHits.length = 0;
		drumKitLoads = 0;
		failDrumLoad = false;
		decoding.accepts = null;
		vi.unstubAllGlobals();
	});

	it('keeps opening backing hits on the downbeat when the transport has dispatched it already', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, () => true, 10);
		expect(instrumentHits.length).toBeGreaterThan(0);
		expect(instrumentHits.every(hit => Math.abs(hit.time! - 10) < 0.1)).toBe(true);
		const futureEvents = parts.flatMap(part => part.events);
		expect(futureEvents.length).toBeGreaterThan(0);
		expect(futureEvents.every(event => Number.parseFloat(event.time) > 10)).toBe(true);
	});

	it('does not sound boundary hits after a cancelled async setup', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, supersedeAtCheck(2), 10);
		expect(instrumentHits).toEqual([]);
		expect(parts).toEqual([]);
	});

	it('starts bass, comp and drums when it is not superseded', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, () => true);

		// Bass, comp and drums are all tick-placed Parts (drums moved off
		// Sequence so their swung eighths share the swing grid).
		const started = parts.filter((p) => p.started);
		expect(started.filter((p) => p.kind === 'part')).toHaveLength(3);
		expect(started.filter((p) => p.kind === 'sequence')).toHaveLength(0);
	});

	it('starts NOTHING when superseded at the kit checkpoint', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');

		// Trip the second check — the one guarding the kit await.
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, supersedeAtCheck(2));

		// The bailout must be atomic: a superseded schedule leaves nothing
		// audible running. Bass + comp playing over no drums is the bug.
		expect(parts.filter((p) => p.started && !p.disposed)).toEqual([]);
	});

	it('tells the band that the form is played round and round when it loops, and only then', async () => {
		const seen: unknown[] = [];
		vi.doMock('$lib/audio/written-harmony', async (original) => {
			const actual = await original<typeof import('$lib/audio/written-harmony')>();
			return { ...actual, preparePhraseArrangement: (...args: Parameters<typeof actual.preparePhraseArrangement>) => {
				seen.push(args[3].formLoops);
				return actual.preparePhraseArrangement(...args);
			} };
		});
		try {
			const mod = await import('$lib/audio/backing-track');
			await mod.loadBackingInstruments('piano');
			await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, true, () => true);
			await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, () => true);
			expect(seen).toEqual([true, undefined]);
		} finally {
			vi.doUnmock('$lib/audio/written-harmony');
		}
	});

	it('preserves the current audible parts and bleed evidence when a coordinated replacement is superseded', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, true, () => true);
		const currentParts = [...parts];
		const currentSchedule = mod.getActiveSchedule();
		expect(currentParts).toHaveLength(3);
		expect(currentSchedule).not.toBeNull();
		await mod.scheduleBackingTrack(PHRASE, {
			...OPTIONS,
			backingSoloFeatures: scriptedSoloFeatures('dense', 1)
		}, 960, false, supersedeAtCheck(2));
		expect(parts).toEqual(currentParts);
		expect(currentParts.every((part) => part.started && !part.disposed)).toBe(true);
		expect(mod.getActiveSchedule()).toBe(currentSchedule);
	});

	it('starts NOTHING when superseded at the kit checkpoint on a cold kit', async () => {
		// Preload fails, so the kit is genuinely unloaded when scheduling runs —
		// the original bug's real-world shape, not just a simulated checkpoint.
		failDrumLoad = true;
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');

		await expect(
			mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, supersedeAtCheck(2))
		).rejects.toThrow(/kit unavailable/);

		expect(parts.filter((p) => p.started && !p.disposed)).toEqual([]);
	});

	it('preloads the drum kit with the pitched instruments', async () => {
		// The kit await now precedes the first audible commit, so it must not be
		// a cold sample fetch on a running transport. One kit load constructs
		// eight voices, two timekeeping paths, and the independent count-off.
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		// Eight voices, two timekeeping trims, waltz kick trim and count-off.
		expect(drumKitLoads).toBe(12);

		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 480, false, () => true);
		expect(drumKitLoads).toBe(12); // scheduling reused the kit, no second load
	});

	it('reports a voice playable only once its samples decoded, until disposal', async () => {
		// Playwright's WebKit fetches the kit's OGGs and decodes none of them;
		// the kit still loads, as empty samplers, so "loaded" can't stand in for
		// "can sound the count-in" (CodeRabbit on #286).
		vi.stubGlobal('fetch', async (url: string) => ({ ok: true, arrayBuffer: async () => ({ url }) }));
		decoding.accepts = (url) => url.startsWith('/samples/drums/') && !url.includes('crossstick');
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		expect(mod.canPlayDrum('kick')).toBe(true);
		expect(mod.canPlayDrum('ride')).toBe(true);
		expect(mod.canPlayDrum('crossstick')).toBe(false);

		mod.disposeBackingTrack();
		expect(mod.canPlayDrum('kick')).toBe(false);
	});

	it('reports no voice playable from a kit that decoded nothing', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		expect(drumKitLoads).toBe(12);
		expect(mod.canPlayDrum('crossstick')).toBe(false);
	});

	it('survives a drum kit preload failure without blocking bass and comp', async () => {
		failDrumLoad = true;
		const mod = await import('$lib/audio/backing-track');
		await expect(mod.loadBackingInstruments('piano')).resolves.toBeUndefined();
		expect(mod.isBackingLoaded()).toBe(true);
	});
});
