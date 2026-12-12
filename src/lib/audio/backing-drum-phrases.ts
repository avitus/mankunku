import { allowsTrioConversation, catchBassRepeat } from './backing-trio-conversation';
import { selectsPhraseExpression, ghostSnareAnswer } from './backing-phrase-expression';
/** Phrase development for swing/straight, protected native grooves for bossa/ballad. */
import { BACKING_STYLES } from './backing-styles';
import type { BackingStyle } from '$lib/types/instruments';
import type { BarInfo, BassEvent } from './backing-generation';
import type { DrumHitSpec, DrumVoice, GenerationContext } from './backing-styles';
import { chooseRideMode, rideBar, hihatBar, featherBar, fillBar, snareBar, couplingBar, type RideMode } from './backing-drum-vocab';
import { createRng, seedFrom } from './generation-rng';

export type DrumCommentaryTransform = 'statement' | 'answer' | 'repeat' | 'displace' | 'orchestrate' | 'space' | 'setup' | 'fallback';
export type DrumPhraseReason = 'ensemble_silence' | 'response_reserved' | 'arrival_reserved' | 'gesture_does_not_fit'
	| 'terminal_arrangement' | 'native_groove' | 'setup_does_not_fit' | 'motif_gap' | 'not_selected' | 'short_phrase' | 'partial_harmony';
export interface DrumKeyboardAttack {
	readonly beatOffset: number;
	readonly durationBeats: number;
	readonly time: string;
	readonly durationSeconds: number;
}
export interface DrumPhraseCushioning {
	readonly basis: 'structural_keyboard_release';
	readonly phase: 'solo_release' | 'head_return' | 'ending';
	/** Current accepted keyboard gate; not evidence of a heard human solo. */
	readonly compAttack: DrumKeyboardAttack;
	readonly removedHits: readonly Readonly<DrumHitSpec>[];
	readonly softenedHits: readonly { readonly before: Readonly<DrumHitSpec>; readonly after: Readonly<DrumHitSpec> }[];
}
export interface DrumPhraseDecision {
	readonly cushioning?: DrumPhraseCushioning;
	/** Native groove identity; absence denotes the original swing phrase vocabulary. */
	readonly style?: BackingStyle;
	readonly version: 1;
	readonly barIndex: number;
	readonly phraseStartBar: number;
	readonly phraseLength: number;
	readonly ride: {
		/** Selected phrase timekeeping voice; actual substitutions remain in hits. */
		readonly voice?: 'ride' | 'ride-bell' | 'hihat';
		readonly mode: RideMode | 'none' | 'half-notes' | 'three-over-four';
		readonly phase: 'statement' | 'repeat' | 'variation' | 'release' | 'single';
		readonly skipOffsets: readonly number[];
		readonly velocityScale: number;
		/** Actual cymbal onsets after agreed substitutions and arrivals. */
		readonly onsets: readonly number[];
	};
	readonly commentary: {
		readonly motifId: string | null;
		readonly source: 'vocabulary' | 'piano' | 'bass' | 'none';
		readonly sourceId: string | null;
		readonly sourceBar: number | null;
		readonly sourceOffsets: readonly number[];
		readonly transform: DrumCommentaryTransform;
		readonly displacementBeats: number;
		readonly hits: readonly Readonly<DrumHitSpec>[];
		readonly reason?: DrumPhraseReason;
	};
	/** Complete accepted bar after kit-limb and shared-voice collision resolution. */
	readonly hits: readonly Readonly<DrumHitSpec>[];
	/**
	 * The form's own soft strokes were added to this bar because nothing else set up the next section.
	 * `true` is the two strokes of 0.48.0. A size names the graded figure that was played.
	 */
	readonly sectionMark?: true | SectionMarkSize;
}
export type DrumPhraseBarPlan = DrumPhraseDecision;
export interface DrumPhrasePlan {
	readonly version: 1;
	readonly bars: readonly DrumPhraseBarPlan[];
	readonly trace: readonly DrumPhraseDecision[];
}
export interface DrumPhraseInput {
	readonly style?: BackingStyle;
	readonly phraseId: string;
	readonly tempo: number;
	readonly beatsPerBar: number;
	readonly bars: readonly BarInfo[];
	readonly compOnsetsByBar?: ReadonlyMap<number, readonly number[]>;
	readonly bassOnsetsByBar?: ReadonlyMap<number, readonly number[]>;
	readonly harmonyEndBeat?: number;
	/** Pure shared-timing eligibility: reject an entire cell before it is traced. */
	readonly acceptsOnset?: (absBeat: number, hit: Readonly<DrumHitSpec>) => boolean;
}

/** One committed bar; future instrument choices are deliberately absent. */
export interface DrumPhraseBarInput {
	readonly extendedSectionFill?: boolean;
	/**
	 * This bar ends a section of the form and leads into another, and every such bar line is to be marked.
	 * `true` asks for the two Swing strokes of 0.48.0. A size asks for the graded figure of the bar's style.
	 */
	readonly sectionMark?: boolean | SectionMarkSize;
	readonly threeOverFour?: boolean;
	readonly rimBackbeatSeed?: number;
	readonly quarterPedalSeed?: number;
	readonly rideTripletSeed?: number;
	readonly displaced?: {readonly cell: import('./backing-rhythm-memory').RhythmCell; readonly shift: number};
 readonly longerSentences?: true;
	readonly phraseCushioning?: true;
	readonly phraseExpression?: true;
	readonly trioConversation?: true;
	readonly formRideColors?: true;
 readonly rideKeyChange?: true;
 readonly phraseColors?: true;
	/** Captured arrangement seed; independent from existing drum rhythm choices. */
	readonly phraseColorSeed?: number;
	readonly bassEvents?: readonly BassEvent[];
	/** Actual current keyboard gates paired with accepted compOnsets. */
	readonly compAttacks?: readonly DrumKeyboardAttack[];
	readonly style?: BackingStyle;
	readonly phraseId: string;
	readonly tempo: number;
	readonly beatsPerBar: 4;
	readonly barIndex: number;
	readonly info: BarInfo;
	/** Static score boundaries, clipped to section, chorus and complete harmony. */
	readonly phraseStartBar: number;
	readonly phraseEndBarExclusive: number;
	/** Static structural peak extent, clipped to this phrase; never future solo evidence. */
	readonly peakEndBarExclusive?: number;
	readonly harmonyEndBeat: number;
	/** Only attacks accepted for emission in this bar, never candidate rhythms. */
	readonly compOnsets?: readonly number[];
	readonly balladAnswerOnFour?: boolean;
	/** A committed answer remains actual evidence, not a new independent statement. */
	readonly compIsDrumReply?: true;
	/** Scoped native caller knows the preceding actual piano attack was itself a reply. */
	readonly suppressPreviousPianoAnswer?: true;
	readonly bassOnsets?: readonly number[];
	readonly acceptsOnset?: DrumPhraseInput['acceptsOnset'];
}

/** Bounded realization state. The caller's enclosing checkpoint binds the full score. */
export interface DrumPhraseMemory {
	readonly style?: BackingStyle;
	readonly version: 1;
	readonly phraseId: string;
	readonly tempo: number;
	readonly harmonyEndBeat: number;
	readonly nextBar: number;
	readonly sectionIndex: number | null;
	readonly chorusIndex: number | null;
	readonly ensemblePhraseStartBar: number;
	readonly phrase: Readonly<PhraseState>;
	readonly previousCompOnsets: readonly number[];
	/** Joint arrangement hits remain evidence but are not independent piano statements. */
	readonly previousCompIsSharedArrival?: true;
	readonly previousCompIsDrumReply?: true;
}

export function freezeDrumPhraseTrace(trace: readonly DrumPhraseDecision[]): readonly DrumPhraseDecision[] {
	for (const entry of trace) {
		if (entry.cushioning) {
			Object.freeze(entry.cushioning.compAttack);
			for (const hit of entry.cushioning.removedHits) Object.freeze(hit);
			for (const hit of entry.cushioning.softenedHits) { Object.freeze(hit.before); Object.freeze(hit.after); Object.freeze(hit); }
			Object.freeze(entry.cushioning.removedHits); Object.freeze(entry.cushioning.softenedHits); Object.freeze(entry.cushioning);
		}
		for (const hit of entry.hits) Object.freeze(hit);
		for (const hit of entry.commentary.hits) Object.freeze(hit);
		Object.freeze(entry.hits);
		Object.freeze(entry.commentary.hits);
		Object.freeze(entry.commentary.sourceOffsets);
		Object.freeze(entry.commentary);
		Object.freeze(entry.ride.skipOffsets);
		Object.freeze(entry.ride.onsets);
		Object.freeze(entry.ride);
		Object.freeze(entry);
	}
	return Object.freeze(trace);
}

