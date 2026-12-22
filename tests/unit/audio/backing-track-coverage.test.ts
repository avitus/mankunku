import { prepareReleasedArrangement } from '$lib/audio/backing-arrangement';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Phrase, HarmonicSegment, Note } from '$lib/types/music';
import type { PlaybackOptions } from '$lib/types/audio';
import { drumBufferForVelocity } from '$lib/audio/sample-maps';
import { BACKING_LAB_PRESETS } from '$lib/audio/backing-lab-presets';
import { scriptedSoloFeatures } from '$lib/audio/backing-lab-scenarios';
import { generateBacking, resolveBackingSwing } from '$lib/audio/backing-generation';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { buildSchedule } from '$lib/audio/backing-track-schedule';
import { buildPerformanceForm } from '$lib/audio/performance-form';
import type { RollingBackingBar } from '$lib/audio/backing-rolling';

/**
 * The backing track must cover the whole phrase.
 *
 * Bass, comp and drum lengths were all derived from the HARMONY duration
 * alone. When a melody outruns its harmony the backing stopped short and the
 * phrase's final bar played dry — `ballad-005` (melody 12 beats, harmony 8)
 * and `ballad-006` (8.5 vs 8) in the curated catalog.
 *
 * Lick practice never hit this because it extends the harmony tail itself
 * before scheduling; the ear-training path did not.
 */

interface Recorded {
	kind: 'part' | 'sequence';
	events: unknown[];
	started: boolean;
	startedAt?: unknown;
	disposed: boolean;
	/** The fake Part itself, so the loop settings the SUT assigns are visible. */
	part?: { loop: boolean; loopStart: unknown; loopEnd: unknown };
}

const recorded: Recorded[] = [];
const rollingCallbacks = new Map<number, (time: number) => void>();
let rollingEventId = 0;
const rollingClock = { currentTime: 10, state: 'running' };
const rollingTransport = {
	PPQ: 480,
	scheduleOnce: vi.fn((callback: (time: number) => void) => { const id = ++rollingEventId; rollingCallbacks.set(id, callback); return id; }),
	clear: vi.fn((id: number) => { rollingCallbacks.delete(id); })
};

/**
 * Stand-in for a Tone Part/Sequence constructor: logs the events and whether
 * start() ran onto `recorded`, and keeps the fake itself so the loop settings
 * the SUT assigns can be asserted on.
 */
function record(kind: 'part' | 'sequence', events: unknown[]) {
	const r: Recorded = { kind, events, started: false, disposed: false };
	recorded.push(r);
	const part = {
		start(when?: unknown) {
			r.started = true;
			r.startedAt = when;
			return this;
		},
		stop() {
			return this;
		},
		dispose() {
			r.disposed = true;
			return this;
		},
		loop: false,
		loopStart: 0 as unknown,
		loopEnd: 0 as unknown
	};
	r.part = part;
	return part;
}

vi.mock('tone', () => ({
	Part: class {
		constructor(_cb: unknown, events: unknown[]) {
			return record('part', events) as unknown as never;
		}
	},
	Sequence: class {
		constructor(_cb: unknown, events: unknown[], _sub: unknown) {
			return record('sequence', events) as unknown as never;
		}
	},
	getTransport: () => rollingTransport,
	getContext: () => ({ rawContext: rollingClock, lookAhead: 0.1, updateInterval: 0.025 })
}));

/** Every fake smplr instrument built, by class, with its constructor options. */
const instruments: Array<{ kind: string; inst: FakeInstrument; options: unknown }> = [];

class FakeInstrument {
 output = { addInsert: vi.fn() };
	load = Promise.resolve();
	start = vi.fn();
	stop = vi.fn();
	disconnect = vi.fn();
	constructor(_ctx?: unknown, options?: unknown) {
		instruments.push({ kind: new.target.name, inst: this, options });
	}
}

vi.mock('smplr', () => ({
	Scheduler: function Scheduler() { return { schedule(event: unknown, callback: (event: unknown) => void) { callback(event); return () => {}; }, stop() {} }; },
	Sampler: class extends FakeInstrument {},
	Smolken: class extends FakeInstrument {},
	SplendidGrandPiano: class extends FakeInstrument {},
	Soundfont: class extends FakeInstrument {},
	CacheStorage: class {}
}));

function fakeGain() {
	return { gain: { value: 0, setTargetAtTime(value: number) { this.value=value; } }, connect: vi.fn(), disconnect: vi.fn() };
}

const compressors: Array<{ connect: ReturnType<typeof vi.fn> }> = [];
const master = fakeGain();
const gains: ReturnType<typeof fakeGain>[] = [];

