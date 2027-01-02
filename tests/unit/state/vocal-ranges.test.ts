import { describe, expect, it } from 'vitest';
import { getEffectiveHighestNote, getInstrument, getInstrumentId, settings } from '$lib/state/settings.svelte';
import { INSTRUMENTS } from '$lib/types/instruments';
import { ALL_CURATED_LICKS } from '$lib/data/licks';
import { transposeEarTrainingLick } from '$lib/phrases/ear-training-pool';
import { fitLickToRange, lickStaffTransposition } from '$lib/phrases/library-loader';
import { cleanVocalRanges } from '$lib/music/vocal-ranges';
import { scoreAttempt } from '$lib/scoring/scorer';

describe('singing ranges', () => {
	it('keeps generic Voice until a preset is selected and rejects corrupt saved limits', () => {
		settings.instrumentId = 'voice';
		settings.highestNote = 72;
		settings.vocalRanges = cleanVocalRanges({ selected: 'constructor', highest: { bass: 120, tenor: 62.5 } });
		expect(settings.vocalRanges).toEqual({});
		expect(getInstrument()).toBe(INSTRUMENTS.voice);
		expect(getEffectiveHighestNote()).toBe(72);
	});

	it.each([
		['soprano', 60, 84, [69, 67]],
		['alto', 55, 76, [69, 67]],
		['tenor', 48, 69, [57, 55]],
		['bass', 40, 64, [57, 55]]
	] as const)('fits Sixth Settles on Fifth to %s in both listening and practice', (selected, low, high, pitches) => {
		settings.instrumentId = 'voice';
		settings.vocalRanges = { selected };
		const instrument = getInstrument();
		expect(getInstrumentId()).toBe('voice');
		expect(instrument.concertRangeLow).toBe(low);
		expect(getEffectiveHighestNote()).toBe(high);
		expect(instrument.highNotePresets).toContain(high);
		expect(Math.min(...instrument.highNotePresets) - low).toBeGreaterThanOrEqual(12);
		expect(Math.max(...instrument.highNotePresets)).toBeLessThanOrEqual(86);
		const lick = ALL_CURATED_LICKS.find(lick => lick.id === 'pfl-005')!;
		const call = transposeEarTrainingLick(lick, 'C', 'major-pentatonic', low, high, lickStaffTransposition(instrument));
		expect(call.notes.map(n => n.pitch)).toEqual(pitches);
		expect(fitLickToRange(lick, instrument, high).notes.map(n => n.pitch)).toEqual(pitches);
	});

	it('scores the tenor call in its new octave and still requires the octave played', () => {
		settings.instrumentId = 'voice';
		settings.vocalRanges = { selected: 'tenor' };
		const instrument = getInstrument();
		const lick = ALL_CURATED_LICKS.find(lick => lick.id === 'pfl-007')!;
		const call = transposeEarTrainingLick(lick, 'C', 'major-pentatonic',
			instrument.concertRangeLow, getEffectiveHighestNote(), lickStaffTransposition(instrument));
		const answer = [57, 60].map((midi, i) => ({
			midi, cents: 0, onsetTime: i * 1.2, duration: 1.2, clarity: 1
		}));
		expect(scoreAttempt(call, answer, 100).notesHit).toBe(2);
		expect(scoreAttempt(call, answer.map(n => ({ ...n, midi: n.midi + 12 })), 100).notesHit).toBe(0);
	});

	it('keeps separate dial limits and leaves other instruments alone', () => {
		settings.instrumentId = 'voice';
		settings.vocalRanges = cleanVocalRanges({ selected: 'bass', highest: { bass: 65, tenor: 67, soprano: 87 } });
		expect(settings.vocalRanges.highest).toEqual({ bass: 65, tenor: 67 });
		expect(getEffectiveHighestNote()).toBe(65);
		settings.vocalRanges.selected = 'tenor';
		expect(getEffectiveHighestNote()).toBe(67);
		settings.instrumentId = 'piano';
		settings.highestNote = null;
		expect(getInstrument()).toBe(INSTRUMENTS.piano);
		expect(getEffectiveHighestNote()).toBe(84);
	});
});
