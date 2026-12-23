import { describe, expect, it } from 'vitest';
import { recorderBoundaries } from '$lib/audio/recorder-boundaries';
import { quantizeRecorderRhythm } from '$lib/audio/recorder-rhythm';
import type { PitchReading } from '$lib/audio/pitch-frame';

const note = (midi: number, onsetTime: number, duration: number) => ({
	midi, onsetTime, duration, clarity: 0.98, cents: 0
});
const frame = (midi: number, center: number): PitchReading => ({
	midi, midiFloat: midi, frequency: 440 * 2 ** ((midi - 69) / 12), cents: 0, clarity: 0.98,
	time: center + 0.05, analysisWindowSeconds: 0.10, rms: 0.1, bandRmsMin: 0.09, shapeBreak: 1
});

it('distinguishes a tracked short note and ghost from an unsupported pitch excursion', () => {
	const notes = [note(60, 0, 0.21), note(62, 0.21, 0.065), note(64, 0.275, 0.30)];
	const frames = Array.from({ length: 35 }, (_, i) => frame(i < 17 ? 60 : 64, i / 60));
	const cost = () => recorderBoundaries(notes, frames, 120).skipCosts[1];
	expect(cost()).toBeLessThan(Infinity);
	expect(recorderBoundaries(notes.map((n, i) => i === 1 ? { ...n, ghost: true } : n), frames, 120).skipCosts[1]).toBe(Infinity);
	for (const i of [14, 15, 16]) frames[i] = frame(62, i / 60);
	expect(cost()).toBe(Infinity);
});

it('can join a steady tone, but protects a reed reset and a tongue-stop dip', () => {
	const notes = [note(60, 0, 0.25), note(60, 0.25, 0.25)];
	const frames = Array.from({ length: 30 }, (_, i) => frame(60, i / 60));
	expect(recorderBoundaries(notes, frames, 120).reasons[1]).toBe('continuous tone');
	const reset = frames.map((f, i) => ({ ...f, brightness: i < 15 ? -16 : -10, brightnessLift: i === 15 ? 5 : 0 }));
	expect(recorderBoundaries(notes, reset, 120).skipCosts[1]).toBe(Infinity);
	frames[15].bandRmsMin = 0.02;
	expect(recorderBoundaries(notes, frames, 120).skipCosts[1]).toBe(Infinity);
});

it('trims a long silent tail using centered audio windows without moving the source segment', () => {
	const source = [note(60, 0, 1.35)];
	const frames = Array.from({ length: 30 }, (_, i) => frame(60, i / 60));
	expect(recorderBoundaries(source, frames, 120).notes[0].duration).toBeCloseTo(29 / 60 + 0.025);
	expect(source[0].duration).toBe(1.35);
});

it('moves the whole figure when the musician supplies an offbeat entrance', () => {
	const notes = [0.18, 0.43, 0.68].map((t, i) => note(60 + i, t, 0.25));
	const result = quantizeRecorderRhythm(notes, 120, undefined, 3);
	expect(result.notes.filter(n => n.pitch !== null).map(n => n.offset)).toEqual([[1, 8], [1, 4], [3, 8]]);
	expect(result.notes[0]).toEqual({ pitch: null, offset: [0, 1], duration: [1, 8] });
});

it('distinguishes a stream phase jump on a held pitch from a tongued repeat with an energy stop', () => {
	const sampleRate = 44100;
	const anchorOffset = 0.25;
	const samples = new Float32Array(sampleRate);
	const splice = Math.round((anchorOffset + 0.52) * sampleRate);
	const signal = { samples, sampleRate, anchorOffset };
	for (let i = 0; i < samples.length; i++) {
		const phase = i < splice ? 0 : 1.2;
		samples[i] = 0.3 * Math.sin(2 * Math.PI * 293.665 * i / sampleRate + phase);
	}
	const frames = Array.from({ length: 45 }, (_, i) => ({
		...frame(62, i / 60), shapeBreak: i >= 29 && i <= 32 ? 0.84 : 1
	}));
	const notes = [note(62, 0, 0.5), note(62, 0.5, 0.25)];
	const clean = recorderBoundaries(notes, frames, 120, signal);
	expect(clean.reasons[1]).toBe('sample discontinuity');
	expect(quantizeRecorderRhythm(clean.notes, 120, clean.skipCosts).omittedIndices).toEqual([1]);
	samples.fill(0, splice - Math.round(0.02 * sampleRate), splice);
	expect(recorderBoundaries(notes, frames, 120, signal).skipCosts[1]).toBe(Infinity);
});