type Cell = { id: string; hits: DrumHitSpec[] };
type Motif = {
	id: string; source: 'vocabulary' | 'piano'; sourceId: string; sourceBar: number;
	startBar: number; sourceOffsets: readonly number[]; hits: readonly Readonly<DrumHitSpec>[]; shift: number;
	orchestration: readonly DrumVoice[]; firstTransform: 'statement' | 'answer'; gapAfterStatement: boolean;
};
type PhraseState = {
	start: number; end: number; mode: RideMode; skips: readonly number[]; variedSkips: readonly number[];
	/** Absent in legacy checkpoints, which retain ride for their committed phrase. */
	rideVoice?: 'ride' | 'ride-bell';
	hatTexture?: true;
	commentarySelected: boolean; motif?: Readonly<Motif>;
};

const CELLS: readonly Cell[] = [
	{ id: 'snare-charleston', hits: [{ drum: 'snare', beatOffset: 0, velocity: 0.23 }, { drum: 'snare', beatOffset: 1.5, velocity: 0.29 }] },
	{ id: 'snare-offbeat-pair', hits: [{ drum: 'snare', beatOffset: 0.5, velocity: 0.18 }, { drum: 'snare', beatOffset: 2.5, velocity: 0.25 }] },
	{ id: 'snare-late-pair', hits: [{ drum: 'snare', beatOffset: 1.5, velocity: 0.21 }, { drum: 'snare', beatOffset: 3.5, velocity: 0.28 }] },
	{ id: 'snare-jab', hits: [{ drum: 'snare', beatOffset: 1.5, velocity: 0.24 }] }
];
/** The shortest section whose entrance counts as a transition in the form. */
export const SECTION_MARK_MIN_BARS = 4;
/**
 * Set-ups sized by the soloist. The pickup is two soft strokes into the bar line.
 * The half-bar fill builds over beats three and four and lands on the foot, for
 * a soloist driving into a new section. The middle size is the ordinary figure.
 */
export const SIZED_SETUPS: Readonly<Record<'pickup' | 'full', readonly DrumHitSpec[]>> = Object.freeze({
	pickup: Object.freeze([
		{ drum: 'snare', beatOffset: 3, velocity: 0.22 }, { drum: 'snare', beatOffset: 3.5, velocity: 0.3 }
	] as DrumHitSpec[]),
	full: Object.freeze([
		{ drum: 'snare', beatOffset: 2, velocity: 0.36 }, { drum: 'snare', beatOffset: 2.5, velocity: 0.26 },
		{ drum: 'snare', beatOffset: 3, velocity: 0.42 }, { drum: 'snare', beatOffset: 3 + 1 / 3, velocity: 0.3 },
		{ drum: 'kick', beatOffset: 3 + 2 / 3, velocity: 0.44 }
	] as DrumHitSpec[])
});
/**
 * How much a section end is marked. A tap leads into a section like the one ending, a turn into a
 * different one, and the top into the next chorus.
 */
export type SectionMarkSize = 'tap' | 'turn' | 'top';
const marks = (...hits: readonly [number, number][]): readonly DrumHitSpec[] =>
	Object.freeze(hits.map(([beatOffset, velocity]) => ({ drum: 'snare' as const, beatOffset, velocity })));
/**
 * The graded marks, by style. Each is a few soft snare strokes that end on the last eighth of the
 * bar, so the next section starts on the downbeat after them. Swing and Straight share their
 * strokes; the feel places the eighths. Bossa plays them a little under its rim clicks. A Ballad
 * marks a change of section with a triplet on beat four.
 */
export const SECTION_MARKS: Readonly<Record<BackingStyle, Readonly<Record<SectionMarkSize, readonly DrumHitSpec[]>>>> = Object.freeze({
	swing: Object.freeze({ tap: SIZED_SETUPS.pickup, turn: marks([2.5, 0.2], [3, 0.26], [3.5, 0.34]),
		top: marks([2, 0.22], [2.5, 0.2], [3, 0.3], [3.5, 0.38]) }),
	straight: Object.freeze({ tap: SIZED_SETUPS.pickup, turn: marks([2.5, 0.2], [3, 0.26], [3.5, 0.34]),
		top: marks([2, 0.22], [2.5, 0.2], [3, 0.3], [3.5, 0.38]) }),
	'bossa-nova': Object.freeze({ tap: marks([3, 0.2], [3.5, 0.26]), turn: marks([2.5, 0.18], [3, 0.22], [3.5, 0.28]),
		top: marks([2, 0.18], [2.5, 0.18], [3, 0.24], [3.5, 0.3]) }),
	ballad: Object.freeze({ tap: marks([3, 0.16], [3.5, 0.22]), turn: marks([3, 0.15], [3 + 1 / 3, 0.18], [3 + 2 / 3, 0.23]),
		top: marks([2.5, 0.14], [3, 0.17], [3 + 1 / 3, 0.2], [3 + 2 / 3, 0.25]) })
});
const cymbal = (drum: DrumVoice): boolean => drum === 'ride' || drum === 'ride-bell' || drum === 'crash';
const limb = (drum: DrumVoice): string => drum === 'kick' ? 'right-foot' : drum === 'hihat-pedal' ? 'left-foot'
	: drum === 'snare' || drum === 'crossstick' ? 'left-hand' : 'right-hand';
const slot = (hit: DrumHitSpec): string => `${limb(hit.drum)}:${hit.beatOffset}`;

/** Ease a selected late phrase around an actual held keyboard chord, without moving the groove. */
function cushionPhrase(input: DrumPhraseBarInput, bar: DrumPhraseDecision): DrumPhraseDecision {
	if (!input.phraseCushioning) return bar;
	const ensemble = input.info.ensemble!;
	const phase = ensemble.performanceEnergy?.phase;
	if ((phase !== 'solo_release' && phase !== 'head_return' && phase !== 'ending') ||
		input.phraseEndBarExclusive - input.phraseStartBar < 3 || input.barIndex !== input.phraseEndBarExclusive - 1 ||
		(input.barIndex + 1) * 4 >= input.harmonyEndBeat || ensemble.terminalArrangement || ensemble.setupFor || ensemble.coordinatedAccent ||
		ensemble.responseOwner !== 'nobody' || ensemble.drums.allowFill ||
		(ensemble.drums.silenceReason && ensemble.drums.silenceReason !== 'phrase_resolution') ||
		input.compIsDrumReply || input.suppressPreviousPianoAnswer || bar.commentary.source === 'piano' ||
		bar.commentary.transform === 'setup') return bar;
	const compAttack = input.compAttacks?.filter(attack => attack.beatOffset <= 3 && attack.durationBeats >= .6)
		.sort((a,b) => a.beatOffset - b.beatOffset).at(-1);
	if (!compAttack || !createRng(seedFrom(input.phraseId, input.tempo, 'drum-cushion-v1', input.phraseStartBar)).chance(.55)) return bar;
	const style = input.style ?? 'swing';
	const from = Math.max(1, compAttack.beatOffset);
	const end = Math.min(4, compAttack.beatOffset + compAttack.durationBeats);
	const inside = (hit: Readonly<DrumHitSpec>) => hit.beatOffset >= from && hit.beatOffset < end;
	// Remove complete optional commentary gestures, never fragments of a motif.
	const removeCommentary = bar.commentary.hits.some(inside);
	const removedHits: DrumHitSpec[] = [];
	const softenedHits: { before: DrumHitSpec; after: DrumHitSpec }[] = [];
	const hits = bar.hits.flatMap(hit => {
		if ((removeCommentary && hit.role === 'commentary') ||
			((style === 'swing' || style === 'straight') && hit.role === 'timekeeping' &&
				(hit.drum === 'ride' || hit.drum === 'ride-bell') && inside(hit) && !Number.isInteger(hit.beatOffset))) {
			removedHits.push({ ...hit }); return [];
		}
		// Bossa's complete clave, surdo kick and hat grid stay intact. Ballad
		// retains every native ride pulse, easing its late dynamic rather than
		// introducing swing skips or taking away its already sparse time.
		const soften = hit.role === 'timekeeping' && inside(hit) && (style === 'bossa-nova'
			? hit.drum === 'hihat' && !Number.isInteger(hit.beatOffset) : hit.drum === 'ride' || hit.drum === 'ride-bell');
		if (!soften) return [hit];
		const after = { ...hit, velocity: hit.velocity * (style === 'bossa-nova' ? .78 : style === 'ballad' ? .82 : .86) };
		softenedHits.push({ before: { ...hit }, after }); return [after];
	});
	if (!removedHits.length && !softenedHits.length) return bar;
	const commentaryHits = hits.filter(hit => hit.role === 'commentary');
	const result: DrumPhraseDecision = { ...bar, hits,
		cushioning: { basis: 'structural_keyboard_release', phase, compAttack: { ...compAttack }, removedHits, softenedHits },
		ride: { ...bar.ride, skipOffsets: bar.ride.skipOffsets.filter(offset => hits.some(hit => cymbal(hit.drum) && hit.beatOffset === offset)),
			onsets: [...new Set(hits.filter(hit => cymbal(hit.drum)).map(hit => hit.beatOffset))].sort((a,b) => a-b) },
		commentary: { ...bar.commentary, hits: commentaryHits,
			...(removeCommentary ? { transform: 'space' as const, displacementBeats: 0 } : {}) }
	};
	return freezeDrumPhraseTrace([result])[0];
}

