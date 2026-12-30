import { calculateDifficulty, effectiveDifficultyLevel } from '$lib/difficulty/calculate';
import { earTrainingNoteLimit } from '$lib/phrases/ear-training-pool';
import { previewPhrase, type Clip, type DraftClip, type Standard } from '$lib/admin/standard-prep';
import drafts from './standard-prep.json';

function rate(clip: DraftClip): Clip {
	const result: Clip = {
		...clip, level: 0,
		difficulty: { level: 0, pitchComplexity: 0, rhythmComplexity: 0, lengthBars: 0 }
	};
	const phrase = previewPhrase(result, clip.offset);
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
	clips: tune.clips.map(rate).sort((a, b) => a.level - b.level)
}));
