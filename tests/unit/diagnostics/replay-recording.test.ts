/**
 * `replayRecording` is the /diagnostics + Flag Scoring Error replay: it must
 * hand the segmenter the SAME bleed evidence and frame the take's own scoring
 * path used, or the export disagrees with the saved score (a phantom split on
 * a click, most often). The detector itself is replaced by a canned replay;
 * the segmenter runs for real, with spies on the calls that carry evidence.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PitchReading } from '$lib/audio/pitch-frame';
import type { ReplayOptions, ReplayResult } from '$lib/audio/replay';
import type { RecordingMetadata, RecordingRecord } from '$lib/persistence/audio-store';

import { encodeWavMono16 } from '$lib/audio/wav';

const { decodeRecordingBlob, replaySamples } = vi.hoisted(() => ({
	decodeRecordingBlob: vi.fn(),
	replaySamples: vi.fn<(samples: Float32Array, sampleRate: number, opts?: ReplayOptions) => Promise<ReplayResult>>()
}));
vi.mock('$lib/audio/replay', () => ({ decodeRecordingBlob, replaySamples }));

vi.mock('$lib/audio/note-segmenter', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/audio/note-segmenter')>();
	return {
		...real,
		findReArticulations: vi.fn(real.findReArticulations),
		getMetronomeBleedOnsets: vi.fn(real.getMetronomeBleedOnsets),
		segmentNotes: vi.fn(real.segmentNotes)
	};
});

const segmenter = await import('$lib/audio/note-segmenter');
const { replayRecording } = await import('$lib/diagnostics/recording-export');
const { PERFORMANCE_PREROLL_SECONDS } = await import('$lib/audio/capture-window');
const { harmonicLockBandsFor } = await import('$lib/audio/harmonic-lock-bands');
const { INSTRUMENTS } = await import('$lib/types/instruments');

/** A held A3 at performance level from `from`, 60 fps, for `seconds`. */
function heldNote(from: number, seconds: number): PitchReading[] {
	return Array.from({ length: Math.round(seconds * 60) }, (_, i) => ({
		midi: 57,
		midiFloat: 57,
		cents: 0,
		clarity: 0.95,
		time: from + i / 60,
		frequency: 220,
		rms: 0.1
	}));
}

const WEAK: PitchReading = {
	midi: 60, midiFloat: 60, cents: 0, clarity: 0.6, time: 2.3, frequency: 261.63, rms: 0.05
};

/** A 4 s blob whose note enters 2 s in — an armed ear-training lead-in. */
function rawReplay(): ReplayResult {
	return { readings: heldNote(2, 1), weakReadings: [WEAK], onsets: [2], notches: [], duration: 4, sampleRate: 44100 };
}

function record(md: Partial<RecordingMetadata>): RecordingRecord {
	return {
		sessionId: 's',
		timestamp: 0,
		blob: new Blob([]),
		metadata: {
			phraseId: 'p',
			phraseName: 'P',
			source: 'ear-training',
			tempo: 120,
			key: 'C',
			swing: 0.5,
			score: null,
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			...md
		}
	} as RecordingRecord;
}

const bleedArg = () => vi.mocked(segmenter.findReArticulations).mock.calls[0][2];

beforeEach(() => {
	vi.mocked(segmenter.findReArticulations).mockClear();
	vi.mocked(segmenter.getMetronomeBleedOnsets).mockClear();
	vi.mocked(segmenter.segmentNotes).mockClear();
	decodeRecordingBlob.mockReset().mockResolvedValue({ sampleRate: 48000, getChannelData: () => new Float32Array([0.25]) });
	replaySamples.mockImplementation(async (_, sampleRate) => ({ ...rawReplay(), sampleRate }));
});