/** A complete gesture must fit both the actual bar and one player of each limb. */
function fits(hits: readonly DrumHitSpec[], allowance: number, extent: number, acceptsOnset?: (hit: DrumHitSpec) => boolean): boolean {
	return hits.length <= allowance && new Set(hits.map(slot)).size === hits.length &&
		hits.every((hit) => Number.isFinite(hit.beatOffset) && hit.beatOffset >= 0 && hit.beatOffset < extent &&
			(acceptsOnset?.(hit) ?? true));
}

function phraseState(input: DrumPhraseBarInput, start: number, end: number, previous?: Readonly<PhraseState>): PhraseState {
	const rng = createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-ride', start));
	const info = input.info;
	const mode = input.tempo >= 240 && rng.chance(0.4) ? 'quarters-only' : chooseRideMode(rng, info.intensity);
	const skips = mode === 'quarters-only' ? [] : mode === 'standard' ? [1.5, 3.5]
		: mode === 'skip-plus' ? [1.5, 3.5, rng.pick([0.5, 2.5])].sort((a, b) => a - b)
			: [0.5, rng.pick([1.5, 3.5])];
	// One recognizable change after the repeated opening, followed by release.
	const variedSkips = skips.length > 1 ? skips.slice(0, -1) : [...skips];
	const commentaryRng = createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-intent', start));
	const structural = info.ensemble!.performanceEnergy;
	const bellEligible = structural?.phase === 'solo_peak' && info.ensemble!.energy >= 0.7 &&
		end - start >= 2 && input.peakEndBarExclusive !== undefined && input.peakEndBarExclusive >= end &&
		previous?.rideVoice !== 'ride-bell' && info.ensemble!.drums.silenceReason !== 'soloist_dense';
	const rideVoice = bellEligible && createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-texture', start)).chance(0.35)
		? 'ride-bell' as const : 'ride' as const;
	const hatTexture = !input.formRideColors && input.phraseColors && structural && ['head_in','solo_release'].includes(structural.phase) && end-start>=2 &&
  !previous?.hatTexture && !info.ensemble!.terminalArrangement &&
  createRng(seedFrom(input.phraseId,input.tempo,input.phraseColorSeed??0,start,'hat-texture')).chance(.55);
	return { start, end, mode, skips, variedSkips, ...(hatTexture ? {hatTexture:true as const}:{}), commentarySelected: commentaryRng.chance(0.65),
		...(structural ? { rideVoice } : {}) };
}

function chooseMotif(input: DrumPhraseBarInput, state: PhraseState, bar: number, allowance: number, previous: readonly number[]): Motif | undefined {
	const rng = createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-source', state.start, bar));
	const accepts = (hit: DrumHitSpec) => input.acceptsOnset?.(bar * 4 + hit.beatOffset, { ...hit, role: 'commentary' }) ?? true;
	// A reply may cross the boundary into this phrase, but its development
	// remains inside this phrase and never reads a future piano bar.
	const piano = [...new Set(previous)].sort((a, b) => a - b);
	const pianoHits: DrumHitSpec[] = piano.map((beatOffset, index) => ({ drum: 'snare', beatOffset, velocity: 0.23 + index * 0.04 }));
	const usablePiano = piano.length > 0 && piano.length <= allowance && piano.length <= 2 &&
		piano.every((offset) => Number.isInteger(offset * 2)) && fits(pianoHits, allowance, 4, accepts);
	const answer = usablePiano && rng.chance(input.info.ensemble!.responseOwner === 'drums' ? 0.85 : 0.55);
	const eligible = CELLS.filter((cell) => fits(cell.hits, allowance, 4, accepts));
	if (!answer && eligible.length === 0) return undefined;
	const source = answer ? undefined : rng.pick(eligible);
	const hits: DrumHitSpec[] = answer ? pianoHits
		: source?.hits.map((hit) => ({ ...hit })) ?? [];
	if (hits.length === 0) return undefined;
	const shifts = [-1, -0.5, 0.5, 1].filter((shift) => hits.every((hit) => hit.beatOffset + shift >= 0 && hit.beatOffset + shift < 4));
	if (shifts.length === 0) return undefined;
	const orchestrations: DrumVoice[][] = [['crossstick', 'snare'], ['snare', 'kick'], ['crossstick', 'ride-bell']];
	const orchestration = rng.pick(orchestrations.filter((voices) =>
		hits.some((hit, index) => voices[index % voices.length] !== hit.drum)));
	return {
		id: `drum-motif:${state.start}:${bar}`, source: answer ? 'piano' : 'vocabulary',
		sourceId: answer ? `piano:${bar - 1}` : source!.id, sourceBar: answer ? bar - 1 : bar,
		startBar: bar, sourceOffsets: hits.map((hit) => hit.beatOffset), hits,
		shift: rng.pick(shifts), orchestration,
		firstTransform: answer ? 'answer' : 'statement', gapAfterStatement: state.end - bar >= 4 && rng.chance(0.5)
	};
}

// S20/D31–32: the rim supplies a backbeat while the other limbs keep time.
const RIM_BACKBEAT: readonly DrumHitSpec[] = [
 { drum: 'crossstick', beatOffset: 1, velocity: .48 },
 { drum: 'crossstick', beatOffset: 3, velocity: .55 }
];

// S18/D10 developed as a D67–70 setup. Keep the stick and pedal in four
// while the free hand and bass drum move three accents through the whole bar.
const EXTENDED_THREE_FILL: readonly DrumHitSpec[] = [
 { drum: 'snare', beatOffset: 0, velocity: .48 },
 { drum: 'kick', beatOffset: 4 / 3, velocity: .30 },
 { drum: 'snare', beatOffset: 8 / 3, velocity: .56 }
];

