import { calculateDifficulty, effectiveDifficultyLevel } from '$lib/difficulty/calculate';
import { earTrainingNoteLimit } from '$lib/phrases/ear-training-pool';
import { describeVersions, previewPhrase, type Clip, type DraftClip, type Standard } from '$lib/admin/standard-prep';
import { PITCH_CLASSES } from '$lib/types/music';
import drafts from './standard-prep.json';

type Rated = Omit<Clip, 'form' | 'family' | 'fuller'>;

/**
 * The first Ear Training level that admits the excerpt. The catalog rates a
 * lick on a C tonic, where the calculation counts notes outside C major as
 * chromatic, so the excerpt is moved from its training tonic to C before it is
 * rated. Rated in the key of its score, one phrase moved by up to 14 levels.
 */
export function rateClip(clip: DraftClip): Rated {
	const result: Clip = {
		...clip, level: 0, form: 'Complete', family: 0, fuller: [],
		difficulty: { level: 0, pitchComplexity: 0, rhythmComplexity: 0, lengthBars: 0 }
	};
	const phrase = previewPhrase(result, clip.offset);
	const tonic = PITCH_CLASSES.indexOf(clip.root);
	if (tonic < 0) throw new Error('Unknown tonic for ' + clip.id);
	const down = tonic > 6 ? tonic - 12 : tonic;
	for (const note of phrase.notes) if (note.pitch !== null) note.pitch -= down;
	phrase.key = 'C';
	phrase.difficulty = calculateDifficulty(phrase);
	const count = phrase.notes.filter(n => n.pitch !== null).length;
	let level = effectiveDifficultyLevel(phrase);
	while (level < 100 && earTrainingNoteLimit(level) < count) level++;
	if (count > earTrainingNoteLimit(level)) throw new Error('Too many notes for ' + clip.id);
	return { ...clip, level, difficulty: phrase.difficulty };
}

// Only a guarded server load imports this collection. The practice catalog never reads it.
export const standards: Standard[] = (drafts as Standard<DraftClip>[]).map(tune => ({
	...tune,
	clips: describeVersions(tune.clips.map(rateClip).sort((a, b) => a.level - b.level))
}));
