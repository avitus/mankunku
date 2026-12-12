import type { BackingStyle } from '$lib/types/instruments';
import type { PitchClass } from '$lib/types/music';

/** One full take that shows the graded section marks in one style. */
export interface SectionMarkGuide {
	readonly tuneId: string;
	/** Fixed for a test chart. A built-in tune plays in its own key. */
	readonly key?: PitchClass;
	readonly style: BackingStyle;
	readonly tempo: number;
	readonly solos: number;
	readonly seed: number;
	readonly label: string;
}

/**
 * The listening guides for the graded section marks, one per style. Each plays the head, the solo
 * choruses and the head again with nothing but the band, so the only new sound is the drummer's
 * mark at the end of a section.
 */
export const SECTION_MARK_GUIDES = {
	'marks-swing': { tuneId: 'ls-rhythm-changes', style: 'swing', tempo: 160, solos: 1, seed: 0, label: 'Swing' },
	'marks-bossa': { tuneId: 'scenario-all-the-things-you-are', key: 'Ab', style: 'bossa-nova', tempo: 160, solos: 1, seed: 16, label: 'Bossa' },
	'marks-ballad': { tuneId: 'ls-mankunku-blues', style: 'ballad', tempo: 92, solos: 2, seed: 9, label: 'Ballad' },
	'marks-straight': { tuneId: 'scenario-fly-me-to-the-moon', key: 'C', style: 'straight', tempo: 144, solos: 1, seed: 11, label: 'Straight' }
} as const satisfies Record<string, SectionMarkGuide>;

export type SectionMarkGuideId = keyof typeof SECTION_MARK_GUIDES;
export const isSectionMarkGuide = (example: string): example is SectionMarkGuideId => example in SECTION_MARK_GUIDES;