vi.mock('$lib/audio/audio-context', async () => {
	const { fakeAudioContext } = await import('../../helpers/fake-audio-context');
	const context = fakeAudioContext();
	const createGain = context.createGain;
	context.createGain = () => {
		const gain = createGain();
		gains.push(gain);
		return gain;
	};
	const createCompressor = context.createDynamicsCompressor;
	context.createDynamicsCompressor = () => {
		const compressor = createCompressor();
		compressors.push(compressor);
		return compressor;
	};
	return {
		initAudio: async () => context,
		getAudioContext: () => context,
		getProgramGain: () => master,
		getClickGain: () => master,
		getMelodyGain: () => master,
	};
});

// ── Fixture: 3 bars of melody over 2 bars of harmony (the ballad-005 shape) ──

// Fractions are in WHOLE notes: [1,1] is a semibreve — one 4/4 bar — and
// [1,4] a quarter note. So a one-bar chord is [1,1], not [1,4].
const HARMONY_2_BARS: HarmonicSegment[] = [
	{
		chord: { root: 'C', quality: 'maj7' },
		scaleId: 'major.ionian',
		startOffset: [0, 1],
		duration: [1, 1] // bar 1
	},
	{
		chord: { root: 'F', quality: 'maj7' },
		scaleId: 'major.ionian',
		startOffset: [1, 1],
		duration: [1, 1] // bar 2 → harmony ends at 2 bars
	}
];

/** Quarter notes running to the end of bar 3. */
const MELODY_3_BARS: Note[] = Array.from({ length: 12 }, (_, i) => ({
	pitch: 60 + (i % 5),
	duration: [1, 4] as [number, number],
	offset: [i, 4] as [number, number]
}));

const PHRASE: Phrase = {
	id: 'coverage-probe',
	name: 'Melody Outruns Harmony',
	timeSignature: [4, 4],
	key: 'C',
	notes: MELODY_3_BARS,
	harmony: HARMONY_2_BARS,
	difficulty: { level: 20, pitchComplexity: 20, rhythmComplexity: 20, lengthBars: 3 },
	category: 'ballad',
	tags: [],
	source: 'user-entered'
};

const OPTIONS = {
	tempo: 120,
	swing: 0,
	countInBeats: 0,
	backingTrackEnabled: true,
	backingStyle: 'swing',
	backingInstrument: 'piano',
	backingTrackVolume: 0.5
} as PlaybackOptions;

const PPQ = 480;
const BEATS_PER_BAR = 4;

/** Latest tick any event in a Part is scheduled at. */
function lastEventTick(events: unknown[]): number {
	let max = 0;
	for (const e of events as Array<{ time: string }>) {
		const ticks = Number(String(e.time).replace('i', ''));
		if (Number.isFinite(ticks)) max = Math.max(max, ticks);
	}
	return max;
}

interface DrumEventLike {
	drum?: string;
	absBeat?: number;
}

/** Drums are the Part whose events carry a `drum` voice (bass/comp carry midi). */
function findDrums(): Recorded | undefined {
	return recorded.find(
		(r) => r.kind === 'part' && (r.events[0] as DrumEventLike | undefined)?.drum !== undefined
	);
}

/** Distinct integer beats carrying a ride hit — the quarter-note pulse. */
function rideBeats(events: unknown[]): Set<number> {
	const beats = new Set<number>();
	for (const e of events as DrumEventLike[]) {
		if (e.drum === 'ride' && e.absBeat !== undefined && Number.isInteger(e.absBeat)) {
			beats.add(e.absBeat);
		}
	}
	return beats;
}

