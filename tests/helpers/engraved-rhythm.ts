import abcjs from 'abcjs';

/** Read the melody voice with the actual ABC parser, including tuplet scaling. */
export function engravedBars(abc: string): number[] {
	const bars: number[] = [];
	let length = 0, multiplier = 1;
	for (const line of abcjs.parseOnly(abc)[0].lines) {
		for (const el of line.staff?.[0]?.voices?.[0] ?? []) {
			if (el.el_type === 'note') {
				// abcjs's public VoiceItemNote omits these parser fields.
				const tuplet = el as typeof el & { startTriplet?: number; tripletMultiplier?: number; endTriplet?: boolean };
				if (tuplet.startTriplet) multiplier = tuplet.tripletMultiplier ?? 1;
				length += Number(el.duration) * multiplier;
				if (tuplet.endTriplet) multiplier = 1;
			} else if (el.el_type === 'bar' && length > 1e-9) {
				bars.push(length);
				length = 0;
			}
		}
	}
	if (length > 1e-9) bars.push(length);
	return bars;
}
