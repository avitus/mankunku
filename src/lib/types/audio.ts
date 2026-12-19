import type { BackingInstrument, BackingStyle } from './instruments';

export interface DetectedNote {
	/** MIDI note number (concert pitch) */
	midi: number;
	/** Cents deviation from nearest MIDI note (-50 to +50) */
	cents: number;
	/** Onset time relative to recording start, in seconds */
	onsetTime: number;
	/** Duration in seconds */
	duration: number;
	/** Pitch detection clarity (0-1) */
	clarity: number;
	/**
	 * True when the note was recovered from sub-threshold frames by the
	 * segmenter's ghost-note pass (`findGhostNotes`). Informational: a ghost
	 * is scored by its nearest semitone like any other note. Omitted on
	 * ordinary notes.
	 */
	ghost?: true;
	/**
	 * True when the note was read from the fine pitch track (`findBriefNotes`):
	 * a note shorter than the detector's window that the frames blended into
	 * its neighbours. Informational: it is scored like any other note.
	 * Omitted on ordinary notes.
	 */
	brief?: true;
}

export type MicPermissionState = 'prompt' | 'granted' | 'denied' | 'unavailable';

export type AudioEngineState = 'uninitialized' | 'loading' | 'ready' | 'playing' | 'recording' | 'error';

export interface PlaybackOptions {
	/** BPM */
	tempo: number;
	/** Swing ratio: 0.5 = straight, 0.67 = triplet, 0.8 = heavy */
	swing: number;
	/** Count-in beats before recording */
	countInBeats: number;
	/** Enable metronome click */
	metronomeEnabled: boolean;
	/** Metronome volume (0-1) */
	metronomeVolume: number;
	/** Enable backing track accompaniment */
	backingTrackEnabled?: boolean;
	/** Comping instrument: piano or organ */
	backingInstrument?: BackingInstrument;
	/** Backing track volume (0-1) */
	backingTrackVolume?: number;
	/** Backing track musical style */
	backingStyle?: BackingStyle;
	/** Reproducible variation for this playback session. */
	backingPerformanceSeed?: number;
	/** Captured/scripted lab observations for fixed playback; rolling playback owns its live observation windows. */
	backingSoloFeatures?: readonly import('../audio/ensemble-plan').SoloFeature[];
}