function realizeDrumPhraseBar(input: DrumPhraseBarInput, state: PhraseState, previousCompOnsets: readonly number[]): DrumPhraseDecision {
	const bar = input.barIndex;
	const info = input.info;
	const ensemble = info.ensemble!;
	const extent = Math.max(0, Math.min(4, input.harmonyEndBeat - bar * 4));
	const accepts = (hit: DrumHitSpec) => input.acceptsOnset?.(bar * 4 + hit.beatOffset, hit) ?? true;
	const acceptsCommentary = (hit: DrumHitSpec) => accepts({ ...hit, role: 'commentary' });
	const length = state.end - state.start;
	const position = bar - state.start;
	const phase: DrumPhraseDecision['ride']['phase'] = length < 2 ? 'single' : position === 0 ? 'statement'
		: position === 1 ? 'repeat' : position === length - 1 ? 'release' : 'variation';
	const skipOffsets = phase === 'release' ? state.skips.slice(0, 1) : phase === 'variation' ? state.variedSkips : state.skips;
	const velocityScale = phase === 'release' ? 0.94 : phase === 'variation' ? 1.04 : phase === 'repeat' ? 1.01 : 1;
	const timeRng = createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-time', bar));
	const brokenTwo = input.bassEvents?.some(e => e.brokenTwo);
	const catchRiff = input.bassEvents?.some(e => e.dominantRiff && e.absBeat === bar * 4 + 1.5);
	const ostinato: DrumHitSpec[] = [
		...rideBar(state.mode, bar, 4, timeRng, skipOffsets).map(hit => {
			const drum = state.rideVoice ?? hit.drum;
			const velocity = hit.velocity * velocityScale;
			return catchRiff && drum === 'ride' && hit.beatOffset === 1.5
				? { ...hit, drum: 'ride-bell' as const, velocity: Math.min(1, velocity + .12), dominantRiff: true as const }
				: { ...hit, drum, velocity };
		}),
		...hihatBar(4, timeRng).map((hit) => ({ ...hit, drum: 'hihat-pedal' as const })),
		...(brokenTwo ? [0, 2].map(beatOffset => ({ drum: 'kick' as const, beatOffset,
			velocity: beatOffset === 0 ? .26 : .22, brokenTwo: true as const })) : featherBar(4, timeRng, info.intensity))
	].map((hit): DrumHitSpec => ({ ...hit, role: 'timekeeping' }))
		.filter((hit) => hit.beatOffset < extent && accepts(hit));
	const commentaryRng = createRng(seedFrom(input.phraseId, input.tempo, 'drum-phrase-commentary', bar));
	const ctx: GenerationContext = {
		...info, barIndex: bar, beatsPerBar: 4, swing: 0.67, rng: commentaryRng,
		compOnsets: [...input.compOnsets ?? []], bassOnsets: [...input.bassOnsets ?? []]
	};
	const arrival = ensemble.coordinatedAccent?.participants.includes('drums') && extent > 0;
	const accents: DrumHitSpec[] = (arrival ? [
		{ drum: 'crash', beatOffset: 0, velocity: 0.42 + 0.12 * ensemble.coordinatedAccent!.strength, role: 'accent' },
		{ drum: 'kick', beatOffset: 0, velocity: 0.32, role: 'accent' }
	] as DrumHitSpec[] : []).filter(accepts);
	let chosen: readonly DrumHitSpec[] = [];
	let transform: DrumCommentaryTransform = 'space';
	let shift = 0;
	let reason: DrumPhraseReason | undefined;
	let vocabularyId: string | undefined;
	const allowance = ensemble.drums.maxCommentaryHits;
	const proposal = !state.motif && !ensemble.drums.allowFill ? input.displaced : undefined;
	const cell = proposal && Object.freeze({
		...proposal.cell, offsets: Object.freeze([...proposal.cell.offsets] as const)
	});
	const answerHits: DrumHitSpec[] = proposal && cell ? cell.offsets.map((beat, index) => ({
		drum: 'snare', role: 'commentary', beatOffset: beat + proposal.shift,
		velocity: index === cell.stressed ? .56 : .34, displacedAnswer: cell
	})) : [];
	if (arrival) reason = 'arrival_reserved';
	else if (allowance === 0) reason = 'ensemble_silence';
	else if (ensemble.responseOwner === 'piano' || ensemble.responseOwner === 'bass') reason = 'response_reserved';
	else if (ensemble.drums.allowFill && (!input.longerSentences || length <= 4 || position === length - 1 || info.isChorusFinalBar || info.isSectionFinalBar || ensemble.setupFor)) {
		const extended = input.extendedSectionFill && input.style === 'straight' && !ensemble.terminalArrangement &&
			ensemble.setupFor?.targetBarIndex === bar + 1 &&
			extent === 4 && [0, 1, 2, 3].every(beat => input.bassOnsets?.includes(beat)) &&
			fits(EXTENDED_THREE_FILL, allowance, extent, acceptsCommentary);
		// A size chosen from the soloist is a reserved fill with its own length, not commentary inside the budget.
		const size = ensemble.drums.fillSize === 'pickup' || ensemble.drums.fillSize === 'full' ? ensemble.drums.fillSize : undefined;
		const sized = size && extent === 4 && fits(SIZED_SETUPS[size], SIZED_SETUPS[size].length, extent, acceptsCommentary)
			? SIZED_SETUPS[size] : undefined;
		const fill = sized ?? (extended ? EXTENDED_THREE_FILL : fillBar({ ...ctx, isSectionFirstBar: false, isSectionFinalBar: true, isChorusFinalBar: false },
			createRng(seedFrom(input.phraseId, input.tempo, 'drum-fill', bar))).hits);
		if (sized) {
			chosen = sized; transform = 'setup'; vocabularyId = `setup:${size}`;
		} else if (fill.length > 0 && fits(fill, allowance, extent, acceptsCommentary)) {
			chosen = fill; transform = 'setup';
			vocabularyId = extended ? 'extended-three-fill' : `fill:${fill.map((hit) => `${hit.drum}@${hit.beatOffset}`).join(',')}`;
		} else reason = 'setup_does_not_fit';
	} else if (proposal && fits(answerHits,allowance,extent,acceptsCommentary)) {
		chosen = answerHits;
		shift = proposal.shift;
		transform = 'displace';
	} else {
		if (!state.motif && state.commentarySelected && state.end - bar >= 2 && extent === 4) {
			state.motif = chooseMotif(input, state, bar, allowance, previousCompOnsets);
		}
		const motif = state.motif;
		if (motif) {
			const age = bar - motif.startBar;
			if (age === 0) { transform = motif.firstTransform; chosen = motif.hits; }
			else if (age === state.end - motif.startBar - 1) {
				transform = 'orchestrate';
				chosen = motif.hits.map((hit, index) => ({ ...hit, drum: motif.orchestration[index % motif.orchestration.length] }));
			} else if ((age === 1 || input.longerSentences && age === 5) && motif.gapAfterStatement) reason = 'motif_gap';
			else if (age === 2 || input.longerSentences && age === 6 || state.end - motif.startBar === 3) {
				transform = 'displace'; shift = motif.shift;
				chosen = motif.hits.map((hit) => ({ ...hit, beatOffset: hit.beatOffset + shift }));
			} else { transform = 'repeat'; chosen = motif.hits; }
			if (!fits(chosen, allowance, extent, acceptsCommentary)) {
				chosen = []; transform = 'space'; shift = 0; reason = extent < 4 ? 'partial_harmony' : 'gesture_does_not_fit';
			}
		} else if (input.rimBackbeatSeed !== undefined && input.style === 'straight' && extent === 4 &&
			allowance >= 2 && ensemble.responseOwner === 'nobody' && !ensemble.coordinatedAccent &&
			!ensemble.setupFor && !ensemble.terminalArrangement && !ensemble.drums.allowFill &&
			!['leave_space', 'release'].includes(ensemble.phraseIntent) &&
			!info.isSectionFinalBar && !info.isChorusFinalBar && state.rideVoice === 'ride' &&
			input.bassOnsets?.includes(0) && input.bassOnsets.includes(2) &&
			createRng(seedFrom(input.phraseId, input.rimBackbeatSeed, state.start, 'rim-backbeat')).chance(.55) &&
			fits(RIM_BACKBEAT, allowance, extent, acceptsCommentary)) {
			chosen = RIM_BACKBEAT;
			vocabularyId = 'rim-backbeat';
			transform = 'statement';
		} else {
			transform = 'fallback';
			reason = extent < 4 ? 'partial_harmony' : length < 2 ? 'short_phrase' : 'not_selected';
			// Retain the existing current-bar coupling only for fallback bars;
			// it never refills a motif gap or a withheld transformed cell.
			for (const group of [snareBar(ctx, commentaryRng), couplingBar(ctx, commentaryRng)]) {
				if (group.length > 0 && fits([...chosen, ...group], allowance, extent, acceptsCommentary)) chosen = [...chosen, ...group];
			}
		}
	}
	const commentary = chosen.map((hit) => ({ ...hit,
		velocity: hit.velocity * ensemble.drums.commentaryScale, role: 'commentary' as const }));
	// Each whole accepted gesture owns its physical limbs. Cymbal color
	// replaces that instant's ride, and a foot accent replaces feathering.
	const occupied = new Set([...commentary, ...accents].map(slot));
	// Under the half-bar fill the cymbal keeps only the quarter-note pulse.
	const plainRide = vocabularyId === 'setup:full';
	const hits = [...ostinato.filter((hit) => !occupied.has(slot(hit)) &&
		!(plainRide && limb(hit.drum) === 'right-hand' && !Number.isInteger(hit.beatOffset))), ...accents, ...commentary];
	const motif = state.motif;
	const displaced = commentary[0]?.displacedAnswer;
	const decision: DrumPhraseDecision = {
		version: 1, barIndex: bar, phraseStartBar: state.start, phraseLength: length,
		ride: { mode: state.mode, phase, ...(state.rideVoice ? { voice: state.rideVoice } : {}), skipOffsets: [...skipOffsets].filter((offset) => offset < extent), velocityScale,
			onsets: [...new Set(hits.filter((hit) => cymbal(hit.drum)).map((hit) => hit.beatOffset))].sort((a, b) => a - b) },
		commentary: {
			motifId: transform === 'setup' ? null : motif?.id ?? null,
			source: displaced ? (displaced.player === 'bass' ? 'bass' : 'piano') : vocabularyId ? 'vocabulary' : motif?.source ?? 'none',
			sourceId: displaced ? 'displaced-rhythm' : vocabularyId ?? motif?.sourceId ?? null,
			sourceBar: displaced ? displaced.bar : vocabularyId ? bar : motif?.sourceBar ?? null,
			sourceOffsets: displaced ? displaced.offsets : vocabularyId ? commentary.map((hit) => hit.beatOffset) : [...motif?.sourceOffsets ?? []],
			transform, displacementBeats: shift, hits: commentary, ...(reason ? { reason } : {})
		}, hits
	};
	return freezeDrumPhraseTrace([decision])[0];
}

