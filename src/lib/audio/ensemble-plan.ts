/**
 * Pure phrase-level coordination for the existing rhythm-section vocabulary.
 *
 * This planner chooses roles and budgets before instruments generate notes. It
 * never deletes arbitrary rendered notes, changes the bass pulse, or treats an
 * unavailable microphone as a silent soloist. Musical state is explicit and
 * resumable; named RNG streams keep planning independent of instrument draws.
 */
import { validTerminalReservation, freezeTerminalReservation, type TerminalReservation } from './backing-terminal';
import { createRng, seedFrom } from './generation-rng';
import { PERFORMANCE_ENERGY_PHASES, type PerformanceEnergy } from './performance-energy';

export type EnsembleIntent = 'support' | 'leave_space' | 'build' | 'release' | 'answer' | 'mark_form';
export type ResponseOwner = 'piano' | 'drums' | 'bass' | 'nobody';
export type EnsembleRole = 'time' | 'support' | 'lead' | 'respond' | 'leave_space' | 'mark_form';
export type SilenceReason =
	| 'soloist_dense'
	| 'leave_space'
	| 'after_response'
	| 'avoid_overlap'
	| 'phrase_resolution'
	| 'returning_melody';

/** Structural subset of PerformanceBarContext, with the existing intensity arc. */
export interface EnsembleBarContext {
	readonly barIndex: number;
	readonly intensity: number;
	/** Style ceiling, also binding serialized planner memory. */
	readonly energyCeiling?: number;
	readonly performanceEnergy?: PerformanceEnergy;
	/** Explicit listening piano phrase policy; absent from historical paths. */
	readonly pianoPresencePolicy?: 'phrase-v1' | 'steady-v2' | 'accompaniment-v3';
	readonly pianoPresenceSeed?: number;
	/** Explicit Swing/Straight shared-hit policy; absent from legacy/native paths. */
	readonly pianoArrivalPolicy?: 'shared-v1';
	/** Prefer the declared chorus seam to an engraving section split just before it. */
	readonly chorusBoundaryPriority?: true;
	/** Static rolling-form cue; only the two bars after an eligible head arrival. */
	readonly returningMelodySpace?: {
		readonly version: 1;
		readonly headStartBar: number;
		readonly offset: 1 | 2;
	};
	readonly terminalArrangement?: TerminalReservation;
	readonly isSectionFirstBar: boolean;
	readonly isSectionFinalBar: boolean;
	readonly isChorusFirstBar?: boolean;
	readonly isChorusFinalBar?: boolean;
	readonly isFinalBar: boolean;
	readonly boundaryStrength?: number;
	readonly role?: 'head' | 'solo';
	readonly phrase4?: {
		readonly index: number;
		readonly barIndex: number;
		readonly lengthBars: number;
		readonly position: number;
		readonly barsRemaining: number;
		readonly isFinalBar: boolean;
	};
}

/**
 * Features are explicitly supplied observations, not inferred from missing input.
 * `barIndex` is the decision bar; `observedAtBar` is when evidence was available.
 * Live observation adapters must never submit a future observation as current.
 */
export interface SoloFeature {
	readonly barIndex: number;
	readonly observedAtBar: number;
	readonly source: 'scripted' | 'microphone' | 'midi';
	readonly confidence: number;
	readonly noteDensity: number;
	readonly restBeats: number;
	readonly phraseEnded?: boolean;
	/**
	 * How hard the soloist is playing against their own recent playing, 0–1.
	 * Optional: without it the band's energy follows the form alone.
	 */
	readonly intensity?: number;
	/**
	 * The soloist stopped inside the observed bar and has been silent since.
	 * `beat` counts beats from that bar's downbeat to where the sound stopped and
	 * `midi` is the last note heard, in concert pitch. Only an early reading of
	 * the bar still sounding carries one.
	 */
	readonly release?: { readonly beat: number; readonly midi: number };
}

/**
 * Starting values for the band's energy following the soloist. Proposals to be
 * tuned by ear: the band stays inside its own range, the soloist leads upward
 * slowly and the band comes down with them promptly.
 */
export const SOLO_INTENSITY_POLICY = Object.freeze({
	/** Band energy when the soloist is at the bottom and top of their own range. */
	energyFloor: 0.3, energyCeiling: 0.85,
	/** Share of the target taken from the soloist; the rest stays with the form. */
	weight: 0.6,
	/** Intensity is a slow trend, so it outlives the one-bar freshness of a reply cue. */
	maxAgeBars: 4,
	risePerBar: 0.08, fallPerBar: 0.15
});

/**
 * Starting values for set-ups and arrivals following the soloist, to be tuned by
 * ear. They apply only in solo bars with a usable intensity; without one the
 * form's own chances stand. The middle of the soloist's range is the form's value.
 */
export const SOLO_SETUP_POLICY = Object.freeze({
	/** Chance of a set-up into a new section or chorus at the bottom, middle and top of the soloist's range. */
	sectionChance: Object.freeze([0.25, 0.62, 0.85] as const),
	/** The same for a four-bar phrase end inside a section. */
	phraseChance: Object.freeze([0.08, 0.24, 0.36] as const),
	/** Under this the set-up is a two-stroke pickup. From `fullFrom`, into a section or chorus, it is a half-bar fill. */
	pickupBelow: 0.4, fullFrom: 0.7,
	/** From here a set-up into a section or chorus is always answered by an arrival; under `noArrivalBelow` never. */
	arrivalFrom: 0.7, noArrivalBelow: 0.4,
	/** A soloist heard resting for this much of a bar is given the space instead of a set-up. */
	withholdRestBeats: 3
});

export type SetupSize = 'pickup' | 'figure' | 'full';

export interface CoordinatedAccent {
	readonly id: string;
	readonly targetBarIndex: number;
	readonly beatOffset: 0;
	readonly strength: number;
	readonly participants: readonly ('bass' | 'piano' | 'drums')[];
}

export interface EnsembleBarPlan {
	readonly terminalArrangement?: TerminalReservation;
	readonly barIndex: number;
	readonly phraseStartBar: number;
	readonly phraseIntent: EnsembleIntent;
	readonly intent: EnsembleIntent;
	readonly energy: number;
	/** How far the soloist moved this bar's energy from the form's own value. Present only while following. */
	readonly soloistLead?: number;
	readonly performanceEnergy?: PerformanceEnergy;
	readonly density: number;
	readonly tension: number;
	readonly boundaryStrength: number;
	readonly responseOwner: ResponseOwner;
	readonly piano: {
		readonly role: EnsembleRole;
		readonly maxAttacks: 0 | 1 | 2;
		readonly densityScale: number;
		/** Permission for connected native phrasing, still subject to later interaction decisions. */
		readonly presence?: 'support' | 'reentry';
		/** Piano phrase intent; later reservations still override its attack permission. */
		readonly texture?: 'steady' | 'sparse';
		/** A native harmonic contribution, distinct from ownership of a foreground reply. */
		readonly harmonicSupport?: 'ordinary' | 'under_response' | 'after_response' | 'under_drums';
		/** Planned density within an eligible rootless voicing, never an attack budget. */
		readonly rootlessTexture?: {
			readonly request: 'two' | 'three' | 'full';
			readonly reason: 'melody_support' | 'structural_release' | 'solo_development' | 'active_soloist' | 'dense_soloist' | 'under_response';
		};
		readonly arrival?: {
			readonly accentId: string;
			readonly action: 'catch' | 'withhold';
			readonly reason: 'shared_arrival' | 'soloist_dense' | 'deliberate_space' | 'after_response' | 'response_reserved' | 'ensemble_silence';
		};
		readonly silenceReason?: SilenceReason;
	};
	readonly drums: {
		readonly role: EnsembleRole;
		readonly keepTime: boolean;
		readonly maxCommentaryHits: 0 | 1 | 2 | 3;
		readonly commentaryScale: number;
		readonly allowFill: boolean;
		/** How large a reserved set-up is, chosen from the soloist's intensity. Absent when the form alone reserved it. */
		readonly fillSize?: SetupSize;
		readonly silenceReason?: SilenceReason;
	};
	readonly bass: {
		readonly role: 'time' | 'respond';
		readonly keepPulse: boolean;
		readonly ornamentScale: number;
	};
	/** The arrival, attached to its target bar, after a planned preceding setup. */
	readonly coordinatedAccent?: CoordinatedAccent;
	/** Setup reservation on the bar before the coordinated arrival. */
	readonly setupFor?: CoordinatedAccent;
}