describe('backing track covers the full phrase', () => {
	beforeEach(() => {
		vi.resetModules();
		recorded.length = 0;
	});
	it('provides a stable room monitor tap before an impulse response can decode', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const monitor = await import('$lib/audio/backing-signal-monitor');
		const create = vi.spyOn(monitor, 'createSignalMonitor').mockReturnValue(null);
		try {
			mod.createBackingSignalMonitor();
			expect(create.mock.calls[0][0].room).toBeTruthy();
		} finally { create.mockRestore(); }
	});

	it('schedules drums for every bar of the melody, not just the harmony', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, PPQ * BEATS_PER_BAR, false, () => true);

		const drums = findDrums();
		expect(drums).toBeDefined();
		// Ride pulse on all 3 bars × 4 beats. Harmony alone would have given 8.
		expect(rideBeats(drums!.events)).toEqual(new Set(Array.from({ length: 12 }, (_, i) => i)));
	});

	it('carries bass and comp into the final bar', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, PPQ * BEATS_PER_BAR, false, () => true);

		const [bass, comp] = recorded.filter((r) => r.kind === 'part');
		const bar3Start = 2 * BEATS_PER_BAR * PPQ;

		expect(lastEventTick(bass.events)).toBeGreaterThanOrEqual(bar3Start);
		expect(lastEventTick(comp.events)).toBeGreaterThanOrEqual(bar3Start);
	});

	it.each([
		['ballad-005', 3],
		['ballad-006', 3]
	])('covers every bar of the real %s, which outruns its harmony', async (id, bars) => {
		const { ALL_CURATED_LICKS } = await import('$lib/data/licks');
		const lick = ALL_CURATED_LICKS.find((l) => l.id === id);
		expect(lick, `${id} missing from the catalog`).toBeDefined();

		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(lick!, OPTIONS, PPQ * BEATS_PER_BAR, false, () => true);

		const drums = findDrums();
		expect(rideBeats(drums!.events).size).toBe(bars * lick!.timeSignature[0]);
	});

	it('keeps the piano and bass silent through written no-chord beats, including their releases', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const phrase: Phrase = {
			...PHRASE, writtenHarmonyOnly: true,
			harmony: [
				{ ...HARMONY_2_BARS[0], duration: [7, 8] },
				{ ...HARMONY_2_BARS[1], startOffset: [2, 1], duration: [1, 2] }
			]
		};
		const generated = await mod.scheduleBackingTrack(phrase, OPTIONS, PPQ * BEATS_PER_BAR);
		const pitched = [...generated!.bassEvents, ...generated!.compEvents];
		expect(pitched.length).toBeGreaterThan(0);
		for (const hit of pitched) {
			const start = parseInt(hit.time, 10) / PPQ;
			const end = start + hit.duration * OPTIONS.tempo / 60;
			expect((start >= 0 && end <= 3.5 + 1e-8) || (start >= 8 && end <= 10 + 1e-8)).toBe(true);
		}
	});

	it('leaves the marked solo break to the soloist and comes back in on the next bar', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const phrase: Phrase = { ...PHRASE, writtenHarmonyOnly: true, soloBreaks: [1], harmony: [
			{ ...HARMONY_2_BARS[0], duration: [3, 1] }
		] };
		const band = (await mod.scheduleBackingTrack(phrase, OPTIONS, PPQ * BEATS_PER_BAR))!;
		for (const hit of [...band.bassEvents, ...band.compEvents, ...band.drumEvents]) {
			const start = parseInt(hit.time, 10) / PPQ;
			expect(start < 4 || start >= 8).toBe(true);
			if ('duration' in hit && start < 4) expect(start + hit.duration * OPTIONS.tempo / 60).toBeLessThanOrEqual(4 + 1e-8);
		}
		expect(band.drumEvents.some(hit => hit.absBeat === 8)).toBe(true);
		expect(band.bassEvents.some(hit => hit.absBeat === 8)).toBe(true);
	});

	it('uses the same written rests and return downbeat when the performance is exported', async () => {
		const { generateForBounce, BOUNCE_PPQ } = await import('$lib/audio/backing-bounce');
		const { DEFAULT_BACKING_MIX } = await import('$lib/audio/backing-mix');
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const phrase: Phrase = {
			...PHRASE, writtenHarmonyOnly: true, soloBreaks: [1],
			harmony: [
				{ ...HARMONY_2_BARS[0], startOffset: [1, 8], duration: [7, 8] },
				{ ...HARMONY_2_BARS[1], startOffset: [2, 1], duration: [1, 1] }
			]
		};
		const live = await mod.scheduleBackingTrack(phrase, OPTIONS, 0);
		const bounce = generateForBounce({
			phrase, tempo: OPTIONS.tempo, swing: OPTIONS.swing, style: 'swing',
			instrument: 'piano', volume: 0.6, mix: DEFAULT_BACKING_MIX
		});
		for (const band of [live!, bounce]) {
			expect([...band.bassEvents, ...band.compEvents, ...band.drumEvents].some(
				event => event.absBeat >= 4 && event.absBeat < 8)).toBe(false);
			expect(band.bassEvents.some(event => event.absBeat === 8)).toBe(true);
		}
		// Tone and the WAV bounce can use different ticks per quarter.
		expect(bounce.bassEvents.find(event => event.absBeat === 8)?.time).toBe(`${8 * BOUNCE_PPQ}i`);
	});

	it('plays a short written Fine chord with the final swung melody attack on the out-head', async () => {
		const { generateForBounce, BOUNCE_PPQ } = await import('$lib/audio/backing-bounce');
		const { DEFAULT_BACKING_MIX } = await import('$lib/audio/backing-mix');
		const phrase: Phrase = {
			...PHRASE, difficulty: { ...PHRASE.difficulty, lengthBars: 1 },
			notes: [{ pitch: 53, offset: [7, 8], duration: [1, 8] }],
			harmony: [
				{ ...HARMONY_2_BARS[0], startOffset: [0, 1], duration: [7, 8] },
				{ chord: { root: 'F', quality: 'maj6' }, scaleId: 'major.ionian', symbol: 'F',
					writtenFine: true, startOffset: [7, 8], duration: [1, 8] }
			]
		};
		const band = generateForBounce({ phrase, tempo: 144, swing: .62, style: 'swing',
			instrument: 'piano', volume: .6, mix: DEFAULT_BACKING_MIX });
		const time = `${Math.round(3.62 * BOUNCE_PPQ)}i`;
		expect(band.bassEvents.at(-1)).toMatchObject({ time, absBeat: 3.5, midi: 41 });
		expect(band.compEvents.at(-1)).toMatchObject({ time, absBeat: 3.5, notes: [53, 57, 60] });
		expect(band.drumEvents.every(hit => parseInt(hit.time, 10) <= parseInt(time, 10))).toBe(true);
	});

	it('leaves a written unaccompanied melody free of an inferred tonic', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const result = await mod.scheduleBackingTrack({ ...PHRASE, timeSignature: [6, 8], writtenHarmonyOnly: true, harmony: [] }, OPTIONS, 0, true);
		expect(result?.bassEvents).toEqual([]);
		expect(result?.compEvents).toEqual([]);
		expect(mod.getActiveSchedule()?.loopSeconds).toBe(3 * 3 * 60 / OPTIONS.tempo);
	});

	it('leaves a phrase whose harmony already covers the melody unchanged', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');

		const shortMelody: Phrase = { ...PHRASE, notes: MELODY_3_BARS.slice(0, 8) };
		await mod.scheduleBackingTrack(shortMelody, OPTIONS, PPQ * BEATS_PER_BAR, false, () => true);

		const drums = findDrums();
		// 2 bars, no spurious extension.
		expect(rideBeats(drums!.events)).toEqual(new Set(Array.from({ length: 8 }, (_, i) => i)));
	});
});

