import { stageEnds } from './standard-progressions';
import { getScale } from '$lib/music/scales';
import { realizeScale } from '$lib/music/keys';
import { SCALE_TYPE_NAMES, SCALE_TYPE_TO_SCALE_ID, SCALE_UNLOCK_ORDER } from '$lib/tonality/tonality';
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

// Recheck each draft on the same tonic. A chromatic destination can have a
// pentatonic introduction. Ties go to the first scale in the unlock order.
function fitScale(clip: Clip): void {
	const pitches = new Set(clip.notes.flatMap(([p]) => p === null ? [] : [p % 12]));
	const root = PITCH_CLASSES.indexOf(clip.root);
	const degrees = ['1', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];
	let best = Infinity;
	for (const key of SCALE_UNLOCK_ORDER) {
		const scale = getScale(SCALE_TYPE_TO_SCALE_ID[key])!;
		const allowed = realizeScale(clip.root, scale.intervals);
		const outside = [...pitches].filter(p => !allowed.includes(p));
		if (outside.length >= best) continue;
		best = outside.length;
		clip.type = SCALE_TYPE_NAMES[key];
		clip.outside = outside.map(p => degrees[(p - root + 12) % 12]).join(' ') || undefined;
		if (!best) break;
	}
}

function progressionFor(source: Clip): Clip[] | undefined {
	const [intro, development] = stageEnds[source.id];
	const total = source.notes.filter(([pitch]) => pitch !== null).length;
	if (!(intro >= 3 && intro < development && development < total)) return;
	function prefix(stage: 'Introduction' | 'Development', count: number): Clip {
		let remaining = count;
		const end = source.notes.findIndex(([p]) => p !== null && --remaining === 0);
		const draft: DraftClip = {
			...source, id: source.id + '-' + stage.toLowerCase(), label: stage,
			notes: source.notes.slice(0, end + 1), cut: 'End cut', also: undefined, catalog: undefined,
			boundary: `Listening draft. Stops after ${count} notes of the complete phrase.`
		};
		const clip: Clip = { ...rateClip(draft), stage, sourceId: source.id, family: 1, form: 'Fragment', fuller: [] };
		fitScale(clip);
		return clip;
	}
	const first = prefix('Introduction', intro);
	const middle = prefix('Development', development);
	// If a source or rating changes, keep the source available for review and
	// withhold its draft until the editor can pick new boundaries.
	if (first.level > 30 || first.level >= middle.level || middle.level >= source.level) return;
	const last: Clip = { ...source, stage: 'Complete phrase', sourceId: source.id, family: 1, fuller: [] };
	first.fuller = [middle.id, last.id];
	middle.fuller = [last.id];
	return [first, middle, last];
}

// Only a guarded server load imports this collection. The practice catalog never reads it.
export const standards: Standard[] = (drafts as Standard<DraftClip>[]).map(tune => {
	const clips = describeVersions(tune.clips.map(rateClip).sort((a, b) => a.level - b.level));
	const source = clips.find(c => c.cut === 'Complete' && stageEnds[c.id]);
	return { ...tune, clips, progression: source && progressionFor(source) };
});
