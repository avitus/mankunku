import type { Phrase } from '$lib/types/music';

/** Personal copies retain the exact source window for duplicate detection.
 * Older saves also appended the reference to the title. Only strip a suffix
 * that matches this copy, so a renamed lick keeps the player's own title. */
export function lickPresentation(lick: Pick<Phrase, 'name' | 'tags'>): {
	title: string;
	reference: string | undefined;
	tags: string[];
} {
	const reference = lick.tags.find((tag) => tag.startsWith('wjazzd:'))?.split(':')[1];
	const suffix = reference ? ` · WJD ${reference}` : '';
	return {
		title: suffix && lick.name.endsWith(suffix) ? lick.name.slice(0, -suffix.length) : lick.name,
		reference,
		tags: lick.tags.filter((tag) =>
			tag !== 'practice' && tag !== 'user-entered' && !tag.startsWith('wjazzd:')
		)
	};
}