/** D9: let the ride cross two walking beats, with beat three as the audible landing. */
function playRideTriplet(input: DrumPhraseBarInput, bar: DrumPhraseDecision): DrumPhraseDecision {
 const { info, barIndex, rideTripletSeed } = input;
 const ensemble = info.ensemble!;
 if (rideTripletSeed === undefined || !['solo_build', 'solo_peak'].includes(ensemble.performanceEnergy?.phase ?? '') ||
  ensemble.responseOwner !== 'nobody' || ensemble.coordinatedAccent || ensemble.setupFor || ensemble.terminalArrangement ||
  ensemble.intent === 'leave_space' || ensemble.intent === 'release' || ensemble.drums.allowFill ||
  ensemble.drums.silenceReason === 'soloist_dense' || info.isSectionFirstBar || info.isSectionFinalBar ||
  info.isChorusFirstBar || info.isChorusFinalBar || bar.ride.voice !== 'ride' || bar.cushioning ||
  bar.commentary.hits.some(hit => hit.beatOffset < 2) || bar.commentary.motifId || bar.phraseLength < 3) return bar;
 const rng = createRng(seedFrom(input.phraseId, rideTripletSeed, bar.phraseStartBar, 'ride-triplet'));
 if (barIndex !== bar.phraseStartBar + rng.pick([1, 2]) || !rng.chance(.7)) return bar;
 const walking = input.bassEvents ?? [];
 if (![0,1,2].every(offset => walking.some(e => e.absBeat === barIndex*4 + offset))) return bar;
 const isRide = (hit: DrumHitSpec) => hit.drum === 'ride' && hit.role === 'timekeeping';
 const entrance = bar.hits.find(hit => isRide(hit) && hit.beatOffset === 0);
 if (!entrance || !bar.hits.some(hit => isRide(hit) && hit.beatOffset === 2) ||
  bar.hits.some(hit => hit.beatOffset < 2 && (hit.dominantRiff || hit.conversation))) return bar;
 const triplet: DrumHitSpec[] = [0, 2/3, 4/3].map((beatOffset, i) => ({
  drum: 'ride', role: 'timekeeping', beatOffset, velocity: entrance.velocity * [1, .86, .94][i], rideTriplet: true
 }));
 if (triplet.some(hit => input.acceptsOnset && !input.acceptsOnset(barIndex*4 + hit.beatOffset, hit))) return bar;
 const hits = [...triplet, ...bar.hits.filter(hit => !isRide(hit) || hit.beatOffset >= 2)];
 return freezeDrumPhraseTrace([{ ...bar, hits, ride: { ...bar.ride,
  skipOffsets: bar.ride.skipOffsets.filter(offset => offset >= 2),
  onsets: hits.filter(hit => cymbal(hit.drum)).map(hit => hit.beatOffset).sort((a,b) => a-b)
 } }])[0];
}

/** S18/D10. One right hand plays three even strokes against four accepted walking pulses. */
function playThreeOverFour(input: DrumPhraseBarInput, bar: DrumPhraseDecision): DrumPhraseDecision {
	const { info, barIndex } = input;
	const plan = info.ensemble!;
	if (input.style !== 'straight' || !['solo_build', 'solo_peak'].includes(plan.performanceEnergy?.phase ?? '') ||
		info.isSectionFirstBar || info.isSectionFinalBar || plan.coordinatedAccent || plan.setupFor || plan.terminalArrangement ||
		plan.drums.allowFill || plan.drums.maxCommentaryHits >= 2 || plan.responseOwner !== 'nobody' || ['release', 'leave_space'].includes(plan.intent) ||
		bar.ride.voice !== 'ride' || bar.cushioning || bar.commentary.source === 'piano' ||
		bar.commentary.sourceId === 'displaced-rhythm' || bar.commentary.sourceId === 'rim-backbeat' ||
		bar.hits.some(hit => hit.conversation || hit.dominantRiff)) return bar;
	const walking = input.bassEvents ?? [];
	if (![0, 1, 2, 3].every(offset => walking.some(note => note.absBeat === barIndex * 4 + offset))) return bar;

	const rightHand = bar.hits.filter(hit => cymbal(hit.drum) || hit.drum === 'hihat');
	const downbeat = rightHand.find(hit => hit.beatOffset === 0);
	if (!downbeat || rightHand.some(hit => hit.drum !== 'ride' || hit.role !== 'timekeeping')) return bar;
	const onsets = [0, 4 / 3, 8 / 3];
	const ride = onsets.map((beatOffset, i) => ({ ...downbeat, beatOffset, velocity: downbeat.velocity * (i === 0 ? 1 : .96) }));
	if (ride.some(hit => input.acceptsOnset && !input.acceptsOnset(barIndex * 4 + hit.beatOffset, hit))) return bar;
	return freezeDrumPhraseTrace([{ ...bar, hits: [...bar.hits.filter(hit => hit.drum !== 'ride'), ...ride],
		ride: { ...bar.ride, mode: 'three-over-four', skipOffsets: [], onsets } }])[0];
}

/** Restore deep immutability after a JSON checkpoint round trip. */
export function freezeDrumPhraseMemory(memory: DrumPhraseMemory): DrumPhraseMemory {
	Object.freeze(memory.previousCompOnsets);
	Object.freeze(memory.phrase.skips);
	Object.freeze(memory.phrase.variedSkips);
	const motif = memory.phrase.motif;
	if (motif) {
		for (const hit of motif.hits) Object.freeze(hit);
		Object.freeze(motif.hits);
		Object.freeze(motif.sourceOffsets);
		Object.freeze(motif.orchestration);
		Object.freeze(motif);
	}
	Object.freeze(memory.phrase);
	return Object.freeze(memory);
}

const barNumber = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
function validOnsets(values: readonly number[], max = 32): boolean {
	return Array.isArray(values) && values.length <= max && values.every((value) =>
		Number.isFinite(value) && value >= 0 && value < 4);
}

