import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { phraseToEvents } from '$lib/audio/playback';
import { RHYTHM_PATTERNS, SCALE_PATTERNS } from '$lib/data/patterns';
import { SCALE_CATALOG } from '$lib/music/scales';
import { combine, COMBINED_LICKS } from '$lib/phrases/combiner';
import { transposeEarTrainingLick } from '$lib/phrases/ear-training-pool';
import { getBaseLickFromId, snapLickToScale, transposeLickForTonality } from '$lib/phrases/library-loader';
import { SCALE_UNLOCK_ORDER } from '$lib/tonality/tonality';
import { PITCH_CLASSES, type Phrase } from '$lib/types/music';

const arpeggio = getBaseLickFromId('cmb-sp-1357-arp_rp-4-dotted')!;
/** Use a fixed humanization input so two playback schedules can be compared. */
const scheduled = (phrase: Phrase): ReturnType<typeof phraseToEvents> => phraseToEvents(phrase, 100, 0.64, 192, {}, () => 0.5);

describe('generated ear-training prompt names', () => {
	it('reproduces the Mixolydian target of the Dec 28 tenor take, changing only its name', () => {
		const { phrase } = JSON.parse(readFileSync(
			'tests/fixtures/recordings/2026-12-28-maj7-arpeggio-dotted-quarter-eig.json', 'utf8'
		));
		const prompt = transposeEarTrainingLick(arpeggio, 'C', 'mixolydian', 44, 70, 14);
		expect(prompt).toEqual({ ...phrase, name: 'Dominant 7 Arpeggio / Dotted Quarter, Eighth, Two Quarters' });
		expect(scheduled(prompt).map(e => [e.midi, e.ticks])).toEqual([[48, 0], [52, 315], [55, 384], [58, 576]]);
		expect(getBaseLickFromId(prompt.id)).toBe(arpeggio);
		expect(arpeggio.name).toBe('Maj7 Arpeggio / Dotted Quarter, Eighth, Two Quarters');
	});

	it.each([
		['major.ionian', 'Maj7'], ['major.lydian', 'Maj7'], ['major.dorian', 'Min7'],
		['melodic-minor.melodic-minor', 'Minor-Major 7'], ['melodic-minor.altered', 'Half-Diminished 7'],
		['melodic-minor.lydian-dominant', 'Dominant 7']
	])('names the actual seventh in %s in either direction', (scale, quality) => {
		const down = getBaseLickFromId('cmb-sp-maj7-arp-down_rp-4-quarters')!;
		expect(snapLickToScale(arpeggio, 'C', scale).name).toContain(quality + ' Arpeggio /');
		expect(transposeLickForTonality(down, 'Bb', scale).name).toBe(quality + ' Arpeggio Down / Four Quarters');
	});

	it('distinguishes a literal repeat from two different seventh chords', () => {
		const names = [0, 1, -1].map(step => {
			const base = getBaseLickFromId(`cmb-sp-1357-arp_rp-8-eighths_x2s${step}`)!;
			return transposeEarTrainingLick(base, 'F#', 'mixolydian', 44, 75, 14).name;
		});
		expect(names).toEqual([
			'Dominant 7 Arpeggio x2 / Eight Eighths',
			'Dominant 7 Arpeggio → 2-4-6-1 / Eight Eighths',
			'Dominant 7 Arpeggio → b7-2-4-6 / Eight Eighths'
		]);
	});

	it('does not call an octave-folded shape an ascending arpeggio', () => {
		const folded = transposeLickForTonality(arpeggio, 'C', 'major.ionian', 60, 67);
		expect(scheduled(folded).map(e => e.midi)).toEqual([60, 64, 67, 59]);
		expect(folded.name).toMatch(/^1-3-5-7 \//);
	});

	it.each(['user-entered', 'user-recorded', 'community-import', 'curated'])('leaves %s titles alone', source => {
		const authored = { ...arpeggio, source, name: 'My Maj7 Arpeggio' };
		expect(snapLickToScale(authored, 'C', 'major.mixolydian').name).toBe(authored.name);
	});
});

// Independent of the rhythm table. Durations in 24ths of a whole note,
// negative for a gap. Use straight playback here to check the written grid.
const rhythms: Record<string, number[]> = {
	'Three Quarters': [6, 6, 6],
	'Half Then Quarters': [12, 6, 6],
	'Quarters To Half': [6, 6, 12],
	'Dotted Quarter Feel': [9, 3, 12],
	'Four Quarters': [6, 6, 6, 6],
	'Eighth Run + Hold': [3, 3, 3, 15],
	'Dotted Quarter, Eighth, Two Quarters': [9, 3, 6, 6],
	'Syncopated': [-3, 3, 6, -3, 3, 6],
	'Half, Two Eighths, Quarter': [12, 3, 3, 6],
	'Quarter-Eighths-Quarters': [6, 3, 3, 6, 6],
	'Four Eighths + Hold': [3, 3, 3, 3, 12],
	'Two Eighths, Quarter, Eighth, Dotted Quarter': [3, 3, 6, 3, 9],
	'Five Eighths + Dotted Quarter': [3, 3, 3, 3, 3, 9],
	'Quarter-Eighths-Quarter': [6, 3, 3, 3, 3, 6],
	'Off-Beat Six': [-3, 3, 3, 3, 3, 3, 6],
	'Six Eighths + Land': [3, 3, 3, 3, 3, 3, 6],
	'Quarter + Six Eighths': [6, 3, 3, 3, 3, 3, 3],
	'Eight Eighths': [3, 3, 3, 3, 3, 3, 3, 3],
	'Triplet Run To Quarters': [2, 2, 2, 2, 2, 2, 6, 6]
};

it('checks every rhythm name against its scheduled attacks and lengths', () => {
	expect(RHYTHM_PATTERNS.map(r => r.name).sort()).toEqual(Object.keys(rhythms).sort());
	for (const phrase of COMBINED_LICKS) {
		let tick = 0;
		const expected = rhythms[phrase.name.split(' / ')[1]].flatMap(length => {
			const start = tick;
			tick += Math.abs(length);
			return length < 0 ? [] : [[start, length]];
		});
		const events = phraseToEvents(phrase, 60, 0.5, 6, { performed: true });
		expect(events.map(e => [e.ticks, e.duration * 6]), phrase.id).toEqual(expected);
	}
});

// Decode the title independently of the generator. Check numeric claims and
// chord qualities even for the native catalog, before any scale adaptation.
const sevenths: Record<string, number[]> = {
	Maj7: [0, 4, 7, 11], Min7: [0, 3, 7, 10], 'Dominant 7': [0, 4, 7, 10],
	'Minor-Major 7': [0, 3, 7, 11], 'Half-Diminished 7': [0, 3, 6, 10], 'Diminished 7': [0, 3, 6, 9]
};

function matchesCell(label: string, notes: number[], native: number[]): boolean {
	const seventh = Object.keys(sevenths).find(q => label.includes(q));
	if (seventh) {
		const ordered = label.endsWith(' Down') ? [...notes].reverse() : notes;
		return ordered.length === 4 && ordered[0] % 12 === 0 &&
			sevenths[seventh].every((n, i) => ordered[i] - ordered[0] === n);
	}
	const degrees = label.match(/[b#]*[1-7](?:-[b#]*[1-7])+/)?.[0];
	if (degrees) {
		const expected = degrees.split('-').map(d => [0, 2, 4, 5, 7, 9, 11][Number(d.at(-1)) - 1]
			+ (d.includes('#') ? 1 : -1) * (d.length - 1));
		return expected.length === notes.length && expected.every((n, i) => notes[i] % 12 === n);
	}
	if (label === 'Scale Run Up') return notes.every((p, i) => !i || p > notes[i - 1]);
	if (label === 'Scale Run Down') return notes.every((p, i) => !i || p < notes[i - 1]);
	if (label === 'Enclosure From Above') return notes[0] > notes[2] && notes[1] < notes[2];
	if (label === 'Minor Run Up') return notes[2] - notes[0] === 3 && notes.every((p, i) => !i || p > notes[i - 1]);
	if (label === 'Arp Up Scale Down') return [3, 4].includes(notes[1] - notes[0]) &&
		notes[2] - notes[0] === 7 && notes.slice(3).every((p, i) => p < notes[i + 2]);
	if (label === 'Minor Arp & Resolve' && notes[1] - notes[0] !== 3) return false;
	if (label.endsWith('Arp & Resolve')) return notes[2] === notes[4] &&
		Object.values(sevenths).some(chord => chord.every((n, i) => notes[i] - notes[0] === n));
	// All remaining descriptive titles refer to the original melodic shape.
	return SCALE_PATTERNS.some(s => s.name === label) &&
		notes.every((p, i) => p - native[i] === notes[0] - native[0] && (p - native[i]) % 12 === 0);
}

function checkPrompt(phrase: Phrase, base: Phrase, scale: string): void {
	const [melody, rhythm] = phrase.name.split(' / ');
	const notes = scheduled(phrase).map(e => e.midi - PITCH_CLASSES.indexOf(phrase.key));
	const native = base.notes.map(n => n.pitch!);
	const sequence = melody.endsWith(' Sequence x2');
	const repeated = !sequence && melody.endsWith(' x2');
	const labels = melody.replace(/( Sequence)? x2$/, '').split(' → ');
	const size = notes.length / (sequence || repeated ? 2 : labels.length);
	const valid = rhythm === base.name.split(' / ')[1] &&
		(!sequence || notes.every((p, i) => p - native[i] === notes[0] - native[0])) &&
		(!repeated || notes.every((p, i) => p === notes[i % size])) &&
		labels.every((label, i) => matchesCell(label, notes.slice(i * size, (i + 1) * size), native));
	if (!valid) throw new Error(`${phrase.id} ${scale} ${phrase.key}: ${phrase.name} played ${notes}`);
}

describe('catalog-wide prompt audit', () => {
	it.each(SCALE_UNLOCK_ORDER)('checks all keys, rhythms, repeats and sequences after fitting to %s', scale => {
		for (const base of COMBINED_LICKS) {
			for (const key of PITCH_CLASSES) {
				checkPrompt(transposeEarTrainingLick(base, key, scale, 44, 70, 14), base, scale);
			}
		}
	});

	const supported = SCALE_CATALOG.filter(scale => SCALE_PATTERNS.some(s => s.compatibleFamilies?.includes(scale.family)));
	it.each(supported)('checks direct realization in $id wherever the family is supported', scale => {
		for (const base of COMBINED_LICKS) {
			const [shapeId, rhythmId, displacement] = base.id.slice(4).split('_');
			const shape = SCALE_PATTERNS.find(s => s.id === shapeId)!;
			if (!shape.compatibleFamilies?.includes(scale.family)) continue;
			const rhythm = RHYTHM_PATTERNS.find(r => r.id === rhythmId)!;
			const options = displacement ? { repeat: 2, step: Number(displacement.split('s')[1]) } : {};
			for (const key of PITCH_CLASSES) {
				const phrase = combine(shape, rhythm, scale.id, key, base.harmony, options)!;
				checkPrompt(phrase, base, scale.id);
			}
		}
	});
});
