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
	return replaceSnarePart(bar, reply, ppq);
}

const variationFigures: readonly (readonly DrumHitSpec[])[] = [
	[{ drum: 'snare', role: 'commentary', beatOffset: 1.5, velocity: 0.53 }],
	[{ drum: 'snare', role: 'commentary', beatOffset: 3, velocity: 0.46 },
	 { drum: 'snare', role: 'commentary', beatOffset: 3.5, velocity: 0.57 }],
	[],
	figure
];

export const SNARE_VARIATIONS = 24; // Four different answers in every order (4!).

/** Each of the four written breaths gets a different reply. An index reproduces the full take. */
export function varySnareReplies(bar: RollingBackingBar, variation: number, ppq: number): RollingBackingBar {
	if (bar.fromBar % 2 === 0 || bar.fromBar >= 8) return bar;
	const available = [...variationFigures];
	let order = variation;
	for (let breath = 0; breath < Math.floor(bar.fromBar / 2); breath++) {
		const choice = order % available.length;
		order = Math.floor(order / available.length);
		available.splice(choice, 1);
	}
	return replaceSnarePart(bar, available[order % available.length], ppq);
}

function replaceSnarePart(bar: RollingBackingBar, reply: readonly DrumHitSpec[], ppq: number): RollingBackingBar {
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