it('identifies a short zero-filled microphone packet only when the waveform resumes across it', () => {
	const sampleRate = 44100;
	const cut = 22050;
	const gap = 441;
	const signal = { samples: new Float32Array(sampleRate), sampleRate, anchorOffset: 0 };
	for (let i = 0; i < sampleRate; i++) {
		if (i >= cut && i < cut + gap) continue;
		const uninterrupted = i < cut ? i : i - gap;
		signal.samples[i] = 0.2 * Math.cos(2 * Math.PI * 300 * uninterrupted / sampleRate);
	}
	const notes = [note(62, 0, 0.57), note(62, 0.57, 0.25)];
	const frames = Array.from({ length: 50 }, (_, i) => ({ ...frame(62, i / 60), shapeBreak: 0.8 }));
	expect(recorderBoundaries(notes, frames, 120, signal).reasons[1]).toBe('sample discontinuity');
	// The same packet 60 ms before an independent tongue stop and attack.
	const attack = Math.round(0.57 * sampleRate);
	const repeat = { ...signal, samples: signal.samples.slice() };
	for (let i = attack - 2 * gap; i < attack; i++) repeat.samples[i] *= 0.05;
	expect(recorderBoundaries(notes, frames, 120, repeat).skipCosts[1]).toBe(Infinity);
	expect(recorderBoundaries(notes, [], 120, repeat).skipCosts[1]).toBe(Infinity);
	const short = [notes[0], note(62, 0.57, 0.15), note(64, 0.72, 0.25)];
	const lateFrames = [frame(64, 0.68), frame(64, 0.70)];
	expect(recorderBoundaries(short, lateFrames, 120, repeat).skipCosts[1]).toBe(Infinity);
	// A second silence also needs protection when the packet comes later.
	const earlier = [note(62, 0, 0.46), note(62, 0.46, 0.25)];
	const before = { ...signal, samples: signal.samples.slice() };
	before.samples.fill(0, Math.round(0.43 * sampleRate), Math.round(0.46 * sampleRate));
	expect(recorderBoundaries(earlier, frames, 120, before).skipCosts[1]).toBe(Infinity);
	// The first window can place the split after both the attack and the lost packet.
	const delayed = [note(62, 0, 0.55), note(62, 0.55, 0.25)];
	expect(recorderBoundaries(delayed, [], 120, signal).reasons[1]).toBe('sample discontinuity');
	expect(recorderBoundaries(delayed, [], 120, before).skipCosts[1]).toBe(Infinity);
	expect(recorderBoundaries(delayed, frames, 120, before).skipCosts[1]).toBe(Infinity);
	// Also cover a split stamped between the stop and the packet.
	const between = [note(62, 0, 0.49), note(62, 0.49, 0.25)];
	expect(recorderBoundaries(between, frames, 120, before).skipCosts[1]).toBe(Infinity);
	// Only 100 ms of this tone precede the split. The previous 5 ms
	// belong to the silence before the first attack, even with pre-roll.
	const brief = [note(62, 0.31, 0.10), note(62, 0.41, 0.25)];
	const onset = { ...signal, anchorOffset: 0.05, samples: signal.samples.slice() };
	onset.samples.fill(0, 0, Math.round(0.36 * sampleRate));
	expect(recorderBoundaries(brief, [], 120, onset).reasons[1]).toBe('sample discontinuity');
	onset.samples.fill(0, Math.round(0.43 * sampleRate), Math.round(0.46 * sampleRate));
	expect(recorderBoundaries(brief, [], 120, onset).skipCosts[1]).toBe(Infinity);
	// An attack starting from silence instead of continuing the waveform.
	for (let i = 0; i < 220; i++) signal.samples[cut + gap + i] *= i / 220;
	expect(recorderBoundaries(notes, frames, 120, signal).skipCosts[1]).toBe(Infinity);
});