function validateDrumPhraseBar(input: DrumPhraseBarInput, memory?: DrumPhraseMemory): void {
	if (input.beatsPerBar !== 4) throw new Error('Drum phrases require coordinated four-beat accompaniment');
	if (typeof input.phraseId !== 'string' || !input.phraseId || !Number.isFinite(input.tempo) || input.tempo <= 0) {
		throw new Error('Drum phrase identity and tempo must be valid');
	}
	if (!barNumber(input.barIndex) || !barNumber(input.phraseStartBar) || !barNumber(input.phraseEndBarExclusive) ||
		input.phraseStartBar > input.barIndex || input.barIndex >= input.phraseEndBarExclusive ||
		input.phraseEndBarExclusive - input.phraseStartBar > (input.longerSentences ? 8 : 4) ||
		!Number.isFinite(input.harmonyEndBeat) || input.harmonyEndBeat < 0 ||
		(input.phraseEndBarExclusive - input.phraseStartBar > 1 && input.phraseEndBarExclusive * 4 > input.harmonyEndBeat)) {
		throw new Error('Drum phrase bar and static boundaries must fit the harmony extent');
	}
	const ensemble = input.info.ensemble;
	if ((input.longerSentences !== undefined && input.longerSentences !== true) ||
  (input.phraseColorSeed !== undefined && (!Number.isInteger(input.phraseColorSeed) || input.phraseColorSeed < 0 || input.phraseColorSeed > 0xffffffff)) ||
		(input.phraseColors !== undefined && input.phraseColors !== true) ||
		(input.trioConversation !== undefined && input.trioConversation !== true) ||
		(input.bassEvents !== undefined && (!Array.isArray(input.bassEvents) || input.bassEvents.length > 32 ||
		 input.bassEvents.some(e=>!Number.isFinite(e.absBeat)||e.absBeat<input.barIndex*4||e.absBeat>=(input.barIndex+1)*4||
		 !Number.isInteger(e.midi)||e.midi<0||e.midi>127||!/^\d+i$/.test(e.time)||!Number.isFinite(e.duration)||e.duration<=0))) ||
		(input.phraseExpression !== undefined && input.phraseExpression !== true) ||
		(input.phraseCushioning !== undefined && input.phraseCushioning !== true) ||
		(input.compAttacks !== undefined && (!Array.isArray(input.compAttacks) || input.compAttacks.length > 32 ||
			input.compAttacks.some(attack => !Number.isFinite(attack.beatOffset) || attack.beatOffset < 0 || attack.beatOffset >= 4 ||
				!Number.isFinite(attack.durationBeats) || attack.durationBeats <= 0 || attack.durationBeats > 8 ||
				typeof attack.time !== 'string' || !/^\d+i$/.test(attack.time) || !Number.isFinite(attack.durationSeconds) ||
				Math.abs(attack.durationSeconds * input.tempo / 60 - attack.durationBeats) > 1e-8 ||
				!input.compOnsets?.includes(attack.beatOffset))))) throw new Error('Invalid accepted keyboard attack evidence');
	if (input.compIsDrumReply !== undefined && (input.compIsDrumReply !== true ||
		!ensemble?.performanceEnergy || input.style === 'ballad' || input.style === 'bossa-nova' ||
		ensemble.drums.maxCommentaryHits !== 0 || input.compOnsets?.length !== 1 ||
		input.compOnsets[0] < 1 || input.compOnsets[0] >= 3.5 || !Number.isInteger(input.compOnsets[0] * 2))) {
		throw new Error('Invalid accepted piano reply provenance');
	}
	if (input.peakEndBarExclusive !== undefined && (!barNumber(input.peakEndBarExclusive) ||
		input.peakEndBarExclusive <= input.barIndex || input.peakEndBarExclusive > input.phraseEndBarExclusive ||
		input.peakEndBarExclusive * 4 > input.harmonyEndBeat || ensemble?.performanceEnergy?.phase !== 'solo_peak')) {
		throw new Error('Invalid static drum peak boundary');
	}
	if (!ensemble || ensemble.barIndex !== input.barIndex || !barNumber(ensemble.phraseStartBar) ||
		(input.longerSentences ? ensemble.phraseStartBar < input.phraseStartBar || ensemble.phraseStartBar >= input.phraseEndBarExclusive : ensemble.phraseStartBar > input.phraseStartBar) || !Number.isFinite(input.info.intensity) ||
		input.info.intensity < 0 || input.info.intensity > 1 ||
		!Number.isInteger(ensemble.drums.maxCommentaryHits) || ensemble.drums.maxCommentaryHits < 0 || ensemble.drums.maxCommentaryHits > 3 ||
		!Number.isFinite(ensemble.drums.commentaryScale) || ensemble.drums.commentaryScale < 0 ||
		!validOnsets(input.compOnsets ?? []) || !validOnsets(input.bassOnsets ?? [])) {
		throw new Error('Drum bar requires valid current ensemble decisions and emitted onsets');
	}
	if (!memory) {
		if (input.barIndex !== 0 || input.phraseStartBar !== 0) throw new Error('Drum continuation must start at bar zero without memory');
		return;
	}
	if (memory.version !== 1 || memory.phraseId !== input.phraseId || memory.tempo !== input.tempo ||
		memory.harmonyEndBeat !== input.harmonyEndBeat || memory.nextBar !== input.barIndex ||
		(memory.style ?? 'swing') !== (input.style ?? 'swing')) {
		throw new Error('Drum continuation requires matching identity and consecutive bars');
	}
	const state = memory.phrase;
	if (!state || (state.hatTexture !== undefined && (state.hatTexture !== true || !input.phraseColors ||
  state.end-state.start<2 || input.style==='ballad' || input.style==='bossa-nova')) || !barNumber(state.start) || !barNumber(state.end) || state.end <= state.start || state.end - state.start > (input.longerSentences ? 8 : 4) ||
		state.start >= memory.nextBar || state.end < memory.nextBar ||
		!['standard', 'quarters-only', 'skip-plus', 'broken'].includes(state.mode) ||
		(state.rideVoice !== undefined && !['ride', 'ride-bell'].includes(state.rideVoice)) ||
		(state.rideVoice === 'ride-bell' && (state.end - state.start < 2 || input.style === 'ballad' || input.style === 'bossa-nova')) ||
		!validOnsets(state.skips, 3) || !validOnsets(state.variedSkips, 3) ||
		typeof state.commentarySelected !== 'boolean' || !validOnsets(memory.previousCompOnsets) ||
		(memory.previousCompIsSharedArrival !== undefined && (memory.previousCompIsSharedArrival !== true ||
			!input.info.ensemble?.performanceEnergy || input.style === 'ballad' || input.style === 'bossa-nova' ||
			memory.previousCompOnsets.length !== 1 || memory.previousCompOnsets[0] !== 0)) ||
		(memory.previousCompIsDrumReply !== undefined && (memory.previousCompIsDrumReply !== true ||
			!input.info.ensemble?.performanceEnergy || input.style === 'ballad' || input.style === 'bossa-nova' ||
			memory.previousCompOnsets.length !== 1 || memory.previousCompOnsets[0] < 1 || memory.previousCompOnsets[0] >= 3.5 || !Number.isInteger(memory.previousCompOnsets[0] * 2) || memory.previousCompIsSharedArrival)) ||
		!barNumber(memory.ensemblePhraseStartBar) || (input.longerSentences ? memory.ensemblePhraseStartBar < state.start || memory.ensemblePhraseStartBar >= state.end : memory.ensemblePhraseStartBar > state.start) ||
		![memory.sectionIndex, memory.chorusIndex].every((value) => value === null || barNumber(value))) {
		throw new Error('Invalid drum phrase checkpoint');
	}
	if (input.barIndex < state.end) {
		if (state.rideVoice === 'ride-bell' && (input.info.ensemble?.performanceEnergy?.phase !== 'solo_peak' ||
			input.peakEndBarExclusive === undefined || input.peakEndBarExclusive < state.end)) {
			throw new Error('A reserved bell phrase requires its declared peak boundary');
		}
		if (input.phraseStartBar !== state.start || input.phraseEndBarExclusive !== state.end ||
			memory.sectionIndex !== (input.info.sectionIndex ?? null) || memory.chorusIndex !== (input.info.chorusIndex ?? null) ||
			(!input.longerSentences && memory.ensemblePhraseStartBar !== ensemble.phraseStartBar)) {
			throw new Error('A reserved drum phrase cannot change its static boundaries');
		}
	} else if (input.phraseStartBar !== input.barIndex) {
		throw new Error('The next drum phrase must begin at the continuation bar');
	}
	const motif = state.motif;
	if (motif && (!state.commentarySelected || !barNumber(motif.startBar) || motif.startBar < state.start ||
		motif.startBar >= memory.nextBar || motif.startBar + 2 > state.end ||
		!['piano', 'vocabulary'].includes(motif.source) ||
		motif.id !== `drum-motif:${state.start}:${motif.startBar}` ||
		motif.sourceBar !== motif.startBar - (motif.source === 'piano' ? 1 : 0) || motif.sourceBar < 0 ||
		motif.firstTransform !== (motif.source === 'piano' ? 'answer' : 'statement') ||
		(motif.source === 'piano' ? motif.sourceId !== `piano:${motif.sourceBar}` : !CELLS.some((cell) => cell.id === motif.sourceId)) ||
		!validOnsets(motif.sourceOffsets, 2) || !Array.isArray(motif.hits) || !motif.hits.length || motif.hits.length > 2 ||
		motif.hits.some((hit, index) => hit.drum !== 'snare' || hit.beatOffset !== motif.sourceOffsets[index] ||
			!Number.isFinite(hit.velocity) || hit.velocity <= 0 || hit.velocity > 1) ||
		motif.hits.length !== motif.sourceOffsets.length || ![-1, -0.5, 0.5, 1].includes(motif.shift) ||
		!validOnsets(motif.sourceOffsets.map((offset) => offset + motif.shift), 2) ||
		!Array.isArray(motif.orchestration) || motif.orchestration.length !== 2 ||
		!motif.orchestration.every((voice) => ['crossstick', 'snare', 'kick', 'ride-bell'].includes(voice)) ||
		typeof motif.gapAfterStatement !== 'boolean')) {
		throw new Error('Invalid committed drum motif checkpoint');
	}
}

/** S17.1/D20. Carry the stick sound until the form gives the drummer a reason to move. */
function chooseFormHat(input: DrumPhraseBarInput, state: PhraseState, wasHat: boolean): boolean {
 const { barIndex, info } = input;
 const ensemble = info.ensemble!;
 if (barIndex === 0 || state.end - state.start < 2 || ensemble.terminalArrangement ||
  !['head_in', 'solo_release'].includes(ensemble.performanceEnergy?.phase ?? '')) return false;
 const section = info.isSectionFirstBar;
 if (!section && !input.rideKeyChange && barIndex !== state.start) return wasHat;
 const probability = section ? (wasHat ? .8 : .60)
  : input.rideKeyChange ? (wasHat ? .48 : .30)
  : wasHat ? .18 : .025;
 const rng = createRng(seedFrom(input.phraseId, input.phraseColorSeed ?? 0, barIndex, 'form-ride-color'));
 return rng.chance(probability) ? !wasHat : wasHat;
}

