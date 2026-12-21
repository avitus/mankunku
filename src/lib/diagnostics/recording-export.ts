/**
 * The diagnostic export of a saved recording — ONE builder for every surface
 * that hands a take to a scoring investigation: /diagnostics' "Download
 * diagnostics" + "Download WAV" buttons and the admin "Flag Scoring Error"
 * button on /progress. The pair it produces, `<date>-<slug>.json` and
 * `<date>-<slug>.wav`, drops straight into `tests/fixtures/recordings/` and is
 * what `tests/integration/pitch-replay.test.ts` replays; keeping the two
 * surfaces on this module is what keeps their files interchangeable.
 *
 * Everything here is browser-side except the three pure functions
 * (`encodeWavMono16`, `fixtureBaseName`, `buildDiagnosticsPayload`), which
 * are unit-tested in Node.
 */

import { decodeWavMono16, encodeWavMono16 } from '$lib/audio/wav';
import type { ScoreTiming } from '$lib/audio/score-timing';
export { encodeWavMono16 } from '$lib/audio/wav';
import { decodeRecordingBlob, replaySamples } from '$lib/audio/replay';
import { REPLAY_VOTE_PHASES } from '$lib/audio/phase-vote';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { getMetronomeBleedOnsets } from '$lib/audio/note-segmenter';
import { diagnosticsReplayFrame } from '$lib/audio/capture-window';
import {
	describeCaptureAlignment,
	type CaptureAlignment,
	type CaptureTiming
} from '$lib/audio/capture-timing';
import type { PitchReading } from '$lib/audio/pitch-frame';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { INSTRUMENTS, isInstrumentId, type InstrumentConfig, type InstrumentId } from '$lib/types/instruments';
import type { DetectedNote } from '$lib/types/audio';
import type { Phrase } from '$lib/types/music';
import type { Score, BleedFilterLog } from '$lib/types/scoring';
import type { BackingTrackLog } from '$lib/audio/backing-track';
import type { RecordingMetadata, RecordingRecord, RecordingSummary } from '$lib/persistence/audio-store';

/** A saved recording replayed through the current detector in its own scoring frame. */
export interface RecordingReplay {
	readings: PitchReading[];
	/** Sub-threshold frames, same (trimmed) frame as `readings`. */
	weakReadings: PitchReading[];
	/** Raw worklet onsets, in the replay frame. */
	onsets: number[];
	/** Base + re-articulation onsets the segmenter was handed. */
	resolvedOnsets: number[];
	segmented: DetectedNote[];
	/** The duration the take's own scoring path segmented over. */
	duration: number;
	sampleRate: number;
	/**
	 * Lead-in `trimToPerformance` removed from the decoded blob — ear training
	 * only; 0 for every other source (`diagnosticsReplayFrame`). Everything
	 * else on this object is in the replay frame; the blob and the WAV are not,
	 * so anything correlating the two needs this.
	 */
	trimOffset: number;
	/**
	 * Where the blob's first sample sits on the audio clock, measured from the
	 * take's saved capture timing against the UNTRIMMED replay. Null on takes
	 * recorded before 2026-09-17, which carry no capture timing.
	 */
	alignment: CaptureAlignment | null;
	/**
	 * The instrument whose harmonic-lock bands this replay used; null when none
	 * was known. An export names this one, whatever is selected by then.
	 */
	instrument: PlayedInstrument | null;
}

/** What an admin reported when flagging a take as mis-scored. */
export interface ScoringFlag {
	/** What they heard go wrong, in their words. */
	note: string;
	/** ISO instant of the flag. */
	flaggedAt: string;
}

export interface DiagnosticsExportOptions {
	/**
	 * A label for the selected instrument, used only when the replay knew none
	 * (`RecordingReplay.instrument`) and marked `instrumentSource: 'selected'`.
	 */
	instrument: { id: string; name: string; key: string };
	/**
	 * The phrase the session actually played — notes, key, harmony — so a take
	 * on a user-written lick (which lives in no data file) can be rescored
	 * offline. /diagnostics has no phrase to hand and leaves it null.
	 */
	phrase?: Phrase | null;
	/** Present only on an export made by the "Flag Scoring Error" button. */
	flag?: ScoringFlag | null;
}

