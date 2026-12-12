/**
 * The keyboard answers the end of the soloist's phrase.
 *
 * When the soloist stops inside a bar and stays silent, the piano places one
 * or two short chords at the start of the next bar with the soloist's last
 * note on top. The comping from the middle of that bar on carries on, so the
 * answer is added to the harmony and never replaces it.
 */
import type { SoloFeature } from './ensemble-plan';
import { createRng, seedFrom } from './generation-rng';

export interface SoloistAnswerRequest {
	/** The bar in which the soloist stopped. */
	readonly fromBar: number;
	/** Beats from that bar's downbeat to where the sound stopped. */
	readonly releaseBeat: number;
	/** The soloist's last note as heard, concert MIDI. */
	readonly heardMidi: number;
	/** That pitch in the comping register: the top note asked of the answer. */
	readonly topMidi: number;
	readonly figure: string;
	/** The answer's chords: beats from this bar's downbeat and lengths in beats. */
	readonly hits: readonly { readonly b: number; readonly d: number }[];
}

/** Carried by each chord of an answer, for the listening desk and the tests. */
export interface SoloistAnswerMark {
	readonly fromBar: number;
	readonly releaseBeat: number;
	readonly heardMidi: number;
	/** The top note actually played. */
	readonly topMidi: number;
	/** True when the top note is the soloist's note; false when the chord could only take a neighbour. */
	readonly exact: boolean;
}

/** The label an answer leaves in the piano's short memory of recent figures. */
export const SOLOIST_ANSWER_FIGURE = 'soloist-answer';

/** Starting values, to be tuned by ear. */
export const SOLOIST_ANSWER_POLICY = Object.freeze({
	/** Share of the phrase endings heard in time that get an answer. */
	chance: 0.5,
	/** Top notes are kept where a comping hand tops out: from the E above middle C to the F an octave above it. */
	topFloor: 64, topCeiling: 77,
	/** Ordinary chords before this beat give way to the answer; later ones stay. */
	windowBeats: 2.5,
	/** How much firmer than an ordinary chord the answer is struck, in MIDI velocity. */
	lift: 8,
	figures: Object.freeze([
		// Beat one and the "and" of two: the Charleston.
		Object.freeze({ id: 'one-and-of-two', hits: Object.freeze([Object.freeze({ b: 0, d: 0.45 }), Object.freeze({ b: 1.5, d: 0.9 })]) }),
		// Beats one and two, short then long.
		Object.freeze({ id: 'one-two', hits: Object.freeze([Object.freeze({ b: 0, d: 0.45 }), Object.freeze({ b: 1, d: 1.2 })]) }),
		// One held chord on the "and" of one.
		Object.freeze({ id: 'and-of-one', hits: Object.freeze([Object.freeze({ b: 0.5, d: 1.6 })]) }),
		// One held chord on the downbeat.
		Object.freeze({ id: 'one', hits: Object.freeze([Object.freeze({ b: 0, d: 1.8 })]) })
	])
});

/** The soloist's note moved by octaves into the range a comping hand tops out in. */
export function answerTop(heardMidi: number): number {
	let top = heardMidi;
	while (top < SOLOIST_ANSWER_POLICY.topFloor) top += 12;
	while (top > SOLOIST_ANSWER_POLICY.topCeiling) top -= 12;
	return top;
}

/** What the keyboard remembers between breaths: whether it answered the last one. */
export interface SoloistBreathMemory { readonly version: 1; readonly answered: boolean }

/** True when the reading says the soloist ended a phrase in the bar before `bar`: a breath the keyboard could answer. */
export function soloistBreath(feature: SoloFeature | undefined, bar: number): boolean {
	const release = feature?.release;
	return !!feature && !!release && feature.observedAtBar === bar - 1 &&
		Number.isFinite(feature.confidence) && feature.confidence >= 0.7 && feature.confidence <= 1 &&
		Number.isFinite(release.beat) && release.beat > 0 && release.beat < 4 &&
		Number.isInteger(release.midi) && release.midi >= 24 && release.midi <= 108;
}

/**
 * Decide whether this bar answers the soloist. `open` says the bar is free for
 * it: a solo bar with nobody else answering, no set-up or arrival, and no chord
 * still held from the bar before. `afterAnswer` says the breath before this one
 * was answered, and then this one is left alone: two breaths in a row are never
 * both answered. Nor is there an answer in the three bars after one, which is as
 * far as the piano's memory of its own figures reaches.
 */
export function proposeSoloistAnswer(input: {
	readonly phraseId: string; readonly seed: number; readonly bar: number; readonly open: boolean;
	readonly feature?: SoloFeature; readonly recentFigures: readonly string[]; readonly afterAnswer?: boolean;
}): SoloistAnswerRequest | undefined {
	const { feature, bar } = input;
	if (!input.open || input.afterAnswer || !soloistBreath(feature, bar) || input.recentFigures.includes(SOLOIST_ANSWER_FIGURE)) return undefined;
	const release = feature!.release!;
	const rng = createRng(seedFrom(input.phraseId, input.seed, 'soloist-answer', bar));
	if (!rng.chance(SOLOIST_ANSWER_POLICY.chance)) return undefined;
	const figure = rng.pick([...SOLOIST_ANSWER_POLICY.figures]);
	return Object.freeze({ fromBar: bar - 1, releaseBeat: release.beat, heardMidi: release.midi,
		topMidi: answerTop(release.midi), figure: figure.id, hits: figure.hits });
}
