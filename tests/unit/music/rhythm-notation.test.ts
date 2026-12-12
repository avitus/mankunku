import { describe, expect, it } from 'vitest';
import type { Note, Phrase } from '$lib/types/music';
import { phraseToAbcWithMap } from '$lib/music/notation';
import { tuneToAbcWithMap } from '$lib/music/tune-notation';
import { prepareRhythmNotation } from '$lib/music/rhythm-notation';
import { section, sheet } from '../../helpers/tune-fixtures';
import { engravedBars } from '../../helpers/engraved-rhythm';

/** Exercise both public engraving entry points with the same stored melody. */
function render(notes: Note[], meter: [number, number] = [4, 4], bars = 2, preserveRestBoundaries = false) {
	const phrase: Phrase = { id: 'rhythm', name: 'Rhythm', key: 'C', notes, timeSignature: meter,
		harmony: [], category: 'user', source: 'user', tags: [],
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: bars } };
	return [phraseToAbcWithMap(phrase, undefined, [1, 8], preserveRestBoundaries),
		tuneToAbcWithMap(sheet({ timeSignature: meter, sections: [section({ bars, notes })] }), undefined, { preserveRestBoundaries })];
}

const crossing: Note[] = [
	{ pitch: 60, offset: [0, 1], duration: [3, 4] },
	{ pitch: 62, offset: [3, 4], duration: [1, 6] },
	{ pitch: 64, offset: [11, 12], duration: [1, 6], articulation: 'accent', gliss: true },
	{ pitch: 65, offset: [13, 12], duration: [1, 6] },
	{ pitch: 67, offset: [5, 4], duration: [3, 4] }
];

describe.each([false, true])('Shared rhythm engraving, editor boundaries=%s', preserve => {
	it.each([false, true])('Keeps both bars complete with crossing triplets, rests=%s', rests => {
		const notes = crossing.map((n, i) => rests && i > 0 && i < 4 ? { ...n, pitch: null } : { ...n });
		const original = structuredClone(notes);
		for (const { abc, noteAnchors } of render(notes, [4, 4], 2, preserve)) {
			expect(engravedBars(abc)).toEqual([1, 1]);
			expect(abc).toContain('(3:2:2');
			expect(abc).not.toMatch(/(?:[A-Ga-gz])(?:2|4)\/3/);
			expect(noteAnchors.filter(a => a.sourceIndex === 2)).toHaveLength(2);
			if (!rests) expect(abc).toContain('E-');
		}
		expect(notes).toEqual(original);
	});

	it('Preserves complete triplets, genuine dotted figures and their bar totals', () => {
		const notes: Note[] = [
			{ pitch: 60, offset: [0, 1], duration: [3, 16] },
			{ pitch: 62, offset: [3, 16], duration: [1, 16] },
			{ pitch: 64, offset: [1, 4], duration: [1, 12] },
			{ pitch: null, offset: [1, 3], duration: [1, 12] },
			{ pitch: 65, offset: [5, 12], duration: [1, 12] },
			{ pitch: 67, offset: [1, 2], duration: [1, 2] }
		];
		for (const { abc } of render(notes, [4, 4], 1, preserve)) {
			expect(abc).toContain('C3/2D/2');
			expect(abc).toContain('(3EzF');
			expect(engravedBars(abc)).toEqual([1]);
		}
	});
});

it.each<[number, number]>([[4, 4], [3, 4], [6, 8]])('Splits long holds in %s/%s with ties and stable editor mapping', (num, den) => {
	const notes: Note[] = [{ pitch: 61, offset: [0, 1], duration: [3 * num, den], articulation: 'accent', showAccidental: true }];
	for (const { abc, noteAnchors } of render(notes, [num, den], 3)) {
		expect(engravedBars(abc)).toEqual([num / den, num / den, num / den]);
		expect(noteAnchors.map(a => a.sourceIndex)).toEqual([0, 0, 0]);
		expect(abc.match(/!>!/g)).toHaveLength(1);
		expect(abc.match(/-/g)).toHaveLength(2);
	}
});

it('Keeps attack decorations on the head, glissando on the tail, and existing outgoing ties', () => {
	const note: Note = { pitch: 61, offset: [3, 4], duration: [1, 2], articulation: 'accent', showAccidental: true, gliss: true, tied: true };
	const { display, sourceMap } = prepareRhythmNotation([note], [4, 4]);
	const pitched = display.filter(n => n.pitch !== null);
	expect(pitched).toEqual([
		{ ...note, duration: [1, 4], gliss: undefined },
		{ ...note, offset: [1, 1], duration: [1, 4], articulation: undefined, showAccidental: undefined }
	]);
	expect(sourceMap.slice(-2)).toEqual([0, 0]);
});