/**
 * Self-contained JSON snapshot for bug reports. Captures everything an
 * algorithm-side investigation needs without re-running pitch detection:
 * raw worklet onsets, resolved onsets, every pitch reading, the current
 * segmenter output, and the saved-at-record-time detection / score.
 */
export interface DiagnosticsExport {
	version: 1;
	exportedAt: string;
	recording: { sessionId: string; timestamp: number; date: string };
	context: {
		phraseId: string | null;
		phraseName: string | null;
		source: 'ear-training' | 'lick-practice' | null;
		scoringAudio: 'microphone' | 'mixed-legacy';
		instrument: { id: string; name: string; key: string };
		/**
		 * `recording`: stored with the take. `selected`: the take stored none
		 * (saved before 2026-12-16) and this is the instrument selected when it
		 * was replayed, which may not be the one that played it. Absent on
		 * exports made before that date, which are all `selected`.
		 */
		instrumentSource?: 'recording' | 'selected';
		concertKey: string | null;
		tempo: number | null;
		swing: number | null;
		backingTrackUsed: boolean;
		speakerReduction?: RecordingMetadata['speakerReduction'];
		metronomeEnabled: boolean | null;
		metronomeDenominator?: number;
		/** Transport seconds at a known click downbeat after a meter or tempo change. */
		metronomeGridOriginSeconds?: number;
		transportSeconds: number | null;
		backingBleedOnsets: number[] | null;
	};
	audio: { duration: number; sampleRate: number; captureTrimSeconds: number };
	detection: {
		rawWorkletOnsets: number[];
		resolvedOnsets: number[];
		segmentedNotes: DetectedNote[];
		readings: PitchReading[];
		weakReadings: PitchReading[];
	};
	scoring: { savedDetectedNotes: DetectedNote[] | null; savedScore: Score | null };
	bleedFilterLog: BleedFilterLog | null;
	backingTrackLog: BackingTrackLog | null;
	captureTiming: CaptureTiming | null;
	captureAlignment: CaptureAlignment | null;
	/** How long each step from the take's end to its score took (score-timing.ts); null on takes before 2026-12-21. */
	scoreTiming: ScoreTiming | null;
	phrase: Phrase | null;
	flag: ScoringFlag | null;
}

/**
 * `<YYYY-MM-DD>-<slug>` — the corpus's name for a take (UTC date of the
 * recording, the phrase name slugged and capped), without an extension.
 */
export function fixtureBaseName(timestamp: number, phraseName: string | null | undefined): string {
	const date = new Date(timestamp).toISOString().slice(0, 10);
	const slug =
		(phraseName ?? 'recording')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/(^-|-$)/g, '')
			.slice(0, 32) || 'recording';
	return `${date}-${slug}`;
}

/** Select the scoring source, retaining mixed-only replay for historical takes. */
export function scoringRecordingBlob(full: RecordingRecord): Blob {
	if (full.scoringBlob?.size) return full.scoringBlob;
	if (full.metadata?.scoringAudio) {
		throw new Error('Microphone scoring audio is unavailable for this take. The saved mix is for playback only.');
	}
	return full.blob;
}

/** Keep microphone fixtures at capture rate. Historical listening mixes need one codec decode. */
export async function loadScoringAudio(full: RecordingRecord, ctx?: BaseAudioContext) {
	const blob = scoringRecordingBlob(full);
	if (blob === full.scoringBlob) {
		return { ...decodeWavMono16(await blob.arrayBuffer()), toWav: () => blob };
	}
	const buffer = await decodeRecordingBlob(blob, ctx);
	const samples = buffer.getChannelData(0);
	const sampleRate = buffer.sampleRate;
	return { samples, sampleRate, toWav: () => new Blob([encodeWavMono16(samples, sampleRate)], { type: 'audio/wav' }) };
}

/** An instrument the app knows, and whether the take stored it or the selection supplied it. */
export interface PlayedInstrument {
	id: InstrumentId;
	config: InstrumentConfig;
	source: 'recording' | 'selected';
}

/**
 * The instrument a saved take belongs to: the one stored with it, else the
 * one selected now (`selectedId`), for takes saved before 2026-12-16. The ONE
 * resolver behind both the replay's harmonic-lock bands and the instrument an
 * export names, so the two cannot disagree. Null when neither is an
 * instrument the app knows.
 */
