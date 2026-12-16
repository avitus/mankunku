/**
 * Persistence helper for lick-practice diagnostic recordings.
 *
 * Each per-key recording window in a lick-practice session is captured as
 * its own entry in the shared recordings IndexedDB store, with
 * `source: 'lick-practice'` so the /diagnostics page can surface and filter
 * on them alongside ear-training captures.
 *
 * The ear-training path composes this metadata inline in the practice page.
 * Lick practice has one more opportunity to get it wrong (multiple windows
 * per session, each with its own phrase/key), so we funnel through this
 * helper to keep the metadata shape consistent.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase/types';
import type { Phrase } from '$lib/types/music';
import type { DetectedNote } from '$lib/types/audio';
import type { Score, BleedFilterLog } from '$lib/types/scoring';
import type { BackingTrackLog } from '$lib/audio/backing-track';
import type { CaptureTiming } from '$lib/audio/capture-timing';
import { saveRecording, type RecordingMetadata } from './audio-store';

export interface SaveLickPracticeRecordingInput {
	/** Unique session/window ID — one per recording window within a session. */
	sessionId: string;
	/** Captured audio for this window (empty blob is tolerated by saveRecording). */
	blob: Blob;
	/** Microphone-only WAV for diagnostic replay of the live mic score. */
	scoringBlob?: Blob;
	/** The per-key phrase used to score this window. */
	phrase: Phrase;
	/** The instrument the window was played on (see RecordingMetadata). */
	instrumentId?: RecordingMetadata['instrumentId'];
	tempo: number;
	swing: number;
	score: Score | null;
	detectedNotes: DetectedNote[];
	backingTrackLog: BackingTrackLog | null;
	bleedFilterLog: BleedFilterLog | null;
	/** Transport clock at the first sample of `blob`. */
	transportSeconds: number;
	/** Whether the metronome was audible during this window. */
	metronomeEnabled: boolean;
	metronomeGridOriginSeconds?: number;
	/** Recording-relative backing transient onsets (see RecordingMetadata). */
	backingBleedOnsets?: number[];
	speakerReduction?: RecordingMetadata['speakerReduction'];
	/** Clock evidence for the window's recording (see RecordingMetadata). */
	captureTiming?: CaptureTiming;
	/** Optional Supabase client for cloud sync. */
	supabase?: SupabaseClient<Database>;
	/** Authenticated user ID, paired with `supabase`. */
	userId?: string;
}

/**
 * Persist a lick-practice key-recording window to IndexedDB (and cloud if
 * authenticated). Always tags the metadata with `source: 'lick-practice'`.
 */
export async function saveLickPracticeRecording(
	input: SaveLickPracticeRecordingInput
): Promise<void> {
	const metadata: RecordingMetadata = {
		reference: { notes: input.phrase.notes, timeSignature: input.phrase.timeSignature },
		scoringAudio: input.scoringBlob ? 'microphone' : 'unavailable',
		phraseId: input.phrase.id,
		phraseName: input.phrase.name ?? input.phrase.id,
		source: 'lick-practice',
		instrumentId: input.instrumentId,
		tempo: input.tempo,
		key: input.phrase.key,
		swing: input.swing,
		score: input.score,
		detectedNotes: input.detectedNotes,
		backingTrackLog: input.backingTrackLog,
		bleedFilterLog: input.bleedFilterLog,
		transportSeconds: input.transportSeconds,
		metronomeEnabled: input.metronomeEnabled,
		metronomeDenominator: input.phrase.timeSignature[1],
		metronomeGridOriginSeconds: input.metronomeGridOriginSeconds,
		backingBleedOnsets: input.backingBleedOnsets,
		speakerReduction: input.speakerReduction,
		captureTiming: input.captureTiming
	};
	await saveRecording(input.sessionId, input.blob, {
		metadata,
		scoringBlob: input.scoringBlob,
		supabase: input.supabase,
		userId: input.userId
	});
}