/**
 * Every note is timed by its first pitched window (2026-12-16). A slurred
 * note's boundary reaches the recorder from one of two places: a
 * re-articulation check that fired where the fingers moved, or the pitch
 * change, stamped at the END of the first window on the new pitch. The two
 * are about 100 ms apart, and which one a note got depended on where the
 * detector's frames fell. Dexter Gordon - Go's last 54 started at 5.924 s at
 * one frame phase and 6.022 s at four, and the rhythm fit read its pickup
 * as a triplet or as eighths accordingly (0 edits or 5).
 */
describe('a note starts at its first pitched window, whatever placed its boundary', () => {
	/** A 56 slurred to a 54 whose first window on the new pitch is centred at 5.97 s. */
	const slur = [
		...Array.from({ length: 30 }, (_, i) => frame(56, 5.4 + i / 60)),
		...Array.from({ length: 20 }, (_, i) => frame(54, 5.97 + i / 60))
	];

	it('gives one start to a boundary placed early by a check and one placed late by the pitch change', () => {
		const early = recorderBoundaries([note(56, 5.3, 0.624), note(54, 5.924, 0.4)], slur, 78).notes[1];
		const late = recorderBoundaries([note(56, 5.3, 0.722), note(54, 6.022, 0.302)], slur, 78).notes[1];
		expect(early.onsetTime).toBeCloseTo(5.97, 6);
		expect(late.onsetTime).toBeCloseTo(5.97, 6);
		// Each note still ends where it ended.
		expect(early.onsetTime + early.duration).toBeCloseTo(6.324, 6);
		expect(late.onsetTime + late.duration).toBeCloseTo(6.324, 6);
	});

	it('leaves a repeated note where its attack was found: no window can see that boundary', () => {
		const held = Array.from({ length: 50 }, (_, i) => frame(56, 5.4 + i / 60));
		const repeat = recorderBoundaries([note(56, 5.3, 0.624), note(56, 5.924, 0.4)], held, 78).notes[1];
		expect(repeat.onsetTime).toBe(5.924);
	});

	it('does not move a start past the midpoint to the note after it', () => {
		const notes = [note(56, 5.3, 0.624), note(54, 5.924, 0.06), note(53, 5.984, 0.3)];
		expect(recorderBoundaries(notes, slur, 78).notes[1].onsetTime).toBe(5.924);
	});
});

