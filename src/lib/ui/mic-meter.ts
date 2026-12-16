import type { InputCeiling } from '$lib/audio/input-ceiling';

/**
 * The mic meter's lamps (components/practice/MicMeter.svelte): which light at
 * which level, and what the meter says to a screen reader. Pure, so the
 * component only draws.
 */

/**
 * Lowest level each lamp lights at, in dB below full scale. Twelve lamps 4 dB
 * apart from −44, except the last, which lights within 1 dB of full scale:
 * exactly where `input-ceiling.ts` calls a block "on the ceiling"
 * (`CEILING_PEAK`; a test holds the two together).
 */
export const MIC_SEGMENT_FLOORS = [-44, -40, -36, -32, -28, -24, -20, -16, -12, -8, -4, -1] as const;

/** From this lamp up, and under the top one, the lamps are brass: getting hot. */
export const MIC_WARM_FROM = 9;

/** How many lamps a level lights. */
export function litSegments(levelDb: number): number {
	let lit = 0;
	for (const floor of MIC_SEGMENT_FLOORS) if (levelDb >= floor) lit++;
	return lit;
}

/** The meter in words. */
export function micMeterText(levelDb: number, atLimit: boolean): string {
	if (atLimit) return 'Microphone at its limit';
	if (litSegments(levelDb) === 0) return 'Microphone quiet';
	return `Microphone ${Math.round(-levelDb)} decibels below its limit`;
}

/** The Settings check wants this much playing before it calls a microphone fine. */
export const MIC_CHECK_MIN_LOUD_SECONDS = 1;

export type MicCheckVerdict = 'quiet' | 'ok' | 'limit';

/**
 * What the Settings microphone check found. The limit is called as soon as
 * the monitor calls it; a pass needs a real stretch of playing first, since
 * a quiet room passes any microphone.
 */
export function micCheckVerdict(state: Pick<InputCeiling, 'atLimit' | 'loudSeconds'>): MicCheckVerdict {
	if (state.atLimit) return 'limit';
	return state.loudSeconds >= MIC_CHECK_MIN_LOUD_SECONDS ? 'ok' : 'quiet';
}

export const MIC_CHECK_MESSAGES: Record<MicCheckVerdict, string> = {
	quiet: 'Not enough playing heard. Play a few of your loudest notes while the check runs.',
	ok: 'Your microphone has room above your loudest notes.',
	limit:
		'Your microphone reached its limit. Lower the input level in your computer’s sound settings or step back, then check again.'
};
