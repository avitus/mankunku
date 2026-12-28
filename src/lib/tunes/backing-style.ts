import type { BackingStyle } from '$lib/types/instruments';
import type { Tune } from '$lib/types/tune';

export const TUNE_STYLE_DESCRIPTIONS: Record<BackingStyle, string> = {
	swing: 'Walking bass, light comping and a swinging ride.',
	'bossa-nova': 'A relaxed Latin pulse with straight eighths.',
	ballad: 'An open, unhurried accompaniment with a gentle swing.',
	straight: 'An even eighth-note pulse with a steady rhythm section.'
};

/** Validate persisted and community data before it reaches the audio engine. */
export function isBackingStyle(value: unknown): value is BackingStyle {
	return value === 'swing' || value === 'bossa-nova' || value === 'ballad' || value === 'straight';
}

/** Keep only valid personal choices when settings are read from storage or cloud. */
export function cleanTuneBackingStyles(value: unknown): Record<string, BackingStyle> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([, style]) => isBackingStyle(style)));
}

type StyleInput = Pick<Tune, 'style' | 'backingStyle'> & { id?: string };
export type TuneStyleSource = 'Saved' | 'From chart marking' | 'Default';

/** Keep provenance alongside the choice, even when a saved style matches the marking. */
export function resolveTuneBackingStyle(
	tune: StyleInput,
	personal: Record<string, BackingStyle> = {}
): { style: BackingStyle; source: TuneStyleSource } {
	const override = tune.id && Object.hasOwn(personal, tune.id) ? personal[tune.id] : undefined;
	if (isBackingStyle(override)) return { style: override, source: 'Saved' };
	if (isBackingStyle(tune.backingStyle)) return { style: tune.backingStyle, source: 'Saved' };

	const marking = tune.style?.toLowerCase() ?? '';
	if (/\bbossa\b/.test(marking)) return { style: 'bossa-nova', source: 'From chart marking' };
	if (/\bballad\b/.test(marking)) return { style: 'ballad', source: 'From chart marking' };
	if (/\b(straight|rock|funk|latin)\b/.test(marking)) return { style: 'straight', source: 'From chart marking' };
	if (/\bswing\b/.test(marking)) return { style: 'swing', source: 'From chart marking' };
	return { style: 'swing', source: 'Default' };
}

export function tuneBackingStyle(tune: StyleInput, personal?: Record<string, BackingStyle>): BackingStyle {
	return resolveTuneBackingStyle(tune, personal).style;
}