export function recordingInstrument(
	metadata: Pick<RecordingMetadata, 'instrumentId'> | null | undefined,
	selectedId: string | undefined
): PlayedInstrument | null {
	const stored: string | undefined = metadata?.instrumentId;
	if (stored !== undefined && isInstrumentId(stored)) {
		return { id: stored, config: INSTRUMENTS[stored], source: 'recording' };
	}
	if (selectedId !== undefined && isInstrumentId(selectedId)) {
		return { id: selectedId, config: INSTRUMENTS[selectedId], source: 'selected' };
	}
	return null;
}

/**
 * Replay a saved recording's blob through the current detector and
 * segmenter, framed and bleed-matched the way its own scoring path did, weak
 * readings included. One difference is on purpose: a note under the
 * instrument's floor stays in this list as evidence, where the scorer drops
 * it. The notes that were scored are the export's `savedDetectedNotes`. `ctx` is the shared AudioContext when the app has one;
 * otherwise the replay decodes through a context of its own.
 * `selectedInstrumentId` is the instrument selected now, used only for a take
 * that stored none.
 */
export async function replayRecording(
	full: RecordingRecord,
	ctx?: BaseAudioContext,
	selectedInstrumentId?: string
): Promise<RecordingReplay & { toWav(): Blob }> {
	const audio = await loadScoringAudio(full, ctx);
	// The take's own instrument's bands, as the scoring path's detector had
	// them; the detector's defaults when no instrument is known.
	const instrument = recordingInstrument(full.metadata, selectedInstrumentId);
	const lockBands = instrument ? harmonicLockBandsFor(instrument.config) : undefined;
	// An ear-training take is rescored from several frame phases
	// (phase-vote.ts); the replay reads the same ones.
	const raw = await replaySamples(audio.samples, audio.sampleRate, {
		lockBands,
		votePhases: full.metadata?.source === 'ear-training' ? REPLAY_VOTE_PHASES : 1
	});
	// Measured on the untrimmed replay: the live readings are stamped from the
	// arm instant, the replay from the blob's first sample.
	const timing = full.metadata?.captureTiming;
	const alignment =
		timing && full.metadata
			? describeCaptureAlignment(timing, raw.readings, 4096 / raw.sampleRate, full.metadata.tempo)
			: null;
	// Replay in the frame the recording's own scoring path used: ear training
	// trims the armed lead-in and segments over the blob, lick practice
	// segments its window untrimmed, through its last reading.
	// `metadata.transportSeconds` always describes the blob's first sample,
	// hence the offset is added back on top of it.
	const trimmed = diagnosticsReplayFrame(full.metadata?.source, raw);
	const { workletOnsets: onsets, duration, notches } = trimmed;
	// Reconstruct the bleed evidence the app scored against. Backing
	// recordings store their transient onsets directly (the metronome is
	// count-in only when backing plays, so the click grid would be false
	// evidence); older/metronome-only recordings reconstruct the click grid.
	// Without either, the segmenter runs unsuppressed and the replay can
	// disagree with the saved result — a phantom split on a click, most
	// often — which is exactly backwards for a debugging tool.
	const bleedOnsets =
		full.metadata?.backingBleedOnsets ??
		(full.metadata?.metronomeEnabled && full.metadata.transportSeconds != null
			? getMetronomeBleedOnsets(
					full.metadata.transportSeconds + trimmed.offset,
					full.metadata.tempo,
					duration,
					full.metadata.metronomeDenominator,
					full.metadata.metronomeGridOriginSeconds
				)
			: undefined);
	// `readings` and `weakReadings` are the stream the notes were read from:
	// the first, unless the vote across phases picked another.
	const { detected: segmented, resolvedOnsets, readings, weakReadings } = segmentPerformance({
		readings: trimmed.readings, duration, workletOnsets: onsets, bleedOnsets,
		weakReadings: trimmed.weakReadings, notches, alternates: trimmed.alternates
	});
	return {
		readings,
		weakReadings,
		onsets,
		resolvedOnsets,
		segmented,
		duration,
		sampleRate: raw.sampleRate,
		toWav: audio.toWav,
		trimOffset: trimmed.offset,
		alignment,
		instrument
	};
}

