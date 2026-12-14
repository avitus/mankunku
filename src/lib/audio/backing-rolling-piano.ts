import { connectedEntryNote } from './backing-keyboard-sustain';
import { musicalSentence, sentenceKeyboardTransform, sentenceOffset } from './backing-sentences';
import { applyKeyboardDecorations } from './backing-keyboard-decorations';
/** Stateful one-bar piano realization. Multi-bar source cells are proposals, not future budgets. */
import type { RollingBackingDefinition } from './backing-rolling';
import { clavePhaseFor, type BarInfo, type BassEvent, type CompEvent, type CoordinatedPianoVoicing, type PianoAnswerDecision, type PianoFeedbackDecision } from './backing-generation';
import type { CompHitSpec } from './backing-styles';
import type { EnsembleTiming } from './ensemble-timing';
import { type CompFigure, type CompFigureHit, type CompMotifDecision } from './backing-comp-figures';
import { keyboardFigures, hasWrittenKeyboardArticulation } from './backing-keyboard-vocabulary';
import { KEYBOARD_DEVELOPMENTS, keyboardDevelopment, keyboardAnswerFigure, articulateKeyboardDevelopment, keyboardDevelopmentVelocity, type KeyboardDevelopment } from './backing-keyboard-development';
import { BACKING_STYLES } from './backing-styles';
import { createRng, seedFrom } from './generation-rng';
import { fractionToFloat } from '$lib/music/intervals';
import { CHORD_DEFINITIONS } from '$lib/music/chords';
import { pitchClassToNumber, rootlessVoicingA, rootlessVoicingB, shellVoicing, drop2Voicing, quartalVoicing, guideToneVoicing, voiceLead, type VoicingFn } from './voicings';
import { preparePianoContour, commitPianoContour, type PianoContourMemory } from './backing-piano-contour';
import { proposePianoAnswer, type PianoAnswerMemory } from './backing-piano-answer';
import { planKeyboardLine } from './backing-keyboard-line';
import { articulateKeyboardHit } from './backing-keyboard-articulation';
import { planKeyboardTexture, planNativeKeyboardTexture } from './backing-keyboard-texture';
import { selectCoordinatedVoicingFamily } from './coordinated-voicing-family';
import { resolveCoordinatedVoicing, type CoordinatedVoicingMemory } from './coordinated-voicing';
import type { SoloEvidence } from './ensemble-plan';
import { SOLOIST_ANSWER_FIGURE, SOLOIST_ANSWER_POLICY } from './backing-keyboard-soloist-answer';
import { pianoPhraseRecallEnabled, retainPianoPhraseRecall, capturePianoMotifSource, proposePianoMotifRecall, type PianoPhraseRecallMemory } from './backing-piano-motif-memory';

export interface RollingPianoMemory {
 /** Immutable gate inherited from the preceding bar, consumed once. */
 readonly crossBarReleaseTick?: number;
 /** Already sounding shared pitches, consumed on the next chord entry. */
 readonly commonToneNotes?: readonly number[];
	readonly recentFigures: readonly string[];
	readonly motif: { readonly startBar: number; readonly sourceBar?: number; readonly sourceId: string | null; readonly shift: number; readonly repeat: boolean } | null;
	readonly segmentIndex: number | null;
	readonly segmentVoicing: readonly number[];
	readonly lastVoicing: readonly number[];
	/** Last emitted harmony and pitches, including guide-tone overrides. */
	readonly voicing?: CoordinatedVoicingMemory;
	readonly contour?: PianoContourMemory;
	/** Bounded accepted source; required (with null source) only by the scoped recall policy. */
	readonly phraseRecall?: PianoPhraseRecallMemory;
	/** Accepted color only: never advanced by an ineligible or rejected proposal. */
	readonly lastSuspensionBar?: number;
}

const emptyMemory = (): RollingPianoMemory => ({ recentFigures: [], motif: null, segmentIndex: null, segmentVoicing: [], lastVoicing: [] });
const figureById = (score: RollingBackingDefinition, id: string) => keyboardFigures(score).find((figure) => figure.id === id)!;
const shiftsFor = (figure: CompFigure) => [-1, -0.5, 0.5, 1].filter((shift) => figure.hits[0].every((hit) => hit.b + shift >= 0 && hit.b + shift < 3.5));

export function realizeRollingPiano(score: RollingBackingDefinition, bar: number, info: BarInfo,
	timing: EnsembleTiming, previous?: RollingPianoMemory, answerContext?: { feedback: Omit<PianoFeedbackDecision, 'acceptedAttacks'>; previous?: PianoAnswerMemory }, soloEvidence: SoloEvidence = 'unavailable', bassEvents?: readonly BassEvent[]) {
	const ordinary = realizePianoCandidate(score, bar, info, timing, previous, answerContext, undefined, false, bassEvents);
	if (!pianoPhraseRecallEnabled(score)) return ordinary;
	const retained = retainPianoPhraseRecall(previous?.phraseRecall, score, bar, soloEvidence);
	// An answer to the soloist is this bar's statement. A recalled phrase waits.
	const proposed = ordinary.trace.reason === 'soloist_answer' ? undefined : proposePianoMotifRecall({ score, bar, info, evidence: soloEvidence, memory: retained,
		trace: ordinary.trace, events: ordinary.events, motif: ordinary.memory.motif });
	let selected = ordinary;
	let recall: CompMotifDecision['recall'];
	if (proposed) {
		// Both candidates start from the original actual history and consume the
		// same existing selection streams. Never commit a partially played recall.
		const candidate = realizePianoCandidate(score, bar, info, timing, previous, answerContext, proposed, false, bassEvents);
		const source = retained.source!;
		const figure = figureById(score, source.figureId);
		if (!candidate.answer && candidate.trace.transform === 'statement' && candidate.events.length === ordinary.events.length &&
			figure.hits[0].every((hit, index) => candidate.events[index]?.absBeat === bar * 4 + hit.b)) {
			selected = candidate;
			recall = { source, attacks: candidate.events.map(event => ({ ...event, notes: [...event.notes] })) };
		}
	}
	const source = recall ? null : capturePianoMotifSource(score, bar, info, soloEvidence, selected.trace, selected.events);
	const phraseRecall: PianoPhraseRecallMemory = recall ? { version: 1, source: recall.source, recalledAt: bar }
		: source ? { version: 1, source, recalledAt: null } : retained;
	return { ...selected, memory: { ...selected.memory, phraseRecall }, trace: { ...selected.trace, ...(recall ? { recall } : {}) } };
}