/** Commit one bar while carrying only already accepted phrase and piano evidence. */
export function planDrumPhraseBar(input: DrumPhraseBarInput, memory?: DrumPhraseMemory): {
	readonly bar: DrumPhraseDecision; readonly memory: DrumPhraseMemory;
} {
	validateDrumPhraseBar(input, memory);
	if (input.style === 'bossa-nova' || input.style === 'ballad') {
		const result = realizeNativeDrumBar(input, memory);
		return Object.freeze({ ...result, bar: markSection(input, cushionPhrase(input, result.bar)) });
	}
	// The reserved ride and accepted motif survive later budget changes.
	// Copy before mutation/freezing: a caller may retain an unfrozen JSON checkpoint.
	const previous = memory?.phrase;
	const state: PhraseState = previous && input.barIndex < previous.end ? {
		start: previous.start, end: previous.end, mode: previous.mode,
		...(previous.rideVoice ? { rideVoice: previous.rideVoice } : {}),
  ...(previous.hatTexture ? {hatTexture:true as const}:{}),
		skips: [...previous.skips], variedSkips: [...previous.variedSkips], commentarySelected: previous.commentarySelected,
		...(previous.motif ? { motif: {
			id: previous.motif.id, source: previous.motif.source, sourceId: previous.motif.sourceId,
			sourceBar: previous.motif.sourceBar, startBar: previous.motif.startBar,
			sourceOffsets: [...previous.motif.sourceOffsets],
			hits: previous.motif.hits.map(({ drum, beatOffset, velocity }) => ({ drum, beatOffset, velocity })),
			shift: previous.motif.shift, orchestration: [...previous.motif.orchestration],
			firstTransform: previous.motif.firstTransform, gapAfterStatement: previous.motif.gapAfterStatement
		} } : {})
	} : phraseState(input, input.phraseStartBar, input.phraseEndBarExclusive, previous);
	if (input.formRideColors) {
  if (chooseFormHat(input, state, previous?.hatTexture === true)) state.hatTexture = true;
  else delete state.hatTexture;
 }
 let bar = cushionPhrase(input, realizeDrumPhraseBar(input, state, input.suppressPreviousPianoAnswer || memory?.previousCompIsSharedArrival || memory?.previousCompIsDrumReply ? [] : memory?.previousCompOnsets ?? []));
 if (bar.commentary.sourceId !== 'extended-three-fill' && bar.commentary.sourceId !== 'displaced-rhythm' && input.phraseExpression && selectsPhraseExpression(input.info, input.phraseId, 'drums') && !bar.cushioning &&
  bar.commentary.transform !== 'space') {
  const shaped = ghostSnareAnswer(bar.commentary.hits, bar.commentary.transform === 'setup');
  if (shaped.some(hit => hit.expression)) {
   bar = { ...bar, commentary: { ...bar.commentary, hits: shaped }, hits: bar.hits.map(hit => {
    const index = bar.commentary.hits.indexOf(hit);
    return index < 0 ? hit : shaped[index];
   }) };
   freezeDrumPhraseTrace([bar]);
  }
 }
 if(bar.commentary.sourceId !== 'displaced-rhythm' && input.trioConversation && allowsTrioConversation(input.info) && !bar.cushioning) {
  const hits=catchBassRepeat(bar.hits,input.bassEvents??[],input.barIndex,input.compOnsets??[]);
  if(hits.some(hit=>hit.conversation)) { bar={...bar,hits}; freezeDrumPhraseTrace([bar]); }
 }
 if(state.hatTexture) {
  const tint=(hit:Readonly<DrumHitSpec>):DrumHitSpec=>hit.drum==='ride'&&hit.role==='timekeeping'
   ? {...hit,drum:'hihat',velocity:hit.velocity*.8}:hit;
  // Same right-hand attacks and collision ownership. Color the already accepted
  // bar, including any cushion evidence, without inserting a second stick voice.
  bar={...bar,hits:bar.hits.map(tint),ride:{...bar.ride,voice:'hihat'},
   ...(bar.cushioning?{cushioning:{...bar.cushioning,removedHits:bar.cushioning.removedHits.map(tint),
    softenedHits:bar.cushioning.softenedHits.map(h=>({before:tint(h.before),after:tint(h.after)}))}}:{})};
  freezeDrumPhraseTrace([bar]);
 }
	bar = playRideTriplet(input, bar);
	if (input.threeOverFour) bar = playThreeOverFour(input, bar);
	const touch = input.info.walkingTouch;
	if (touch !== undefined && !bar.cushioning && !input.compIsDrumReply && bar.ride.voice !== 'hihat') {
		const lift = .035 + .11 * touch;
		const hits = bar.hits.map(hit => hit.drum === 'ride' && hit.role === 'timekeeping' && hit.beatOffset % 2 === 1
			? { ...hit, velocity: Math.min(1, hit.velocity + lift), walkingBackbeatLift: Math.min(lift, 1 - hit.velocity) } : hit);
		bar = freezeDrumPhraseTrace([{ ...bar, hits }])[0];
	}
	bar = markSection(input, bar);
	return Object.freeze({ bar, memory: freezeDrumPhraseMemory({
		version: 1, ...(input.style && input.style !== 'swing' ? { style: input.style } : {}), phraseId: input.phraseId, tempo: input.tempo, harmonyEndBeat: input.harmonyEndBeat,
		nextBar: input.barIndex + 1, sectionIndex: input.info.sectionIndex ?? null,
		chorusIndex: input.info.chorusIndex ?? null, ensemblePhraseStartBar: input.info.ensemble!.phraseStartBar,
		phrase: state, previousCompOnsets: [...input.compOnsets ?? []],
		...(input.compIsDrumReply && input.compOnsets?.length === 1 ? { previousCompIsDrumReply: true as const } : {}),
		...(input.info.ensemble!.piano.arrival?.action === 'catch' && input.compOnsets?.length === 1 && input.compOnsets[0] === 0
			? { previousCompIsSharedArrival: true as const } : {})
	}) });
}

/**
 * Every section of the form is announced. Where the finished bar holds no set-up, whether by choice,
 * by budget, because another player holds the bar or because a later pass took the strokes out, the
 * two soft strokes of the pickup mark the bar line. They sit outside the commentary budget, keep
 * their own strength and are added last so nothing removes them.
 */
function markSection(input: DrumPhraseBarInput, bar: DrumPhraseDecision): DrumPhraseDecision {
	const size = input.sectionMark, style = input.style ?? 'swing';
	if (!size || (size === true && style !== 'swing') || (input.barIndex + 1) * 4 > input.harmonyEndBeat) return bar;
	const setUp = bar.commentary.transform === 'setup' &&
		bar.hits.some((hit) => hit.role === 'commentary' && hit.beatOffset >= 2);
	if (setUp) return bar;
	const figure = size === true ? SIZED_SETUPS.pickup : SECTION_MARKS[style][size];
	const taken = new Set(bar.hits.filter((hit) => hit.role !== 'timekeeping').map(slot));
	const mark = figure.filter((hit) => !taken.has(slot(hit)) &&
		(input.acceptsOnset?.(input.barIndex * 4 + hit.beatOffset, { ...hit, role: 'commentary' }) ?? true))
		.map((hit) => ({ ...hit, role: 'commentary' as const }));
	if (mark.length === 0) return bar;
	// A graded mark takes the hand that plays it. In Bossa that hand keeps the rim clicks, so a click
	// on a marked eighth gives way for the bar. Swing and Straight keep no time in that hand.
	const played = new Set(mark.map(slot));
	const hits = size === true ? bar.hits : bar.hits.filter((hit) => hit.role !== 'timekeeping' || !played.has(slot(hit)));
	return freezeDrumPhraseTrace([{ ...bar, hits: [...hits, ...mark], sectionMark: size }])[0];
}

/** Realize selected cells causally; later evidence cannot rewrite their source. */
export function planDrumPhrases(input: DrumPhraseInput): DrumPhrasePlan {
	if (input.beatsPerBar !== 4) throw new Error('Drum phrases require coordinated four-beat accompaniment');
	if (!Number.isFinite(input.tempo) || input.tempo <= 0) throw new Error('Drum phrase tempo must be positive');
	if (input.bars.some((bar, index) => !bar.ensemble || bar.ensemble.barIndex !== index)) {
		throw new Error('Drum phrases require a contiguous coordinated ensemble plan');
	}
	const harmonyEnd = input.harmonyEndBeat ?? input.bars.length * 4;
	if (!Number.isFinite(harmonyEnd) || harmonyEnd < 0 || harmonyEnd > input.bars.length * 4) {
		throw new Error('Drum phrase harmony extent must fit the full bar timeline');
	}
	const completeBars = Math.floor(harmonyEnd / 4);
	const decisions: DrumPhraseDecision[] = [];
	let memory: DrumPhraseMemory | undefined;
	for (let bar = 0; bar < input.bars.length; bar++) {
		const info = input.bars[bar];
		const ensemble = info.ensemble!;
		let start = memory?.phrase.start ?? bar;
		let end = memory?.phrase.end ?? bar;
		if (bar >= end) {
			start = bar;
			end = bar + 1;
			while (end < Math.min(input.bars.length, bar + 4, completeBars) &&
				input.bars[end].ensemble!.phraseStartBar === ensemble.phraseStartBar &&
				input.bars[end].sectionIndex === info.sectionIndex &&
				input.bars[end].chorusIndex === info.chorusIndex) end++;
		}
		let peakEnd: number | undefined;
		if (ensemble.performanceEnergy?.phase === 'solo_peak' && (bar + 1) * 4 <= harmonyEnd) {
			peakEnd = bar + 1;
			while (peakEnd < end && input.bars[peakEnd].ensemble?.performanceEnergy?.phase === 'solo_peak') peakEnd++;
		}
		const step: DrumPhraseBarInput = {
			style: input.style, phraseId: input.phraseId, tempo: input.tempo, beatsPerBar: 4, barIndex: bar, info,
			phraseStartBar: start, phraseEndBarExclusive: end, harmonyEndBeat: harmonyEnd,
			...(peakEnd !== undefined ? { peakEndBarExclusive: peakEnd } : {}),
			compOnsets: input.compOnsetsByBar?.get(bar), bassOnsets: input.bassOnsetsByBar?.get(bar),
			acceptsOnset: input.acceptsOnset
		};
		const result = planDrumPhraseBar(step, memory);
		decisions.push(result.bar);
		memory = result.memory;
	}
	const trace = freezeDrumPhraseTrace(decisions);
	return Object.freeze({ version: 1, bars: trace, trace });
}

