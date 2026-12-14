import type { NoteResult, TimingDiagnostics } from '$lib/types/scoring';
import type { Fraction } from '$lib/types/music';
import { fractionToFloat } from '$lib/music/intervals';
import { midiToDisplayName, resolveUseFlats, spellingContextAt, type SpellingContextArgs } from '$lib/music/notation';

/** Use the same written register and spelling for the report and the saved take. */
export function reportNoteName(midi: number, offset: Fraction, context: SpellingContextArgs): string {
	const written = midi + (context.transpositionSemitones ?? 0);
	const spelling = spellingContextAt({ ...context, offset: fractionToFloat(offset) });
	return midiToDisplayName(written, resolveUseFlats(written, spelling));
}

export interface ExtraDetection {
	pitch: string;
	seconds?: number;
	counted: boolean;
	take?: string;
}

/** Preserve the saved decision. An extra's expected note is a placeholder,
 * so spell it in the context of the preceding written note instead. */
export function extraDetections(
	results: readonly NoteResult[],
	timing: TimingDiagnostics | undefined,
	name: (midi: number, offset: Fraction) => string,
	take?: string
): ExtraDetection[] {
	const extras: ExtraDetection[] = [];
	let offset: Fraction = [0, 1];
	for (const result of results) {
		if (!result.extra) {
			offset = result.expected.offset;
		} else if (result.detected) {
			// Undo the scorer's latency correction to locate the sound in the take.
			const seconds = timing && result.detected.onsetTime + timing.latencyCorrectionMs / 1000;
			extras.push({
				pitch: name(result.detected.midi, offset),
				seconds: Number.isFinite(seconds) ? seconds : undefined,
				counted: result.charged === true,
				take
			});
		}
	}
	return extras;
}