export type SoloEvidence = 'unavailable' | 'low_confidence' | 'stale' | 'invalid' | 'active' | 'resting';
export interface EnsembleDecision {
	readonly barIndex: number;
	readonly phraseStartBar: number;
	readonly phraseIntent: EnsembleIntent;
	readonly lead: 'piano' | 'drums' | 'nobody';
	readonly soloEvidence: SoloEvidence;
	readonly responseWindow: 'solo_rest' | 'phrase_boundary' | 'none';
	readonly responseOwner: ResponseOwner;
	readonly responseSuppressedByCooldown: boolean;
	readonly fillReserved: boolean;
	readonly reasons: readonly string[];
}

export interface EnsemblePlan {
	readonly version: 1;
	readonly bars: readonly EnsembleBarPlan[];
	readonly trace: readonly EnsembleDecision[];
}

export interface EnsemblePlanInput {
	readonly phraseId: string;
	readonly tempo: number;
	readonly bars: readonly EnsembleBarContext[];
	readonly soloFeatures?: readonly SoloFeature[];
}

export interface EnsemblePhraseMemory {
	readonly startBar: number;
	readonly endBarExclusive: number;
	readonly intent: EnsembleIntent;
	readonly lead: 'piano' | 'drums' | 'nobody';
	readonly barsPlanned: number;
	readonly energyTotal: number;
	readonly responseCount: number;
	readonly fillCount: number;
}

/** A bounded, JSON-safe checkpoint for one explicitly identified full form. */
export interface EnsembleMemory {
	readonly version: 1;
	readonly phraseId: string;
	readonly tempo: number;
	readonly formFingerprint: string;
	readonly totalBars: number;
	readonly nextBar: number;
	readonly activePhrase: {
		readonly startBar: number;
		readonly intent: EnsembleIntent;
		readonly lead: 'piano' | 'drums' | 'nobody';
	} | null;
	readonly previousIntent: EnsembleIntent | null;
	readonly previousLead: 'piano' | 'drums' | 'nobody';
	readonly lastResponseBar: number | null;
	readonly lastResponseOwner: ResponseOwner;
	readonly lastFillBar: number | null;
	readonly pendingArrival: CoordinatedAccent | null;
	/** Short-term memory: the last two planning decisions. */
	readonly recentBars: readonly {
		readonly barIndex: number;
		readonly phraseStartBar: number;
		readonly intent: EnsembleIntent;
		readonly responseOwner: ResponseOwner;
		readonly pianoAttackBudget: number;
		readonly drumCommentaryBudget: number;
		readonly energy: number;
		readonly following?: true;
		readonly density: number;
		readonly tension: number;
		readonly fill: boolean;
		readonly setupTargetBar: number | null;
	}[];
	/** Medium-term memory: up to four phrase summaries, including the active phrase. */
	readonly recentPhrases: readonly EnsemblePhraseMemory[];
	readonly performance: {
		readonly barsPlanned: number;
		readonly phrasesPlanned: number;
		readonly responseCount: number;
		readonly fillCount: number;
		readonly arrivalCount: number;
		readonly peakEnergy: number;
		readonly peakDensity: number;
		readonly intentCounts: Readonly<Record<EnsembleIntent, number>>;
		readonly responseCounts: Readonly<Record<ResponseOwner, number>>;
	};
}

export interface EnsembleWindowInput extends EnsemblePlanInput {
	/** Actual preceding accepted silence, supplied by the one-bar rolling caller. */
	readonly pianoSilentBars?: number;
	/**
	 * Under a dense solo line the piano keeps one light chord in the bar where
	 * it would otherwise have played, in place of laying out.
	 */
	readonly soloistKeys?: true;
	/** Every call receives the full known form, not a sliced list of bars. */
	readonly startBar?: number;
	readonly endBarExclusive?: number;
	readonly memory?: EnsembleMemory;
}

export interface EnsembleWindowResult {
	readonly plan: EnsemblePlan;
	readonly memory: EnsembleMemory;
}

/** Restore checkpoint immutability after JSON persistence or cache replay. */
export function freezeEnsembleMemory(memory: EnsembleMemory): EnsembleMemory {
	if (memory.activePhrase) Object.freeze(memory.activePhrase);
	if (memory.pendingArrival) {
		Object.freeze(memory.pendingArrival.participants);
		Object.freeze(memory.pendingArrival);
	}
	for (const bar of memory.recentBars) Object.freeze(bar);
	for (const phrase of memory.recentPhrases) Object.freeze(phrase);
	Object.freeze(memory.recentBars);
	Object.freeze(memory.recentPhrases);
	Object.freeze(memory.performance.intentCounts);
	Object.freeze(memory.performance.responseCounts);
	Object.freeze(memory.performance);
	return Object.freeze(memory);
}

/** Restore the immutable plan contract after a serialized cache or event replay. */
export function freezeEnsemblePlan(plan: EnsemblePlan): EnsemblePlan {
	for (const bar of plan.bars) {
		if (bar.performanceEnergy) Object.freeze(bar.performanceEnergy);
		if (bar.terminalArrangement) freezeTerminalReservation(bar.terminalArrangement);
		if (bar.piano.rootlessTexture) Object.freeze(bar.piano.rootlessTexture);
		if (bar.piano.arrival) Object.freeze(bar.piano.arrival);
		Object.freeze(bar.piano);
		Object.freeze(bar.drums);
		Object.freeze(bar.bass);
		for (const accent of [bar.coordinatedAccent, bar.setupFor]) {
			if (!accent) continue;
			Object.freeze(accent.participants);
			Object.freeze(accent);
		}
		Object.freeze(bar);
	}
	for (const entry of plan.trace) {
		Object.freeze(entry.reasons);
		Object.freeze(entry);
	}
	Object.freeze(plan.bars);
	Object.freeze(plan.trace);
	return Object.freeze(plan);
}

const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));
type PhraseChoice = { intent: EnsembleIntent; lead: 'piano' | 'drums' | 'nobody' };
type Draft = { -readonly [K in keyof EnsembleBarPlan]: EnsembleBarPlan[K] };

