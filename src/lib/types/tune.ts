import type { BackingStyle } from './instruments';
import type { DifficultyMetadata, Fraction, HarmonicSegment, Note, PitchClass } from './music';

/**
 * Tune data model.
 *
 * A tune is a full song form — melody plus complete harmony — organized
 * into labeled sections (A, B, Intro, …) with repeat and ending markers.
 * Sections keep their own `notes`/`harmony` with SECTION-LOCAL offsets
 * (whole-note units, starting at [0,1]); `flattenTune` in
 * `$lib/tunes/flatten` produces the continuous form that the notation
 * renderer and backing-track engine consume.
 *
 * Like all phrase data, pitches and keys are CONCERT pitch — transposition to
 * written pitch happens only at display time.
 */

export type TuneSource =
	| 'curated'
	| 'user'
	| 'imported-ireal'
	| 'imported-biab'
	| 'imported-pdf'
	| string;

/** Printed performance instruction at a section-local whole-note offset. */
export interface TuneDirection {
	offset: Fraction;
	text: 'N.C.' | 'Fine' | 'Solo break';
	/** The printed instruction has a dashed continuation to the end of its measure. */
	extendsToBarline?: boolean;
}

/** Dimensions of a short, open-ended volta in staff spaces. */
export interface PrintedEndingBracket {
	width: number;
	height: number;
}

export interface TuneSection {
	printedEndingBracket?: PrintedEndingBracket;
	/** Printed repeat signs with wings extending beyond both outside staff lines. */
	repeatWings?: 'start' | 'end' | 'both';
	/** Number of full bars per printed staff in the source part when its layout is regular. */
	printedBarsPerLine?: number;
	/** The printed second ending starts at the margin of a fresh staff. */
	endingAtLeftMargin?: boolean;
	directions?: TuneDirection[];
	/** Override solo omission. By default, solo choruses skip sections labelled Intro. */
	omitFromSolos?: boolean;
	/** Section label shown on the chart: 'A', 'B', 'Intro', 'Coda', … */
	label: string;
	/** An explicitly placed mark, even if the preceding section has the same label. */
	labelExplicit?: boolean;
	/** Length of the section in bars. Authoritative even when melody is sparse or empty. */
	bars: number;
	/** Opens a repeat (`|:`) at the start of this section. */
	repeatStart?: boolean;
	/** Closes a repeat (`:|`) at the end of this section. */
	repeatEnd?: boolean;
	/** Marks this section as a numbered volta ending. */
	ending?: 1 | 2;
	/**
	 * Printed length of this section's first bar when it is an anacrusis
	 * (pickup), in whole-note units; `0 < pickupLength < one bar`. The bar
	 * still occupies a FULL `timeSignature` bar on the timeline — its melody
	 * is right-aligned and the offsets already carry the leading silence —
	 * so playback, backing and every bar-indexed consumer stay uniform.
	 * Notation engraves the bar at this length, and it occupies no
	 * bars-per-line column (`$lib/music/pickup` resolves it, with a legacy
	 * inference for pre-field imports).
	 */
	pickupLength?: Fraction;
	/** Melody, offsets relative to the section start. Empty for harmony-only sheets. */
	notes: Note[];
	/** Harmony, offsets relative to the section start. */
	harmony: HarmonicSegment[];
}

export interface Tune {
	id: string;
	title: string;
	composer?: string;
	/** Concert-pitch key. */
	key: PitchClass;
	timeSignature: [number, number];
	/** Feel/style label, e.g. 'Medium Swing', 'Ballad'. */
	style?: string;
	/** Explicit accompaniment choice. When absent, use the chart marking or default. */
	backingStyle?: BackingStyle;
	tags: string[];
	sections: TuneSection[];
	source: TuneSource;
	difficulty?: DifficultyMetadata;
	/**
	 * Storage path of the original imported PDF in the `tunes` bucket
	 * (`{uid}/{id}.pdf`), when this sheet came from a PDF import. Round-trips
	 * through the cloud row so reconcile never clobbers it.
	 */
	pdfUrl?: string;
}
