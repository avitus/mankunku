import { describe, it, expect } from 'vitest';
import { replaySamples } from '$lib/audio/replay';
import { segmentPerformance } from '$lib/audio/segment-performance';
import { cases } from '../helpers/recorder-baseline';
import { loadWavFixture } from '../helpers/audio-fixtures';
import type { DetectedNote } from '$lib/types/audio';
import type { Phrase } from '$lib/types/music';
import { runScorePipeline } from '$lib/scoring/score-pipeline';
import { scoreTuneLick } from '$lib/scoring/tune-lick';
import { applySwingToBeats } from '$lib/music/swing';
import { transposeLick } from '$lib/phrases/library-loader';
import { fractionToFloat } from '$lib/music/intervals';
import { makePhrase } from '../helpers/lick-builders';

/**
 * Tune-practice window scoring, end to end through the real pipeline: the
 * expected phrase is a lick transposed to the insertion point's target key
 * (exactly what `expectedForSuggestion` produces), and the detected notes are
 * synthetic mic captures in window-local time (exactly what the route's
 * close handler feeds `runScorePipeline` after rebasing).
 */

const TEMPO = 100;

/** Simulate a clean take of `phrase`: window-local onsets + a constant mic latency. */
function detectedFromPhrase(phrase: Phrase, latencySec: number): DetectedNote[] {
	const secondsPerWhole = 4 * (60 / TEMPO);
	const out: DetectedNote[] = [];
	for (const note of phrase.notes) {
		if (note.pitch === null) continue;
		out.push({
			midi: note.pitch,
			cents: 0,
			onsetTime: fractionToFloat(note.offset) * secondsPerWhole + latencySec,
			duration: fractionToFloat(note.duration) * secondsPerWhole * 0.9,
			clarity: 0.95
		});
	}
	return out;
}

function scoreTake(expected: Phrase, detected: DetectedNote[]) {
	return runScorePipeline({
		detected,
		phrase: expected,
		tempo: TEMPO,
		transportSeconds: 0,
		swing: 0.5,
		bleedFilterEnabled: false,
		bleedResult: null,
		octaveInsensitive: true
	});
}

describe('tune-practice window scoring', () => {
	const lick = makePhrase({ id: 'window-lick', name: 'Window Lick' });

	it('scores a clean take of the transposition-target phrase high', () => {
		const expected = transposeLick(lick, 'Bb');
		const result = scoreTake(expected, detectedFromPhrase(expected, 0.08));
		expect(result.chosen.pitchAccuracy).toBeGreaterThan(0.9);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});

	it('playing the untransposed lick against the transposed target tanks pitch accuracy', () => {
		const expected = transposeLick(lick, 'Bb');
		// The user plays the lick in its stored key (C) instead of the spot's Bb.
		const wrongKeyTake = detectedFromPhrase(lick, 0.08);
		const result = scoreTake(expected, wrongKeyTake);
		expect(result.chosen.pitchAccuracy).toBeLessThan(0.5);
	});

	it('absorbs a constant window-open latency via the scorer median correction', () => {
		const expected = transposeLick(lick, 'F');
		const lateTake = detectedFromPhrase(expected, 0.35);
		const result = scoreTake(expected, lateTake);
		expect(result.chosen.rhythmAccuracy).toBeGreaterThan(0.85);
		expect(result.chosen.overall).toBeGreaterThan(0.85);
	});
});

