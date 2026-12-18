import { describe, it, expect } from 'vitest';
import { voteOnArticulations, REPLAY_VOTE_PHASES, VOTE_SAME_EVENT } from '$lib/audio/phase-vote';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { replaySamples } from '$lib/audio/replay';
import { trimToPerformance } from '$lib/audio/capture-window';
import type { PitchReading } from '$lib/audio/pitch-frame';
import { makeSine } from '../../helpers/audio-fixtures';

describe('voteOnArticulations: a repeat is one the majority of frame phases found', () => {
	it('with one stream there is nothing to vote on', () => {
		expect(voteOnArticulations([[0.5, 1.2]])).toEqual({ stream: 0, onsets: [0.5, 1.2] });
		expect(voteOnArticulations([[]])).toEqual({ stream: 0, onsets: [] });
	});

	it('keeps the first stream when every stream agrees, with its own times', () => {
		const vote = voteOnArticulations([[0.5, 1.2], [0.51, 1.19], [0.49, 1.21], [0.5, 1.2], [0.52, 1.2]]);
		expect(vote).toEqual({ stream: 0, onsets: [0.5, 1.2] });
	});

	it('moves to a stream that holds a repeat the first one missed and the majority found', () => {
		const vote = voteOnArticulations([[0.5], [0.5, 1.21], [0.5, 1.2], [0.5], [0.5, 1.22]]);
		expect(vote).toEqual({ stream: 1, onsets: [0.5, 1.21] });
	});

	it('moves off a stream that holds a repeat only a minority found', () => {
		const vote = voteOnArticulations([[0.5, 1.2], [0.5], [0.5, 1.21], [0.5], [0.5]]);
		expect(vote).toEqual({ stream: 1, onsets: [0.5] });
	});

	it('half is not a majority', () => {
		expect(voteOnArticulations([[1.2], [1.2], [], []]).onsets).toEqual([]);
		expect(voteOnArticulations([[1.2], [1.2], [1.2], []]).onsets).toEqual([1.2]);
	});

	it('takes onsets within VOTE_SAME_EVENT of each other, chained, for one event', () => {
		// Two checks mark one tongue 0.09 s apart at different phases.
		const vote = voteOnArticulations([[1.2], [1.29], [1.2, 1.29], [], []]);
		expect(vote).toEqual({ stream: 0, onsets: [1.2] });
		// Farther apart they are two events, each found by a minority.
		expect(voteOnArticulations([[1.2], [1.2 + VOTE_SAME_EVENT + 0.02], [1.2], [], []]).onsets).toEqual([]);
	});

	it('where no stream agrees with the majority everywhere, takes the nearest and drops what only a minority found', () => {
		// Every stream holds the 0.5 all found, and a repeat of its own nobody else found.
		const vote = voteOnArticulations([[0.5, 1.0], [0.5, 1.4], [0.5, 1.8], [0.5, 2.2], [0.5, 2.6]]);
		expect(vote).toEqual({ stream: 0, onsets: [0.5] });
	});

	it('never inserts a time from another stream', () => {
		// The majority found 1.2 and 2.0; no stream holds both. The nearest keeps what it holds.
		const vote = voteOnArticulations([[1.2], [1.2], [2.0], [2.0], [1.2, 2.01], [1.21, 2.0]]);
		expect(vote.stream).toBe(4);
		expect(vote.onsets).toEqual([1.2, 2.01]);
		const lacking = voteOnArticulations([[1.2, 3.0], [1.2, 3.0], [2.0, 3.0], [2.0], [1.2], [2.0], [1.2, 2.0, 3.4]]);
		for (const t of lacking.onsets) expect([[1.2, 3.0], [1.2, 3.0], [2.0, 3.0], [2.0], [1.2], [2.0], [1.2, 2.0, 3.4]][lacking.stream]).toContain(t);
	});
});

/** Frames at 60 a second on one MIDI over [start, end), level held. */
function held(midi: number, start: number, end: number, shift = 0): PitchReading[] {
	const out: PitchReading[] = [];
	for (let t = start + shift; t < end - 1e-9; t += 1 / 60) {
		out.push({ midiFloat: midi, midi, cents: 0, clarity: 0.95, time: t, frequency: 261.6, rms: 0.1 });
	}
	return out;
}