describe('backing track loop mode', () => {
	beforeEach(() => {
		vi.resetModules();
		recorded.length = 0;
	});

	it('loops every Part over the melody-extended harmony and hands the schedule its loop length', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, PPQ * BEATS_PER_BAR, true, () => true);

		// 3 bars once the harmony is extended to cover the melody — the loop
		// must be that long, or the recording phase would loop a dry bar 3.
		const loopTicks = 3 * BEATS_PER_BAR * PPQ;
		const parts = recorded.filter((r) => r.kind === 'part');
		expect(parts).toHaveLength(3);
		for (const p of parts) {
			expect(p.part!.loop).toBe(true);
			expect(p.part!.loopStart).toBe(0);
			expect(p.part!.loopEnd).toBe(`${loopTicks}i`);
		}
		// The bleed schedule wraps at the same length, so rejection works past pass 1.
		expect(mod.getActiveSchedule()!.loopSeconds).toBeCloseTo((loopTicks / PPQ) * (60 / OPTIONS.tempo), 9);
	});

	it('loops on an exact length when the caller supplies one (a 6/8 form of odd bars)', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		// A looping tune form of three 6/8 bars is 9 quarters; rounding the
		// harmony up to six-quarter bars would loop 12 and drift from the melody.
		const loopTicks = 9 * PPQ;
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 0, true, () => true, undefined, loopTicks);
		const parts = recorded.filter((r) => r.kind === 'part');
		expect(parts).toHaveLength(3);
		for (const p of parts) expect(p.part!.loopEnd).toBe(`${loopTicks}i`);
		expect(mod.getActiveSchedule()!.loopSeconds).toBeCloseTo((loopTicks / PPQ) * (60 / OPTIONS.tempo), 9);
	});

	it('plays once, with no loop length on the schedule, when not looping', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, PPQ * BEATS_PER_BAR, false, () => true);

		for (const p of recorded.filter((r) => r.kind === 'part')) expect(p.part!.loop).toBe(false);
		expect(mod.getActiveSchedule()!.loopSeconds).toBeNull();
	});
});