describe('a missing packet on a held tone', () => {
	const sampleRate = 44100;
	const gap = 441;
	const notes = [note(62, 0, 0.57), note(62, 0.57, 0.25)];
	const frames = Array.from({ length: 50 }, (_, i) => ({ ...frame(62, i / 60), shapeBreak: 0.8 }));
	const hz = 440 * 2 ** ((62 - 69) / 12);
	const period = sampleRate / hz;
	const tones = { pure: [1], reed: Array.from({ length: 12 }, (_, h) => 0.55 / (h + 1) ** 1.2) };
	/** A D4 the stream cut at `cut`, then resumed `lost` samples further on, with `edge` shaping the level either side. */
	function held(partials: number[], cut: number, lost = 0, edge: (distance: number) => number = () => 1) {
		const samples = new Float32Array(sampleRate);
		for (let i = 0; i < sampleRate; i++) {
			if (i >= cut && i < cut + gap) continue;
			const played = i < cut ? i : i - gap + lost;
			const level = 0.2 * edge(i < cut ? cut - i : i - cut - gap);
			for (const [h, a] of partials.entries()) samples[i] += level * a * Math.sin(2 * Math.PI * hz * (h + 1) * played / sampleRate + h);
		}
		return recorderBoundaries(notes, frames, 120, { samples, sampleRate, anchorOffset: 0 }).reasons[1];
	}
	/** Every fourth sample of one cycle, so the cut lands on the crossings too. */
	const cuts = Array.from({ length: Math.ceil(period / 4) }, (_, i) => 22050 + 4 * i);

	it.each(Object.entries(tones))('is recognised wherever in the cycle the %s tone is cut', (_, partials) => {
		expect(cuts.filter(cut => held(partials, cut) !== 'sample discontinuity')).toEqual([]);
	});

	it.each(Object.entries(tones))('is not assumed when the %s tone comes back elsewhere in its cycle', (_, partials) => {
		const found = cuts.filter(cut => held(partials, cut, Math.round(period / 3)) === 'sample discontinuity');
		expect(found).toEqual([]);
	});

	it.each(Object.entries(tones))('is not assumed when the %s tone fades out and in around the gap', (_, partials) => {
		const found = cuts.filter(cut => held(partials, cut, 0, d => Math.min(1, d / 441)) === 'sample discontinuity');
		expect(found).toEqual([]);
	});

	/** The stream drops 128 samples, plays 128 more, then loses a packet: how its blank blocks arrive. */
	function afterCut(partials: number[], cut: number, lost = 0) {
		const samples = new Float32Array(sampleRate);
		for (let i = 0; i < sampleRate; i++) {
			if (i >= cut && i < cut + gap) continue;
			const played = i < cut - 128 ? i : i < cut ? i + 128 : i + 128 - gap + lost;
			for (const [h, a] of partials.entries()) samples[i] += 0.2 * a * Math.sin(2 * Math.PI * hz * (h + 1) * played / sampleRate + h);
		}
		return recorderBoundaries(notes, frames, 120, { samples, sampleRate, anchorOffset: 0 }).reasons[1];
	}

	it.each(Object.entries(tones))('is recognised on the %s tone when the stream cut it 128 samples earlier', (_, partials) => {
		expect(cuts.filter(cut => afterCut(partials, cut) !== 'sample discontinuity')).toEqual([]);
	});

	it.each(Object.entries(tones))('is not assumed after a cut when the %s tone comes back elsewhere in its cycle', (_, partials) => {
		expect(cuts.filter(cut => afterCut(partials, cut, Math.round(period / 3)) === 'sample discontinuity')).toEqual([]);
	});
});

/**
 * A held concert C3 that a browser test saved as two or three notes
 * (2026-12-22, recorder-editor-pitch.spec.ts; the takes are in
 * tests/fixtures/recorder-dropouts). The stream skips ahead, plays one
 * 128-sample block, is silent for as long as it skipped and is then back on
 * its own timeline. One cycle of C3 is 337 samples, more than two blocks, and
 * there the rule compared the whole cycle before the zeros, which holds the
 * cut: 0 of 176 such events put into the corpora's steady low tones were
 * recognised.
 */
