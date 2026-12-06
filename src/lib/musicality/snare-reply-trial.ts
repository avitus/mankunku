import type { RollingBackingBar } from '$lib/audio/backing-rolling';
import type { DrumHitSpec } from '$lib/audio/backing-styles';

export type ReplyTiming = 'first-breath' | 'one-bar-later';
export const REPLY_SWING = 0.62;
const figure: readonly DrumHitSpec[] = [
	{ drum: 'snare', role: 'commentary', beatOffset: 1.5, velocity: 0.46 },
	{ drum: 'snare', role: 'commentary', beatOffset: 3, velocity: 0.60 }
];

/** Controlled audition of two placements over the same backing and recorded phrase. */
export function placeSnareReply(bar: RollingBackingBar, timing: ReplyTiming, ppq: number): RollingBackingBar {
	if (bar.fromBar !== 2 && bar.fromBar !== 3) return bar;
	const reply = bar.fromBar === (timing === 'first-breath' ? 2 : 3) ? figure : [];
	const drumEvents = [...bar.drumEvents.filter(hit => hit.drum !== 'snare'), ...reply.map(hit => {
		const offset = hit.beatOffset;
		const swung = Number.isInteger(offset) ? offset : Math.floor(offset) + REPLY_SWING;
		return { drum: hit.drum, role: hit.role, velocity: hit.velocity, absBeat: bar.fromBar * 4 + offset,
			time: Math.round(bar.startTick + swung * ppq) + 'i' };
	})];
	const replaceSnares = (hits: readonly Readonly<DrumHitSpec>[]) => [...hits.filter(hit => hit.drum !== 'snare'), ...reply];
	const development = bar.ensembleDevelopment;
	const drumPhrases = development.drumPhrases?.map(p => ({ ...p, hits: replaceSnares(p.hits),
		commentary: { ...p.commentary, hits: replaceSnares(p.commentary.hits) } }));
	const ticks = [...bar.bassEvents, ...bar.compEvents, ...drumEvents].map(e => parseInt(e.time, 10));
	return { ...bar, drumEvents, earliestTick: ticks.length ? Math.min(...ticks) : bar.startTick,
		ensembleDevelopment: { ...development, ...(drumPhrases && { drumPhrases }) } };
}