const INTENTS: readonly EnsembleIntent[] = ['support', 'leave_space', 'build', 'release', 'answer', 'mark_form'];
const OWNERS: readonly ResponseOwner[] = ['piano', 'drums', 'bass', 'nobody'];
const isIntent = (value: unknown): value is EnsembleIntent => INTENTS.includes(value as EnsembleIntent);
const isOwner = (value: unknown): value is ResponseOwner => OWNERS.includes(value as ResponseOwner);
const isLead = (value: unknown): value is PhraseChoice['lead'] => value === 'piano' || value === 'drums' || value === 'nobody';
const count = (value: unknown, max: number): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const unit = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const keysAre = (value: object, keys: readonly string[]): boolean =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Hash only the semantic full-form fields; this identity is not a security signature. */
function formFingerprint(bars: readonly EnsembleBarContext[]): string {
	const canonical = JSON.stringify(bars.map((bar) => [
		bar.barIndex, bar.intensity, bar.isSectionFirstBar, bar.isSectionFinalBar,
		bar.isChorusFirstBar ?? false, bar.isChorusFinalBar ?? false, bar.isFinalBar,
		bar.boundaryStrength ?? null, bar.role ?? null,
		bar.phrase4 ? [bar.phrase4.index, bar.phrase4.barIndex, bar.phrase4.lengthBars,
			bar.phrase4.position, bar.phrase4.barsRemaining, bar.phrase4.isFinalBar] : null,
		...(bar.energyCeiling !== undefined ? [bar.energyCeiling] : []),
		...(bar.performanceEnergy ? ['performance-energy-v1', bar.performanceEnergy.phase, bar.performanceEnergy.chorusIndex, bar.performanceEnergy.targetEnergy, 'rootless-texture-v2'] : []),
		...(bar.pianoArrivalPolicy ? ['piano-arrival-v1'] : []),
		...(bar.chorusBoundaryPriority ? ['chorus-boundary-priority-v1'] : []),
		...(bar.pianoPresencePolicy === 'accompaniment-v3' ? ['piano-presence-v3', bar.pianoPresenceSeed] : bar.pianoPresencePolicy === 'steady-v2' ? ['piano-presence-v2', bar.pianoPresenceSeed] : bar.pianoPresencePolicy ? ['piano-presence-v1'] : []),
		...(bar.returningMelodySpace ? ['returning-melody-space-v1', bar.returningMelodySpace.headStartBar, bar.returningMelodySpace.offset] : []),
		...(bar.terminalArrangement ? ['terminal-arrangement-v1', bar.terminalArrangement] : [])
	]));
	return `form-v1:${bars.length}:${seedFrom('ensemble-form', canonical).toString(16)}`;
}

function initialMemory(input: EnsemblePlanInput, fingerprint: string): EnsembleMemory {
	return {
		version: 1, phraseId: input.phraseId, tempo: input.tempo,
		formFingerprint: fingerprint, totalBars: input.bars.length, nextBar: 0,
		activePhrase: null, previousIntent: null, previousLead: 'nobody',
		lastResponseBar: null, lastResponseOwner: 'nobody', lastFillBar: null, pendingArrival: null,
		recentBars: [], recentPhrases: [],
		performance: {
			barsPlanned: 0, phrasesPlanned: 0, responseCount: 0, fillCount: 0, arrivalCount: 0,
			peakEnergy: 0, peakDensity: 0,
			intentCounts: { support: 0, leave_space: 0, build: 0, release: 0, answer: 0, mark_form: 0 },
			responseCounts: { piano: 0, drums: 0, bass: 0, nobody: 0 }
		}
	};
}

/** Validate persisted state before cloning or consuming any musical memory. */
function validateMemory(memory: EnsembleMemory, input: EnsemblePlanInput, fingerprint: string): void {
	const invalid = (): never => { throw new Error('Invalid ensemble memory checkpoint'); };
	if (!memory || memory.version !== 1) throw new Error('Unsupported ensemble memory checkpoint version');
	if (!keysAre(memory, ['version', 'phraseId', 'tempo', 'formFingerprint', 'totalBars', 'nextBar',
		'activePhrase', 'previousIntent', 'previousLead', 'lastResponseBar', 'lastResponseOwner', 'lastFillBar',
		'pendingArrival', 'recentBars', 'recentPhrases', 'performance'])) invalid();
	if (memory.phraseId !== input.phraseId || memory.tempo !== input.tempo) {
		throw new Error('Ensemble memory belongs to another phrase or tempo');
	}
	if (memory.totalBars !== input.bars.length || memory.formFingerprint !== fingerprint) {
		throw new Error('Ensemble memory requires the same explicit full form timeline');
	}
	const next = memory.nextBar;
	if (!count(next, input.bars.length)) invalid();
	// Memory is deliberately bounded; reject malformed arrays before traversing them.
	if (!Array.isArray(memory.recentBars) || memory.recentBars.length !== Math.min(2, next) ||
		!Array.isArray(memory.recentPhrases) || memory.recentPhrases.length > 4) invalid();
	const performance = memory.performance;
	if (!performance || performance.barsPlanned !== next || !count(performance.phrasesPlanned, next) ||
		!count(performance.responseCount, next) || !count(performance.fillCount, next) ||
		!count(performance.arrivalCount, performance.fillCount) || !unit(performance.peakEnergy) ||
		!unit(performance.peakDensity) || !performance.intentCounts || !performance.responseCounts) invalid();
	if (!keysAre(performance, ['barsPlanned', 'phrasesPlanned', 'responseCount', 'fillCount', 'arrivalCount',
		'peakEnergy', 'peakDensity', 'intentCounts', 'responseCounts'])) invalid();
	if (Object.keys(performance.intentCounts).length !== INTENTS.length ||
		Object.keys(performance.responseCounts).length !== OWNERS.length ||
		INTENTS.some((intent) => !count(performance.intentCounts[intent], next)) ||
		OWNERS.some((owner) => !count(performance.responseCounts[owner], next)) ||
		INTENTS.reduce((sum, intent) => sum + performance.intentCounts[intent], 0) !== performance.phrasesPlanned ||
		OWNERS.reduce((sum, owner) => sum + performance.responseCounts[owner], 0) !== next ||
		performance.responseCount !== next - performance.responseCounts.nobody ||
		memory.recentPhrases.length !== Math.min(4, performance.phrasesPlanned)) invalid();
	for (const index of [memory.lastResponseBar, memory.lastFillBar]) {
		if (index !== null && !count(index, next - 1)) invalid();
	}
	if (!isOwner(memory.lastResponseOwner) || !isLead(memory.previousLead) ||
		(memory.lastResponseBar === null) !== (performance.responseCount === 0) ||
		(memory.lastFillBar === null) !== (performance.fillCount === 0) ||
		(memory.lastResponseBar === null) !== (memory.lastResponseOwner === 'nobody')) invalid();
	if (next === 0) {
		if (memory.activePhrase !== null || memory.previousIntent !== null || memory.previousLead !== 'nobody') invalid();
	} else {
		const active = memory.activePhrase;
		if (!active) return invalid();
		if (!keysAre(active, ['startBar', 'intent', 'lead']) ||
			!count(active.startBar, next - 1) || !isIntent(active.intent) || !isLead(active.lead) ||
			memory.previousIntent !== active.intent || memory.previousLead !== active.lead) invalid();
		const lastBar = input.bars[next - 1];
		let sectionStart = next - 1;
		while (sectionStart > 0 && !input.bars[sectionStart].isSectionFirstBar) sectionStart--;
		const expectedStart = lastBar.phrase4 ? next - 1 - lastBar.phrase4.barIndex
			: sectionStart + Math.floor((next - 1 - sectionStart) / 4) * 4;
		if (active.startBar !== expectedStart) invalid();
	}
	for (const [index, bar] of memory.recentBars.entries()) {
		if (!bar || !keysAre(bar, ['barIndex', 'phraseStartBar', 'intent', 'responseOwner', 'pianoAttackBudget',
			'drumCommentaryBudget', 'energy', 'density', 'tension', 'fill', 'setupTargetBar', ...(bar.following === true ? ['following'] : [])]) ||
			bar.barIndex !== next - memory.recentBars.length + index ||
			!count(bar.phraseStartBar, bar.barIndex) || !isIntent(bar.intent) || !isOwner(bar.responseOwner) ||
			!count(bar.pianoAttackBudget, 2) || !count(bar.drumCommentaryBudget, 3) || !unit(bar.energy) ||
			!unit(bar.density) || !unit(bar.tension) || typeof bar.fill !== 'boolean' ||
			(bar.setupTargetBar !== null && (!bar.fill || bar.setupTargetBar !== bar.barIndex + 1 ||
				bar.setupTargetBar >= input.bars.length))) invalid();
	}
	const recentResponse = memory.recentBars.slice().reverse().find((bar) => bar.responseOwner !== 'nobody');
	const recentFill = memory.recentBars.slice().reverse().find((bar) => bar.fill);
	if ((recentResponse && (memory.lastResponseBar !== recentResponse.barIndex ||
		memory.lastResponseOwner !== recentResponse.responseOwner)) ||
		(!recentResponse && memory.lastResponseBar !== null && memory.lastResponseBar >= next - memory.recentBars.length) ||
		(recentFill && memory.lastFillBar !== recentFill.barIndex) ||
		(!recentFill && memory.lastFillBar !== null && memory.lastFillBar >= next - memory.recentBars.length)) invalid();
	for (const [index, phrase] of memory.recentPhrases.entries()) {
		if (!phrase || !keysAre(phrase, ['startBar', 'endBarExclusive', 'intent', 'lead', 'barsPlanned',
			'energyTotal', 'responseCount', 'fillCount']) ||
			!count(phrase.startBar, next - 1) || !count(phrase.endBarExclusive, next) ||
			phrase.endBarExclusive <= phrase.startBar || !isIntent(phrase.intent) || !isLead(phrase.lead) ||
			phrase.barsPlanned !== phrase.endBarExclusive - phrase.startBar ||
			!count(phrase.responseCount, phrase.barsPlanned) || !count(phrase.fillCount, phrase.barsPlanned) ||
			!Number.isFinite(phrase.energyTotal) || phrase.energyTotal < 0 || phrase.energyTotal > phrase.barsPlanned ||
			(index > 0 && memory.recentPhrases[index - 1].endBarExclusive !== phrase.startBar)) invalid();
	}
	const latestPhrase = memory.recentPhrases.at(-1);
	if (next > 0 && (!latestPhrase || latestPhrase.startBar !== memory.activePhrase!.startBar ||
		latestPhrase.endBarExclusive !== next || latestPhrase.intent !== memory.activePhrase!.intent ||
		latestPhrase.lead !== memory.activePhrase!.lead)) invalid();
	const arrival = memory.pendingArrival;
	if ((memory.recentBars.at(-1)?.setupTargetBar ?? null) !== (arrival?.targetBarIndex ?? null)) invalid();
	if (arrival !== null && (!arrival || next === 0 || next >= input.bars.length || arrival.targetBarIndex !== next ||
		!keysAre(arrival, ['id', 'targetBarIndex', 'beatOffset', 'strength', 'participants']) ||
		arrival.id !== `arrival:${next}` || arrival.beatOffset !== 0 || !unit(arrival.strength) ||
		!Array.isArray(arrival.participants) || arrival.participants.length === 0 || arrival.participants.length > 3 ||
		new Set(arrival.participants).size !== arrival.participants.length ||
		arrival.participants.some((role) => role !== 'bass' && role !== 'piano' && role !== 'drums') ||
		memory.lastFillBar !== next - 1 || !memory.recentBars.at(-1)?.fill)) invalid();
}