/** Build the JSON export of a replayed recording. */
export function buildDiagnosticsPayload(
	rec: RecordingSummary,
	replay: RecordingReplay,
	opts: DiagnosticsExportOptions
): DiagnosticsExport {
	const md = rec.metadata;
	const played = replay.instrument;
	return {
		version: 1,
		exportedAt: new Date().toISOString(),
		recording: {
			sessionId: rec.sessionId,
			timestamp: rec.timestamp,
			date: new Date(rec.timestamp).toISOString()
		},
		context: {
			phraseId: md?.phraseId ?? null,
			phraseName: md?.phraseName ?? null,
			source: md?.source ?? null,
			scoringAudio: md?.scoringAudio === 'microphone' ? 'microphone' : 'mixed-legacy',
			instrument: played
				? { id: played.id, name: played.config.name, key: played.config.key }
				: { ...opts.instrument },
			instrumentSource: played?.source ?? 'selected',
			concertKey: md?.key ?? null,
			tempo: md?.tempo ?? null,
			swing: md?.swing ?? null,
			// Lick practice saves per-window backing evidence instead of the full session log.
			backingTrackUsed: md?.backingTrackLog != null || md?.backingBleedOnsets != null,
			speakerReduction: md?.speakerReduction,
			// Needed to reconstruct the metronome click grid offline — half of
			// these investigations turn on whether a candidate onset sits under
			// a click. Null on pre-2026-08-01 captures.
			metronomeEnabled: md?.metronomeEnabled ?? null,
			...(md?.metronomeGridOriginSeconds != null ? { metronomeGridOriginSeconds: md.metronomeGridOriginSeconds } : {}),
			...(md?.metronomeDenominator ? { metronomeDenominator: md.metronomeDenominator } : {}),
			// Replay frame, matching `detection` below — the stored metadata
			// value describes the blob's first sample, so the lead-in this
			// replay discarded (if any) is added back on. Consumers hand this
			// straight to getMetronomeBleedOnsets.
			transportSeconds: md?.transportSeconds != null ? md.transportSeconds + replay.trimOffset : null,
			// Recording-relative backing onsets — the bleed evidence the live
			// path segmented with when backing was the time source.
			backingBleedOnsets: md?.backingBleedOnsets ?? null
		},
		audio: {
			// The duration the flow segmented over — for lick practice the
			// window through its last reading, not the WAV's length.
			duration: replay.duration,
			sampleRate: replay.sampleRate,
			// Seconds `trimToPerformance` dropped off the front. The sibling
			// .wav is the UNTRIMMED blob, so a test replaying an ear-training
			// take has to trim before its timeline matches `detection`. Always
			// 0 for sources whose scoring path does not trim (lick practice),
			// and for ear-training takes captured before it pre-armed its mic.
			captureTrimSeconds: replay.trimOffset
		},
		detection: {
			rawWorkletOnsets: replay.onsets,
			resolvedOnsets: replay.resolvedOnsets,
			segmentedNotes: replay.segmented,
			readings: replay.readings,
			// Sub-threshold frames — the ghost-note pass's evidence. Absent from
			// exports made before 2026-09-16.
			weakReadings: replay.weakReadings
		},
		scoring: {
			savedDetectedNotes: md?.detectedNotes ?? null,
			savedScore: md?.score ?? null
		},
		bleedFilterLog: md?.bleedFilterLog ?? null,
		backingTrackLog: md?.backingTrackLog ?? null,
		// Where the blob's first sample sits on the audio clock
		// (capture-timing.ts): the saved clocks and live readings, and what the
		// replay measured from them. Null on takes recorded before 2026-09-17.
		captureTiming: md?.captureTiming ?? null,
		captureAlignment: replay.alignment,
		scoreTiming: md?.scoreTiming ?? null,
		phrase: opts.phrase ?? null,
		flag: opts.flag ?? null
	};
}

/**
 * Hand the browser a file to save. Resolves once the click has had a task to
 * itself: WebKit starts a download asynchronously, and a second anchor click
 * (or a revoke) in the same task cancelled the first, so Safari's Flag
 * Scoring Error delivered one file of its pair. The URL is revoked later for
 * the same reason.
 */
export async function triggerDownload(blob: Blob, filename: string): Promise<void> {
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
	await new Promise((resolve) => setTimeout(resolve, 250));
}