it('Pads silent gaps without losing source indices or a pickup boundary', () => {
	const notes: Note[] = [{ pitch: 60, offset: [3, 4], duration: [1, 4] }, { pitch: 62, offset: [3, 2], duration: [1, 2] }];
	for (const { abc, noteAnchors } of render(notes)) {
		expect(engravedBars(abc)).toEqual([1, 1]);
		expect(noteAnchors.map(n => n.sourceIndex)).toEqual([0, 1]);
	}
	const { abc } = tuneToAbcWithMap(sheet({ sections: [section({ bars: 1, pickupLength: [1, 4], notes: notes.slice(0, 1) })] }));
	expect(engravedBars(abc)).toEqual([0.25]);
});

it('Marks isolated fractional triplets explicitly and retains sixteenth triplets', () => {
	const notes: Note[] = [
		{ pitch: 60, offset: [0, 1], duration: [1, 24] },
		{ pitch: 62, offset: [1, 24], duration: [1, 24] },
		{ pitch: 64, offset: [1, 12], duration: [1, 24] },
		{ pitch: 65, offset: [1, 8], duration: [1, 8] },
		{ pitch: 67, offset: [1, 4], duration: [1, 12] },
		{ pitch: null, offset: [1, 3], duration: [2, 3] }
	];
	for (const { abc } of render(notes, [4, 4], 1)) {
		expect(abc).toContain('(3C/2D/2E/2');
		expect(engravedBars(abc)[0]).toBeCloseTo(1, 12);
	}
});

it('Conserves bar lengths across the combined sixteenth/triplet grid', () => {
  for (const start of [0, 3, 4, 6, 8, 9, 11, 18, 33, 44, 47]) {
    for (const length of [1, 3, 4, 5, 6, 7, 8, 9, 12, 16, 24, 48, 49]) {
      const notes: Note[] = [
        { pitch: 60, offset: [start, 48], duration: [length, 48] },
        { pitch: null, offset: [start + length, 48], duration: [96 - start - length, 48] }
      ].filter(n => n.duration[0] > 0) as Note[];
      for (const { abc } of render(notes)) {
        const bars = engravedBars(abc);
        expect(bars, `Start ${start}/48, length ${length}/48: ${abc}`).toHaveLength(2);
        bars.forEach(bar => expect(bar).toBeCloseTo(1, 12));
      }
    }
  }
});

it('Keeps the spelling of a tied chromatic pitch across a harmonic change', () => {
  const notes: Note[] = [{ pitch: 61, offset: [3, 4], duration: [1, 2] }];
  const harmony = [
    { chord: { root: 'A' as const, quality: '7' as const }, scaleId: '', startOffset: [0, 1] as [number, number], duration: [1, 1] as [number, number] },
    { chord: { root: 'Db' as const, quality: 'maj7' as const }, scaleId: '', startOffset: [1, 1] as [number, number], duration: [1, 1] as [number, number] }
  ];
  const phrase: Phrase = { id: 'tie', name: 'Tie', key: 'C', timeSignature: [4, 4], notes, harmony,
    category: 'user', source: 'user', tags: [], difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, lengthBars: 2 } };
  const results = [phraseToAbcWithMap(phrase), tuneToAbcWithMap(sheet({ sections: [section({ bars: 2, notes, harmony })] }))];
  for (const { abc, noteAnchors } of results) {
    expect(noteAnchors.map(a => abc.slice(a.startChar, a.endChar))).toEqual(['^C2-', '^C2']);
  }
});

it('Keeps consecutive complete triplets grouped in threes after an offbeat entrance', () => {
  const notes: Note[] = [
    ...Array.from({ length: 6 }, (_, i): Note => ({ pitch: 60 + i, offset: [3 + i * 2, 24], duration: [1, 12] })),
    { pitch: 67, offset: [5, 8], duration: [3, 8] }
  ];
  for (const { abc } of render(notes, [4, 4], 1)) {
    expect(abc.match(/\(3/g)).toHaveLength(2);
    expect(abc).not.toContain('(3:2:6');
    expect(engravedBars(abc)[0]).toBeCloseTo(1, 12);
  }
});
