/**
 * A saved take's pitches as its player reads them. Everything stored with a
 * take, and everything in its export, is concert pitch; /diagnostics shows
 * the written pitch of the instrument, as the rest of the app does.
 */
import { CHORD_DEFINITIONS, type ChordDefinition } from '$lib/music/chords';
import { lickMode } from '$lib/music/mode';
import {
	displayPitchClass,
	midiToDisplayName,
	resolveUseFlats,
	spellingContextAt
} from '$lib/music/notation';
import { concertKeyToWritten, concertToWritten, transposePitchClass } from '$lib/music/transposition';
import type { RecordingMetadata } from '$lib/persistence/audio-store';
import type { ScaleType } from '$lib/tonality/tonality';
import type { InstrumentConfig } from '$lib/types/instruments';
import {
	PITCH_CLASSES,
	type ChordQuality,
	type HarmonicSegment,
	type Mode,
	type Phrase,
	type PitchClass
} from '$lib/types/music';

export interface WrittenTakeSource {
	/** Concert key the take was saved with. */
	key: string | null | undefined;
	/** The lick it played, when the library still has it: says major or minor. */
	lick?: Phrase | null;
	/** The concert chords the line was played over; spell its notes as its chart does. */
	harmony?: readonly HarmonicSegment[] | null;
	/** The scale the session was played in (a `ScaleDefinition.id`). */
	scaleId?: string;
}

export interface WrittenTake {
	/** Written key, or null when the take has none the app knows. */
	key: PitchClass | null;
	mode: Mode;
	scaleId?: string;
	harmony: readonly HarmonicSegment[] | null;
	/** Semitones from concert to written. */
	transposition: number;
	midi(concertMidi: number): number;
	/** Written note name, spelled against `concertChord` where one is given, else the take's opening chord or key. */
	note(concertMidi: number, concertChord?: string): string;
	/** A backing-log chord name moved to written pitch; other text is returned as it is. */
	chord(concertChord: string): string;
}

/** Read a backing-log chord (`chordSymbol`'s root + quality text) back into its parts. */
function parseLoggedChord(text: string): { root: PitchClass; quality: ChordQuality; suffix: string } | null {
	const match = /^([A-G][#b]?)(.*)$/.exec(text);
	if (!match) return null;
	const root = match[1] as PitchClass;
	const definition = Object.values(CHORD_DEFINITIONS).find((d: ChordDefinition): boolean => d.symbol === match[2]);
	if (!PITCH_CLASSES.includes(root) || !definition) return null;
	return { root, quality: definition.quality, suffix: match[2] };
}

/**
 * The scale a saved take was played in: the one saved with the take, else the
 * one its session row holds. A take outlives its session row (300 takes are
 * kept, 100 sessions), so the row alone left an older take with no scale and
 * its notes spelled by the key's default. Takes saved before 2026-12-22 carry
 * none and have only the row.
 */
export function recordingScaleType(
	metadata: Pick<RecordingMetadata, 'scaleType'> | null | undefined,
	session: { scaleType?: ScaleType } | null | undefined
): ScaleType | undefined {
	return metadata?.scaleType ?? session?.scaleType;
}

/** A saved take's key, notes and backing chords in the written pitch of `instrument`. */
export function writtenTake(source: WrittenTakeSource, instrument: InstrumentConfig): WrittenTake {
	const transposition = instrument.transpositionSemitones;
	const concertKey = PITCH_CLASSES.find((pc: PitchClass): boolean => pc === source.key) ?? null;
	const key = concertKey && concertKeyToWritten(concertKey, instrument);
	const mode = source.lick ? lickMode(source.lick) : 'major';
	const { scaleId, harmony = null } = source;

	return {
		key,
		mode,
		scaleId,
		harmony,
		transposition,
		midi: (concertMidi: number): number => concertToWritten(concertMidi, instrument),
		/** The written name of a concert note, spelled against its chord, else the take's harmony or key. */
		note(concertMidi: number, concertChord?: string): string {
			const written = concertToWritten(concertMidi, instrument);
			if (!key) return midiToDisplayName(written, true);
			const chord = concertChord ? parseLoggedChord(concertChord) : null;
			const sounding: HarmonicSegment[] | null = chord && [
				{ chord, scaleId: '', startOffset: [0, 1], duration: [1, 1] }
			];
			const spelling = spellingContextAt({
				displayKey: key,
				harmony: sounding ?? harmony,
				offset: 0,
				transpositionSemitones: transposition,
				scaleId,
				mode
			});
			return midiToDisplayName(written, resolveUseFlats(written, spelling));
		},
		/** A backing-log chord name in written pitch; text that is no chord is returned as it is. */
		chord(concertChord: string): string {
			const chord = parseLoggedChord(concertChord);
			if (!chord) return concertChord;
			const root = transposePitchClass(chord.root, transposition);
			return `${key ? displayPitchClass(root, key, mode) : root}${chord.suffix}`;
		}
	};
}