describe('a packet lost from a held low note', () => {
	const sampleRate = 44100;
	const hz = 440 * 2 ** ((48 - 69) / 12);
	const period = sampleRate / hz;
	const notes = [note(48, 0, 0.57), note(48, 0.57, 0.25)];
	const frames = Array.from({ length: 50 }, (_, i) => ({ ...frame(48, i / 60), shapeBreak: 0.8 }));
	const tones = { pure: [1], reed: Array.from({ length: 12 }, (_, h) => 0.55 / (h + 1) ** 1.2) };
	interface Event {
		/** Samples the stream skips, and then is silent for. */
		lost?: number;
		/** Samples the one block is off the stream's timeline. */
		block?: number;
		/** Samples the tone after the zeros is off it. */
		resume?: number;
		edge?: (distance: number) => number;
		/** Seconds of recording. */
		seconds?: number;
		windows?: PitchReading[];
	}
	/** A C3 the stream skipped ahead in at `cut`: one block from further on, zeros, then the tone again. */
	function skipped(partials: number[], cut: number, { lost = 128, block = 0, resume = 0, edge = () => 1, seconds = 1, windows = frames }: Event = {}) {
		const samples = new Float32Array(Math.round(seconds * sampleRate));
		const zeros = cut + 128;
		for (let i = 0; i < samples.length; i++) {
			if (i >= zeros && i < zeros + lost) continue;
			const played = i < cut ? i : i < zeros ? i + lost + block : i + resume;
			const level = 0.2 * edge(i < zeros ? zeros - i : i - zeros - lost);
			for (const [h, a] of partials.entries()) samples[i] += level * a * Math.sin(2 * Math.PI * hz * (h + 1) * played / sampleRate + h);
		}
		const found = recorderBoundaries(notes, windows, 120, { samples, sampleRate, anchorOffset: 0 });
		return { reason: found.reasons[1], cost: found.skipCosts[1] };
	}
	/** Every fourth sample of one cycle, so the cut lands everywhere in it. */
	const cuts = Array.from({ length: Math.ceil(period / 4) }, (_, i) => 22050 + 4 * i);
	/** The cuts at which the event is read as lost samples. */
	const recognised = (partials: number[], event?: Event) =>
		cuts.filter(cut => skipped(partials, cut, event).reason === 'sample discontinuity');
	const cases = Object.entries(tones).flatMap(([name, partials]) => [128, 512].map(lost => ({ name, partials, lost })));

	it.each(cases)('is recognised wherever in the cycle the $name tone is cut, $lost samples skipped', ({ partials, lost }) => {
		expect(recognised(partials, { lost })).toEqual(cuts);
	});

	// The windows that hold the loss are the ones that do not read: on this
	// C3 none does for a tenth of a second. A hole in the readings beside the
	// boundary is what lost samples leave, and until 2026-12-22 it kept the
	// samples from being asked at all.
	const holed = frames.filter(f => f.time - 0.05 < 0.49 || f.time - 0.05 > 0.55);

	it.each(Object.entries(tones))('is recognised on the %s tone with no reading across it', (_, partials) => {
		expect(recognised(partials, { windows: holed })).toEqual(cuts);
	});

	// The boundary is at 0.57 s and the recording ends at 0.62 s. Until
	// 2026-12-22 nothing was looked for within 80 ms of either end of a
	// recording, so a loss in a take's last sixth of a second made a note.
	it.each(Object.entries(tones))('is recognised on the %s tone when the recording ends just after the boundary', (_, partials) => {
		expect(recognised(partials, { seconds: 0.62 })).toEqual(cuts);
	});

	// With the hole in the readings the samples alone decide, and a boundary
	// they do not explain stays a note: no reason, and never skipped.
	describe('is not assumed', () => {
		/** The cuts at which the boundary is anything but a mandatory note. */
		const excused = (partials: number[], event: Event) => cuts.filter(cut => {
			const { reason, cost } = skipped(partials, cut, { ...event, windows: holed });
			return reason !== null || cost !== Infinity;
		});
		const shares = [1 / 4, 1 / 3, 1 / 2];

		it.each(cases)('when the $name tone comes back elsewhere in its cycle, $lost skipped', ({ partials, lost }) => {
			for (const share of shares) expect(excused(partials, { lost, resume: Math.round(period * share) })).toEqual([]);
		});

		// The block runs on into the tone after the zeros, which is all the
		// rule asks of a higher note. The tone from before the cut does not
		// come back on its timeline, and a block is too little of this cycle
		// to go by. (Half a cycle on top of 512 samples is two whole cycles of
		// this C3: the tone resuming where it stopped, the older rule's case.)
		it.each(cases)('when the $name tone and its block are both off the timeline, $lost skipped', ({ partials, lost }) => {
			for (const share of [1 / 4, 1 / 3]) {
				const off = Math.round(period * share);
				expect(excused(partials, { lost, block: off, resume: off })).toEqual([]);
			}
		});

		it.each(cases)('when the block is no part of the $name tone, $lost skipped', ({ partials, lost }) => {
			for (const share of shares) expect(excused(partials, { lost, block: Math.round(period * share) })).toEqual([]);
		});

		it.each(cases)('when the $name tone fades out and in around the zeros, $lost skipped', ({ partials, lost }) => {
			expect(excused(partials, { lost, edge: d => Math.min(1, d / 441) })).toEqual([]);
		});
	});
});