describe('a named major lick inside a three-bar solo window', () => {
	const take = cases.find(t => t.name === 'Chromatic Below Chord Tones')!;
	const phrase = makePhrase({ name: take.name, key: take.key, category: 'major-chord', harmony: [], notes: take.expected });
	const inputs = { phrase, tempo: TEMPO, transportSeconds: 0, swing: 0.5, octaveInsensitive: true };
	const beat = 60 / TEMPO;

	/** Simulate attacks on the tune clock, including detector delay and an octave change. */
	function play(start: number, swing = 0.5): DetectedNote[] {
		return detectedFromPhrase(phrase, 0).map(note => ({
			...note, midi: note.midi + 12,
			onsetTime: applySwingToBeats(start + note.onsetTime / beat, swing) * beat + 0.09
		}));
	}

	it('finds the full line after an eight-note false start and before more improvisation', () => {
		const detected = [...play(0).slice(0, 8), ...play(4), ...play(10.5).slice(0, 3)];
		const fixed = scoreTuneLick({ ...inputs, detected });
		expect(fixed).toEqual(runScorePipeline({ ...inputs, detected }).chosen);
		expect(fixed.overall).toBeLessThan(0.9);
		const result = scoreTuneLick({ ...inputs, detected }, [3, 1]);
		expect(result.notesHit).toBe(13);
		expect(result.overall).toBeCloseTo(1);
		expect(result.noteResults).toHaveLength(13);
	});

	it('recognizes the recorded sax take between two fragments on the window clock', async () => {
		const { channel, sampleRate } = loadWavFixture(`recorder-baseline/${take.file}`);
		const replay = await replaySamples(channel, sampleRate, { windowAnchor: 'end' });
		const { detected } = segmentPerformance({ ...replay, workletOnsets: replay.onsets });
		const offset = 4 * (60 / take.tempo);
		const solo = [
			...detected.slice(0, 8),
			...detected.map(note => ({ ...note, onsetTime: note.onsetTime + offset })),
			...detected.slice(0, 2).map(note => ({ ...note, onsetTime: note.onsetTime + 11 * (60 / take.tempo) }))
		];
		const result = scoreTuneLick({ ...inputs, tempo: take.tempo, detected: solo }, [3, 1]);
		expect(result.notesHit).toBe(13);
		expect(result.overall).toBeGreaterThan(0.9);
	});

	it('respects pickup time, merges ties and leaves trailing rest padding free', () => {
		const pickup = makePhrase({ notes: [
			{ pitch: null, offset: [0, 1], duration: [1, 4] },
			{ pitch: 60, offset: [1, 4], duration: [1, 4], tied: true },
			{ pitch: 60, offset: [2, 4], duration: [1, 4] },
			{ pitch: 62, offset: [3, 4], duration: [1, 4] },
			{ pitch: null, offset: [1, 1], duration: [2, 1] }
		] });
		const played = detectedFromPhrase(pickup, 0.09);
		const pair = [played[0], played[2]];
		/** The two played notes, `shift` beats later. */
		const at = (shift: number) => pair.map(n => ({ ...n, onsetTime: n.onsetTime + shift * beat }));
		/** Score the shifted pair against the pickup lick in a three-bar window. */
		const score = (shift: number) => scoreTuneLick({ ...inputs, phrase: pickup, detected: at(shift) }, [3, 1]);
		expect(score(8).overall).toBeCloseTo(1);
		expect(score(-1).overall).toBeLessThan(0.9);
		expect(score(8.5).overall).toBeLessThan(0.9);
	});

	it.each([0, 0.5, 4, 5.5])('honours swing at beat offset %s, including the last legal offbeat', start => {
		const swing = 2 / 3;
		const detected = play(start, swing);
		const result = scoreTuneLick({ ...inputs, swing, detected }, [3, 1]);
		expect(result.rhythmAccuracy).toBeCloseTo(1);
		expect(result.overall).toBeCloseTo(1);
	});

	it('keeps the full denominator for a teaser, internal misses and notes beyond the window', () => {
		const partial = play(0).slice(0, 8);
		expect(scoreTuneLick({ ...inputs, detected: partial }, [3, 1]).overall).toBeCloseTo(8 / 13);
		const missed = play(2);
		missed.splice(5, 2);
		expect(scoreTuneLick({ ...inputs, detected: missed }, [3, 1]).notesHit).toBe(11);
		expect(scoreTuneLick({ ...inputs, detected: play(7) }, [3, 1]).overall).toBeLessThan(0.9);
	});

	it('keeps internal extras and mistakes, and uses only pitches surviving the backing filter', () => {
		const detected = play(2.25);
		const extra = { ...detected[4], midi: 75, onsetTime: detected[4].onsetTime + 0.14 };
		detected.splice(5, 0, extra);
		const result = scoreTuneLick({ ...inputs, detected }, [3, 1]);
		expect(result.extrasCharged).toBe(1);
		const kept = detected.filter(note => note !== extra);
		expect(scoreTuneLick({ ...inputs, detected, bleedResult: { kept, filtered: [extra] } }, [3, 1]).overall).toBeCloseTo(1);
		expect(scoreTuneLick({ ...inputs, detected, bleedResult: { kept: [], filtered: detected } }, [3, 1]).overall).toBe(0);
		const wrong = play(2).map(note => ({ ...note, midi: note.midi + 1 }));
		expect(scoreTuneLick({ ...inputs, detected: wrong }, [3, 1]).overall).toBeLessThan(0.9);
	});
});
