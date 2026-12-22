import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { replaySamples, type ReplayResult } from '$lib/audio/replay';
import { readTake, scoreTake, scoreTakeReading, type TakeCapture, type TakeScoreContext } from '$lib/audio/take-score';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { diagnosticsReplayFrame, durationThroughLastReading, trimToPerformance, type TrimmedCapture } from '$lib/audio/capture-window';
import { resolveBleedEvidence } from '$lib/audio/bleed-evidence';
import { filterBleed } from '$lib/audio/bleed-filter';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';
import { buildSchedule, type BackingTrackSchedule } from '$lib/audio/backing-track-schedule';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { runScorePipeline, type ScorePipelineResult } from '$lib/scoring/score-pipeline';
import { INSTRUMENTS } from '$lib/types/instruments';
import type { Phrase } from '$lib/types/music';
import { loadWavFixture } from '../../helpers/audio-fixtures';

/**
 * `scoreTake` and `readTake` hold a sequence that three callers used to
 * write out by hand. Each test below writes one caller's sequence as it
 * stood on 2026-12-21 and asks for the same notes, evidence and score, on a
 * real take read at five frame phases.
 */
const NAME = '2026-12-18-step-up-blue';
const instrument = INSTRUMENTS['soprano-sax'];
/** Where the raw stamp put the capture's first sample: any value, the same on both sides. */
const TRANSPORT = 12.4;

let raw: ReplayResult;
let phrase: Phrase;
let tempo: number;
let swing: number;
/** A band under the whole take: bass on the take's own pitches, so the filter has something to weigh. */
let schedule: BackingTrackSchedule;

beforeAll(async () => {
	const wav = loadWavFixture(`recordings/${NAME}.wav`);
	const take = JSON.parse(readFileSync(new URL(`../../fixtures/recordings/${NAME}.json`, import.meta.url), 'utf8'));
	phrase = take.phrase;
	tempo = take.context.tempo;
	swing = take.context.swing;
	raw = await replaySamples(wav.channel, wav.sampleRate, { lockBands: harmonicLockBandsFor(instrument), votePhases: 5 });
	const ppq = 192;
	const beats = Array.from({ length: 48 }, (_, i) => i);
	schedule = buildSchedule(
		beats.map((b) => ({ time: String(b * ppq), midi: [51, 53, 55, 39][b % 4], duration: 0.5 })),
		beats.filter((b) => b % 2 === 0).map((b) => ({ time: String(b * ppq + 96), notes: [63, 65], duration: 0.3 })),
		beats.map((b) => ({ time: String(b * ppq + 64) })),
		0, ppq, tempo
	);
}, 60_000);

/** What `segmentPerformance` returns. */
type Segmented = ReturnType<typeof segmentPerformance>;

/** What a caller's hand-written sequence gave: the notes, the bleed evidence and the score. */
interface PageResult {
	detected: Segmented['detected'];
	bleedOnsets: number[] | undefined;
	result: ScorePipelineResult;
}

/** The page's replay rescore, as `rescoreFromBlob` wrote it. */
function pageRescore(sched: BackingTrackSchedule | null, metronomeEnabled: boolean): PageResult & { offset: number } {
	const trimmed = trimToPerformance(raw.readings, raw.onsets, raw.duration, undefined, raw.weakReadings, raw.notches, raw.alternates);
	const transportSeconds = TRANSPORT + trimmed.offset;
	const bleedOnsets = resolveBleedEvidence({
		schedule: sched,
		backingTrackEnabled: sched !== null,
		metronomeEnabled,
		recordingTransportSeconds: transportSeconds,
		tempo,
		metronomeGridOriginSeconds: undefined,
		metronomeDenominator: phrase.timeSignature[1],
		recordingDuration: trimmed.duration
	});
	const { detected, readings } = segmentPerformance({
		readings: trimmed.readings, duration: trimmed.duration, workletOnsets: trimmed.workletOnsets, bleedOnsets,
		weakReadings: trimmed.weakReadings, instrument, notches: trimmed.notches, alternates: trimmed.alternates
	});
	const bleedResult = sched ? filterBleed(detected, sched, transportSeconds) : null;
	return {
		detected, bleedOnsets, offset: trimmed.offset,
		result: runScorePipeline({ detected, phrase, tempo, transportSeconds, swing, bleedResult, readings })
	};
}

