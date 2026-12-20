/**
 * Where a harmonic lock can be reported depends on the horn.
 *
 * A 2nd-harmonic lock reports twice the played note and a 3rd-harmonic lock
 * three times it, so the band a correction may act in follows the notes the
 * instrument has. Until 2026-12-16 both bands were fixed numbers measured on
 * tenor takes (54 of the corpus's 61 recordings), applied to every
 * instrument: a soprano's low D, locked, was reported at 523 Hz and the rule
 * stopped at 500.
 */
import { describe, it, expect } from 'vitest';
import { harmonicLockBandsFor } from '$lib/audio/harmonic-lock-bands';
import { DEFAULT_HARMONIC_LOCK_BANDS } from '$lib/audio/pitch-frame';
import { INSTRUMENTS, type InstrumentId } from '$lib/types/instruments';
import { frequencyToMidi, midiToFrequency } from '$lib/music/intervals';

const SAXES: InstrumentId[] = ['soprano-sax', 'alto-sax', 'tenor-sax'];
/** Half a semitone, the margin a band keeps round its outermost notes. */
const HALF = 0.5;

describe('harmonicLockBandsFor', () => {
	it('puts a saxophone\'s octave band on twice its lower register: written Bb3 to C#5', () => {
		for (const id of SAXES) {
			const instrument = INSTRUMENTS[id];
			const band = harmonicLockBandsFor(instrument).octaveUp;
			// As written pitches the band is the same on every saxophone.
			const writtenLow = frequencyToMidi(band.minFrequency) + instrument.transpositionSemitones;
			const writtenHigh = frequencyToMidi(band.maxFrequency) + instrument.transpositionSemitones;
			expect(writtenLow).toBeCloseTo(58 + 12 - HALF, 6); // Bb3, an octave up
			expect(writtenHigh).toBeCloseTo(73 + 12 + HALF, 6); // C#5, an octave up
		}
	});

	it('gives the tenor 202–508 Hz, the alto 269–679 Hz and the soprano 403–1017 Hz', () => {
		/** An instrument's octave-up band. */
		const band = (id: InstrumentId) => harmonicLockBandsFor(INSTRUMENTS[id]).octaveUp;
		expect(band('tenor-sax').minFrequency).toBeCloseTo(201.7, 1);
		expect(band('tenor-sax').maxFrequency).toBeCloseTo(508.4, 1);
		expect(band('alto-sax').minFrequency).toBeCloseTo(269.3, 1);
		expect(band('alto-sax').maxFrequency).toBeCloseTo(678.6, 1);
		expect(band('soprano-sax').minFrequency).toBeCloseTo(403.5, 1);
		expect(band('soprano-sax').maxFrequency).toBeCloseTo(1016.7, 1);
	});

	it('covers the soprano\'s low D and its written Bb4, and neither on a tenor', () => {
		/** Whether an instrument's octave-up band holds a reported frequency. */
		const inBand = (id: InstrumentId, hz: number) => {
			const { minFrequency, maxFrequency } = harmonicLockBandsFor(INSTRUMENTS[id]).octaveUp;
			return hz >= minFrequency && hz <= maxFrequency;
		};
		// Concert C4 (262 Hz) and Ab4 (419 Hz), each reported an octave up.
		expect(inBand('soprano-sax', 523.3)).toBe(true);
		expect(inBand('soprano-sax', 838)).toBe(true);
		expect(inBand('tenor-sax', 523.3)).toBe(false);
		expect(inBand('tenor-sax', 838)).toBe(false);
		// A tenor E3 reported as E4: under a soprano that would fold below the horn.
		expect(inBand('tenor-sax', 330)).toBe(true);
		expect(inBand('soprano-sax', 330)).toBe(false);
	});

	it('never folds to a note below the horn: every band starts at or above its lowest note\'s harmonic', () => {
		for (const id of SAXES) {
			const instrument = INSTRUMENTS[id];
			const lowest = midiToFrequency(instrument.concertRangeLow - HALF);
			const bands = harmonicLockBandsFor(instrument);
			expect(bands.octaveUp.minFrequency / 2).toBeGreaterThanOrEqual(lowest - 1e-9);
			expect(bands.twelfthUp.minFrequency / 3).toBeGreaterThanOrEqual(lowest - 1e-9);
		}
	});

	it('leaves the soprano no twelfth band: the measured ceiling, 600 Hz, is under three times its lowest note', () => {
		const { minFrequency, maxFrequency } = harmonicLockBandsFor(INSTRUMENTS['soprano-sax']).twelfthUp;
		expect(minFrequency).toBeGreaterThan(maxFrequency);
		const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']).twelfthUp;
		expect(tenor.minFrequency).toBeCloseTo(302.6, 1);
		expect(tenor.maxFrequency).toBe(DEFAULT_HARMONIC_LOCK_BANDS.twelfthUp.maxFrequency);
	});

	it('never reaches outside the measured bands', () => {
		for (const id of Object.keys(INSTRUMENTS) as InstrumentId[]) {
			const bands = harmonicLockBandsFor(INSTRUMENTS[id]);
			for (const key of ['octaveUp', 'twelfthUp'] as const) {
				expect(bands[key].minFrequency).toBeGreaterThanOrEqual(DEFAULT_HARMONIC_LOCK_BANDS[key].minFrequency);
				expect(bands[key].maxFrequency).toBeLessThanOrEqual(DEFAULT_HARMONIC_LOCK_BANDS[key].maxFrequency);
			}
		}
	});

	it('keeps the measured bands for an instrument with no mechanical floor, and for none', () => {
		// No recording of these instruments exists to measure a band on, and a
		// trumpet's pedal tone or a dropped string goes under the declared range.
		for (const id of Object.keys(INSTRUMENTS) as InstrumentId[]) {
			if (INSTRUMENTS[id].mechanicalFloor) continue;
			expect(harmonicLockBandsFor(INSTRUMENTS[id])).toEqual(DEFAULT_HARMONIC_LOCK_BANDS);
		}
		expect(harmonicLockBandsFor(undefined)).toEqual(DEFAULT_HARMONIC_LOCK_BANDS);
	});

	it('lets the series test read a saxophone\'s band up to 510 Hz, the tenor\'s whole band', () => {
		// Measured on the tenor's band, to its ceiling (2026-12-19). Above it
		// nothing was measured, so an alto's and a soprano's stop there too.
		const tenor = harmonicLockBandsFor(INSTRUMENTS['tenor-sax']).octaveUp;
		expect(tenor.seriesMaxFrequency).toBe(tenor.maxFrequency);
		expect(harmonicLockBandsFor(INSTRUMENTS['alto-sax']).octaveUp.seriesMaxFrequency).toBe(510);
		expect(harmonicLockBandsFor(INSTRUMENTS['soprano-sax']).octaveUp.seriesMaxFrequency).toBe(510);
	});

	it('names no series ceiling where no instrument does: the measured 370 Hz stands', () => {
		expect(DEFAULT_HARMONIC_LOCK_BANDS.octaveUp.seriesMaxFrequency).toBeUndefined();
		expect(harmonicLockBandsFor(undefined).octaveUp.seriesMaxFrequency).toBeUndefined();
	});

	it('names the lower-register top on every instrument with a mechanical floor', () => {
		for (const id of Object.keys(INSTRUMENTS) as InstrumentId[]) {
			const instrument = INSTRUMENTS[id];
			if (!instrument.mechanicalFloor) continue;
			// Written C#5, the last note before the octave key.
			expect(instrument.lowerRegisterTop! + instrument.transpositionSemitones).toBe(73);
		}
	});
});
