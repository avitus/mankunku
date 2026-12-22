import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { writtenTake } from '$lib/diagnostics/written-take';
import { INSTRUMENTS } from '$lib/types/instruments';
import type { Phrase } from '$lib/types/music';

const tenor = INSTRUMENTS['tenor-sax'];
const alto = INSTRUMENTS['alto-sax'];
const concert = { ...tenor, transpositionSemitones: 0 };

describe('a saved take as its instrument reads it', () => {
	it('moves the key, the notes and the note numbers together', () => {
		const take = writtenTake({ key: 'C' }, tenor);
		expect(take.key).toBe('D');
		// Tenor reads a major ninth up.
		expect(take.midi(60)).toBe(74);
		expect(take.note(60)).toBe('D5');
		expect(writtenTake({ key: 'C' }, alto).note(60)).toBe('A4');
		expect(writtenTake({ key: 'C' }, concert).note(60)).toBe('C4');
	});

	it('spells accidentals for the written key', () => {
		// Written D has F# and C#; written Eb has Ab, Bb and Eb.
		expect(writtenTake({ key: 'C' }, tenor).note(64)).toBe('F#5');
		expect(writtenTake({ key: 'Db' }, tenor).note(61)).toBe('Eb5');
	});

	it("uses the session's scale where the key alone says nothing", () => {
		// Concert Bb blues is written C on tenor: its b7 is Bb, never A#.
		expect(writtenTake({ key: 'Bb', scaleId: 'blues.minor' }, tenor).note(56)).toBe('Bb4');
	});

	it("reads a minor lick's key as minor", () => {
		const lick = { key: 'C', mode: 'minor', notes: [], harmony: [] } as unknown as Phrase;
		// Concert G minor is A minor on tenor, and its leading tone is G#.
		const take = writtenTake({ key: 'G', lick }, tenor);
		expect(take.mode).toBe('minor');
		expect(take.note(54)).toBe('G#4');
	});

	it('moves the backing chords and spells the band against them', () => {
		const take = writtenTake({ key: 'C' }, tenor);
		expect(take.chord('CΔ7')).toBe('DΔ7');
		expect(take.chord('D-7b5')).toBe('E-7b5');
		expect(take.chord('G7')).toBe('A7');
		// The third of the written A7 is C#; the b3 of a written C-7 is Eb.
		expect(take.note(59, 'G7')).toBe('C#5');
		expect(take.note(61, 'Bb-7')).toBe('Eb5');
		// Text that is no chord is left alone.
		expect(take.chord('N.C.')).toBe('N.C.');
	});

	it('leaves a take with no usable key named in written pitch', () => {
		const take = writtenTake({ key: undefined }, tenor);
		expect(take.key).toBeNull();
		expect(take.note(56)).toBe('Bb4');
	});
});

it('/diagnostics names no pitch, key or chord except through the written take', () => {
	const page = readFileSync('src/routes/diagnostics/+page.svelte', 'utf8');
	expect(page).not.toMatch(/midiToDisplayName|concertKeyToWritten/);
	expect(page).not.toMatch(/\{(seg|s)\.chord\}|=> s\.chord\)/);
	expect(page).not.toContain('({n.midi})');
	expect(page).toContain('transpositionSemitones={take.transposition}');
});