describe('coordinated backing schedule evidence', () => {
	const preset = BACKING_LAB_PRESETS.find((item) => item.id === 'lab-aaba-c')!;
	const phrase = preset.phrase;
	const style = BACKING_STYLES.swing;
	const features = scriptedSoloFeatures('dense', preset.bars)!;
	const tickOffset = PPQ * BEATS_PER_BAR;
	const params = {
		phraseId: phrase.id, tempo: OPTIONS.tempo, ppq: PPQ, beatsPerBar: BEATS_PER_BAR,
		swing: resolveBackingSwing(OPTIONS.swing, style, OPTIONS.tempo),
		sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm
	};

	beforeEach(() => {
		vi.resetModules();
		recorded.length = 0;
		instruments.length = 0;
	});

	it('publishes exactly the coordinated dense events as pitched and transient evidence, including loop offsets', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const scheduled = await mod.scheduleBackingTrack(phrase, {
			...OPTIONS, backingSoloFeatures: features
		}, tickOffset, true);
		const generated = prepareReleasedArrangement(phrase.harmony, style, { ...params, ensemble: { soloFeatures: features } }, 'piano', 4, 0);
		expect(scheduled).toEqual(generated);
		const parts = recorded.filter((part) => part.kind === 'part');
		expect(parts[0].events).toEqual(scheduled!.bassEvents);
		expect(parts[1].events).toEqual(scheduled!.compEvents);
		expect(parts[2].events).toEqual(scheduled!.drumEvents);
		expect(parts.map((part) => part.events)).toEqual([
			generated.bassEvents, generated.compEvents, generated.drumEvents
		]);
		const loopTicks = preset.bars * BEATS_PER_BAR * PPQ;
		for (const part of parts) {
			expect(part.startedAt).toBe(`${tickOffset}i`);
			expect(part.part).toMatchObject({ loop: true, loopStart: 0, loopEnd: `${loopTicks}i` });
		}
		const expected = buildSchedule(
			generated.bassEvents, generated.compEvents, generated.drumEvents,
			tickOffset, PPQ, OPTIONS.tempo, loopTicks
		);
		const schedule = mod.getActiveSchedule()!;
		expect(schedule.notes).toEqual(expected.notes);
		expect(schedule.transientOnsets).toEqual(expected.transientOnsets);
		expect(schedule.notes).toHaveLength(generated.bassEvents.length + generated.compEvents.reduce((n, event) => n + event.notes.length, 0));
		expect(schedule.loopSeconds).toBe(expected.loopSeconds);
		const offsetSeconds = tickOffset / PPQ * 60 / OPTIONS.tempo;
		expect(schedule.activeMidiAt(offsetSeconds / 2, 0)).toEqual([]);
		const probe = schedule.notes[0].startSeconds + schedule.notes[0].durationSeconds / 2;
		expect(schedule.activeMidiAt(probe + 2 * schedule.loopSeconds!, 0)).toEqual(schedule.activeMidiAt(probe, 0));
		const round = (values: number[]) => values.map((value) => Number(value.toFixed(8)));
		expect(round(schedule.bleedEventsIn(offsetSeconds + 1 + 2 * schedule.loopSeconds!, 1)))
			.toEqual(round(schedule.bleedEventsIn(offsetSeconds + 1, 1)));

		mod.disposeBackingParts();
		expect(mod.getActiveSchedule()).toBeNull();
		expect(parts.every((part) => part.disposed)).toBe(true);
	});

	it('replaces the previous Musicality schedule when rescheduled', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(phrase, {
			...OPTIONS, backingSoloFeatures: features
		}, tickOffset, true);
		const previous = [...recorded];
		const previousSchedule = mod.getActiveSchedule();
		await mod.scheduleBackingTrack(phrase, { ...OPTIONS }, tickOffset, false);
		const generated = prepareReleasedArrangement(phrase.harmony, style, params, 'piano', 4, 0);
		expect(recorded.slice(previous.length).map((part) => part.events)).toEqual([
			generated.bassEvents, generated.compEvents, generated.drumEvents
		]);
		expect(previous.every((part) => part.disposed)).toBe(true);
		expect(mod.getActiveSchedule()).not.toBe(previousSchedule);
		expect(mod.getActiveSchedule()!.loopSeconds).toBeNull();
		expect(generated.ensemblePlan).toBeDefined();
	});

	it('rejects inconsistent form lengths before scheduling backing', async () => {
  const mod = await import('$lib/audio/backing-track');
  await mod.loadBackingInstruments('piano');
  await expect(mod.scheduleBackingTrack({ ...phrase, timeSignature: [4,8] }, OPTIONS, 0, false)).rejects.toThrow('Performance form must match backing length');
  expect(recorded).toHaveLength(0);
 });
});

