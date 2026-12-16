/**
 * Tests for lick-practice diagnostic recording persistence.
 *
 * The lick-practice session records multiple per-key windows within a single
 * run. Each window should land in IndexedDB with `source: 'lick-practice'`
 * so the /diagnostics page can surface it alongside ear-training captures.
 *
 * These tests existed BEFORE the feature did — they define the contract
 * between the session page and the persistence layer.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { saveLickPracticeRecording } from '$lib/persistence/lick-practice-recording';
import {
	getAllRecordingSummaries,
	getRecordingFull,
	clearAllRecordings
} from '$lib/persistence/audio-store';
import type { Phrase } from '$lib/types/music';
import type { Score } from '$lib/types/scoring';
import type { DetectedNote } from '$lib/types/audio';
import type { CaptureTiming } from '$lib/audio/capture-timing';

function makeBlob(size = 100): Blob {
	return new Blob([new Uint8Array(size)], { type: 'audio/webm' });
}

function makePhrase(overrides: Partial<Phrase> = {}): Phrase {
	return {
		id: 'lick-honeysuckle-rose-F',
		name: 'Honeysuckle Rose — F',
		timeSignature: [4, 4],
		key: 'F',
		notes: [],
		harmony: [],
		difficulty: {
			level: 5,
			weightedDifficulty: 5,
			rhythmicComplexity: 0.3,
			intervalDifficulty: 0.4,
			scaleAlignment: 0.9,
			chromaticism: 0.1,
			lengthFactor: 0.5,
			noteCount: 8,
			measureCount: 2
		},
		category: 'bebop-lines',
		tags: [],
		source: 'curated',
		...overrides
	} as Phrase;
}

function makeScore(overall = 0.85): Score {
	return {
		pitchAccuracy: 0.9,
		rhythmAccuracy: 0.8,
		overall,
		grade: 'good',
		noteResults: [],
		notesHit: 4,
		notesTotal: 5,
		timing: {
			meanOffsetMs: 10,
			medianOffsetMs: 5,
			stdDevMs: 25,
			latencyCorrectionMs: 0,
			perNoteOffsetMs: []
		}
	} as Score;
}

function makeDetectedNotes(): DetectedNote[] {
	return [
		{ midi: 65, cents: 3, onsetTime: 0.1, duration: 0.4, clarity: 0.9 },
		{ midi: 67, cents: -2, onsetTime: 0.5, duration: 0.35, clarity: 0.88 }
	];
}

beforeEach(async () => {
	await clearAllRecordings();
});

describe('saveLickPracticeRecording', () => {
	it('persists a recording with source="lick-practice" in the metadata', async () => {
		await saveLickPracticeRecording({
			sessionId: 'lp-session-1',
			speakerReduction: { atOpen: true, atClose: false },
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 140,
			swing: 0.67,
			score: makeScore(),
			detectedNotes: makeDetectedNotes(),
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true
		});

		const summaries = await getAllRecordingSummaries();
		expect(summaries).toHaveLength(1);
		expect(summaries[0].metadata).not.toBeNull();
		expect(summaries[0].metadata!.source).toBe('lick-practice');
		expect(summaries[0].metadata!.speakerReduction).toEqual({ atOpen: true, atClose: false });
	});

	it('records the instrument the window was played on', async () => {
		// A replay must read the take under the horn that played it, whatever
		// is selected when the take is opened later (2026-12-16).
		await saveLickPracticeRecording({
			sessionId: 'lp-session-instrument',
			instrumentId: 'soprano-sax',
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 140,
			swing: 0.67,
			score: makeScore(),
			detectedNotes: makeDetectedNotes(),
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true
		});
		const full = await getRecordingFull('lp-session-instrument');
		expect(full!.metadata!.instrumentId).toBe('soprano-sax');
	});

	it('carries the per-key phrase identity and concert key into metadata', async () => {
		await saveLickPracticeRecording({
			sessionId: 'lp-session-2',
			blob: makeBlob(),
			phrase: makePhrase({ id: 'lick-X-Eb', name: 'Lick X — Eb', key: 'Eb' }),
			tempo: 120,
			swing: 0,
			score: makeScore(0.72),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true
		});

		const full = await getRecordingFull('lp-session-2');
		expect(full!.metadata!.phraseId).toBe('lick-X-Eb');
		expect(full!.metadata!.phraseName).toBe('Lick X — Eb');
		expect(full!.metadata!.key).toBe('Eb');
		expect(full!.metadata!.tempo).toBe(120);
		expect(full!.metadata!.score!.overall).toBeCloseTo(0.72);
	});

	it('stores the audio blob alongside metadata', async () => {
		await saveLickPracticeRecording({
			sessionId: 'lp-session-3',
			blob: makeBlob(250),
			phrase: makePhrase(),
			tempo: 120,
			swing: 0,
			score: makeScore(),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true
		});

		const full = await getRecordingFull('lp-session-3');
		expect(full!.blob.size).toBe(250);
	});

	it('preserves detected notes and scoring payload', async () => {
		const notes = makeDetectedNotes();
		await saveLickPracticeRecording({
			sessionId: 'lp-session-4',
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 130,
			swing: 0.6,
			score: makeScore(0.91),
			detectedNotes: notes,
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true
		});

		const full = await getRecordingFull('lp-session-4');
		expect(full!.metadata!.detectedNotes).toHaveLength(2);
		expect(full!.metadata!.detectedNotes[0].midi).toBe(65);
		expect(full!.metadata!.score!.pitchAccuracy).toBeCloseTo(0.9);
		expect(full!.metadata!.swing).toBeCloseTo(0.6);
	});

	it('records the click schedule so a replay can reproduce the scored result', async () => {
		await saveLickPracticeRecording({
			sessionId: 'lp-session-schedule',
			blob: makeBlob(),
			phrase: makePhrase({timeSignature:[6,8]}),
			tempo: 120,
			swing: 0,
			score: makeScore(),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 9.142857,
			metronomeEnabled: true
		});

		const full = await getRecordingFull('lp-session-schedule');
		expect(full!.metadata!.transportSeconds).toBeCloseTo(9.142857, 6);
		expect(full!.metadata!.metronomeEnabled).toBe(true);
		expect(full!.metadata!.metronomeDenominator).toBe(8);
	});

	it('accepts null score for failed/empty windows without throwing', async () => {
		await expect(
			saveLickPracticeRecording({
				sessionId: 'lp-session-null-score',
				blob: makeBlob(),
				phrase: makePhrase(),
				tempo: 120,
				swing: 0,
				score: null,
				detectedNotes: [],
				backingTrackLog: null,
				bleedFilterLog: null,
				transportSeconds: 0,
				metronomeEnabled: false
			})
		).resolves.not.toThrow();

		const full = await getRecordingFull('lp-session-null-score');
		expect(full!.metadata!.score).toBeNull();
	});

	it('forwards the backing-track bleed onsets, and leaves them absent when the window had none', async () => {
		await saveLickPracticeRecording({
			sessionId: 'lp-session-bleed',
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 120,
			swing: 0,
			score: makeScore(),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true,
			backingBleedOnsets: [0.5, 1.0, 1.5]
		});
		await saveLickPracticeRecording({
			sessionId: 'lp-session-no-bleed',
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 120,
			swing: 0,
			score: makeScore(),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: false
		});

		// A /diagnostics replay reads these to reuse the exact bleed evidence the
		// app scored with; a wrapper that dropped the field would silently replay
		// unsuppressed (AGENTS.md: the bleed evidence is supplied by the caller).
		const withBleed = await getRecordingFull('lp-session-bleed');
		expect(withBleed!.metadata!.backingBleedOnsets).toEqual([0.5, 1.0, 1.5]);
		const noBleed = await getRecordingFull('lp-session-no-bleed');
		expect(noBleed!.metadata!.backingBleedOnsets).toBeUndefined();
	});

	it('forwards the capture timing the click-grid investigation reads', async () => {
		const captureTiming: CaptureTiming = {
			version: 1,
			arm: {
				contextTime: 30.2,
				performanceNowMs: 51234.5,
				transportSeconds: 4.5,
				transportSecondsAtContextTime: 4.4,
				lookAhead: 0.1,
				sampleRate: 48000,
				liveWindowSeconds: 4096 / 48000,
				baseLatency: 0.005,
				outputLatency: null,
				outputTimestamp: null
			},
			recorder: {
				mimeType: 'audio/webm;codecs=opus',
				startCall: { contextTime: 30.2, performanceNowMs: 51234.6 },
				startEvent: { contextTime: 30.25, performanceNowMs: 51290 }
			},
			liveOnsets: [0.41],
			liveReadings: [[0.5, 61.2, 0.18]]
		};
		await saveLickPracticeRecording({
			sessionId: 'lp-session-timing',
			blob: makeBlob(),
			phrase: makePhrase(),
			tempo: 120,
			swing: 0,
			score: makeScore(),
			detectedNotes: [],
			backingTrackLog: null,
			bleedFilterLog: null,
			transportSeconds: 4.5,
			metronomeEnabled: true,
			captureTiming
		});
		const full = await getRecordingFull('lp-session-timing');
		expect(full!.metadata!.captureTiming).toEqual(captureTiming);
	});
});