function roleWeight(previous: ResponseOwner, role: ResponseOwner, ordinary: number, repeated: number): number {
	return previous === role ? repeated : ordinary;
}

/**
 * A dense line is the one kind of soloist evidence that asks the band to hold
 * its optional interplay. Hearing the soloist play or rest does not.
 */
/**
 * The trio's touch moves with the soloist. A bar the soloist has led away from
 * the form's energy is played that much harder or softer by all three players:
 * `depth` is the velocity change for one full step of energy.
 */
export const SOLO_DYNAMICS = Object.freeze({ depth: 1, softest: 0.72, hardest: 1.25 });

/** Velocity multiplier for a planned bar. 1 whenever the form alone set the energy. */
export function soloistTouch(plan: EnsembleBarPlan): number {
	const lead = plan.soloistLead;
	if (lead === undefined || !Number.isFinite(lead)) return 1;
	return Math.min(SOLO_DYNAMICS.hardest, Math.max(SOLO_DYNAMICS.softest, 1 + SOLO_DYNAMICS.depth * lead));
}

export function soloistDense(source: EnsembleDecision | EnsembleBarPlan): boolean {
	return 'reasons' in source ? source.reasons.includes('soloist_dense')
		: source.piano.rootlessTexture?.reason === 'dense_soloist' || source.piano.silenceReason === 'soloist_dense' ||
			source.drums.silenceReason === 'soloist_dense';
}

/** The soloist's intensity when it is finite, confident and recent enough to act on. */
function usableIntensity(feature: SoloFeature | undefined, barIndex: number): number | undefined {
	const intensity = feature?.intensity;
	if (!feature || intensity === undefined) return undefined;
	const age = barIndex - feature.observedAtBar;
	if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1 || !Number.isFinite(feature.confidence) ||
		feature.confidence < 0.7 || feature.confidence > 1 || !Number.isInteger(feature.observedAtBar) ||
		feature.observedAtBar < 0 || age < 0 || age > SOLO_INTENSITY_POLICY.maxAgeBars) return undefined;
	return intensity;
}

/** A chance that passes through the form's own value when the soloist is at the middle of their range. */
function setupChance(drive: number, [bottom, middle, top]: readonly [number, number, number]): number {
	return drive <= 0.5 ? bottom + (middle - bottom) * drive * 2 : middle + (top - middle) * (drive - 0.5) * 2;
}

/**
 * Blend the form's energy with the soloist's own intensity, moving at most one
 * step per bar from the energy the band actually played in the previous bar.
 * Returns undefined when there is no usable intensity, leaving the form's value.
 */
function soloistEnergy(structural: number, feature: SoloFeature | undefined, barIndex: number,
	previous: { readonly barIndex: number; readonly energy: number; readonly following?: true } | undefined, ceiling: number, handBack = false): number | undefined {
	const intensity = usableIntensity(feature, barIndex);
	const policy = SOLO_INTENSITY_POLICY;
	const from = previous?.barIndex === barIndex - 1 ? previous.energy : structural;
	if (handBack && (intensity !== undefined || previous?.following)) {
		// An ending is the form's. It may only be reached from below in steps, never slowed on its way down.
		const eased = from + policy.risePerBar;
		return eased < structural ? clamp(eased, 0.2, ceiling) : undefined;
	}
	if (!feature || intensity === undefined) {
		if (!previous?.following) return undefined;
		const eased = clamp(structural, from - policy.fallPerBar, from + policy.risePerBar);
		return eased === structural ? undefined : Math.min(eased, ceiling);
	}
	const age = barIndex - feature.observedAtBar;
	const weight = policy.weight * (age <= 1 ? 1 : (policy.maxAgeBars + 1 - age) / policy.maxAgeBars);
	// Playing at the middle of the player's own range leaves the form where it is.
	// The top of the range asks for the ceiling and the bottom for the floor.
	const lean = intensity * 2 - 1;
	const heard = structural + lean * (lean > 0 ? Math.max(0, policy.energyCeiling - structural) : Math.max(0, structural - policy.energyFloor));
	const target = structural + (heard - structural) * weight;
	return clamp(Math.min(from + policy.risePerBar, Math.max(from - policy.fallPerBar, target)), 0.2, ceiling);
}

/** Accept only fresh, finite and sufficiently confident evidence. */
function soloEvidence(feature: SoloFeature | undefined, barIndex: number): SoloEvidence {
	if (!feature) return 'unavailable';
	if (
		!Number.isFinite(feature.confidence) ||
		!Number.isFinite(feature.noteDensity) || feature.noteDensity < 0 || feature.noteDensity > 1 ||
		!Number.isFinite(feature.restBeats) || feature.restBeats < 0 ||
		!Number.isInteger(feature.observedAtBar) || feature.observedAtBar < 0 || feature.confidence > 1
	) return 'invalid';
	if (feature.confidence < 0.7) return 'low_confidence';
	if (feature.observedAtBar > barIndex || barIndex - feature.observedAtBar > 1) return 'stale';
	return feature.restBeats >= 1 && feature.noteDensity < 0.5 ? 'resting' : 'active';
}