/** A separate pure native candidate; caller commits only a complete coordinated result. */
export function realizeRollingBalladReply(score: RollingBackingDefinition, bar: number, info: BarInfo,
	timing: EnsembleTiming, previous?: RollingPianoMemory) {
	return realizePianoCandidate(score, bar, info, timing, previous, undefined, undefined, true);
}

/** Realize one bar of piano as a pure candidate: its events, the memory they would leave and the decision trace. Nothing is committed here. */
function realizePianoCandidate(score: RollingBackingDefinition, bar: number, info: BarInfo,
	timing: EnsembleTiming, previous?: RollingPianoMemory, answerContext?: { feedback: Omit<PianoFeedbackDecision, 'acceptedAttacks'>; previous?: PianoAnswerMemory },
	motifOverride?: RollingPianoMemory['motif'], nativeLatePad = false, bassEvents?: readonly BassEvent[]): { answer?: PianoAnswerDecision; events: CompEvent[]; memory: RollingPianoMemory; trace: CompMotifDecision; voicingTrace?: readonly CoordinatedPianoVoicing[] } {
	const memory = previous ?? emptyMemory();
	let lastSuspensionBar = memory.lastSuspensionBar;
	const style = BACKING_STYLES[score.style ?? 'swing'];
	const ensemble = info.ensemble!;
	const coordinatedVoicing = !!ensemble.performanceEnergy;
	let voicingMemory = memory.voicing;
	let lastVoicingPredecessor = voicingMemory;
	let contourMemory = memory.contour;
	const contourEnabled = coordinatedVoicing && (!score.style || ['swing', 'straight', 'bossa-nova'].includes(score.style));
	const contourContext = coordinatedVoicing ? { barIndex: bar, phraseStartBar: ensemble.phraseStartBar, chorusIndex: ensemble.performanceEnergy!.chorusIndex, phase: ensemble.performanceEnergy!.phase } : undefined;
	const voicingTrace: CoordinatedPianoVoicing[] = [];
	const form = score.bars[bar];
	const sentence = musicalSentence(score, bar);
 const rhythmicSentence = sentence && style.compPlanning ? sentence : undefined;
 const phraseStart = rhythmicSentence?.startBar ?? ensemble.phraseStartBar;
	const budget = ensemble.piano.maxAttacks;
	const harmonicSupport = ensemble.piano.harmonicSupport !== undefined;
	const backgroundHarmony = harmonicSupport && ensemble.piano.harmonicSupport !== 'ordinary';
	const arrival = ensemble.piano.arrival?.action === 'catch' ? ensemble.piano.arrival : undefined;
	const cellFits = (hits: readonly CompFigureHit[]) => hits.every((hit) => hit.b >= 0 && hit.b < 4 &&
		timing.place(bar * 4 + hit.b, 'comp') < (bar + 1) * 4 * score.ppq);
	const fits = (figure: CompFigure) => figure.bars === 1 && figure.hits[0].length <= budget &&
		(!harmonicSupport || figure.hits[0].length > 0) &&
		cellFits(figure.hits[0]) &&
		(bar !== 0 || budget === 0 || figure.tags.includes('early')) &&
		(!info.isFinalBar || figure.hits[0].every((hit) => hit.b < 3.5));
	let motif = memory.motif;
	let figure: CompFigure = figureById(score, 'rest');
	let hits: CompFigureHit[] = [];
	let transform: CompMotifDecision['transform'] = 'fallback';
	let shift = 0;
	let bossaReplyFrom: number | undefined;
	let balladReturnAnswer = false;
	let balladLateAnswer = false;
	let reason: CompMotifDecision['reason'];
	let development: KeyboardDevelopment | undefined;
	let answerFigureId: string | undefined;
	let guideTones = false;
	let realized: CompHitSpec[];
	const soloistAnswer = style.compPlanning && coordinatedVoicing && budget > 0 && !motifOverride && !nativeLatePad && !arrival && !backgroundHarmony &&
		!memory.crossBarReleaseTick && !memory.commonToneNotes ? info.soloistAnswer : undefined;
	const answers = (hit: CompHitSpec) => !!soloistAnswer && soloistAnswer.hits.some(answer => answer.b === hit.beatOffset);
	if (style.compPlanning) {
		if (!motif || motif.startBar !== phraseStart || rhythmicSentence && !motif.sourceId && bar <= phraseStart + 2) {
			const rng = createRng(seedFrom(score.phraseId, score.tempo, 'comp-motif', phraseStart));
			const candidates = keyboardFigures(score).filter((figure) => fits(figure) && figure.hits[0].length > 0 && !figure.tags.includes('pad') && shiftsFor(figure).length > 0);
			const selected = !backgroundHarmony && form.phrase4?.lengthBars === 4 && budget > 0 && ensemble.responseOwner === 'nobody' && !ensemble.coordinatedAccent && rng.chance(rhythmicSentence ? .9 : .55) && candidates.length > 0;
			const source = selected ? rng.weighted(candidates.map((figure) => ({ value: figure, weight: figure.weight * (score.keyboardVarietyVersion && memory.recentFigures.includes(figure.repeatKey ?? figure.id) ? .25 : 1) }))) : undefined;
			motif = { startBar: phraseStart, ...(rhythmicSentence && source ? { sourceBar: bar } : {}), sourceId: source?.id ?? null, shift: source ? rng.pick(shiftsFor(source)) : 0,
				repeat: createRng(seedFrom(score.phraseId, score.tempo, 'comp-motif-development', phraseStart)).chance(ensemble.piano.texture === 'steady' ? .7 : .35) };
		}
		if (motifOverride) motif = motifOverride;
		const rng = createRng(seedFrom(score.phraseId, score.tempo, 'comp-figure', bar));

		if (motif.sourceId) {
			figure = figureById(score, motif.sourceId);
			const position = bar - motif.startBar;
			transform = position === 0 ? 'statement' : position === 1 ? motif.repeat ? 'repeat' : 'space' : position === 2 ? 'displace' : 'shorten';
			shift = position >= 2 ? motif.shift : 0;
			if (score.keyboardVarietyVersion === 2) {
				development = keyboardDevelopment(score.phraseId, score.tempo, phraseStart, score.bars[phraseStart].pianoPresenceSeed ?? 0);
				transform = rhythmicSentence ? (bar === motif.sourceBar ? 'statement' : sentenceKeyboardTransform(score, rhythmicSentence, bar)) : KEYBOARD_DEVELOPMENTS[development][position];
				shift = transform === 'displace' ? motif.shift : 0;
				if (transform === 'answer') {
					figure = keyboardAnswerFigure(keyboardFigures(score), figure, score.phraseId, score.tempo, phraseStart);
					answerFigureId = figure.id;
				}
			}
			hits = transform === 'space' ? [] : figure.hits[0].map((hit) => ({ b: hit.b + shift, d: hit.d }));
			if (transform === 'shorten') hits = [{ b: hits[0].b, d: Math.min(hits[0].d, 0.45) }];
			if (development) hits = articulateKeyboardDevelopment(hits, transform, development);
			if (transform === 'space') reason = 'motif_gap';
			const withheld = budget === 0 || ensemble.coordinatedAccent ? 'ensemble_silence'
    : rhythmicSentence && ['dense_soloist'].includes(ensemble.piano.rootlessTexture?.reason ?? '') ? 'response_reserved'
				: ensemble.responseOwner !== 'nobody' ? 'response_reserved'
					: hits.length > budget || !cellFits(hits) ? 'gesture_does_not_fit' : undefined;
			if (withheld) { hits = []; transform = 'space'; shift = 0; reason = withheld; development = undefined; answerFigureId = undefined; }
		} else {
			const options = keyboardFigures(score).filter(fits).map((candidate) => {
				const key = candidate.repeatKey ?? candidate.id;
				let weight = candidate.weight * (style.compFigureBias?.[candidate.id] ?? 1) * (candidate.busy > 0 ? ensemble.piano.densityScale : 1);
				if (ensemble.piano.texture === 'steady' && !candidate.hits[0].length) weight *= .2;
				if (memory.recentFigures.at(-1) === key && memory.recentFigures.at(-2) === key) weight = 0;
				else if (memory.recentFigures.at(-1) === key) weight *= 0.25;
				if (info.isSectionFinalBar && !info.isFinalBar) weight *= candidate.tags.includes('push') ? 5 : 0.5;
				return { value: candidate, weight };
			}).filter((entry) => entry.weight > 0);
			figure = options.length ? rng.weighted(options) : figureById(score, 'rest');
			hits = figure.hits[0].map((hit) => ({ ...hit }));
			if (budget === 0 || ensemble.coordinatedAccent || (ensemble.responseOwner !== 'nobody' && ensemble.responseOwner !== 'piano')) {
				hits = []; transform = 'space'; reason = budget === 0 ? 'ensemble_silence' : 'response_reserved';
			} else reason = form.phrase4?.lengthBars === 4 ? 'not_selected' : 'short_phrase';
		}
		// Choose a complete native cell before realization: either causal
		// re-entry after accepted silence, or a steady phrase whose retained
		// gesture no longer fits the current permission.
		// A quiet phrase still owns its permitted supporting attacks. A retained
		// two-hit sentence must refit its one-hit budget instead of accidentally
		// extending the planned tail rest into a whole silent phrase.
		const refitGesture = reason === 'gesture_does_not_fit' && (ensemble.piano.texture === 'steady' || score.pianoContinuityVersion === 2 || score.harmonicSupportVersion === 1);
		if (!hits.length && budget > 0 && (harmonicSupport || ensemble.piano.presence === 'reentry' || refitGesture) && !ensemble.coordinatedAccent && (harmonicSupport || ensemble.responseOwner === 'nobody')) {
			const candidates = keyboardFigures(score).filter(candidate => fits(candidate) && candidate.hits[0].length > 0).map(candidate => {
				let weight = candidate.weight * (style.compFigureBias?.[candidate.id] ?? 1);
				if (ensemble.piano.texture === 'steady') {
					const key = candidate.repeatKey ?? candidate.id;
					if (memory.recentFigures.at(-1) === key && memory.recentFigures.at(-2) === key) weight = 0;
					else if (memory.recentFigures.at(-1) === key) weight *= .25;
				}
				return { value: candidate, weight };
			}).filter(candidate => candidate.weight > 0);
			if (candidates.length) {
				figure = rng.weighted(candidates); development = undefined; answerFigureId = undefined;
				hits = figure.hits[0].map(hit => ({ ...hit })); transform = 'fallback'; shift = 0; reason = harmonicSupport ? 'harmonic_support' : ensemble.piano.presence === 'reentry' ? 'phrase_reentry' : 'gesture_refit';
			}
		}
		// A foreground bass/drum response still needs harmonic support. Use
		// the native sustained cell with a smaller, quieter voicing, not a
		// competing rhythmic answer. The response owner remains unchanged.
		if (backgroundHarmony && budget > 0 && !ensemble.coordinatedAccent) {
			development = undefined; answerFigureId = undefined;
			figure = figureById(score, 'pad-whole'); hits = figure.hits[0].map(hit => ({ ...hit }));
			transform = 'fallback'; shift = 0; reason = 'harmonic_support';
		}
		// Continue two heard attacks at the same spacing, using a complete native
		// two-chord figure. The last onset may fall too early to cross the line.
		if (info.dottedQuarterSource !== undefined && hits.length === 2 && budget >= 2 && !motifOverride && transform !== 'statement' &&
			!backgroundHarmony && !memory.crossBarReleaseTick && !arrival && !ensemble.piano.silenceReason &&
			answerContext?.feedback.action !== 'yield') {
			const first = info.dottedQuarterSource + 1.5 - 4;
			const continuation = keyboardFigures(score).find(candidate => fits(candidate) && candidate.hits[0].length === 2 &&
				candidate.hits[0][0].b === first && candidate.hits[0][1].b === first + 1.5);
			if (continuation && (hits[0].b !== first || hits[1].b !== first + 1.5)) {
				figure = continuation;
				hits = figure.hits[0].map(hit => ({ ...hit }));
				transform = 'fallback'; shift = 0; development = undefined; answerFigureId = undefined;
				reason = 'dotted_quarter';
			}
		}
		const bassFigure = bassEvents?.find(e => e.dominantRiff || e.brokenTwo);
		if (bassFigure && budget >= 2 && hits.length && (!bassFigure.brokenTwo || hits.length === 2) && !backgroundHarmony &&
			!arrival && !memory.crossBarReleaseTick && !ensemble.piano.silenceReason && answerContext?.feedback.action !== 'yield') {
			figure = figureById(score, bassFigure.brokenTwo ? 'two-and-four' : 'charleston');
			hits = figure.hits[0].map(hit => ({ ...hit }));
			development = undefined; answerFigureId = undefined; shift = 0; transform = 'fallback'; reason = bassFigure.brokenTwo ? 'bass_broken_two' : 'bass_charleston';
			if (bassFigure.brokenTwo && motif.sourceBar === bar) motif = { startBar: phraseStart, sourceId: null, shift: 0, repeat: false };
		}
		if (arrival) {
			development = undefined; answerFigureId = undefined;
			hits = [{ b: 0, d: 0.45 }]; transform = 'fallback'; shift = 0; reason = 'shared_arrival';
		}
		// The soloist has stopped: answer at the top of the bar. Chords the bar
		// already had from its middle on stay, so the harmony keeps its support.
		if (soloistAnswer) {
			const support = hits.filter(hit => hit.b >= SOLOIST_ANSWER_POLICY.windowBeats).slice(0, budget);
			const changesHarmony = score.harmony.some(segment => {
				const offset = fractionToFloat(segment.startOffset) * 4 - bar * 4;
				return offset >= SOLOIST_ANSWER_POLICY.windowBeats && offset < 4;
			});
			const reply = soloistAnswer.hits.slice(0, changesHarmony ? budget - support.length : budget);
			hits = [...reply.map(hit => ({ ...hit })), ...support].slice(0, budget);
			development = undefined; answerFigureId = undefined; transform = 'fallback'; shift = 0; reason = 'soloist_answer';
			if (motif.sourceBar === bar) motif = { startBar: phraseStart, sourceId: null, shift: 0, repeat: false };
		}
		const tags = [...(soloistAnswer ? [] : figure.tags.filter((tag) => tag === 'pad')), ...(hits.some((hit) => hit.b === 3.5) ? ['push'] : []), ...(hits.some((hit) => hit.b === 0) ? ['early'] : [])];
		guideTones = !soloistAnswer && !backgroundHarmony && !arrival && hits.length > 0 && rng.chance(0.06);
		realized = style.compPattern({ ...info, barIndex: bar, beatsPerBar: 4, swing: score.swing,
			rng: createRng(seedFrom(score.phraseId, score.tempo, 'comp', bar)), plannedComp: { hits, tags, guideTones, ...(soloistAnswer || development || score.keyboardVarietyVersion && hasWrittenKeyboardArticulation(figure.id) ? { articulation: 'written' as const } : {}) } });
		const echo = info.drumEchoOffsets;
		if (echo && !soloistAnswer && (reason === 'not_selected' || reason === 'short_phrase') && !motifOverride && realized.length &&
			(realized.length !== echo.length || realized.some((hit, i) => hit.beatOffset !== echo[i]))) {
			const ordinaryHits = realized;
			realized = echo.map((beatOffset, i) => ({ ...(ordinaryHits[i] ?? ordinaryHits[0]), beatOffset,
				durationBeats: i === 0 ? Math.min(.6, echo[1] - beatOffset) : 1.15 }));
			hits = realized.map(hit => ({ b: hit.beatOffset, d: hit.durationBeats }));
			reason = 'drum_echo';
		}
	} else {
		motif = { startBar: phraseStart, sourceId: null, shift: 0, repeat: false };
		realized = style.compPattern({ ...info, barIndex: bar, beatsPerBar: 4, swing: score.swing,
			rng: createRng(seedFrom(score.phraseId, score.tempo, 'comp', bar)), clavePhase: clavePhaseFor(score.phraseId, score.tempo),
			supportQuietPad: !!score.harmonicSupportVersion && ensemble.piano.texture === 'sparse' && budget > 0 && ensemble.responseOwner === 'nobody' });
		// Keep the first chord. Move only the existing second attack to answer
		// the actual octave drop, on the other side of the low fifth.
		if (bassEvents?.some(event => event.bossaOctavePickup) && realized.length === 2 && !memory.crossBarReleaseTick &&
			!backgroundHarmony && !arrival && !ensemble.piano.silenceReason) {
			const [first, second] = realized;
			if (second.beatOffset === 1.5 || second.beatOffset === 2.5) {
				bossaReplyFrom = second.beatOffset;
				realized = [first, { ...second, beatOffset: second.beatOffset === 1.5 ? 2.5 : 3 }];
			}
		}
		if (bassEvents?.some(event => event.balladThird) && budget >= 2 && !nativeLatePad && !backgroundHarmony &&
			!memory.crossBarReleaseTick && !ensemble.piano.silenceReason && realized[0]?.beatOffset === 0 &&
			(realized.length === 1 || (realized.length === 2 && realized[1].beatOffset === 2))) {
			const pad = realized[0];
			realized = [{ ...pad, durationBeats: 2.8 }, { ...pad, beatOffset: 3, durationBeats: .55, velocity: pad.velocity + 5 }];
			balladLateAnswer = true;
		}
		if (bassEvents?.some(event => event.balladHeldBass) && budget >= 2 && !nativeLatePad &&
			!backgroundHarmony && !memory.crossBarReleaseTick && !ensemble.piano.silenceReason &&
			realized.length === 1 && realized[0].beatOffset === 0 && realized[0].durationBeats === 3.6) {
			const pad = realized[0];
			realized = [{ ...pad, durationBeats: 1.8 }, { ...pad, beatOffset: 2, durationBeats: 1.7, velocity: pad.velocity + 5 }];
			balladReturnAnswer = true;
		}
		// When a whole pad would release at a new chord on beat three, use the
		// native half-pad rhythm to give that harmony its own quiet entrance.
		if (score.harmonicSupportVersion && score.style === 'ballad' && budget >= 2 &&
			ensemble.piano.harmonicSupport === 'ordinary' && ensemble.responseOwner === 'nobody' &&
			!ensemble.setupFor && !ensemble.coordinatedAccent && !ensemble.terminalArrangement &&
			!memory.crossBarReleaseTick && !['dense_soloist'].includes(ensemble.piano.rootlessTexture?.reason ?? '') &&
			realized.length === 1 && realized[0].beatOffset === 0 && realized[0].durationBeats === 3.6) {
			const midBar = score.harmony.findIndex(segment => fractionToFloat(segment.startOffset) * 4 === bar * 4 + 2);
			if (midBar > 0) {
				const before = score.harmony[midBar - 1].chord;
				const after = score.harmony[midBar].chord;
				if (before.root !== after.root || before.quality !== after.quality) {
					const pad = realized[0];
					realized = [{ ...pad, durationBeats: 1.8 }, { beatOffset: 2, durationBeats: 1.7, velocity: pad.velocity - 3 }];
				}
			}
		}
		hits = realized.map((hit) => ({ b: hit.beatOffset, d: hit.durationBeats }));
		if (budget === 0) { transform = 'space'; reason = 'ensemble_silence'; }
		else reason = 'native_pattern';
	}
	if (development && realized.length) {
		const base = realized[0].velocity;
		realized = realized.map((hit, index) => ({ ...hit,
			velocity: keyboardDevelopmentVelocity(base, index, realized.length, transform) }));
	}
	if (backgroundHarmony) realized = realized.map(hit => ({ ...hit, velocity: Math.max(24, hit.velocity - 12) }));
	if (nativeLatePad && score.style === 'ballad' && coordinatedVoicing && realized.length === 1 &&
		realized[0].beatOffset === 0 && realized[0].durationBeats === 3.6) {
		realized = [{ ...realized[0], beatOffset: 2, durationBeats: 1.8, velocity: realized[0].velocity - 2 }];
		hits = [{ b: 2, d: 1.8 }]; reason = 'native_drum_reply';
	}
 // A preceding committed gate owns the first fraction of this bar. Re-enter
 // after it, retaining an attack rather than replacing support with silence.
 const carry = score.keyboardSustainVersion ? memory.crossBarReleaseTick : undefined;
 const commonTones = score.keyboardSustainVersion === 2 ? memory.commonToneNotes : undefined;
 const canBreathe = !commonTones && !!carry && !arrival && !ensemble.coordinatedAccent && !nativeLatePad && !ensemble.setupFor && !ensemble.terminalArrangement && ensemble.responseOwner === 'nobody';
 if (canBreathe && carry && realized.length) {
  const first = Math.ceil(((carry / score.ppq - bar * 4) + .04) * 2) / 2;
  if (realized.some(hit=>hit.beatOffset < first)) {
   const early = realized.filter(hit=>hit.beatOffset < first).at(-1)!;
   realized = [{...early,beatOffset:first},...realized.filter(hit=>hit.beatOffset >= first+.08)];
   hits=realized.map(hit=>({b:hit.beatOffset,d:hit.durationBeats}));
   development=undefined;answerFigureId=undefined;transform='fallback';shift=0;reason='cross_bar_breath';
   if(motif.sourceBar===bar)motif={startBar:phraseStart,sourceId:null,shift:0,repeat:false};
  }
 }
 // A partial held chord never postpones the new harmony. Keep subsequent native
 // hits, but bring the first supported attack to the bar entrance.
 if (commonTones) {
  if (!realized.length) realized=[{beatOffset:0,durationBeats:score.style==='ballad'?2:1,velocity:48}];
  realized = [{...realized[0],beatOffset:0},...realized.slice(1)];
  hits=realized.map(hit=>({b:hit.beatOffset,d:hit.durationBeats}));
  development=undefined;answerFigureId=undefined;transform='fallback';shift=0;reason='common_tone_entry';
  if(motif.sourceBar===bar)motif={startBar:phraseStart,sourceId:null,shift:0,repeat:false};
 }
	const bassCatch = reason === 'bass_charleston' || reason === 'bass_broken_two';
	const independentCell = bassCatch || reason === 'dotted_quarter' || reason === 'drum_echo' || reason === 'soloist_answer';
	let proposal = !soloistAnswer && !commonTones && !bassCatch && reason !== 'cross_bar_breath' && !backgroundHarmony && answerContext && coordinatedVoicing && (!score.style || score.style === 'swing' || score.style === 'straight')
		? proposePianoAnswer({ barIndex: bar, info, feedback: answerContext.feedback, previous: answerContext.previous, retainedMotif: !!motif?.sourceId, realized }) : undefined;
	const events: CompEvent[] = [];
	let segmentIndex = memory.segmentIndex;
	let segmentVoicing = [...memory.segmentVoicing];
	let lastVoicing = [...memory.lastVoicing];
	const barEnd = (bar + 1) * 4 * score.ppq;
	const selectFamily = (index: number): VoicingFn => {
		const chord = score.harmony[index].chord;
		const voicingRng = createRng(seedFrom(score.phraseId, score.tempo, 'voicing', index));
		const seventh = CHORD_DEFINITIONS[chord.quality]?.intervals.some((interval) => interval >= 9 && interval <= 11);
		const bias = style.voicingBias ?? {};
		const options: Array<{ value: VoicingFn; weight: number }> = seventh
			? [{ value: rootlessVoicingA, weight: 4 * (bias.rootlessA ?? 1) }, { value: rootlessVoicingB, weight: 3 * (bias.rootlessB ?? 1) }, { value: shellVoicing, weight: 2 * (bias.shell ?? 1) }, { value: drop2Voicing, weight: (bias.drop2 ?? 1) }]
			: [{ value: shellVoicing, weight: 2 * (bias.shell ?? 1) }, { value: drop2Voicing, weight: (bias.drop2 ?? 1) }];
		if (seventh && quartalVoicing(chord.root, chord.quality).length) options.push({ value: quartalVoicing, weight: (bias.quartal ?? 1) });
		return voicingRng.weighted(options);
	};
	/** Prepare one hit without emitting it: its chord, tick, release and voicing. Undefined when no chord sounds there, it has no room, or the voicing is empty. */
	const prepare = (hit: CompHitSpec) => {
		const answering = answers(hit);
		const protectedGesture = answering || backgroundHarmony || !!arrival || !!proposal || nativeLatePad || ensemble.responseOwner !== 'nobody' ||
			ensemble.coordinatedAccent || ['dense_soloist','under_response'].includes(ensemble.piano.rootlessTexture?.reason ?? '');
		const phrasing = score.keyboardPhrasing && !protectedGesture ? score.keyboardPhrasing : undefined;
		const absBeat = bar * 4 + hit.beatOffset;
		const lookup = Math.min(score.totalBars * 4 - 0.001, absBeat + (hit.beatOffset % 1 ? 0.5 : 0));
		const index = score.harmony.findIndex((segment) => lookup >= fractionToFloat(segment.startOffset) * 4 && lookup < fractionToFloat(segment.startOffset) * 4 + fractionToFloat(segment.duration) * 4);
		if (index < 0) return;
		const chord = score.harmony[index].chord;
		const tick = Math.max(bar * 4 * score.ppq, arrival ? timing.arrivalTick(bar) : timing.place(absBeat, 'comp'));
		// The style's articulation jitter and swing happen after the written
		// contrast. Bound the new phrase's release against its next actual tick.
		const nextHit = development || phrasing ? realized.find(candidate => candidate.beatOffset > hit.beatOffset) : undefined;
		const nextLimit = nextHit ? Math.min(barEnd, timing.place(bar * 4 + nextHit.beatOffset, 'comp')) : barEnd;
		const segment = score.harmony[index];
		const harmonyEnd = (fractionToFloat(segment.startOffset) + fractionToFloat(segment.duration)) * 4 * score.ppq;
		const releaseLimit = phrasing ? Math.min(nextLimit, harmonyEnd) : nextLimit;
		const availableBeats = (releaseLimit - tick) / score.ppq;
		// Supporting chords need time to sound, with a longer final answer.
		// Protected jabs/replies retain their articulation; actual attack and
		// harmony bounds still own every release.
		const supportedDuration = score.pianoContinuityVersion && harmonicSupport && !protectedGesture && !bassCatch && reason !== 'drum_echo'
			? Math.max(hit.durationBeats, realized.length === 1 ? 3 : hit === realized.at(-1) ? 2.25 : .9) : hit.durationBeats;
		const articulation = phrasing && availableBeats > 0 ? articulateKeyboardHit({ style: score.style ?? 'swing', instrument: phrasing.instrument,
			durationBeats: supportedDuration, velocity: hit.velocity, availableBeats }) : undefined;
		const duration = articulation ? articulation.durationBeats * 60 / score.tempo
			: Math.min(hit.durationBeats * 60 / score.tempo, (releaseLimit - tick) * 60 / score.tempo / score.ppq);
		if (!Number.isFinite(tick) || tick >= barEnd || !Number.isFinite(duration) || duration <= 0 || absBeat >= score.totalBars * 4) return;
		const contour = contourEnabled ? preparePianoContour(contourContext!, contourMemory) : undefined;
		const family = (commonTones && events.length === 0) || backgroundHarmony || guideTones ? 'guide' : selectCoordinatedVoicingFamily({ chord, phraseId: score.phraseId, tempo: score.tempo, segmentIndex: index, intensity: info.intensity, voicingBias: style.voicingBias });
		const textureInput: Parameters<typeof planKeyboardTexture>[0] = { quality: chord.quality, family, phraseId: score.phraseId, tempo: score.tempo,
			phraseStartBar: phraseStart, seed: score.bars[phraseStart].pianoPresenceSeed ?? 0, answering: transform === 'answer',
			allowedTexture: ensemble.piano.rootlessTexture?.request ?? 'full' as const };
		const nativeTextureLane = phrasing && (score.style === 'bossa-nova' || score.style === 'ballad') && !guideTones;
		const nativeTexture = nativeTextureLane
			? planNativeKeyboardTexture({ ...textureInput, style: score.style as 'bossa-nova' | 'ballad', barIndex: bar }) : undefined;
		const texture = nativeTextureLane ? nativeTexture : (score.keyboardTextureVersion === 1 && !backgroundHarmony && !guideTones && !arrival && !proposal &&
			ensemble.responseOwner === 'nobody' && !ensemble.coordinatedAccent &&
			!['dense_soloist','under_response'].includes(ensemble.piano.rootlessTexture?.reason ?? '')
			? planKeyboardTexture({ quality: chord.quality, family, phraseId: score.phraseId, tempo: score.tempo,
				phraseStartBar: phraseStart, seed: score.bars[phraseStart].pianoPresenceSeed ?? 0, answering: transform === 'answer',
				allowedTexture: ensemble.piano.rootlessTexture?.request ?? 'full' }) : undefined);
		const keyboardLine = phrasing && !guideTones ? planKeyboardLine({ style: score.style ?? 'swing', phraseId: score.phraseId, tempo: score.tempo,
			seed: score.bars[phraseStart].pianoPresenceSeed ?? 0, barIndex: bar, phraseStartBar: phraseStart,
			phase: ensemble.performanceEnergy!.phase, attackIndex: events.length, previous: voicingMemory,
    ...(sentence ? { sentenceStep: bar === sentence.startBar ? 0 : Math.sign(sentenceOffset(sentence, bar) - sentenceOffset(sentence, bar - 1)) * (score.style === 'ballad' ? ((bar - sentence.startBar) % 2 ? 0 : 1) : score.style === 'bossa-nova' ? 1 : 2), sentenceContour: sentence.shape === 'arch' ? 'arch' as const : sentence.shape === 'fall-return' ? 'fall' as const : 'lift' as const } : {}) }) : undefined;
		// Native rhythm, selected families and strict motion bounds already make
		// this a rare opportunity. Only the first accepted chord may propose it.
		const contraryMotion = score.keyboardContraryMotionVersion === 1 && phrasing && !guideTones && events.length === 0;
		const ordinaryVoicing = () => resolveCoordinatedVoicing({ chord, family: texture?.family ?? family,
			registerMidi: guideTones ? 62 : Math.round(58 + 8 * info.intensity), previous: voicingMemory,
			rootlessTexture: texture?.rootlessTexture ?? ensemble.piano.rootlessTexture?.request,
			...(contraryMotion ? { keyboardContraryMotion: true } : {}), ...(keyboardLine ? { keyboardLine } : {}), ...(texture ? { spacing: texture.spacing } : {}), ...(contour ? { targetTopMidi: contour.targetMidi } : {}) });
		// An answer may change voicing family to put the soloist's note on top. Of the
		// families that can, the one already chosen for this chord is tried first.
		const answerVoicing = () => {
			const target = soloistAnswer!.topMidi;
			const choices = [...new Set([family, 'rootless-a', 'rootless-b', 'drop2', 'shell'] as const)].flatMap(candidate => {
				try {
					const voiced = resolveCoordinatedVoicing({ chord, family: candidate, registerMidi: Math.round(58 + 8 * info.intensity),
						previous: voicingMemory, soloistTop: target });
					return voiced.decision.soloistTop && voiced.notes.length >= 3 ? [voiced] : [];
				} catch { return []; }
			});
			const distance = (voiced: (typeof choices)[number]) => Math.abs(voiced.notes.at(-1)! - target);
			return choices.sort((a, b) => distance(a) - distance(b))[0];
		};
		const resolved = (answering ? answerVoicing() : undefined) ?? ordinaryVoicing();
		const selected = texture || articulation ? { ...resolved, decision: Object.freeze({ ...resolved.decision,
			...(texture ? { keyboardTexture: texture.trace } : {}), ...(articulation ? { keyboardArticulation: Object.freeze({ instrument: phrasing!.instrument,
				profile: articulation.profile, durationSeconds: duration, durationBeats: duration * score.tempo / 60, originalDurationBeats: hit.durationBeats }) } : {}) }) } : resolved;
		if (!selected.notes.length) return;
		// Give an existing syncopation a firmer attack between the four bass pulses.
		const lift = info.walkingTouch !== undefined && !protectedGesture && !commonTones && hit.beatOffset % 1 === .5
			? Math.round(4 + 10 * info.walkingTouch) : 0;
		const answerTopMidi = answering && selected.decision.soloistTop ? selected.notes.at(-1)! : undefined;
		return { index, selected, contour, event: { absBeat, time: `${tick}i`, notes: [...selected.notes], duration,
			velocity: Math.min(127, hit.velocity + lift + (answerTopMidi !== undefined ? score.soloistAnswerLift ?? SOLOIST_ANSWER_POLICY.lift : 0)),
			...(answerTopMidi !== undefined ? { soloistAnswer: { fromBar: soloistAnswer!.fromBar, releaseBeat: soloistAnswer!.releaseBeat,
				heardMidi: soloistAnswer!.heardMidi, topMidi: answerTopMidi, exact: answerTopMidi % 12 === soloistAnswer!.heardMidi % 12 } } : {}),
			...(reason === 'bass_broken_two' ? { brokenTwo: true as const } : {}),
			...(reason === 'bass_charleston' ? { dominantRiff: true as const } : {}),
			...(balladLateAnswer && hit.beatOffset === 3 ? { balladThird: true as const } : {}),
			...(balladReturnAnswer && hit.beatOffset === 2 ? { balladReturnAnswer: true as const } : {}),
			...(bossaReplyFrom !== undefined && hit === realized[1] ? { bossaReplyFrom } : {}),
			...(lift ? { walkingOffbeatLift: Math.min(lift, 127 - hit.velocity) } : {}) } };
	};
	// Preparation is pure: rejected replies retain the already valid native fallback,
	// and neither candidate can advance the last actually emitted voicing.
	let preparedReply: ReturnType<typeof prepare>;
	if (proposal) {
		const ordinary = prepare(realized[0]);
		preparedReply = ordinary ? prepare({ ...proposal.hit, durationBeats: Math.min(proposal.hit.durationBeats, ordinary.event.duration * score.tempo / 60) }) : undefined;
		if (!preparedReply) proposal = undefined;
	}
	for (const hit of realized) {
		if (coordinatedVoicing) {
			const accepted = preparedReply ?? prepare(hit);
			if (!accepted) continue;
			const { index, selected, event, contour } = accepted;
			events.push(event);
			voicingTrace.push(Object.freeze({ absBeat: event.absBeat, time: event.time, notes: selected.notes, decision: selected.decision, ...(arrival ? { arrivalId: arrival.accentId } : {}) }));
			lastVoicingPredecessor = voicingMemory;
			voicingMemory = selected.memory;
			if (contour) contourMemory = commitPianoContour(contourContext!, contour, selected.notes);
			segmentIndex = index; segmentVoicing = event.notes; lastVoicing = event.notes;
			continue;
		}
		const absBeat = bar * 4 + hit.beatOffset;
		const lookup = Math.min(score.totalBars * 4 - 0.001, absBeat + (hit.beatOffset % 1 ? 0.5 : 0));
		const index = score.harmony.findIndex((segment) => lookup >= fractionToFloat(segment.startOffset) * 4 && lookup < fractionToFloat(segment.startOffset) * 4 + fractionToFloat(segment.duration) * 4);
		if (index < 0) continue;
		const chord = score.harmony[index].chord;
		if (segmentIndex !== index) {
			const fn = selectFamily(index);
			const register = Math.round(58 + 8 * info.intensity);
			segmentVoicing = lastVoicing.length ? voiceLead([chord, chord], [() => lastVoicing, fn], register)[1] : fn(chord.root, chord.quality, register);
			segmentIndex = index;
		}
		const notes = guideTones ? guideToneVoicing(chord.root, chord.quality, 62) : [...segmentVoicing];
		if (!notes.length) continue;
		const tick = Math.max(bar * 4 * score.ppq, timing.place(absBeat, 'comp'));
		if (tick >= barEnd) continue;
		const duration = Math.min(hit.durationBeats * 60 / score.tempo, (barEnd - tick) * 60 / score.tempo / score.ppq);
		events.push({ absBeat, time: `${tick}i`, notes, duration, velocity: hit.velocity });
		lastVoicing = notes;
	}
 // Keep admitted rhythm/voicing selection separate from ordered color policies.
 if (!commonTones) ({ lastSuspensionBar, lastVoicing, segmentVoicing, voicingMemory, contourMemory } = applyKeyboardDecorations({
  score, bar, info, phraseStart, barEnd, backgroundHarmony, arrival: !!arrival,
  // An answer keeps the top note it was voiced for: no added colours.
  proposal: !!proposal || !!soloistAnswer, nativeLatePad, guideTones: !!guideTones, contourEnabled,
  memory, bassEvents, lastVoicingPredecessor
 }, { events, voicingTrace, lastSuspensionBar, lastVoicing, segmentVoicing, voicingMemory, contourMemory }));
 // Voice leading and contour remember the complete selected voicing. The
 // preceding bar still sounds the shared pitches at this attack, even though
 // its gate owns them. Keep that harmonic anchor through their release.
 // The attack trace below records only the notes this event retriggers.
 if (commonTones && carry) for (const event of events) {
  if (parseInt(event.time,10) >= carry) continue;
  event.notes = event.notes.filter(n => !commonTones.includes(n));
  if (!event.notes.length) {
   const chord=score.harmony.find(h=>fractionToFloat(h.startOffset)*4<=event.absBeat && (fractionToFloat(h.startOffset)+fractionToFloat(h.duration))*4>event.absBeat)!.chord;
   const root=pitchClassToNumber(chord.root);
   if (score.connectedEntryVersion) {
    const previousTop = memory.lastVoicing.at(-1) ?? Math.max(...commonTones);
    event.notes = [connectedEntryNote(root, CHORD_DEFINITIONS[chord.quality].intervals, commonTones, previousTop)];
   } else {
    event.notes = [60 + root];
    while (commonTones.includes(event.notes[0])) event.notes[0] -= 12;
   }
  }
  const index=voicingTrace.findIndex(v=>v.time===event.time);
  if (index >= 0) {
   const trace = voicingTrace[index];
   const filtered = event.notes.length !== trace.notes.length || event.notes.some((note, i) => note !== trace.notes[i]);
   const currentPolicy = score.harmonicSupportVersion || score.pianoContinuityVersion === 2;
   voicingTrace[index] = Object.freeze({ ...trace, notes: [...event.notes],
    ...(currentPolicy && filtered ? { decision: { ...trace.decision, rootlessTexture: undefined } } : {}) });
  }
 }
	if (rhythmicSentence && bar === motif.sourceBar && (transform !== 'statement' || reason || !events.length || hits.length !== events.length || hits.some((hit,i) => events[i].absBeat !== bar * 4 + hit.b))) motif = { startBar: phraseStart, sourceId: null, shift: 0, repeat: false };
 const answer: PianoAnswerDecision | undefined = proposal && events.length === 1 ? { version: 1, barIndex: bar, source: proposal.source, attack: events[0], replyOffset: proposal.hit.beatOffset, drumCommentary: 'space' } : undefined;
	if (answer) { hits = [{ b: proposal!.hit.beatOffset, d: events[0].duration * score.tempo / 60 }]; transform = 'fallback'; shift = 0; reason = 'drum_reply'; development = undefined; answerFigureId = undefined; }
	return { events, ...(answer ? { answer } : {}), ...(coordinatedVoicing ? { voicingTrace: Object.freeze(voicingTrace) } : {}),
		memory: { recentFigures: [...memory.recentFigures, reason === 'soloist_answer' ? SOLOIST_ANSWER_FIGURE : reason === 'drum_echo' ? 'drum-echo' : reason === 'native_drum_reply' ? 'ballad-drum-reply' : answer ? 'drum-reply' : arrival ? 'shared-arrival' : style.compPlanning ? figure.repeatKey ?? figure.id : `${score.style}:${hits.map((hit) => hit.b).join(',')}`].slice(-3), motif, segmentIndex, segmentVoicing, lastVoicing,
			...(coordinatedVoicing && voicingMemory ? { voicing: voicingMemory } : {}),
			...(score.keyboardSuspensionsVersion && lastSuspensionBar !== undefined ? { lastSuspensionBar } : {}),
			...(contourEnabled && contourMemory ? { contour: contourMemory } : {}) },
		trace: { version: 1, barIndex: bar, phraseStartBar: phraseStart, ...(commonTones && carry && events.length ? {commonToneEntry:{releaseTick:carry,heldNotes:[...commonTones],time:events[0].time,notes:[...events[0].notes]}} : {}), ...(canBreathe && carry && !answer && events.length && events.every(e=>parseInt(e.time,10)>=carry) ? {carriedReleaseTick:carry} : {}), ...(rhythmicSentence && !independentCell && motif.sourceId && motif.sourceBar !== undefined ? { sentenceSourceBar: motif.sourceBar } : {}), motifId: !commonTones && !independentCell && reason !== 'cross_bar_breath' && reason !== 'harmonic_support' && reason !== 'phrase_reentry' && reason !== 'gesture_refit' && !answer && !arrival && motif.sourceId ? `motif:${phraseStart}:${motif.sourceId}` : null,
			sourceFigureId: reason === 'soloist_answer' || reason === 'drum_echo' || commonTones || answer || arrival || reason === 'cross_bar_breath' ? null : independentCell || reason === 'harmonic_support' || reason === 'phrase_reentry' || reason === 'gesture_refit' || score.keyboardVarietyVersion && !motif.sourceId ? figure.id : motif.sourceId, transform, displacementBeats: shift, ...(development && events.length ? { development } : {}), ...(answerFigureId && events.length ? { answerFigureId } : {}), hits: hits.filter((hit) => events.some((event) => event.absBeat === bar * 4 + hit.b)), ...(reason ? { reason } : {}) } };
}