describe('playBackingHitsNow', () => {
	beforeEach(() => {
		vi.resetModules();
		recorded.length = 0;
		instruments.length = 0;
	});

	it('plays each hit straight onto its instrument at the given time — no Part for a later dispose to kill', async () => {
		// The deep-practice turnaround bar rides this: standalone events, because
		// scheduleNextPhrase's deferred disposeBackingParts would silence any
		// Part-scheduled tail.
		const mod = await import('$lib/audio/backing-track');
		const { initAudio } = await import('$lib/audio/audio-context');
		const ctx = await initAudio();
		vi.mocked(ctx.decodeAudioData).mockImplementation(async () => ({}) as AudioBuffer);
		vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(null, { status: url.includes('crossstick') ? 404 : 200 })));
		await mod.loadBackingInstruments('piano');
		/** The fake instruments of one smplr class, in construction order. */
		const only = (kind: string) => instruments.filter((i) => i.kind === kind);
		/** Ordinary and timekeeping paths in voice construction order. */
		const drumAt = (voice: string) => only('Sampler')[['kick','waltz-kick','ride','ride-time','hihat','hihat-pedal','pedal-time','snare','crossstick','ride-bell','crash'].indexOf(voice)].inst;
		const [bass] = only('Smolken');
		const [comp] = only('SplendidGrandPiano');
		expect(only('Sampler')).toHaveLength(12);

		mod.playBackingHitsNow(
			[
				{ kind: 'bass', midi: 43, velocity: 90, duration: 0.4 },
				{ kind: 'comp', notes: [59, 64, 69], velocity: 60, duration: 0.3 },
				{ kind: 'drum', drum: 'ride', velocity: 0.5 },
				{ kind: 'drum', drum: 'kick', velocity: 0.3 }
			],
			12.5
		);

		expect(recorded).toHaveLength(0);
		expect(bass.inst.start).toHaveBeenCalledTimes(1);
		expect(bass.inst.start).toHaveBeenCalledWith({ note: 43, velocity: 90, duration: 0.4, time: 12.5 });
		expect(comp.inst.start.mock.calls.map(([arg]) => arg)).toEqual(
			[59, 64, 69].map((note) => ({ note, velocity: 60, duration: 0.3, time: 12.5 }))
		);
		// An unmarked direct trigger uses the ordinary voice.
		expect(drumAt('ride').start).toHaveBeenCalledWith(
			expect.objectContaining({ note: drumBufferForVelocity('ride', 0.5), time: 12.5 })
		);
		expect(drumAt('kick').start).toHaveBeenCalledWith(
			expect.objectContaining({ note: drumBufferForVelocity('kick', 0.3), time: 12.5 })
		);
		const stop = vi.fn();
		drumAt('ride').start.mockReturnValueOnce(stop);
		const release = mod.playBackingHitsNow([
			{ kind: 'drum', drum: 'crossstick', velocity: 1 },
			{ kind: 'drum', drum: 'ride', velocity: 0.5 }
		], 13, 'owned');
		expect(drumAt('ride').start).toHaveBeenLastCalledWith(expect.objectContaining({ time: 13, stopId: 'owned:1' }));
		release();
		expect(stop).toHaveBeenCalledOnce();
		expect(drumAt('crossstick').start).not.toHaveBeenCalled();
  mod.playBackingHitsNow([{ kind: 'drum', drum: 'ride', velocity: .5, rideTime: true }], 13);
  expect(drumAt('ride-time').start).toHaveBeenCalledWith({ ...drumAt('ride').start.mock.calls[0][0], time: 13 });
	});

	it('dispatches complete pitched attacks between adjacent integer sample layers', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		mod.playBackingHitsNow([
			{kind: 'bass', midi: 40, velocity: 74.7, duration: .4},
			{kind: 'comp', notes: [53,60,63,68,73], velocity: 67.97646651599361, duration: .4}
		], 1);
		/** The velocity of every note started on the mocked instrument of the given kind. */
		const velocities = (kind: string) => instruments.find(i => i.kind === kind)!.inst.start.mock.calls.map(([hit]) => hit.velocity);
		expect(velocities('Smolken')).toEqual([75]);
		expect(velocities('SplendidGrandPiano')).toEqual([68,68,68,68,68]);
	});

	it('trims only the waltz kick by 6 dB with the same sample and velocity', async () => {
		const mod = await import('$lib/audio/backing-track');
		const { initAudio } = await import('$lib/audio/audio-context');
		const ctx = await initAudio();
		vi.mocked(ctx.decodeAudioData).mockImplementation(async () => ({}) as AudioBuffer);
		vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
		await mod.loadBackingInstruments('piano');
		const kick = {kind: 'drum', drum: 'kick', velocity: .21} as const;
		mod.playBackingHitsNow([kick, {...kick, waltzKick: true}], 1);
		const [plain, waltz] = instruments.filter(i => i.kind === 'Sampler');
		expect(plain.inst.start).toHaveBeenCalledOnce();
		expect(plain.inst.start).toHaveBeenCalledWith(expect.objectContaining({ note: drumBufferForVelocity('kick', .21) }));
		expect(waltz.inst.start.mock.calls).toEqual(plain.inst.start.mock.calls);
		const trim = (waltz.options as {destination: GainNode}).destination;
		expect(trim.gain.value).toBeCloseTo(10 ** (-6/20), 6);
		expect(trim.connect).toHaveBeenCalledWith((plain.options as {destination: GainNode}).destination);
	});

	it('owns unique note stop handles across sessions, including queued notes and partial trigger failure', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const bass = instruments.find((item) => item.kind === 'Smolken')!.inst;
		const stops = [vi.fn(), vi.fn(), vi.fn()];
		bass.start.mockReturnValueOnce(stops[0]).mockReturnValueOnce(stops[1]).mockReturnValueOnce(stops[2]);
		const hit = { kind: 'bass' as const, midi: 48, velocity: 80, duration: 0.4 };
		const stopOld = mod.playBackingHitsNow([hit], 12, 'old:batch');
		mod.playBackingHitsNow([hit], 12, 'new:batch');
		stopOld(); stopOld();
		expect(stops[0]).toHaveBeenCalledOnce();
		expect(stops[1]).not.toHaveBeenCalled();
		expect(bass.start.mock.calls[0][0].stopId).not.toBe(bass.start.mock.calls[1][0].stopId);
		const comp = instruments.find((item) => item.kind === 'SplendidGrandPiano')!.inst;
		comp.start.mockImplementationOnce(() => { throw new Error('voice failure'); });
		expect(() => mod.playBackingHitsNow([hit, { kind: 'comp', notes: [60], velocity: 60, duration: 0.2 }], 12, 'failed')).toThrow('voice failure');
		expect(stops[2]).toHaveBeenCalledOnce();
	});
});