describe('replayRecording', () => {
	it('trims an ear-training take and builds the click grid in the trimmed frame (stored stamp + trim)', async () => {
		const result = await replayRecording(record({ metronomeEnabled: true, transportSeconds: 10 }));
		const trim = 2 - PERFORMANCE_PREROLL_SECONDS;
		expect(result.trimOffset).toBeCloseTo(trim, 9);
		expect(result.readings[0].time).toBeCloseTo(PERFORMANCE_PREROLL_SECONDS, 9);
		expect(result.duration).toBeCloseTo(4 - trim, 9);
		const [stamp, tempo, duration] = vi.mocked(segmenter.getMetronomeBleedOnsets).mock.calls[0];
		expect(stamp).toBeCloseTo(10 + trim, 9);
		expect(tempo).toBe(120);
		expect(duration).toBeCloseTo(4 - trim, 9);
		const grid = vi.mocked(segmenter.getMetronomeBleedOnsets).mock.results[0].value;
		expect(bleedArg()).toBe(grid);
		// …and the same evidence reaches the segmenter's attack-evidence merges.
		expect(vi.mocked(segmenter.segmentNotes).mock.calls[0][7]).toBe(grid);
	});

	it('scores against the stored backing onsets rather than the click grid when a band played', async () => {
		const backing = [0.5, 1.5];
		await replayRecording(
			record({ metronomeEnabled: true, transportSeconds: 10, backingBleedOnsets: backing })
		);
		expect(segmenter.getMetronomeBleedOnsets).not.toHaveBeenCalled();
		expect(bleedArg()).toBe(backing);
		expect(vi.mocked(segmenter.segmentNotes).mock.calls[0][7]).toBe(backing);
	});

	it('runs unsuppressed when nothing audible was playing', async () => {
		await replayRecording(record({ metronomeEnabled: false, transportSeconds: 10 }));
		expect(segmenter.getMetronomeBleedOnsets).not.toHaveBeenCalled();
		expect(bleedArg()).toBeUndefined();
	});

	it('cannot build a click grid without the transport stamp', async () => {
		await replayRecording(record({ metronomeEnabled: true }));
		expect(segmenter.getMetronomeBleedOnsets).not.toHaveBeenCalled();
		expect(bleedArg()).toBeUndefined();
	});

	it('replays a lick-practice take untrimmed, over its close path\'s duration', async () => {
		const result = await replayRecording(
			record({ source: 'lick-practice', metronomeEnabled: true, transportSeconds: 10 })
		);
		expect(result.trimOffset).toBe(0);
		expect(result.readings[0].time).toBe(2);
		expect(result.duration).toBeLessThan(4);
		expect(vi.mocked(segmenter.getMetronomeBleedOnsets).mock.calls[0][0]).toBe(10);
	});

	it('hands the weak readings to the segmenter, so a ghosted note can be carved', async () => {
		const result = await replayRecording(record({}));
		const weak = vi.mocked(segmenter.segmentNotes).mock.calls[0][9];
		expect(weak).toHaveLength(1);
		expect(weak![0].time).toBeCloseTo(2.3 - result.trimOffset, 9);
		expect(result.weakReadings).toBe(weak);
	});
});

it('replays the scoring WAV at its capture rate and exports the exact stored bytes', async () => {
	const take = record({ scoringAudio: 'microphone' });
	take.scoringBlob = new Blob([encodeWavMono16(new Float32Array([-0.5]), 44100)], { type: 'audio/wav' });
	const replay = await replayRecording(take, { sampleRate: 48000 } as AudioContext);
	expect(decodeRecordingBlob).not.toHaveBeenCalled();
	// An ear-training take, read at the frame phases its rescore voted over.
	expect(replaySamples).toHaveBeenLastCalledWith(new Float32Array([-0.5]), 44100, { lockBands: undefined, votePhases: 5 });
	expect(replay.sampleRate).toBe(44100);
	expect(replay.toWav()).toBe(take.scoringBlob);
});

it('replays a lick-practice take at one frame phase: its score was read from one stream of live frames', async () => {
	await replayRecording(record({ source: 'lick-practice' }));
	expect(vi.mocked(replaySamples).mock.lastCall![2]).toEqual({ lockBands: undefined, votePhases: 1 });
});

describe('the instrument a take is replayed as', () => {
	// The scoring path's detector read the take under its instrument's bands
	// (2026-12-16); a replay under another horn's can flag, and fold, other frames.
	/** The options the last replay was given. */
	const lastBands = () => replaySamples.mock.lastCall![2]!;

	it('uses the bands of the instrument stored with the take, not the selected one', async () => {
		await replayRecording(record({ instrumentId: 'soprano-sax' }), undefined, 'tenor-sax');
		expect(lastBands().lockBands).toEqual(harmonicLockBandsFor(INSTRUMENTS['soprano-sax']));
		expect(lastBands().lockBands).not.toEqual(harmonicLockBandsFor(INSTRUMENTS['tenor-sax']));
	});

	it('uses the selected instrument\'s bands for a take that stored none', async () => {
		const replay = await replayRecording(record({}), undefined, 'alto-sax');
		expect(replay.instrument).toMatchObject({ id: 'alto-sax', source: 'selected' });
		expect(lastBands().lockBands).toEqual(harmonicLockBandsFor(INSTRUMENTS['alto-sax']));
	});

	it('uses the detector\'s default bands when no instrument is known at all', async () => {
		await replayRecording(record({}));
		expect(lastBands().lockBands).toBeUndefined();
	});
});

it('uses one decode for both halves of a historical scoring export', async () => {
	const legacy = record({});
	const replay = await replayRecording(legacy);
	const wav = new DataView(await replay.toWav().arrayBuffer());
	expect(decodeRecordingBlob).toHaveBeenCalledExactlyOnceWith(legacy.blob, undefined);
	expect(wav.getUint32(24, true)).toBe(replay.sampleRate);
	expect(wav.getInt16(44, true)).toBe(Math.trunc(0.25 * 32767));
});

it('never silently scores the listening mix when new microphone audio is missing', async () => {
	await expect(replayRecording(record({ scoringAudio: 'unavailable' }))).rejects.toThrow('playback only');
	await expect(replayRecording(record({ scoringAudio: 'microphone' }))).rejects.toThrow('playback only');
});
