/**
 * What happens to an Ear Training take after it ends: its recordings are
 * collected and saved, the microphone audio is replayed for the score the
 * player sees, and that score is written over the provisional one.
 *
 * The page hands over the take and the handful of things only it can do
 * (show a score, write to its stores); the order they happen in lives here,
 * where it can be tested without a browser.
 *
 * Two rules the order must keep:
 *   - A take whose listening mix came back empty, or that has no session
 *     row, shows the live score and saves nothing.
 *   - Once a score is on screen nothing that fails afterwards may put the
 *     live score back.
 */

import type { DetectedNote } from '$lib/types/audio';
import type { BleedFilterLog, Score } from '$lib/types/scoring';
import type { RecordingMetadata } from '$lib/persistence/audio-store';
import type { RecordedAudio } from './recorder';
import type { ScoreTimer } from './score-timing';

/** What the replay of a take's microphone audio came to. */
export interface TakeOutcome {
	/** Null when the replay read nothing: the live score stands. */
	score: Score | null;
	/** The notes the score was given for. */
	notes: DetectedNote[];
	bleedLog: BleedFilterLog | null;
	/** Recording-relative backing onsets, saved so /diagnostics replays with the same evidence. */
	backingBleedOnsets?: number[];
}

export interface TakeFinish {
	/** Both recordings, once stopped. */
	stopped: Promise<RecordedAudio>;
	/** The session row the live score was recorded under; none means nothing is saved. */
	sessionId: string | undefined;
	/** The take as the live pass left it; `scoringAudio` is filled in here. */
	metadata: RecordingMetadata;
	/** Replay the microphone audio and score it. Null or a rejection leaves the live score. */
	analyse(audio: RecordedAudio): Promise<TakeOutcome | null>;
	save(blob: Blob, scoringBlob: Blob | undefined, metadata: RecordingMetadata): Promise<void>;
	updateMetadata(metadata: RecordingMetadata): Promise<void>;
	/** The final score: session state and the screen. The page ignores a stale take here. */
	onScore(outcome: TakeOutcome & { score: Score }): void;
	/** No final score: show the live one. */
	onLive(): void;
	/** Correct the session row. Keyed by its id, so never ignored for a stale take. */
	persistScore(score: Score): void;
	timer: ScoreTimer;
}

/** Run a finished take through to its score and its saved record. Never rejects. */
export async function finishTake(take: TakeFinish): Promise<void> {
	const { timer } = take;
	let shown = false;
	/** Show the live score, once, unless a final score is already up. */
	const showLive = () => {
		if (shown) return;
		shown = true;
		take.onLive();
		timer.mark('scoreShown');
		timer.set({ shown: 'live' });
	};
	try {
		const audio = await take.stopped;
		timer.mark('recordersStopped');
		if (!(audio.blob.size > 0 && take.sessionId)) {
			showLive();
			return;
		}
		const metadata: RecordingMetadata = { ...take.metadata, scoringAudio: audio.scoringBlob ? 'microphone' : 'unavailable' };
		await take.save(audio.blob, audio.scoringBlob ?? undefined, metadata);
		timer.mark('saved');

		let outcome: TakeOutcome | null = null;
		if (audio.scoringBlob) {
			timer.mark('analysisStarted');
			try {
				outcome = await take.analyse(audio);
			} catch (err) {
				console.warn('post-hoc rescore failed', err);
			}
			timer.mark('analysisDone');
		}

		if (outcome?.score) {
			shown = true;
			take.onScore({ ...outcome, score: outcome.score });
			timer.mark('scoreShown');
			timer.set({ shown: 'replay' });
			// Past this point the score is on screen: a failure to persist it
			// must not read as "no score" and bring the live one back.
			try {
				take.persistScore(outcome.score);
				await take.updateMetadata({
					...metadata,
					score: outcome.score,
					scoreSource: 'replay',
					detectedNotes: outcome.notes,
					bleedFilterLog: outcome.bleedLog,
					backingBleedOnsets: outcome.backingBleedOnsets,
					scoreTiming: timer.timing()
				});
			} catch (err) {
				console.warn('post-rescore persistence failed', err);
			}
			return;
		}

		showLive();
		// A replay that read nothing still knows the take's bleed evidence.
		await take
			.updateMetadata({
				...metadata,
				...(outcome ? { backingBleedOnsets: outcome.backingBleedOnsets } : {}),
				scoreTiming: timer.timing()
			})
			.catch((err) => console.warn('take timing not saved', err));
	} catch (err) {
		console.error(err);
		showLive();
	}
}