/** S19/D18, D20. Let the left foot carry time through the interior of a quiet head phrase. */
function playsQuarterPedal(input: DrumPhraseBarInput): boolean {
 const { info, quarterPedalSeed, phraseStartBar, phraseEndBarExclusive, barIndex } = input;
 const ensemble = info.ensemble!;
 if (quarterPedalSeed === undefined || input.style !== 'ballad' ||
  !['head_in', 'head_return'].includes(ensemble.performanceEnergy?.phase ?? '') ||
  barIndex <= phraseStartBar || barIndex >= Math.min(phraseStartBar + 3, phraseEndBarExclusive - 1) ||
  info.isSectionFirstBar || info.isSectionFinalBar || ensemble.energy > .55 ||
  ensemble.drums.allowFill || input.compIsDrumReply) return false;
 return createRng(seedFrom(input.phraseId, quarterPedalSeed, phraseStartBar, 'quarter-pedal')).chance(.5);
}

/** Native timekeeping is protected; only optional commentary competes for a response slot. */
function realizeNativeDrumBar(input: DrumPhraseBarInput, memory?: DrumPhraseMemory): {
	readonly bar: DrumPhraseDecision; readonly memory: DrumPhraseMemory;
} {
	const style = BACKING_STYLES[input.style!];
	const ensemble = input.info.ensemble!;
	const isBossa = input.style === 'bossa-nova';
	const rng = createRng(seedFrom(input.phraseId, input.tempo, 'drums', input.barIndex));
	const raw = style.drumPattern({ ...input.info, ensemble: undefined, barIndex: input.barIndex, beatsPerBar: 4,
		swing: style.defaultSwing, rng, fillRng: createRng(seedFrom(input.phraseId, input.tempo, 'drum-fill', input.barIndex)),
		clavePhase: createRng(seedFrom(input.phraseId, input.tempo, 'clave', 0)).chance(0.5) ? '32' : '23' });
	const halfNoteRide = input.style === 'ballad' && input.bassEvents?.some(event => event.balladHeldBass);
	const quarterPedal = !halfNoteRide && playsQuarterPedal(input);
	// Keep the pedal backbeats. In quarter-pedal time, the free foot takes
	// the softer ride strokes on one and three while the ride rests.
	const time: DrumHitSpec[] = raw
		.filter(hit => !(halfNoteRide || quarterPedal) || hit.drum !== 'ride' || hit.beatOffset % 2 === 0)
		.filter(hit => isBossa || !['snare', 'crossstick'].includes(hit.drum))
		.map(hit => ({ ...hit, drum: quarterPedal && hit.drum === 'ride' ? 'hihat-pedal' : hit.drum, role: 'timekeeping' }));
	if (isBossa && input.bassEvents?.some(event => event.bossaOctavePickup && event.absBeat === input.barIndex * 4 + 1.5)) {
		const pickupKick = time.find(hit => hit.drum === 'kick' && hit.beatOffset === 1.5);
		if (pickupKick) {
			time[time.indexOf(pickupKick)] = { ...pickupKick, velocity: pickupKick.velocity + .12, bossaPickupKick: true };
		}
	}
	const canComment = !isBossa && ensemble.drums.maxCommentaryHits > 0 && !ensemble.coordinatedAccent &&
		(ensemble.responseOwner === 'nobody' || ensemble.responseOwner === 'drums');
	const previous = input.suppressPreviousPianoAnswer ? [] : memory?.previousCompOnsets ?? [];
	// A quiet answer uses only a previously emitted piano onset, with the left hand free.
	const answerOffset = canComment && ensemble.responseOwner === 'drums' ? previous.find((offset) =>
		offset >= 1 && !(input.compOnsets ?? []).includes(offset) && input.barIndex * 4 + offset < input.harmonyEndBeat &&
		(!input.acceptsOnset || input.acceptsOnset(input.barIndex * 4 + offset, { drum: 'crossstick', beatOffset: offset, velocity: 0.28, role: 'commentary' }))) : undefined;
	let commentary: DrumHitSpec[] = !canComment ? [] : answerOffset !== undefined
		? [{ drum: 'crossstick', beatOffset: answerOffset, velocity: 0.28, role: 'commentary' }]
		: raw.filter((hit) => ['snare', 'crossstick'].includes(hit.drum) &&
			(hit.beatOffset !== 3.5 || ensemble.drums.allowFill) && !(input.compOnsets ?? []).includes(hit.beatOffset))
			.slice(0, ensemble.drums.maxCommentaryHits).map((hit) => ({ ...hit, role: 'commentary' }));
	// Leave the chord attack clear. The rim catches the rising bass inside the held pad.
	if (canComment && input.bassEvents?.some(event => event.balladThird) &&
		input.balladAnswerOnFour && !input.compOnsets?.includes(2) && answerOffset === undefined) {
		commentary = [{ drum: 'crossstick', beatOffset: 2, velocity: .32, role: 'commentary', balladThird: true }];
	}
	// Form arrivals use the existing soft kick, never introduce a swing crash into bossa/ballad.
	if (ensemble.coordinatedAccent) {
		const kick = time.find((hit) => hit.drum === 'kick' && hit.beatOffset === 0);
		if (kick) { kick.role = 'accent'; kick.velocity = Math.min(isBossa ? 0.4 : 0.22, kick.velocity + 0.04); }
		else time.push({ drum: 'kick', beatOffset: 0, velocity: 0.18, role: 'accent' });
	}
	// Shared phrase energy shapes the groove without changing clave or timekeeping density.
	for (const hit of time) if (hit.role === 'timekeeping') hit.velocity *= 0.9 + 0.2 * ensemble.energy;
	const accepted = (hit: DrumHitSpec) => input.barIndex * 4 + hit.beatOffset < input.harmonyEndBeat &&
		(!input.acceptsOnset || input.acceptsOnset(input.barIndex * 4 + hit.beatOffset, hit));
	commentary = commentary.filter(accepted);
	const hits = [...time.filter(accepted), ...commentary];
	const caughtThird = commentary.some(hit => hit.balladThird);
	const pianoAnswer = commentary.length > 0 && answerOffset !== undefined;
	const source: DrumPhraseDecision['commentary']['source'] = caughtThird ? 'bass' : pianoAnswer ? 'piano'
		: commentary.length ? 'vocabulary' : 'none';
	const bar: DrumPhraseDecision = { version: 1, style: input.style, barIndex: input.barIndex,
		phraseStartBar: input.phraseStartBar, phraseLength: input.phraseEndBarExclusive - input.phraseStartBar,
		ride: { mode: isBossa || quarterPedal ? 'none' : halfNoteRide ? 'half-notes' : 'quarters-only', phase: 'single', skipOffsets: [], velocityScale: 0.9 + 0.2 * ensemble.energy,
			onsets: hits.filter((hit) => hit.drum === 'ride').map((hit) => hit.beatOffset) },
		commentary: { motifId: null, source,
			sourceId: caughtThird ? 'bass-third' : pianoAnswer ? 'previous-piano' : commentary.length ? 'ballad-color' : null,
			sourceBar: caughtThird ? input.barIndex : pianoAnswer ? input.barIndex - 1 : null,
			sourceOffsets: caughtThird ? [2] : pianoAnswer ? [answerOffset] : [],
			transform: caughtThird || pianoAnswer ? 'answer' : commentary.length ? 'fallback' : 'space', displacementBeats: 0, hits: commentary,
			...(!commentary.length ? { reason: isBossa ? 'native_groove' as const : ensemble.coordinatedAccent ? 'arrival_reserved' as const
				: ensemble.responseOwner !== 'nobody' && ensemble.responseOwner !== 'drums' ? 'response_reserved' as const
				: !canComment ? 'ensemble_silence' as const : 'not_selected' as const } : {}) }, hits };
	freezeDrumPhraseTrace([bar]);
	return Object.freeze({ bar, memory: freezeDrumPhraseMemory({ version: 1, style: input.style, phraseId: input.phraseId,
		tempo: input.tempo, harmonyEndBeat: input.harmonyEndBeat, nextBar: input.barIndex + 1,
		sectionIndex: input.info.sectionIndex ?? null, chorusIndex: input.info.chorusIndex ?? null,
		ensemblePhraseStartBar: ensemble.phraseStartBar,
		phrase: { start: input.phraseStartBar, end: input.phraseEndBarExclusive, mode: 'quarters-only', skips: [], variedSkips: [], commentarySelected: false },
		previousCompOnsets: [...input.compOnsets ?? []] }) });
}
