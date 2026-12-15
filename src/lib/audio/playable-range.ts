/**
 * A detected note below the horn's lowest fingering is not the player.
 *
 * The pitch detector listens from 80 Hz for every instrument
 * (`DEFAULT_MIN_FREQUENCY`, pitch-frame.ts), so on a soprano, whose lowest
 * note is concert Ab3 (208 Hz), more than an octave of the bass register is
 * heard and cannot be played. When speaker cancellation fails, backing that
 * reaches the microphone is read there as a confident note once the sax lets
 * go, and saved as 1.2–1.6 s long because a take's last note runs to the end
 * of the recording. On 2026-12-14 two soprano takes with every played note
 * right were charged for one (concert G2 and G3, saved 0.496 and 0.704), and
 * 19 of the account's 408 earlier takes carry the same charge. The G3 was
 * later traced to nine frames on a release tail (release-tail.ts), which that
 * rule now drops on any instrument; this one needs no level and no backing
 * schedule, only the horn.
 *
 * The rule applies only where the floor is mechanical
 * (`InstrumentConfig.mechanicalFloor`): a saxophone has no fingering below
 * written Bb3. It is strict, with no margin, because the nearest case is one
 * semitone under the soprano (the G3). A lowest note played more than a
 * quarter-tone flat reads as the semitone below and is dropped, where before
 * it was paired and scored as a wrong pitch; either way it earns no pitch
 * credit. There is no gate at the top: altissimo is the player's limit, not
 * the horn's.
 *
 * Measured before it shipped, on the hosted history to 2026-12-10: across
 * 408 soprano and 1606 tenor ear-training takes, 171 detected notes sat under
 * the floor and none was credited to a written note.
 */
import type { DetectedNote } from '$lib/types/audio';
import type { InstrumentConfig } from '$lib/types/instruments';

export interface PlayableNotes {
	/** Notes the instrument can sound, in their original order. */
	kept: DetectedNote[];
	/** Notes below a mechanical floor: backing, click or room, never the horn. */
	dropped: DetectedNote[];
}

/** Split detected notes into those the instrument can sound and those it cannot. */
export function dropUnplayableNotes(
	detected: DetectedNote[],
	instrument: Pick<InstrumentConfig, 'concertRangeLow' | 'mechanicalFloor'>
): PlayableNotes {
	if (!instrument.mechanicalFloor) return { kept: detected, dropped: [] };
	const kept: DetectedNote[] = [];
	const dropped: DetectedNote[] = [];
	for (const note of detected) {
		(note.midi < instrument.concertRangeLow ? dropped : kept).push(note);
	}
	return { kept, dropped };
}