/** The page's live pass, as `finishRecording` wrote it. */
function pageLive(capture: TakeCapture, sched: BackingTrackSchedule | null, backingTrackEnabled: boolean, metronomeEnabled: boolean): PageResult {
	const trimmed = trimToPerformance(capture.readings, capture.onsets, capture.duration, undefined, capture.weakReadings);
	const transportSeconds = TRANSPORT + trimmed.offset;
	const bleedOnsets = resolveBleedEvidence({
		schedule: sched, backingTrackEnabled, metronomeEnabled, recordingTransportSeconds: transportSeconds, tempo,
		metronomeDenominator: phrase.timeSignature[1], recordingDuration: trimmed.duration
	});
	const { detected } = segmentPerformance({
		readings: trimmed.readings, duration: trimmed.duration, workletOnsets: trimmed.workletOnsets, bleedOnsets,
		weakReadings: trimmed.weakReadings, instrument
	});
	const bleedResult = sched ? filterBleed(detected, sched, transportSeconds) : null;
	return { detected, bleedOnsets, result: runScorePipeline({ detected, phrase, tempo, transportSeconds, swing, bleedResult, readings: trimmed.readings }) };
}

/** One stream, as the live detector hands it over. */
const liveCapture = (): TakeCapture => ({
	readings: raw.readings, weakReadings: raw.weakReadings, onsets: raw.onsets, duration: durationThroughLastReading(raw.readings)
});

/** What every Ear Training call passes: read after `beforeAll` has loaded the take. */
const context = (): Pick<TakeScoreContext, 'source' | 'phrase' | 'tempo' | 'swing' | 'transportSeconds' | 'metronomeDenominator' | 'instrument'> =>
	({ source: 'ear-training', phrase, tempo, swing, transportSeconds: TRANSPORT, metronomeDenominator: phrase.timeSignature[1], instrument });

describe('scoreTake: the replay rescore', () => {
	it('with a backing schedule: the schedule is the evidence and its notes are filtered', () => {
		const expected = pageRescore(schedule, true);
		const got = scoreTake(raw, { ...context(), schedule, backingTrackEnabled: true, metronomeEnabled: true });
		expect(expected.bleedOnsets!.length).toBeGreaterThan(0);
		expect(expected.result.bleedLog).not.toBeNull();
		expect(got.bleedOnsets).toEqual(expected.bleedOnsets);
		expect(got.detected).toEqual(expected.detected);
		expect(got.result).toEqual(expected.result);
		expect(got.transportSeconds).toBe(TRANSPORT + expected.offset);
		expect(got.frame.offset).toBe(expected.offset);
	});

	it('with no schedule and the click on: the click grid is the evidence, nothing is filtered', () => {
		const expected = pageRescore(null, true);
		const got = scoreTake(raw, { ...context(), schedule: null, backingTrackEnabled: false, metronomeEnabled: true });
		expect(expected.bleedOnsets).not.toEqual(pageRescore(schedule, true).bleedOnsets);
		expect(got.bleedOnsets).toEqual(expected.bleedOnsets);
		expect(got.detected).toEqual(expected.detected);
		expect(got.result).toEqual(expected.result);
		expect(got.result.bleedLog).toBeNull();
	});

	it('with neither: no evidence', () => {
		const expected = pageRescore(null, false);
		const got = scoreTake(raw, { ...context(), schedule: null, backingTrackEnabled: false, metronomeEnabled: false });
		expect(got.bleedOnsets).toBeUndefined();
		expect(got.detected).toEqual(expected.detected);
		expect(got.result).toEqual(expected.result);
	});

	it('scores the stream the vote chose: reading then scoring is the same as both at once', () => {
		const ctx = { ...context(), schedule, backingTrackEnabled: true, metronomeEnabled: false };
		const read = readTake(raw, ctx);
		expect(scoreTakeReading(read, ctx)).toEqual(scoreTake(raw, ctx).result);
	});
});