describe('rolling playback browser wrapper', () => {
	beforeEach(() => {
		vi.resetModules(); recorded.length = 0; instruments.length = 0; rollingCallbacks.clear(); rollingClock.currentTime = 10;
	});

	function openingBar(): RollingBackingBar {
		return { version: 1, sessionId: 'rolling-probe', fromBar: 0, toBarExclusive: 1, startTick: 0, earliestTick: 0,
			committedThroughTick: 1920, previousCheckpointId: null,
			checkpoint: { version: 1, sessionId: 'rolling-probe', fingerprint: 'score', checkpointId: 'one', nextBar: 1 },
			bassEvents: [{ time: '0i', midi: 48, velocity: 80, duration: 0.4, absBeat: 0 }],
			compEvents: [], drumEvents: [], ensemblePlan: [], ensembleTiming: [],
			ensembleDevelopment: { version: 1, pianoMotifs: [], bassTurnarounds: [], drumPhrases: [] }
		} as unknown as RollingBackingBar;
	}

	it('anchors after readiness, arms native audio at commit and clears the schedule while cancelling owned voices', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const release = vi.fn();
		const bass = instruments.find((item) => item.kind === 'Smolken')!.inst;
		bass.start.mockReturnValue(release);
		const playback = await mod.createRollingBackingPlayback({ sessionId: 'rolling-probe', tempo: 120, ppq: 480, totalBars: 4, isCurrent: () => true });
		expect(playback.startAudioTime).toBeCloseTo(10.325, 8);
		expect(playback.commit(openingBar()).accepted).toBe(true);
		expect(mod.getActiveSchedule()).toBe(playback.snapshot().schedule);
		expect(recorded).toHaveLength(0);
		expect(rollingCallbacks.size).toBe(0);
		expect(bass.start).toHaveBeenCalledOnce();
		expect(bass.start).toHaveBeenCalledWith(expect.objectContaining({ note: 48, velocity: 80, duration: .4, time: playback.startAudioTime }));
		expect(playback.snapshot().dispatches[0].status).toBe('played');
		mod.disposeBackingParts(); mod.disposeBackingParts();
		expect(release).toHaveBeenCalledOnce();
		expect(mod.getActiveSchedule()).toBeNull();
		expect(playback.snapshot().status).toBe('stopped');
	});

	it('restores a guide monitor once before another take claims the band output', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const monitor = fakeGain();
		const options = { sessionId: 'guide', tempo: 120, ppq: 480, totalBars: 4, isCurrent: () => true };
		const first = await mod.createRollingBackingPlayback({ ...options, bandMonitor: monitor as unknown as GainNode });
		const compressor = compressors.at(-1)!;
		const output = mod.getBackingRecordingOutput();
		expect(compressor.connect).toHaveBeenLastCalledWith(monitor);
		expect(monitor.connect).toHaveBeenCalledWith(output);
		const second = await mod.createRollingBackingPlayback(options);
		expect(monitor.disconnect).toHaveBeenCalledOnce();
		expect(compressor.connect).toHaveBeenLastCalledWith(output);
		first.stop();
		expect(monitor.disconnect).toHaveBeenCalledOnce();
		expect(second.ownsOutput()).toBe(true);
		second.stop();
	});

	it('does not let a superseded setup clear an existing schedule', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const first = await mod.createRollingBackingPlayback({ sessionId: 'rolling-probe', tempo: 120, ppq: 480, totalBars: 4, isCurrent: () => true });
		first.commit(openingBar()); const schedule = mod.getActiveSchedule();
		await expect(mod.createRollingBackingPlayback({ sessionId: 'old', tempo: 120, ppq: 480, totalBars: 4, isCurrent: () => false })).rejects.toMatchObject({ name: 'AbortError' });
		expect(mod.getActiveSchedule()).toBe(schedule);
		first.stop();
	});

	it('retains physical ownership across commits and request cancellation, but never across replacement', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		let current = true;
		const first = await mod.createRollingBackingPlayback({ sessionId: 'rolling-probe', tempo: 120,
			ppq: 480, totalBars: 4, isCurrent: () => current });
		expect(first.ownsOutput()).toBe(true);
		first.commit(openingBar());
		const oldSchedule = mod.getActiveSchedule();
		const secondBar = { ...openingBar(), fromBar: 1, toBarExclusive: 2, startTick: 1920, earliestTick: 1920,
			committedThroughTick: 3840, previousCheckpointId: 'one',
			checkpoint: { ...openingBar().checkpoint, nextBar: 2, checkpointId: 'two' },
			bassEvents: [{ time: '1920i', midi: 48, velocity: 80, duration: 0.4, absBeat: 4 }] };
		expect(first.commit(secondBar).accepted).toBe(true);
		expect(mod.getActiveSchedule()).not.toBe(oldSchedule);
		expect(first.ownsOutput()).toBe(true);
		current = false;
		expect(first.ownsOutput()).toBe(true);
		first.stop();
		expect(mod.getActiveSchedule()).toBeNull();
		expect(first.ownsOutput()).toBe(true);
		const replacement = await mod.createRollingBackingPlayback({ sessionId: 'rolling-probe', tempo: 120,
			ppq: 480, totalBars: 4, isCurrent: () => true });
		expect(first.ownsOutput()).toBe(false);
		expect(replacement.ownsOutput()).toBe(true);
		expect(replacement.commit(openingBar()).accepted).toBe(true);
		const replacementSchedule = mod.getActiveSchedule();
		first.stop();
		expect(mod.getActiveSchedule()).toBe(replacementSchedule);
		expect(replacement.snapshot().status).toBe('active');
		mod.disposeBackingParts();
		expect(replacement.ownsOutput()).toBe(false);
	});

	it('cannot clear a newer fixed arrangement when a former rolling owner stops late', async () => {
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		const previous = await mod.createRollingBackingPlayback({ sessionId: 'rolling-probe', tempo: 120,
			ppq: 480, totalBars: 4, isCurrent: () => true });
		expect(previous.commit(openingBar()).accepted).toBe(true);
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 0, false, () => true);
		const schedule = mod.getActiveSchedule();
		expect(schedule).not.toBeNull();
		expect(previous.ownsOutput()).toBe(false);
		previous.stop();
		expect(mod.getActiveSchedule()).toBe(schedule);
		expect(recorded.every((part) => !part.disposed)).toBe(true);
		mod.disposeBackingTrack();
		expect(previous.ownsOutput()).toBe(false);
	});
});


