/**
 * Read a take and score it: the one place the sequence is written.
 *
 * A capture (the detector's readings, the attack detector's onsets and, for
 * a replay of the samples, its notches and the other frame phases) becomes
 * notes in three steps: put it in the frame its practice mode scores in,
 * find the bleed evidence for that frame, segment. Scoring adds two: drop
 * what the backing played, and score against the phrase.
 *
 * The Ear Training page wrote this out twice, once for the live frames and
 * once for the replay of the recording, and /diagnostics wrote its first
 * three steps a third time. All three call here (2026-12-21). So does the
 * worker that reads a take while it is played (take-reader-core.ts).
 *
 * Not for the corpus tests' helpers: an export's `context.transportSeconds`
 * already holds the trim, and the stamp taken here is the raw one, to which
 * the trim is added.
 */

import type { Phrase } from '$lib/types/music';
import type { InstrumentConfig } from '$lib/types/instruments';
import { runScorePipeline, type ScorePipelineResult } from '$lib/scoring/score-pipeline';
import { resolveBleedEvidence } from './bleed-evidence';
import { filterBleed } from './bleed-filter';
import { diagnosticsReplayFrame, type TrimmedCapture } from './capture-window';
import { segmentPerformance } from './segment-performance';
import type { BackingTrackSchedule } from './backing-track-schedule';
import type { StretchNotch } from './level-notch';
import type { PitchReading, ReadingStream } from './pitch-frame';

/** What was heard of a take, on one clock that starts at the capture's first sample. */
export interface TakeCapture {
	readings: PitchReading[];
	weakReadings: PitchReading[];
	/** The attack detector's onsets. */
	onsets: number[];
	duration: number;
	/** Notches read from the samples (a replay has them, live frames do not). */
	notches?: StretchNotch[];
	/** The take at the other frame phases (`ReplayOptions.votePhases`). */
	alternates?: ReadingStream[];
}

export interface TakeReadContext {
	/**
	 * Which frame the take is read in (`diagnosticsReplayFrame`): Ear Training
	 * trims the armed lead-in, Lick Practice reads its window through its last
	 * reading, anything else is read as captured.
	 */
	source: string | null | undefined;
	/** Transport clock at the capture's first sample; null when the take stored none. */
	transportSeconds: number | null;
	tempo: number;
	/**
	 * A saved take's own recording-relative bleed onsets
	 * (`RecordingMetadata.backingBleedOnsets`). Used as given, ahead of every
	 * other source.
	 */
	savedBleedOnsets?: number[] | null;
	/** The backing scheduled under the take, when there was one. */
	schedule?: BackingTrackSchedule | null;
	/** Whether the schedule is the evidence (bleed-evidence.ts). */
	backingTrackEnabled?: boolean;
	metronomeEnabled?: boolean;
	metronomeDenominator?: number;
	metronomeGridOriginSeconds?: number;
	/** The player's instrument, on the paths that score: notes under its floor are dropped (playable-range.ts). */
	instrument?: Pick<InstrumentConfig, 'concertRangeLow' | 'mechanicalFloor'>;
}

type Segmented = ReturnType<typeof segmentPerformance>;

export interface TakeReading extends Segmented {
	/** The capture in the frame it was segmented in. */
	frame: TrimmedCapture;
	/** The bleed evidence the segmenter was given, on the frame's clock. */
	bleedOnsets: number[] | undefined;
	/** Transport clock at the frame's first sample; null when the take stored none. */
	transportSeconds: number | null;
}

/**
 * The bleed evidence for a frame. A saved take's own onsets first; else what
 * `resolveBleedEvidence` finds from the schedule or the click grid, at the
 * frame's own transport time; nothing without a transport stamp.
 */
function takeEvidence(context: TakeReadContext, frame: TrimmedCapture): number[] | undefined {
	if (context.savedBleedOnsets != null) return context.savedBleedOnsets;
	if (context.transportSeconds == null) return undefined;
	return resolveBleedEvidence({
		schedule: context.schedule ?? null,
		backingTrackEnabled: context.backingTrackEnabled ?? false,
		metronomeEnabled: context.metronomeEnabled ?? false,
		recordingTransportSeconds: context.transportSeconds + frame.offset,
		tempo: context.tempo,
		metronomeDenominator: context.metronomeDenominator,
		metronomeGridOriginSeconds: context.metronomeGridOriginSeconds,
		recordingDuration: frame.duration
	});
}

/** Frame the capture, find its bleed evidence, segment it. */
export function readTake(capture: TakeCapture, context: TakeReadContext): TakeReading {
	const frame = diagnosticsReplayFrame(context.source, capture);
	const bleedOnsets = takeEvidence(context, frame);
	const segmented = segmentPerformance({
		readings: frame.readings,
		duration: frame.duration,
		workletOnsets: frame.workletOnsets,
		bleedOnsets,
		weakReadings: frame.weakReadings,
		instrument: context.instrument,
		notches: frame.notches,
		alternates: frame.alternates
	});
	return {
		...segmented,
		frame,
		bleedOnsets,
		transportSeconds: context.transportSeconds == null ? null : context.transportSeconds + frame.offset
	};
}

export interface TakeScoreContext extends TakeReadContext {
	phrase: Phrase;
	swing: number;
	transportSeconds: number;
}

/**
 * Score a reading: drop what the backing schedule played, then score the
 * notes against the phrase, with the audio check read on the stream the
 * notes came from.
 */
export function scoreTakeReading(read: TakeReading, context: TakeScoreContext): ScorePipelineResult {
	const transportSeconds = read.transportSeconds ?? context.transportSeconds;
	const bleedResult = context.schedule ? filterBleed(read.detected, context.schedule, transportSeconds) : null;
	return runScorePipeline({
		detected: read.detected,
		phrase: context.phrase,
		tempo: context.tempo,
		transportSeconds,
		swing: context.swing,
		bleedResult,
		readings: read.readings
	});
}

/** `readTake`, then `scoreTakeReading`. */
export function scoreTake(capture: TakeCapture, context: TakeScoreContext): TakeReading & { result: ScorePipelineResult } {
	const read = readTake(capture, context);
	return { ...read, result: scoreTakeReading(read, context) };
}
