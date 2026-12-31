import { INSTRUMENTS, type InstrumentConfig } from '$lib/types/instruments';

/** Keep at least an octave available. Allow up to a fourth above the
 * suggested top, within the detector's upper limit (D6). */
function preset<Id extends string>(id: Id, label: string, low: number, high: number): {
	id: Id; label: string; low: number; high: number; instrument: InstrumentConfig;
} {
	const top = Math.min(86, high + 5);
	const bottom = Math.max(low + 12, high - 12);
	const instrument: InstrumentConfig = {
		...INSTRUMENTS.voice,
		concertRangeLow: low,
		concertRangeHigh: high + 1,
		highNotePresets: Array.from({ length: top - bottom + 1 }, (_, index) => top - index),
		preferRangeCenter: true
	};
	return { id, label, low, high, instrument };
}

export const VOCAL_RANGES = [
	preset('soprano', 'Soprano', 60, 84),
	preset('alto', 'Alto', 55, 76),
	preset('tenor', 'Tenor', 48, 69),
	preset('bass', 'Bass', 40, 64)
] as const;

export type VocalRangeId = typeof VOCAL_RANGES[number]['id'];
export type VocalRanges = {
	selected?: VocalRangeId;
	highest?: Partial<Record<VocalRangeId, number>>;
};

/** Reject unknown presets and limits that the dial cannot display. */
export function cleanVocalRanges(value: unknown): VocalRanges {
	if (!value || typeof value !== 'object') return {};
	const result: VocalRanges = {};
	const limits = 'highest' in value ? value.highest : null;
	for (const { id, instrument } of VOCAL_RANGES) {
		if ('selected' in value && value.selected === id) result.selected = id;
		if (!limits || typeof limits !== 'object' || !Object.hasOwn(limits, id)) continue;
		const midi = (limits as Record<string, unknown>)[id];
		if (typeof midi === 'number' && instrument.highNotePresets.includes(midi)) {
			result.highest ??= {};
			result.highest[id] = midi;
		}
	}
	return result;
}