describe('tune backing output level', () => {
	it('raises the compressed band, preserves the fader, and resets for the next practice mode', async () => {
		vi.resetModules();
		const mod = await import('$lib/audio/backing-track');
		await mod.loadBackingInstruments('piano');
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 0, false);
		const compressor = compressors.at(-1)!;
		const output = compressor.connect.mock.calls[0][0] as ReturnType<typeof fakeGain>;
		const fader = gains.find((gain) => gain.connect.mock.calls.some(([target]) => target === compressor))!;
		expect(fader.gain.value).toBe(.6);
		expect(output.gain.value).toBeCloseTo(4*OPTIONS.backingTrackVolume!/.6);
		expect(output.connect).toHaveBeenCalledWith(master);
		mod.setBackingTrackVolume(.3);
		expect(output.gain.value).toBe(2); // Reference × fader, with no second +6 dB boost.

		mod.setBackingTrackVolume(0);
		expect(fader.gain.value).toBe(.6);
		expect(output.gain.value).toBe(0);
		mod.setBackingTrackVolume(0.8);
		expect(fader.gain.value).toBe(.6);
		expect(output.gain.value).toBeCloseTo(4*.8/.6);
		await mod.scheduleBackingTrack(PHRASE, OPTIONS, 0, false);
		expect(output.gain.value).toBeCloseTo(4*OPTIONS.backingTrackVolume!/.6);
		mod.disposeBackingTrack();
		expect(output.disconnect).toHaveBeenCalled();
	});
});

afterEach(() => vi.unstubAllGlobals());

it('normal playback installs the released full-tune attacks despite an obsolete stored preference', async () => {
 const { buildListeningTuneSession } = await import('$lib/musicality/listening-tunes');
 const { MANKUNKU_BLUES } = await import('$lib/data/tunes');
 const { prepareReleasedArrangement } = await import('$lib/audio/backing-arrangement');
 const { phrase } = buildListeningTuneSession({ tuneId: MANKUNKU_BLUES.id, soloChoruses: 2 });
 const mod=await import('$lib/audio/backing-track'); await mod.loadBackingInstruments('piano');
 const options={...OPTIONS,tempo:140,swing:.62,backingPerformanceSeed:256};
 const expected=prepareReleasedArrangement(phrase.harmony,BACKING_STYLES.swing,{
  phraseId:phrase.id,tempo:140,swing:.62,ppq:PPQ,beatsPerBar:4,sectionMap:phrase.sectionMap,performanceForm:phrase.performanceForm
 },'piano',4,256)!;
 vi.stubGlobal('localStorage', { getItem: () => 'original' });
 const start=recorded.length;
 const generated=await mod.scheduleBackingTrack(phrase,options,2*PPQ,false);
 expect(generated).toEqual(expected);
 expect(recorded.slice(start).map(p=>p.events)).toEqual([expected.bassEvents,expected.compEvents,expected.drumEvents]);
 expect(recorded.slice(start).every(p=>p.startedAt===`${2*PPQ}i`)).toBe(true);
 vi.unstubAllGlobals();
 expect(mod.getActiveSchedule()?.notes.length).toBeGreaterThan(0);
 mod.disposeBackingTrack();
});
