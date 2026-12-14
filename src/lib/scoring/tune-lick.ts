import { extractSoundingNotes } from '$lib/music/expression';
import { addFractions, fractionToFloat } from '$lib/music/intervals';
import { applySwingToBeats } from '$lib/music/swing';
import type { DetectedNote } from '$lib/types/audio';
import type { Fraction, Phrase } from '$lib/types/music';
import type { Score } from '$lib/types/scoring';
import { pitchMatches } from './pitch-scoring';
import { runScorePipeline, type ScorePipelineInputs } from './score-pipeline';

/** Move the written offsets before applying swing. A displaced offbeat reverses the long/short pairs. */
function displaced(phrase: Phrase, eighths: number): Phrase {
	if (!eighths) return phrase;
	return {
		...phrase,
		notes: phrase.notes.map(note => ({ ...note, offset: addFractions(note.offset, [eighths, 8]) }))
	};
}

/** Each possible ending closes a contiguous slice, including mistakes and extra notes inside it. */
function matchingEnds(
	attacks: DetectedNote[], start: number, pitch: number, time: number, tolerance: number, octaveInsensitive: boolean
): number[] {
	const ends: number[] = [];
	for (let i = start; i < attacks.length; i++) {
		const note = attacks[i];
		if (note.onsetTime > time + tolerance) break;
		if (note.onsetTime >= time - tolerance && pitchMatches(pitch, note, octaveInsensitive)) ends.push(i);
	}
	return ends;
}

/**
 * Find one continuous performance inside a named major cue. Use the same filtered
 * attacks as the official score. A repeated opening can be part of the solo, so
 * try each occurrence and keep every attack between the two ends of the lick.
 */
export function scoreTuneLick(inputs: ScorePipelineInputs, flexibleDuration?: Fraction): Score {
	const { phrase, tempo, swing, octaveInsensitive = false } = inputs;
	if (!flexibleDuration) return runScorePipeline(inputs).chosen;

	const notes = extractSoundingNotes(phrase.notes);
	const first = notes[0];
	const last = notes.at(-1);
	if (!last) return runScorePipeline(inputs).chosen;

	const beat = 60 / tempo;
	const windowBeats = fractionToFloat(flexibleDuration) * 4;
	const firstBeat = fractionToFloat(first.offset) * 4;
	const lastBeat = fractionToFloat(last.offset) * 4;
	const room = windowBeats - (lastBeat + fractionToFloat(last.duration) * 4);
	if (room <= 0) return runScorePipeline(inputs).chosen;

	const played = inputs.bleedFilterEnabled === false ? inputs.detected : inputs.bleedResult?.kept ?? inputs.detected;
	/** Seconds from the window's start to a beat position, with the swing applied. */
	const onset = (position: number) => applySwingToBeats(position, swing) * beat;
	// The transport callback and pitch analyser can together precede the stamped
	// attack by ~200 ms. Keep the allowance smaller than a displaced eighth.
	const tolerance = Math.min(0.2, beat * 0.4);
	const earliest = onset(firstBeat);
	const latest = onset(firstBeat + room);
	const latestEnd = onset(lastBeat + room);
	// A chord window can record a lead-out. It belongs to the next passage.
	const bounded = played.filter(note =>
		note.onsetTime < windowBeats * beat &&
		note.onsetTime >= earliest - tolerance &&
		note.onsetTime <= latestEnd + tolerance
	);

	// A missed opening or closing note can still earn ordinary partial credit.
	// Filtering already happened on the original transport clock, before slicing.
	const filtered = { ...inputs, detected: bounded, bleedResult: null };
	let best = runScorePipeline(filtered).chosen;
	const phases = swing > 0.5 && room >= 0.5 ? [0, 0.5] : [0];
	for (const [start, attack] of bounded.entries()) {
		if (attack.onsetTime > latest + tolerance) break;
		if (!pitchMatches(first.pitch, attack, octaveInsensitive)) continue;

		// The scorer removes the continuous delay. Only the swing phase changes
		// the intervals, so try the nearest beat and offbeat inside the passage.
		const elapsed = attack.onsetTime / beat - firstBeat;
		for (const phase of phases) {
			const wholeBeats = Math.min(Math.round(elapsed - phase), Math.floor(room - phase));
			const shift = Math.max(0, wholeBeats) + phase;
			const span = onset(lastBeat + shift) - onset(firstBeat + shift);
			const endTime = attack.onsetTime + span;
			for (const end of matchingEnds(bounded, start, last.pitch, endTime, tolerance, octaveInsensitive)) {
				const tail = bounded[end];
				const score = runScorePipeline({
					...filtered,
					phrase: displaced(phrase, shift * 2),
					detected: bounded.slice(start, end + 1),
					readings: inputs.readings?.filter(r => r.time >= attack.onsetTime && r.time < tail.onsetTime + tail.duration)
				}).chosen;
				if (score.overall === 1) return score;
				if (score.overall >= best.overall) best = score;
			}
		}
	}
	return best;
}