/** Plan the whole known timeline; replaying it never consumes external memory. */
export function planEnsemble(input: EnsemblePlanInput): EnsemblePlan {
	return planEnsembleWindow({
		phraseId: input.phraseId, tempo: input.tempo, bars: input.bars, soloFeatures: input.soloFeatures
	}).plan;
}

// Only arrays detached and deeply frozen by prepareEnsembleBars are admitted.
// Shallow-frozen or restored external data must still be validated on every use.
const preparedForms = new WeakMap<readonly EnsembleBarContext[], ReturnType<typeof describeEnsembleForm>>();

function describeEnsembleForm(bars: readonly EnsembleBarContext[]) {
	for (const [index, bar] of bars.entries()) {
		if (bar.terminalArrangement !== undefined && (!bar.performanceEnergy ||
			(bar.terminalArrangement.profile === 'ballad-v1' ? bar.pianoArrivalPolicy !== undefined || bar.energyCeiling !== .6
				: bar.terminalArrangement.profile === 'bossa-v1' ? bar.pianoArrivalPolicy !== undefined || bar.energyCeiling !== undefined : !bar.pianoArrivalPolicy) || index !== bars.length - 1 || !validTerminalReservation(bar.terminalArrangement, index))) throw new Error('Invalid terminal arrangement context');
		const melodySpace = bar.returningMelodySpace;
		if (melodySpace !== undefined && (!melodySpace || !keysAre(melodySpace, ['version', 'headStartBar', 'offset']) ||
			melodySpace.version !== 1 || !count(melodySpace.headStartBar, index) ||
			![1, 2].includes(melodySpace.offset) || index !== melodySpace.headStartBar + melodySpace.offset ||
			bar.role !== 'head' || bar.performanceEnergy?.phase !== 'head_return')) {
			throw new Error('Invalid returning melody space context');
		}
		if (bar.pianoPresencePolicy !== undefined && (!['phrase-v1', 'steady-v2', 'accompaniment-v3'].includes(bar.pianoPresencePolicy) || !bar.performanceEnergy)) throw new Error('Invalid piano presence policy context');
		if (['steady-v2', 'accompaniment-v3'].includes(bar.pianoPresencePolicy ?? '') ? !Number.isSafeInteger(bar.pianoPresenceSeed) || bar.pianoPresenceSeed! < 0 || bar.pianoPresenceSeed! > 0xffffffff : bar.pianoPresenceSeed !== undefined) throw new Error('Invalid piano presence seed');
		if (bar.chorusBoundaryPriority !== undefined && (bar.chorusBoundaryPriority !== true || !bar.performanceEnergy)) throw new Error('Invalid chorus boundary priority context');
		if (bar.pianoArrivalPolicy !== undefined && (bar.pianoArrivalPolicy !== 'shared-v1' || !bar.performanceEnergy)) {
			throw new Error('Invalid piano arrival policy context');
		}
		if (bar.performanceEnergy && (!PERFORMANCE_ENERGY_PHASES.includes(bar.performanceEnergy.phase) ||
			!count(bar.performanceEnergy.chorusIndex, bars.length) || !unit(bar.performanceEnergy.targetEnergy))) {
			throw new Error('Invalid performance energy context');
		}
		if (bar.barIndex !== index || !Number.isFinite(bar.intensity) || (bar.energyCeiling !== undefined && (!Number.isFinite(bar.energyCeiling) || bar.energyCeiling < 0.2 || bar.energyCeiling > 0.9))) {
			throw new Error('Ensemble bars must be contiguous from zero with finite intensity');
		}
		if ((bar.boundaryStrength !== undefined && !unit(bar.boundaryStrength)) ||
			(bar.phrase4 && (!count(bar.phrase4.index, bars.length) ||
				!count(bar.phrase4.lengthBars, 4) || bar.phrase4.lengthBars < 1 ||
				!count(bar.phrase4.barIndex, Math.min(index, bar.phrase4.lengthBars - 1)) ||
				!unit(bar.phrase4.position) || bar.phrase4.barsRemaining !== bar.phrase4.lengthBars - bar.phrase4.barIndex))) {
			throw new Error('Ensemble form context must contain finite valid phrase positions and boundaries');
		}
	}
	const sectionStarts: number[] = [];
	const sectionEnds: number[] = [];
	let start = 0, end = bars.length;
	for (let i = 0; i < bars.length; i++) {
		if (bars[i].isSectionFirstBar) start = i;
		sectionStarts[i] = start;
	}
	for (let i = bars.length - 1; i >= 0; i--) {
		sectionEnds[i] = end;
		if (bars[i].isSectionFirstBar) end = i;
	}
	return { fingerprint: formFingerprint(bars), sectionStarts, sectionEnds };
}

/** Prepare known form data once; no musical decisions or solo observations are consumed. */
export function prepareEnsembleBars<T extends EnsembleBarContext>(bars: readonly T[]): readonly T[] {
	const owned = structuredClone(bars);
	const prepared = describeEnsembleForm(owned);
	function freeze(value: unknown): void {
		if (value && typeof value === 'object') {
		 for (const child of Object.values(value)) freeze(child);
		 Object.freeze(value);
		}
	}
	freeze(owned);
	preparedForms.set(owned, prepared);
	return owned;
}

/**
 * Plan one consecutive window against the same complete form on every call.
 * A checkpoint commits the prefix: only observations for newly planned bars are
 * consumed. The caller owns scheduling and decides when to advance the window.
 */