describe('scoreTake: the live pass', () => {
	it('one stream, the schedule as evidence', () => {
		const expected = pageLive(liveCapture(), schedule, true, true);
		const got = scoreTake(liveCapture(), { ...context(), schedule, backingTrackEnabled: true, metronomeEnabled: true });
		expect(got.bleedOnsets).toEqual(expected.bleedOnsets);
		expect(got.detected).toEqual(expected.detected);
		expect(got.result).toEqual(expected.result);
		expect(got.stream).toBe(0);
	});

	it('a schedule left over with the backing switched off: the click grid is the evidence and the schedule still filters', () => {
		// The live pass reads the setting, the rescore reads the schedule. Each caller keeps its own input.
		const expected = pageLive(liveCapture(), schedule, false, true);
		const got = scoreTake(liveCapture(), { ...context(), schedule, backingTrackEnabled: false, metronomeEnabled: true });
		expect(expected.bleedOnsets).toEqual(pageLive(liveCapture(), null, false, true).bleedOnsets);
		expect(got.bleedOnsets).toEqual(expected.bleedOnsets);
		expect(got.detected).toEqual(expected.detected);
		expect(got.result).toEqual(expected.result);
		expect(got.result.bleedLog).not.toBeNull();
	});
});

describe('readTake: a saved take replayed on /diagnostics', () => {
	/** `replayRecording`'s sequence as it stood. */
	function diagnostics(source: string, saved: number[] | undefined, metronomeEnabled: boolean, transportSeconds: number | null): { read: Segmented; bleedOnsets: number[] | undefined; frame: TrimmedCapture } {
		const frame = diagnosticsReplayFrame(source, raw);
		const bleedOnsets = saved ?? (metronomeEnabled && transportSeconds != null
			? getMetronomeBleedOnsets(transportSeconds + frame.offset, tempo, frame.duration, 4, undefined)
			: undefined);
		const read = segmentPerformance({
			readings: frame.readings, duration: frame.duration, workletOnsets: frame.workletOnsets, bleedOnsets,
			weakReadings: frame.weakReadings, notches: frame.notches, alternates: frame.alternates
		});
		return { read, bleedOnsets, frame };
	}

	it.each([
		['ear-training', [0.4, 1.0, 1.6, 2.2], false, TRANSPORT],
		['ear-training', undefined, true, TRANSPORT],
		['ear-training', undefined, true, null],
		['lick-practice', undefined, true, TRANSPORT],
		['lick-practice', [0.3, 0.9], false, null]
	] as const)('%s, saved onsets %j, click %s, stamp %s', (source, saved, metronomeEnabled, transportSeconds) => {
		const expected = diagnostics(source, saved ? [...saved] : undefined, metronomeEnabled, transportSeconds);
		const got = readTake(raw, {
			source, transportSeconds, tempo, savedBleedOnsets: saved ? [...saved] : undefined, metronomeEnabled, metronomeDenominator: 4
		});
		expect(got.bleedOnsets).toEqual(expected.bleedOnsets);
		expect(got.detected).toEqual(expected.read.detected);
		expect(got.resolvedOnsets).toEqual(expected.read.resolvedOnsets);
		expect(got.readings).toEqual(expected.read.readings);
		expect(got.frame).toEqual(expected.frame);
		// No instrument: nothing is dropped for being under the horn.
		expect(got.unplayable).toEqual([]);
	});
});
