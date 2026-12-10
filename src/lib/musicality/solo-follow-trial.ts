import { SOLO_ARC_BARS, SOLO_ARC_RECIPE } from './scenarios/blues-solo-arc';
import { SETUP_SOLO_BARS, SETUP_SOLO_RECIPE } from './scenarios/rhythm-solo-setups';
import { createDrySoloReader, prepareRecordedTenor } from './drum-space-trial';
import type { SoloObservationWindow } from '$lib/audio/solo-observer';

/**
 * Two bands over one recorded solo. `following` hears the solo as it sounds.
 * `form-only` hears nothing, which is the released band.
 */
export type SoloFollowCondition = 'following' | 'form-only';
/**
 * The dry stem's soft chorus sits under the listener's 0.01 activity floor.
 * The band hears it four times hotter, about the level of a close microphone.
 * Playback is not changed.
 */
export const SOLO_FOLLOW_INPUT_GAIN = 4;

/** The recorded solos a band can follow, by the listening guide that plays them. */
export const FOLLOW_SOLOS = {
	'soloist-follow': { chart: 'blues-solo-arc', tempo: SOLO_ARC_RECIPE.tempo, bars: SOLO_ARC_BARS },
	'soloist-setups': { chart: 'rhythm-solo-setups', tempo: SETUP_SOLO_RECIPE.tempo, bars: SETUP_SOLO_BARS }
} as const;
export type FollowSolo = keyof typeof FOLLOW_SOLOS;

export interface SoloFollowHeard {
	readonly barIndex: number;
	readonly status: SoloObservationWindow['status'];
	readonly noteDensity: number;
	readonly intensity?: number;
	/** Heard before the bar had finished, in time for the very next bar. */
	readonly early?: true;
}

/** Put the recorded solo where it sounds in a longer performance, with silence before it. */
export function placeSolo(pcm: Float32Array, sampleRate: number, tempo: number, startBar: number): Float32Array {
	if (!startBar) return pcm;
	const lead = Math.round(startBar * 240 / tempo * sampleRate);
	const placed = new Float32Array(lead + pcm.length);
	placed.set(pcm, lead);
	return placed;
}

/**
 * Both bands analyse the recording, so they take as long to load. Only what
 * reaches the band differs. When the solo starts after a head, the band is
 * handed only the bars of the solo.
 */
export async function prepareSoloFollowTrial(context: AudioContext, destination: AudioNode, sessionId: string, bars: number,
	condition: SoloFollowCondition, startBar = 0, solo: FollowSolo = 'soloist-follow') {
	const { chart, tempo, bars: soloBars } = FOLLOW_SOLOS[solo];
	const tenor = await prepareRecordedTenor(context, destination, chart);
	const heard = tenor.buffer.getChannelData(0).map(sample => sample * SOLO_FOLLOW_INPUT_GAIN), rate = tenor.buffer.sampleRate;
	const reader = await createDrySoloReader(placeSolo(heard, rate, tempo, startBar), rate, sessionId, bars, tempo);
	let delivered = 0;
	const log: SoloFollowHeard[] = [];
	return { ...tenor,
		start(time: number) { tenor.start(time + startBar * 240 / tempo); },
		/** Release each completed bar of the solo to the band once it has sounded. */
		advance(seconds: number, observe: (window: SoloObservationWindow) => boolean) {
			reader.advance(seconds);
			if (condition === 'form-only') return;
			const windows = reader.windows();
			while (delivered < windows.length) {
				const window = windows[delivered++];
				if (window.barIndex < startBar || window.barIndex >= startBar + soloBars) continue;
				if (observe(window)) log.push({ barIndex: window.barIndex, status: window.status, noteDensity: window.noteDensity,
					...(window.feature?.intensity !== undefined ? { intensity: window.feature.intensity } : {}) });
			}
		},
		/**
		 * Called as the band commits a bar: hand it what has been heard of the bar
		 * still sounding, so it can answer in the very next bar.
		 */
		early(seconds: number, observe: (window: SoloObservationWindow) => boolean) {
			if (condition === 'form-only') return;
			reader.advance(seconds);
			const window = reader.preview(seconds);
			if (!window || window.barIndex < startBar || window.barIndex >= startBar + soloBars) return;
			if (observe(window)) log.push({ barIndex: window.barIndex, status: window.status, noteDensity: window.noteDensity,
				...(window.feature?.intensity !== undefined ? { intensity: window.feature.intensity } : {}), early: true });
		},
		heard: (): readonly SoloFollowHeard[] => [...log]
	};
}