export function planEnsembleWindow(input: EnsembleWindowInput): EnsembleWindowResult {
	if (typeof input.phraseId !== 'string') throw new Error('Ensemble phrase identity must be a string');
	if (!Number.isFinite(input.tempo) || input.tempo <= 0) throw new Error('Ensemble tempo must be positive');
	const form = preparedForms.get(input.bars) ?? describeEnsembleForm(input.bars);
	const fingerprint = form.fingerprint;
	if (input.memory) validateMemory(input.memory, input, fingerprint);
	const checkpoint = input.memory ?? initialMemory(input, fingerprint);
	const startBar = input.startBar ?? checkpoint.nextBar;
	const endBarExclusive = input.endBarExclusive ?? input.bars.length;
	if (!count(startBar, input.bars.length) || !count(endBarExclusive, input.bars.length) || endBarExclusive < startBar) {
		throw new Error('Ensemble window must be an ordered range within the full form timeline');
	}
	if (input.pianoSilentBars !== undefined && (!Number.isInteger(input.pianoSilentBars) || input.pianoSilentBars < 0 || input.pianoSilentBars > startBar || endBarExclusive !== startBar + 1 || !input.bars[startBar]?.pianoPresencePolicy)) throw new Error('Invalid piano presence history');
	if (startBar !== checkpoint.nextBar) {
		throw new Error('Ensemble windows must be consecutive from the checkpoint next bar, or zero without memory');
	}
	const features = new Map(input.soloFeatures?.map((feature) => [feature.barIndex, feature]));
	const plans: Draft[] = [];
	const trace: EnsembleDecision[] = [];
	let activePhrase = checkpoint.activePhrase ? { ...checkpoint.activePhrase } : null;
	let previousIntent = checkpoint.previousIntent;
	let previousLead = checkpoint.previousLead;
	let lastResponseBar = checkpoint.lastResponseBar ?? -Infinity;
	let lastResponseOwner = checkpoint.lastResponseOwner;
	let lastFillBar = checkpoint.lastFillBar ?? -Infinity;
	let pendingArrival = checkpoint.pendingArrival ? {
		...checkpoint.pendingArrival, participants: [...checkpoint.pendingArrival.participants]
	} as CoordinatedAccent : null;
	const recentBars = checkpoint.recentBars.map((bar) => ({ ...bar }));
	const recentPhrases = checkpoint.recentPhrases.map((phrase) => ({ ...phrase }));
	const performance = {
		...checkpoint.performance,
		intentCounts: { ...checkpoint.performance.intentCounts },
		responseCounts: { ...checkpoint.performance.responseCounts }
	};
	let sectionStart = form.sectionStarts[startBar] ?? 0;
	const sectionEnds = form.sectionEnds;

	for (const bar of input.bars.slice(startBar, endBarExclusive)) {
		const i = bar.barIndex;
		if (bar.isSectionFirstBar) sectionStart = i;
		const phraseStartBar = bar.phrase4
			? i - bar.phrase4.barIndex
			: sectionStart + Math.floor((i - sectionStart) / 4) * 4;
		const length = bar.phrase4?.lengthBars ?? Math.min(4, sectionEnds[i] - phraseStartBar);
		const position = bar.phrase4?.position ?? (length > 1 ? (i - phraseStartBar) / (length - 1) : 1);
		const phraseFinal = bar.phrase4?.isFinalBar ?? i === phraseStartBar + length - 1;
		const boundaryStrength = clamp(bar.boundaryStrength ?? (
			bar.isChorusFinalBar ? 1 : bar.isSectionFinalBar ? 0.85 : phraseFinal ? 0.5 : 0
		));
		let phrase: PhraseChoice | null = activePhrase?.startBar === phraseStartBar ? activePhrase : null;
		if (!phrase) {
			const rng = createRng(seedFrom(input.phraseId, input.tempo, 'ensemble-intent', phraseStartBar));
			const weights: Array<{ value: EnsembleIntent; weight: number }> = [
				{ value: 'support', weight: 5 },
				{ value: 'leave_space', weight: 2 },
				{ value: 'build', weight: 2 },
				{ value: 'release', weight: 1 },
				{ value: 'mark_form', weight: 1 }
			];
			const structuralPhase = bar.performanceEnergy?.phase;
			const structuralWeight = (intent: EnsembleIntent): number => {
				if (structuralPhase === 'head_in' || structuralPhase === 'head_return') return intent === 'support' ? 3 : intent === 'build' ? 0.3 : 1;
				if (structuralPhase === 'solo_build') return intent === 'build' ? 3 : 1;
				if (structuralPhase === 'solo_release' || structuralPhase === 'ending') return intent === 'release' ? 6 : intent === 'build' ? 0 : 1;
				return 1;
			};
			const intent = rng.weighted(weights.map((entry) => ({
				...entry, weight: entry.weight * structuralWeight(entry.value) * (entry.value === previousIntent ? 0.4 : 1)
			})));
			const leadRng = createRng(seedFrom(input.phraseId, input.tempo, 'ensemble-lead', phraseStartBar));
			const lead: PhraseChoice['lead'] = intent === 'leave_space' || intent === 'release' ? 'nobody' : leadRng.weighted<PhraseChoice['lead']>([
				{ value: 'piano' as const, weight: roleWeight(previousLead, 'piano', 4, 2) },
				{ value: 'drums' as const, weight: roleWeight(previousLead, 'drums', 2, 1) },
				{ value: 'nobody' as const, weight: 1 }
			]);
			phrase = { intent, lead };
			activePhrase = { startBar: phraseStartBar, intent, lead };
			previousIntent = intent;
			previousLead = lead;
		}

		const reasons: string[] = [`phrase:${phrase.intent}`, `lead:${phrase.lead}`];
		const structuralPhase = bar.performanceEnergy?.phase;
		const structuralRelease = structuralPhase === 'solo_release' || structuralPhase === 'ending';
		const structuralEnding = structuralPhase === 'ending';
		const structuralHead = structuralPhase === 'head_in' || structuralPhase === 'head_return';
		if (structuralPhase) reasons.push(`performance:${structuralPhase}`);
		// A preceding setup has already committed this arrival. Reserve the
		// response slot before considering fresh solo evidence, rather than
		// attaching a formal accent to an independently planned answer later.
		const incomingAccent = pendingArrival;
		const feature = features.get(i);
		const evidence = soloEvidence(feature, i);
		const reliable = evidence === 'active' || evidence === 'resting';
		const dense = reliable && feature!.noteDensity >= 0.75;
		const responseWindow = dense || incomingAccent ? 'none' : evidence === 'resting' ? 'solo_rest'
			: !reliable && phraseFinal && !bar.isFinalBar ? 'phrase_boundary' : 'none';
		const cooldown = i - lastResponseBar < 3;
		let owner: ResponseOwner = 'nobody';
		if (responseWindow !== 'none' && !cooldown && phrase.intent !== 'leave_space' && !structuralRelease) {
			const rng = createRng(seedFrom(input.phraseId, input.tempo, 'ensemble-response', i));
			if (rng.chance(responseWindow === 'solo_rest' ? 0.48 : 0.3)) {
				owner = rng.weighted<ResponseOwner>([
					{ value: 'piano' as const, weight: roleWeight(lastResponseOwner, 'piano', 4, 1) },
					{ value: 'drums' as const, weight: roleWeight(lastResponseOwner, 'drums', 3, 1) },
					{ value: 'bass' as const, weight: roleWeight(lastResponseOwner, 'bass', 0.6, 0.2) }
				]);
				lastResponseBar = i;
				lastResponseOwner = owner;
			}
		}

		let piano: 0 | 1 | 2 = phrase.lead === 'drums' ? 1 : 2;
		let commentary: 0 | 1 | 2 | 3 = phrase.lead === 'piano' ? 0 : phrase.lead === 'drums' ? 2 : 1;
		let pianoReason: SilenceReason | undefined;
		let drumReason: SilenceReason | undefined = commentary === 0 ? 'avoid_overlap' : undefined;
		if (phrase.intent === 'leave_space') {
			// Space is a thin phrase with one seeded interior breath, rather
			// than withholding its harmony for the first three bars.
			const breath = createRng(seedFrom(input.phraseId, input.tempo, 'piano-presence-phrase', phraseStartBar)).chance(0.5) ? 1 : 2;
			piano = bar.pianoPresencePolicy ? (i - phraseStartBar === breath ? 0 : 1) : position >= 1 ? 1 : 0;
			commentary = 0;
			pianoReason = 'leave_space';
			drumReason = 'leave_space';
		} else if (phrase.intent === 'release') {
			piano = bar.pianoPresencePolicy ? (phraseFinal ? 0 : 1) : position >= 0.5 ? 0 : 1;
			commentary = position >= 0.5 ? 0 : 1;
			pianoReason = 'phrase_resolution';
			drumReason = 'phrase_resolution';
		} else if (phrase.intent === 'build' && position < 0.5) {
			piano = 1;
			commentary = 0;
			drumReason = 'leave_space';
		} else if (phrase.intent === 'mark_form') {
			// Keep the lead-in uncluttered so a selected boundary gesture can
			// carry the form. A form-marking phrase still need not take a fill.
			piano = 1;
			commentary = phraseFinal ? 1 : 0;
			drumReason = 'leave_space';
		}
		// Ordinary accompaniment is light in voicing/dynamics, not a blanket
		// one-hit cap. A minority of solo phrases deliberately thin into a
		// multi-bar tail; this is an arrangement choice, never a silence timer.
		const accompanimentPolicy = bar.pianoPresencePolicy === 'accompaniment-v3';
		const steadyPolicy = bar.pianoPresencePolicy === 'steady-v2' || accompanimentPolicy;
		const contrastDraw = (start: number) => createRng(seedFrom(input.phraseId, input.tempo, 'piano-steady-texture', bar.pianoPresenceSeed!, start)).chance(.12);
		const precedingPhrase = input.bars[phraseStartBar - 1];
		const precedingStart = precedingPhrase ? precedingPhrase.barIndex - (precedingPhrase.phrase4?.barIndex ?? 3) : -1;
		const sparsePhrase = steadyPolicy && length === 4 && bar.role === 'solo' && !structuralEnding &&
			input.bars[phraseStartBar + length]?.role !== 'head' && contrastDraw(phraseStartBar) &&
			(precedingStart < 0 || !contrastDraw(precedingStart));
		if (steadyPolicy) {
			piano = sparsePhrase ? (position >= .5 ? 0 : 1) : 2;
			pianoReason = sparsePhrase ? 'phrase_resolution' : undefined;
		}
		if (i === lastResponseBar + 1) {
			piano = accompanimentPolicy && !sparsePhrase ? 1 : 0;
			commentary = 0;
			pianoReason = drumReason = 'after_response';
		}
		if (owner !== 'nobody') {
			piano = owner === 'piano' ? 2 : accompanimentPolicy && !sparsePhrase ? 1 : 0;
			commentary = owner === 'drums' ? 2 : 0;
			pianoReason = drumReason = 'avoid_overlap';
			reasons.push(`response:${responseWindow}:${owner}`);
		}
		if (dense) {
			// A keyboard that listens keeps one chord under the line, in a sparse phrase too. The released one lays out.
			piano = bar.role === 'solo' && input.soloistKeys && accompanimentPolicy ? 1 : boundaryStrength >= 0.85 ? Math.min(piano, 1) as 0 | 1 : 0;
			commentary = 0;
			pianoReason = drumReason = 'soloist_dense';
			reasons.push('soloist_dense');
		}
		let pianoArrival: EnsembleBarPlan['piano']['arrival'];
		if (incomingAccent && bar.pianoArrivalPolicy) {
			const reason: NonNullable<typeof pianoArrival>['reason'] = dense ? 'soloist_dense'
				: i === lastResponseBar + 1 ? 'after_response'
				: phrase.intent === 'leave_space' || phrase.intent === 'release' ? 'deliberate_space'
				: owner !== 'nobody' ? 'response_reserved'
				: piano === 0 ? 'ensemble_silence' : 'shared_arrival';
			pianoArrival = Object.freeze({ accentId: incomingAccent.id,
				action: reason === 'shared_arrival' ? 'catch' : 'withhold', reason });
		}
		if (incomingAccent) {
			// Keep the committed bass/drum promise intact. Piano admission is a
			// separate current-bar decision, never another independent accent.
			piano = pianoArrival?.action === 'catch' ? 1 : 0;
			commentary = 0;
			pianoReason = pianoArrival && pianoArrival.reason !== 'shared_arrival' ? pianoReason ?? 'avoid_overlap' : 'avoid_overlap';
			drumReason = 'avoid_overlap';
			reasons.push('coordinated_arrival_reserved');
		}

		// Structural restraint limits optional texture; solo evidence and formal
		// arrivals above can still demand greater space. Pulse remains obligatory.
		if (structuralHead || structuralRelease) {
			piano = Math.min(piano, steadyPolicy && !structuralEnding ? 2 : 1) as 0 | 1 | 2;
			commentary = structuralEnding ? 0 : Math.min(commentary, 1) as 0 | 1;
			if (structuralRelease) drumReason = 'phrase_resolution';
		}

		const fillRng = createRng(seedFrom(input.phraseId, input.tempo, 'ensemble-fill', i));
		// A release between choruses can still contain one reserved setup.
		// Only the terminal ending forbids launches to a following arrival.
		// Engraving may split a twelve-bar chorus into ten bars plus a two-bar
		// ending. Do not spend the four-bar fill cooldown on that internal seam.
		// The static score is known; no future performance evidence is consumed.
		const imminentChorus = bar.chorusBoundaryPriority && bar.isSectionFinalBar && !bar.isChorusFinalBar &&
			input.bars.slice(i + 1, i + 3).some(next => next.isChorusFinalBar && (next.boundaryStrength ?? 1) > boundaryStrength);
		const chorusRelease = bar.chorusBoundaryPriority && bar.isChorusFinalBar;
		if (imminentChorus) reasons.push('chorus_seam_priority');
		// While soloing, the soloist decides how much the next section is set up. Playing hard into it
		// earns a set-up more often and a larger one, even under a busy line or in a phrase the form
		// meant to leave open; playing quietly earns a small one less often; having stopped earns none.
		// Without a usable intensity the form decides.
		const sectionBoundary = boundaryStrength >= 0.85;
		const drive = bar.role === 'solo' ? usableIntensity(feature, i) : undefined;
		const driven = drive !== undefined && sectionBoundary && drive >= SOLO_SETUP_POLICY.fullFrom;
		const stopped = bar.role === 'solo' && evidence === 'resting' && feature!.source === 'microphone' &&
			feature!.restBeats >= SOLO_SETUP_POLICY.withholdRestBeats;
		const fillChance = drive === undefined ? (sectionBoundary ? 0.62 : 0.24)
			: setupChance(drive, sectionBoundary ? SOLO_SETUP_POLICY.sectionChance : SOLO_SETUP_POLICY.phraseChance);
		const fillOpen = !imminentChorus && !structuralEnding && (!dense || driven) && !incomingAccent && !bar.isFinalBar && boundaryStrength >= 0.5 && i - lastFillBar >= 4 &&
			i - lastResponseBar !== 1 && owner !== 'piano' && owner !== 'bass' &&
			(chorusRelease || driven || (phrase.intent !== 'leave_space' && phrase.intent !== 'release'));
		const allowFill = fillOpen && !stopped && fillRng.chance(fillChance + (phrase.intent === 'mark_form' ? 0.1 : 0));
		const fillSize: SetupSize | undefined = !allowFill || drive === undefined ? undefined
			: driven ? 'full' : drive < SOLO_SETUP_POLICY.pickupBelow ? 'pickup' : 'figure';
		if (fillOpen && stopped) reasons.push('setup:soloist_stopped');
		if (allowFill) {
			lastFillBar = i;
			commentary = 3;
			piano = Math.min(piano, 1) as 0 | 1;
			reasons.push('formal_setup_reserved');
			if (fillSize) reasons.push(`setup:${fillSize}`);
		}
		// Keep the arrival itself, committed reservations and responses intact.
		// This is an attack budget before native realization, not event deletion;
		// bass pulse, drum time and an already stronger silence remain untouched.
		if (bar.returningMelodySpace && piano > 0 && owner === 'nobody' && !incomingAccent && !allowFill && !bar.terminalArrangement) {
			piano = 0;
			pianoReason = 'returning_melody';
			reasons.push('returning_melody');
		}
		// Native realization may decline a rest after actual silence, but never
		// erase a deliberate breath, response, arrival or melody reservation.
		const reentryAfter = createRng(seedFrom(input.phraseId, input.tempo, 'piano-presence-reentry', phraseStartBar)).chance(.75) ? 1 : 2;
		const presence: EnsembleBarPlan['piano']['presence'] = bar.pianoPresencePolicy && piano > 0 && !dense && owner === 'nobody' && !incomingAccent && !allowFill && !bar.returningMelodySpace && !bar.terminalArrangement && i !== lastResponseBar + 1
			? !sparsePhrase && (input.pianoSilentBars ?? 0) >= reentryAfter ? 'reentry' : 'support' : undefined;
		if (presence) reasons.push('piano_phrase_support');
		const movement = phrase.intent === 'build' ? -0.04 + 0.1 * position
			: phrase.intent === 'release' ? -0.12 * position : 0;
		const ceiling = bar.energyCeiling ?? 0.9;
		const structuralTarget = bar.performanceEnergy ? 0.2 + (bar.performanceEnergy.targetEnergy - 0.2) * (ceiling - 0.2) / 0.7 : undefined;
		const structuralEnergy = clamp((structuralTarget ?? bar.intensity) + movement * (bar.performanceEnergy ? 0.35 : 1), 0.2, ceiling);
		// The soloist leads the arc only while soloing; heads and endings keep the form's shape.
		// The form takes an ending back, but in bounded steps: a band that has come down with the
		// soloist does not jump to the form's level on the first bar of the ending.
		const followed = bar.role === 'solo'
			? soloistEnergy(structuralEnergy, feature, i, recentBars.at(-1), ceiling, structuralEnding) : undefined;
		const energy = followed ?? structuralEnergy;
		if (followed !== undefined) reasons.push(structuralEnding ? 'energy:soloist_release' : 'energy:soloist');
		const harmonicSupport: EnsembleBarPlan['piano']['harmonicSupport'] = accompanimentPolicy && (dense ? bar.role === 'solo' && !!input.soloistKeys : !sparsePhrase) && piano > 0 && !bar.returningMelodySpace && !bar.terminalArrangement
			// The soloist is the foreground of a dense bar: the piano stays under the line as it does under a reply.
			? dense || (owner !== 'nobody' && owner !== 'piano') ? 'under_response' : i === lastResponseBar + 1 ? 'after_response' : 'ordinary' : undefined;
		const backgroundHarmony = harmonicSupport !== undefined && harmonicSupport !== 'ordinary';
		const rootlessTexture: EnsembleBarPlan['piano']['rootlessTexture'] = structuralPhase ? Object.freeze({
			request: dense || backgroundHarmony ? 'two' : evidence === 'active' || structuralHead || structuralRelease ? 'three' : 'full',
			reason: dense ? 'dense_soloist' : backgroundHarmony ? 'under_response' : evidence === 'active' ? 'active_soloist' : structuralHead ? 'melody_support'
				: structuralRelease ? 'structural_release' : 'solo_development'
		}) : undefined;
		const plan: Draft = {
			barIndex: i, phraseStartBar, phraseIntent: phrase.intent,
			intent: owner === 'nobody' ? phrase.intent : 'answer',
			energy,
			...(followed !== undefined ? { soloistLead: followed - structuralEnergy } : {}),
			...(bar.performanceEnergy ? { performanceEnergy: Object.freeze({ ...bar.performanceEnergy }) } : {}),
			density: clamp((piano + commentary * 0.5) / 3),
			tension: clamp(0.15 + energy * 0.25 + boundaryStrength * 0.2 + movement),
			boundaryStrength, responseOwner: owner,
			piano: Object.freeze({
				role: backgroundHarmony ? 'support' : owner === 'piano' ? 'respond' : piano === 0 ? 'leave_space' : phrase.lead === 'piano' ? 'lead' : 'support',
				maxAttacks: piano, densityScale: piano / 2,
				...(rootlessTexture ? { rootlessTexture } : {}),
				...(presence ? { presence } : {}),
				...(harmonicSupport ? { harmonicSupport } : {}),
				...(steadyPolicy ? { texture: sparsePhrase ? 'sparse' as const : 'steady' as const } : {}),
				...(pianoArrival ? { arrival: pianoArrival } : {}),
				...(piano === 0 ? { silenceReason: pianoReason ?? 'leave_space' } : {})
			}),
			drums: Object.freeze({
				role: owner === 'drums' ? 'respond' : allowFill || incomingAccent ? 'mark_form' : commentary === 0 ? 'time' : 'support',
				keepTime: true, maxCommentaryHits: commentary, commentaryScale: Math.min(commentary / 2, 1), allowFill,
				...(fillSize ? { fillSize } : {}),
				...(commentary === 0 ? { silenceReason: drumReason ?? 'leave_space' } : {})
			}),
			bass: Object.freeze({
				role: owner === 'bass' ? 'respond' : 'time', keepPulse: true,
				ornamentScale: dense ? 0.35 : structuralEnding ? 0.4 : owner === 'bass' ? 1 : phrase.intent === 'leave_space' || structuralHead ? 0.5 : 0.75
			})
		};
		// A soloist driving into the new section always gets the arrival; a quiet one never does.
		const arrivalChance = drive === undefined ? 0.65 : drive >= SOLO_SETUP_POLICY.arrivalFrom ? 1
			: drive < SOLO_SETUP_POLICY.noArrivalBelow ? 0 : 0.65;
		if (allowFill && sectionBoundary && i + 1 < input.bars.length && fillRng.chance(arrivalChance)) {
			plan.setupFor = Object.freeze({
				id: `arrival:${i + 1}`, targetBarIndex: i + 1, beatOffset: 0,
				strength: driven ? 1 : boundaryStrength, participants: Object.freeze(['bass', 'drums'] as const)
			});
			if (drive !== undefined && arrivalChance === 1) reasons.push('arrival:soloist_driving');
		}
		if (incomingAccent) plan.coordinatedAccent = incomingAccent;
		if (bar.terminalArrangement) plan.terminalArrangement = freezeTerminalReservation(JSON.parse(JSON.stringify(bar.terminalArrangement)));
		pendingArrival = plan.setupFor ?? null;
		plans.push(plan);
		trace.push(Object.freeze({
			barIndex: i, phraseStartBar, phraseIntent: phrase.intent, lead: phrase.lead,
			soloEvidence: evidence, responseWindow, responseOwner: owner,
			responseSuppressedByCooldown: responseWindow !== 'none' && cooldown,
			fillReserved: allowFill, reasons: Object.freeze(reasons)
		}));

		// Bounded evidence for diagnostics and subsequent planning. Aggregation
		// happens once per committed bar, independent of window boundaries.
		recentBars.push({
			barIndex: i, phraseStartBar, intent: plan.intent, responseOwner: owner,
			pianoAttackBudget: piano, drumCommentaryBudget: commentary, energy,
			...(followed !== undefined ? { following: true as const } : {}),
			density: plan.density, tension: plan.tension, fill: allowFill,
			setupTargetBar: plan.setupFor?.targetBarIndex ?? null
		});
		if (recentBars.length > 2) recentBars.shift();
		if (recentPhrases.at(-1)?.startBar !== phraseStartBar) {
			recentPhrases.push({
				startBar: phraseStartBar, endBarExclusive: i, intent: phrase.intent, lead: phrase.lead,
				barsPlanned: 0, energyTotal: 0, responseCount: 0, fillCount: 0
			});
			if (recentPhrases.length > 4) recentPhrases.shift();
			performance.phrasesPlanned++;
			performance.intentCounts[phrase.intent]++;
		}
		const summary = recentPhrases[recentPhrases.length - 1];
		summary.endBarExclusive = i + 1;
		summary.barsPlanned++;
		summary.energyTotal += energy;
		summary.responseCount += Number(owner !== 'nobody');
		summary.fillCount += Number(allowFill);
		performance.barsPlanned++;
		performance.responseCount += Number(owner !== 'nobody');
		performance.fillCount += Number(allowFill);
		performance.arrivalCount += Number(Boolean(incomingAccent));
		performance.responseCounts[owner]++;
		performance.peakEnergy = Math.max(performance.peakEnergy, energy);
		performance.peakDensity = Math.max(performance.peakDensity, plan.density);
	}
	return Object.freeze({
		plan: freezeEnsemblePlan({ version: 1, bars: plans, trace }),
		memory: freezeEnsembleMemory({
			version: 1, phraseId: input.phraseId, tempo: input.tempo,
			formFingerprint: fingerprint, totalBars: input.bars.length, nextBar: endBarExclusive,
			activePhrase, previousIntent, previousLead,
			lastResponseBar: Number.isFinite(lastResponseBar) ? lastResponseBar : null,
			lastResponseOwner, lastFillBar: Number.isFinite(lastFillBar) ? lastFillBar : null,
			pendingArrival, recentBars, recentPhrases, performance
		})
	});
}
