/**
 * What happens to an Ear Training take after it ends: its recordings are
 * collected and saved, the microphone audio is replayed for the score the
 * player sees, and that score is written over the provisional one.
 *
 * The page hands over the take and the handful of things only it can do
 * (show a score, write to its stores); the order they happen in lives here,
 * where it can be tested without a browser.
 *
 * Three rules the order must keep:
 *   - A take whose listening mix came back empty, or that has no session
 *     row, shows the live score and saves nothing.
 *   - The score waits for nothing it does not need (2026-12-21). The replay
 *     starts as soon as the microphone audio is in hand, beside the
 *     MediaRecorder's stop and the save, where it used to queue behind
 *     both. The first rule is the one thing the score still waits on the
 *     listening mix for.
 *   - Once a score is on screen nothing that fails afterwards may put the
 *     live score back.
 */

import type { DetectedNote } from '$lib/types/audio';
import type { BleedFilterLog, Score } from '$lib/types/scoring';
import type { RecordingMetadata } from '$lib/persistence/audio-store';
import type { RecordedParts } from './recorder';
import type { ScoringAudio } from './scoring-capture';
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
	/** The two recordings, each as soon as it has stopped. */
	parts: RecordedParts;
	/** The session row the live score was recorded under; none means nothing is saved. */
	sessionId: string | undefined;
	/** The take as the live pass left it; `scoringAudio` is filled in here. */
	metadata: RecordingMetadata;
	/** Replay the microphone audio and score it. Null or a rejection leaves the live score. */
	analyse(audio: ScoringAudio): Promise<TakeOutcome | null>;
	save(blob: Blob, scoringBlob: Blob | undefined, metadata: RecordingMetadata): Promise<void>;
	updateMetadata(metadata: RecordingMetadata): Promise<void>;
	/**
	 * The final score: session state and the screen. The page ignores a stale
	 * take here, and says so: the answer is whether the score reached the screen.
	 */
	onScore(outcome: TakeOutcome & { score: Score }): boolean;
	/** No final score: show the live one. The answer is whether it reached the screen. */
	onLive(): boolean;
	/** Correct the session row. Keyed by its id, so never ignored for a stale take. */
	persistScore(score: Score): void;
	timer: ScoreTimer;
}

/** Run a finished take through to its score and its saved record. Never rejects. */
export async function finishTake(take: TakeFinish): Promise<void> {
	const { timer } = take;
	let shown = false;
	/**
	 * Show the live score, once, unless a final score is already up. The
	 * timing records a score as shown only when the page says it showed one:
	 * a take that had gone stale shows nothing.
	 */
	const showLive = () => {
		if (shown) return;
		shown = true;
		if (!take.onLive()) return;
		timer.mark('scoreShown');
		timer.set({ shown: 'live' });
	};
	// The replay needs the microphone audio and nothing else: start it the
	// moment that is in hand.
	const analysis: Promise<TakeOutcome | null> = take.parts.scoring
		.then((audio) => {
			if (!audio) return null;
			timer.mark('analysisStarted');
			return take.analyse(audio).finally(() => timer.mark('analysisDone'));
		})
		.catch((err) => {
			console.warn('post-hoc rescore failed', err);
			return null;
		});
	try {
		const [mix, audio] = await Promise.all([take.parts.playback, take.parts.scoring]);
		timer.mark('recordersStopped');
		if (!(mix.size > 0 && take.sessionId)) {
			showLive();
			return;
		}
		const metadata: RecordingMetadata = { ...take.metadata, scoringAudio: audio ? 'microphone' : 'unavailable' };
		// Beside the replay, not ahead of it. What is written after the replay
		// waits for the save: it corrects the saved record.
		const saved = take.save(mix, audio?.blob, metadata).then(() => timer.mark('saved'));
		saved.catch(() => { /* reported where it is awaited */ });

		const outcome = await analysis;
		if (outcome?.score) {
			shown = true;
			if (take.onScore({ ...outcome, score: outcome.score })) {
				timer.mark('scoreShown');
				timer.set({ shown: 'replay' });
			}
			// Past this point the take has its final score, on screen unless
			// the take had gone stale: a failure to persist it must not read
			// as "no score" and bring the live one back.
			try {
				take.persistScore(outcome.score);
				await saved;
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
		try {
			await saved;
			// A replay that read nothing still knows the take's bleed evidence.
			await take.updateMetadata({
				...metadata,
				...(outcome ? { backingBleedOnsets: outcome.backingBleedOnsets } : {}),
				scoreTiming: timer.timing()
			});
		} catch (err) {
			console.warn('take not saved or its timing not kept', err);
		}
	} catch (err) {
		console.error(err);
		showLive();
	}
}
