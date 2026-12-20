/**
 * Where a harmonic lock can be reported, by instrument.
 *
 * The detector can read a note at twice or three times its pitch when the
 * fundamental reaches the microphone weaker than a partial above it
 * (`isOctaveUpLock`, `isTwelfthUpLock` in pitch-frame.ts), and the segmenter
 * folds such a note back down. Which reported frequencies CAN be a lock
 * depends on the notes the instrument has: a fold must land on one of them.
 *
 * Until 2026-12-16 both bands were fixed, and fixed on the tenor: every
 * limit was measured on the recordings to hand, which were tenor takes until
 * the first soprano one on 2026-11-17 (54 of 61 in the corpus that day). So
 * a soprano's low D, read an octave high at 523 Hz, was over a 500 Hz
 * ceiling that meant "the tenor's concert B3, doubled", and a soprano frame
 * flagged at 330 Hz folded to E3, a fourth under the horn.
 *
 * What is derived, and from what:
 *   - The floor of each band, on an instrument whose lowest note is a
 *     mechanical limit (`InstrumentConfig.mechanicalFloor`): the lock of that
 *     lowest note. Nothing lower can be a lock of a note the horn has.
 *   - The octave band's ceiling, where the instrument names its
 *     `lowerRegisterTop`: the lock of that note. The five locks on record
 *     are all lower-register notes (tenor E3 twice and Ab3, soprano Ab4
 *     twice; the last three are the same written Bb4), and an upper-register
 *     note leaks its fingering's first mode an octave down, which is the
 *     shape the test must not mistake for a lock.
 *   - Each band keeps half a semitone round its outermost note, for a horn
 *     played out of tune.
 *   - How far up the octave band the series test reads
 *     (`LockBand.seriesMaxFrequency`, 2026-12-19), where the instrument names
 *     its `lowerRegisterTop`: to the band's ceiling, and never past 510 Hz,
 *     the tenor's, which is as far as it has been measured. The 370 Hz
 *     ceiling it replaces there was set by a tenor palm-key note that this
 *     band already leaves out, and it kept the test from the one note that
 *     needs it most, concert Ab3 read at 415 Hz. An alto's and a soprano's
 *     bands run higher and stop at 510 Hz for the series test: 485 soprano
 *     takes read the same notes with it and without, and no take of either
 *     holds a lock to measure there.
 * What is not: the thresholds inside the band, and the twelfth band's 600 Hz
 * ceiling, which stay as measured. Nothing is ever wider than the measured
 * band (`DEFAULT_HARMONIC_LOCK_BANDS`). An instrument with no mechanical
 * floor keeps that band whole: there is no recording of one to measure, and
 * a pedal tone, a B foot, a dropped string or a voice goes under the range
 * its config declares.
 */
import { midiToFrequency } from '$lib/music/intervals';
import type { InstrumentConfig } from '$lib/types/instruments';
import { DEFAULT_HARMONIC_LOCK_BANDS, OCTAVE_UP_SERIES_MEASURED_MAX, type HarmonicLockBands } from './pitch-frame';

/** Half a semitone: the margin kept round a band's outermost note. */
const TUNING_MARGIN_SEMITONES = 0.5;

/** The lock bands for an instrument; the measured bands for none. */
export function harmonicLockBandsFor(
	instrument?: Pick<InstrumentConfig, 'concertRangeLow' | 'mechanicalFloor' | 'lowerRegisterTop'>
): HarmonicLockBands {
	const measured = DEFAULT_HARMONIC_LOCK_BANDS;
	if (!instrument?.mechanicalFloor) return measured;
	const lowest = midiToFrequency(instrument.concertRangeLow - TUNING_MARGIN_SEMITONES);
	const octaveCeiling =
		instrument.lowerRegisterTop === undefined
			? measured.octaveUp.maxFrequency
			: 2 * midiToFrequency(instrument.lowerRegisterTop + TUNING_MARGIN_SEMITONES);
	const octaveMax = Math.min(measured.octaveUp.maxFrequency, octaveCeiling);
	return {
		octaveUp: {
			minFrequency: Math.max(measured.octaveUp.minFrequency, 2 * lowest),
			maxFrequency: octaveMax,
			...(instrument.lowerRegisterTop === undefined
				? {}
				: { seriesMaxFrequency: Math.min(octaveMax, OCTAVE_UP_SERIES_MEASURED_MAX) })
		},
		twelfthUp: {
			minFrequency: Math.max(measured.twelfthUp.minFrequency, 3 * lowest),
			maxFrequency: measured.twelfthUp.maxFrequency
		}
	};
}