describe('segmentPerformance: the same take read at several frame phases', () => {
	/** A C held from 0.1 to 1.4 s, as one frame phase read it. */
	const through = (shift: number) => ({ readings: held(60, 0.1, 1.4, shift), weakReadings: [] });
	/** The same C with a hole of 0.2 s in the frames at 0.7 s, level held across it: a tongue by the gap check. */
	const tongued = (shift: number) => ({ readings: [...held(60, 0.1, 0.7, shift), ...held(60, 0.9, 1.4, shift)], weakReadings: [] });
	/** Segment the first stream with the remaining frame phases as alternate readings. */
	const segment = (streams: { readings: PitchReading[]; weakReadings: PitchReading[] }[]) =>
		segmentPerformance({ ...streams[0], workletOnsets: [0.1], duration: 1.5, alternates: streams.slice(1) });

	it('the two readings differ by one note when each stands alone', () => {
		expect(segment([through(0)]).detected.map((n) => n.midi)).toEqual([60]);
		expect(segment([tongued(0)]).detected.map((n) => n.midi)).toEqual([60, 60]);
	});

	it('reads the repeat the majority found, from a stream that holds it', () => {
		const result = segment([through(0), tongued(0.003), tongued(0.006), through(0.009), tongued(0.012)]);
		expect(result.detected.map((n) => n.midi)).toEqual([60, 60]);
		expect(result.stream).toBe(1);
		expect(result.readings[0].time).toBeCloseTo(0.103, 6);
	});

	it('lets the alternate majority recover a repeat when the primary phase is empty', () => {
		const trimmed = trimToPerformance([], [0.1], 1.5, undefined, [], undefined,
			[tongued(0.003), tongued(0.006), through(0.009), tongued(0.012)]);
		expect(trimmed.offset).toBe(0);
		expect(trimmed.duration).toBe(1.5);
		expect(trimmed.readings).toEqual([]);
		const result = segmentPerformance(trimmed);
		expect(result.stream).toBe(1);
		expect(result.detected.map(n => n.midi)).toEqual([60, 60]);
	});

	it('keeps the selected stream empty when every phase is silent', () => {
		const silent = { readings: [], weakReadings: [] };
		const trimmed = trimToPerformance([], [0.1], 1.5, undefined, [], undefined, [silent, silent]);
		expect(trimmed.alternates).toEqual([silent, silent]);
		expect(segmentPerformance(trimmed)).toMatchObject({ readings: [], detected: [] });
	});

	it('does not read a repeat only a minority found', () => {
		const result = segment([tongued(0), through(0.003), through(0.006), tongued(0.009), through(0.012)]);
		expect(result.detected.map((n) => n.midi)).toEqual([60]);
		expect(result.stream).toBe(1);
	});

	it('with no other phase it segments what it was given', () => {
		const result = segment([tongued(0)]);
		expect(result.stream).toBe(0);
		expect(result.readings).toHaveLength(tongued(0).readings.length);
	});
});

describe('replaySamples: other frame phases on request', () => {
	it('returns none unless asked', async () => {
		const replay = await replaySamples(makeSine(440, 0.5, 44100, 0.5), 44100);
		expect(replay.alternates).toBeUndefined();
	});

	it('reads the take at evenly spaced phases of one hop, on the same clock', async () => {
		const replay = await replaySamples(makeSine(440, 0.5, 44100, 0.5), 44100, { votePhases: REPLAY_VOTE_PHASES });
		expect(REPLAY_VOTE_PHASES).toBe(5);
		expect(replay.alternates).toHaveLength(4);
		replay.alternates!.forEach((stream, j) => {
			expect(stream.readings.length).toBeGreaterThan(10);
			// A fifth of a hop (147 samples) later for each.
			expect(stream.readings[2].time - replay.readings[2].time).toBeCloseTo(((j + 1) * 147) / 44100, 6);
			expect(stream.readings.every((r) => r.midi === 69)).toBe(true);
		});
	});

	it('stamps the other phases at the window end when asked to', async () => {
		const replay = await replaySamples(makeSine(440, 0.5, 44100, 0.5), 44100, { votePhases: 3, windowAnchor: 'end' });
		expect(replay.alternates).toHaveLength(2);
		expect(replay.alternates![0].readings[0].time - replay.readings[0].time).toBeCloseTo(245 / 44100, 6);
	});
});

describe('trimToPerformance: the other phases are trimmed with the first', () => {
	it('moves every stream by the one offset', () => {
		const first = held(60, 2.0, 3.0);
		const other = { readings: held(60, 2.0, 3.0, 0.005), weakReadings: [{ ...held(60, 1.0, 1.02)[0], weak: true as const }, { ...held(60, 2.5, 2.52)[0], weak: true as const }] };
		const trimmed = trimToPerformance(first, [2.0], 3.2, undefined, [], undefined, [other]);
		expect(trimmed.offset).toBeCloseTo(1.65, 6);
		expect(trimmed.alternates).toHaveLength(1);
		expect(trimmed.alternates![0].readings[0].time).toBeCloseTo(0.355, 6);
		// A weak reading in the discarded lead-in goes, as the first stream's does.
		expect(trimmed.alternates![0].weakReadings.map((r) => r.time)).toEqual([expect.closeTo(0.85, 6)]);
	});

	it('omits alternate streams when none were supplied', () => {
		expect(trimToPerformance(held(60, 2.0, 3.0), [], 3.2).alternates).toBeUndefined();
	});
});
