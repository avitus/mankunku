import type { Fraction, HarmonicSegment, Mode, Phrase, PhraseCategory, PitchClass } from '$lib/types/music';
import type {
	ChordProgressionType,
	ChordSubstitutionRule,
	LickPracticeProgress
} from '$lib/types/lick-practice';
import type { TrickContext, TrickParameters, TrickPracticeProgress } from '$lib/types/tricks';
import { INSTRUMENTS, type InstrumentConfig } from '$lib/types/instruments';
import type { Tune } from '$lib/types/tune';
import type { DetectedProgression, DetectedSlot } from './progression-detector';
import type { MajorRegion } from './harmonic-analysis';
import { assessPhraseFit, comparePhraseFit, type PhraseFit } from './phrase-fit';
import { chordEvidence } from '$lib/music/chord-evidence';
import { trickVariantKey } from '$lib/types/tricks';
import {
	PROGRESSION_LICK_CATEGORIES,
	CADENCE_CATEGORIES,
	PROGRESSION_TEMPLATES,
	getActiveSubstitution,
	getChordRootAtOffset,
	getCompatibleLickCategories,
	progressionFitsLick,
	resolveLickAlignmentOffset,
	resolveQualityRoleEntry,
	resolveTransposeTarget
} from '$lib/data/progressions';
import { compareFractions, fractionToFloat } from '$lib/music/intervals';
import { lickMode } from '$lib/music/mode';
import { MINOR_TONIC_QUALITIES } from '$lib/data/progression-shapes';
import { lickUnlockRamp, planUnlockedKeys, type UnlockRamp } from '$lib/music/key-ordering';
import { baseLickId, getAllLicks, isCuratedLickId } from '$lib/phrases/library-loader';
import { getTrickById, trickEntryKey, trickUnlockRamp } from '$lib/tricks';
import { getVariantByKey } from '$lib/tricks/mastery';
import {
	getEffectivePracticeLickIds,
	getLickTempo,
	getProgressionTags,
	getUnlockedKeyCount,
	hasLickProgress,
	loadLickPracticeProgress
} from '$lib/persistence/lick-practice-store';
import {
	getTrickTempo,
	getTrickUnlockedKeyCount,
	loadSelectedTrickVariants,
	loadTrickPracticeProgress
} from '$lib/persistence/trick-practice-store';

/**
 * Bridge from detected tune progressions to ranked, mastery-aware lick
 * suggestions. Pure core over injected deps (`LickMatcherDeps`) so tests can
 * fake the pool and stores; `buildLickMatcherDeps` is the ONLY function that
 * touches persistence, and it imports loaders exclusively — never the store's
 * setters, which enqueue cloud pushes.
 *
 * Eligibility keys off `prog:*` tags first: category *overrides* are
 * write-only at read time (`getLickCategoryOverrides` has no read-time
 * consumer), so a user's re-categorization survives only as the auto-seeded
 * prog tags. A lick's inline `category` remains a valid secondary signal for
 * curated licks; category-'user' licks with no prog tags land in the
 * `uncategorized` bucket so they surface as needs-setup instead of silently
 * failing to match.
 */

export type MasteryTier = 'known' | 'learning' | 'unknown';
export type MatchSource = 'prog-tag' | 'category' | 'substitution' | 'major-region';

export interface LickSuggestion {
	/** Soft musical ordering against the actual tune harmony, never an eligibility filter. */
	phraseFit?: PhraseFit | null;
	/** Explicit tag authorizes a tonic-major line across the whole cadence. */
	placement?: 'progression';
	/** A named static major line can move within this much of its assigned harmony. */
	flexibleDuration?: Fraction;
	/** Availability is separate from harmonic fit, so setup can explain exclusions. */
	readiness?: { keyReady: boolean; tempoReady: boolean; practicedTempo: number };
	lickId: string;
	lickName: string;
	category: PhraseCategory;
	/** Concert pitch to transpose the lick to for this insertion point. */
	targetKey: PitchClass;
	/** Absolute tune offset (whole notes) where the lick's slot begins. */
	insertionOffset: Fraction;
	/** 0-based bar of `insertionOffset` in the tune's meter. */
	insertionBar: number;
	/** Template-space alignment used (`resolveLickAlignmentOffset` result). */
	templateAlignmentOffset: Fraction;
	masteryTier: MasteryTier;
	/** Every eligibility path that applied; `[0]` is the strongest. */
	matchSources: MatchSource[];
	/** Non-null when playing via `CHORD_SUBSTITUTION_RULES`. */
	substitution: ChordSubstitutionRule | null;
	inPracticeSet: boolean;
	difficultyLevel: number;
	/**
	 * The lick's length in bars (`difficulty.lengthBars`; a trick's generated
	 * example). The session planner sizes a chord-role window by it: a
	 * single-chord lick is offered only where its chord lasts at least this
	 * long, and a cadence window stretches to hold its longest lick.
	 */
	lengthBars: number;
	/** Major or minor reading of the lick (`lickMode`), for the key it is named in. */
	mode: Mode;
	/**
	 * Present only on synthetic trick suggestions (`trick-suggestion:*` ids):
	 * the device, its parameter selection, and the harmonic context the
	 * window should be judged in (Fluency scoring, not exact reproduction).
	 */
	trick?: { trickId: string; parameters: TrickParameters; context: TrickContext };
	/**
	 * Present only on synthetic trick suggestions: the generated example
	 * phrase, ALREADY transposed to `targetKey` — consumers must not run it
	 * through `transposeLick`.
	 */
	phrase?: Phrase;
}

export interface LickSuggestionResult {
	/** Ranked and deduped by base lick id. */
	suggestions: LickSuggestion[];
	/** Category-'user' licks with zero prog tags — flagged, never ranked. */
	uncategorized: Phrase[];
}

export interface LickMatcherDeps {
	/** Exact analyzed playback timeline; absent means no phrase-fit inference. */
	harmony?: readonly HarmonicSegment[];
	licks: Phrase[];
	/** Tune meter, for expressing insertion offsets as bar numbers. */
	timeSignature: [number, number];
	progress: LickPracticeProgress;
	getProgressionTags: (lickId: string) => ChordProgressionType[];
	getUnlockedKeyCount: (progress: LickPracticeProgress, lickId: string) => number;
	practiceLickIds: ReadonlySet<string>;
	/** Trick practice progress — mastery tiers + tempo capability for trick suggestions. */
	trickProgress?: TrickPracticeProgress;
	/** Composite trick variant keys the user selected; absent/empty = no trick suggestions. */
	selectedTrickVariants?: ReadonlySet<string>;
	/** Per-variant unlocked-key count (1-12) — the trick unlock ramp; absent = 1. */
	getTrickUnlockedKeyCount?: (variantKey: string) => number;
	/**
	 * Concert anchor of the trick unlock ramp — the player's written C
	 * (`trickEntryKey(instrument)`); absent = 'C', correct for concert-pitch
	 * instruments only. Must match what the drill itself anchors on, or the
	 * mastery tiers here claim keys the drill never rotated through.
	 */
	trickEntryKey?: PitchClass;
	/**
	 * The player's instrument — the unlock ramps count accidentals in written
	 * pitch; absent = concert pitch. Must be the instrument `trickEntryKey`
	 * was resolved for.
	 */
	instrument?: InstrumentConfig;
}

export interface SuggestLicksOptions {
	/** Setup inventory only: retain fitting licks with their readiness reasons. */
	includeUnready?: boolean;
	enableSubstitutions?: boolean;
	/** Cap the ranked list (applied after ranking and dedupe). */
	limit?: number;
	/**
	 * Song tempo (BPM): exclude licks whose practiced tempo capability at the
	 * target key (falling back to the lick-wide minimum) is below it.
	 */
	sessionTempo?: number;
	/** Keep only licks the user can already play in the target key (known/learning). */
	playableKeysOnly?: boolean;
	/**
	 * Keep only the player's own book (`isInPlayersBook`). Tune practice names a
	 * lick and shows no notation, so a curated lick the player has never
	 * practiced is a title with nothing to play (Andy, 2026-10-07).
	 */
	ownBookOnly?: boolean;
}

/**
 * The player's own book: licks they wrote, recorded or adopted, plus any lick
 * in their practice set or with practice history — never the untouched curated
 * catalog. Tune practice suggests from it in every mode, and freestyle
 * recognition listens for it.
 */
export function isInPlayersBook(
	lickId: string,
	practiceLickIds: ReadonlySet<string>,
	progress: LickPracticeProgress
): boolean {
	return !isCuratedLickId(lickId) || practiceLickIds.has(lickId) || hasLickProgress(progress, lickId);
}

const TIER_RANK: Record<MasteryTier, number> = { known: 0, learning: 1, unknown: 2 };
const SOURCE_RANK: Record<MatchSource, number> = { 'prog-tag': 0, category: 1, substitution: 2, 'major-region': 3 };
const EPSILON = 1e-9;

/**
 * Derive how well the user knows a lick in a specific concert key. There is
 * no stored per-key score — `passCount` (sessions at or above
 * `KEY_PROFICIENT_THRESHOLD`) and the unlock ramp are the persisted signals:
 *
 * - `known`: the target key has at least one pass.
 * - `learning`: the target key was attempted but never passed, OR the lick
 *   has been started and the target key sits inside its current unlock ramp
 *   (`planUnlockedKeys`). A lick practiced only in C is NOT "learning" in F#.
 * - `unknown`: otherwise — including a never-practiced lick's own entry key.
 */
export function classifyMasteryTier(args: {
	progress: LickPracticeProgress;
	lickId: string;
	ramp: UnlockRamp;
	targetKey: PitchClass;
	unlockedCount: number;
}): MasteryTier {
	const { progress, lickId, ramp, targetKey, unlockedCount } = args;
	const atKey = progress[lickId]?.[targetKey];
	if (atKey) return atKey.passCount >= 1 ? 'known' : 'learning';
	if (
		hasLickProgress(progress, lickId) &&
		planUnlockedKeys(ramp, unlockedCount).includes(targetKey)
	) {
		return 'learning';
	}
	return 'unknown';
}

function slotAtTemplateOffset(
	detected: DetectedProgression,
	templateOffset: Fraction
): DetectedSlot | null {
	return (
		detected.slots.find((s) => compareFractions(s.templateOffset, templateOffset) === 0) ?? null
	);
}

/** Position of a category in the progression's compatibility list (lower = more specific). */
function categorySpecificity(type: ChordProgressionType, category: PhraseCategory): number {
	const entries = PROGRESSION_LICK_CATEGORIES[type] ?? [];
	const idx = entries.findIndex((e) => e.category === category);
	return idx === -1 ? entries.length : idx;
}

/**
 * Rank the licks (and selected trick variants) that fit one detected
 * progression: every eligibility path that applies, the key and bar each
 * would be played in, and a mastery tier read from the lick's unlock ramp and
 * practice history. Pure over `deps`; nothing here touches storage.
 */
export function suggestLicksForProgression(
	detected: DetectedProgression,
	deps: LickMatcherDeps,
	options: SuggestLicksOptions = {}
): LickSuggestionResult {
	const { enableSubstitutions = false } = options;
	const type = detected.type;
	const compatibleCategories = getCompatibleLickCategories(type);
	const barFloat = deps.timeSignature[0] / deps.timeSignature[1];

	const suggestions: LickSuggestion[] = [];
	const uncategorized: Phrase[] = [];

	for (const lick of deps.licks) {
		if (options.ownBookOnly && !isInPlayersBook(lick.id, deps.practiceLickIds, deps.progress)) continue;
		const progTags = deps.getProgressionTags(lick.id);
		if (lick.category === 'user' && progTags.length === 0) {
			uncategorized.push(lick);
			continue;
		}

		// The one fit rule lick practice serves by: a line written ii | V | I,
		// one chord a bar, has no place over a half-bar ii-V, whatever its
		// category or tags say. A substitution plays a lick over a chord it was
		// not written for by design, so the rule does not judge that path.
		const majorLine = isRegionMajorLick(lick, progTags);
		const wholeProgression = type === 'ii-V-I-major-long' && progTags.includes(type) && majorLine;
		const soundingBars = wholeProgression ? soundingLengthBars(lick, deps.timeSignature) : null;
		if (wholeProgression && (soundingBars === null ||
			soundingBars * barFloat > fractionToFloat(detected.duration) + EPSILON)) continue;
		const fits = wholeProgression || progressionFitsLick(lick, type).fits;
		const matchSources: MatchSource[] = [];
		if (fits && progTags.includes(type)) matchSources.push('prog-tag');
		if (fits && compatibleCategories.includes(lick.category)) matchSources.push('category');
		const substitution = getActiveSubstitution(type, lick.category, enableSubstitutions);
		if (substitution) matchSources.push('substitution');
		if (matchSources.length === 0) continue;

		const templateAlignmentOffset: Fraction = wholeProgression ? [0, 1] : resolveLickAlignmentOffset(
			type,
			lick.category,
			enableSubstitutions
		);
		// Segment-based mapping: land on the matched slot mirroring the template
		// chord, not "start + N bars" — correct even when the tune's harmonic
		// rhythm is compressed relative to the template. No slot means the role
		// has nowhere to land (an unresolved ii-V carries no tonic), so the lick
		// is not offered rather than dropped onto the progression's first bar.
		const slot = slotAtTemplateOffset(detected, templateAlignmentOffset);
		if (!slot) continue;
		const insertionOffset = slot.startOffset;
		const targetKey = wholeProgression ? detected.localKey : resolveTransposeTarget(
			detected.localKey,
			lick.category,
			type,
			templateAlignmentOffset,
			enableSubstitutions
		);

		const majorWindow = wholeProgression || lick.category === 'major-chord' || type === 'major-vamp';
		const flexible = majorWindow && majorLine && !substitution && hasStaticMajorHarmony(lick);
		suggestions.push({
			...(flexible ? { flexibleDuration: detected.duration } : {}),
			...(wholeProgression ? { placement: 'progression' as const } : {}),
			lickId: lick.id,
			lickName: lick.name,
			category: lick.category,
			targetKey,
			insertionOffset,
			insertionBar: Math.floor(fractionToFloat(insertionOffset) / barFloat + EPSILON),
			templateAlignmentOffset,
			masteryTier: classifyMasteryTier({
				progress: deps.progress,
				lickId: lick.id,
				ramp: lickUnlockRamp(lick, deps.instrument ?? INSTRUMENTS.concert),
				targetKey,
				unlockedCount: deps.getUnlockedKeyCount(deps.progress, lick.id)
			}),
			matchSources,
			substitution,
			inPracticeSet: deps.practiceLickIds.has(lick.id),
			difficultyLevel: lick.difficulty.level,
			lengthBars: soundingBars ?? lick.difficulty.lengthBars,
			mode: lickMode(lick)
		});
	}

	// Synthetic trick suggestions: each selected variant whose device category
	// this progression registers competes exactly like a lick of that category
	// — same slot mapping and the same downstream eligibility filters,
	// ranking, and dedupe below. Variants that declare chord qualities are
	// additionally gated and aligned per quality (see inside the loop).
	if (deps.selectedTrickVariants && deps.selectedTrickVariants.size > 0) {
		const trickProgress = deps.trickProgress ?? {};
		for (const variantKey of deps.selectedTrickVariants) {
			const variant = getVariantByKey(variantKey);
			if (!variant) continue;
			const trick = getTrickById(variant.trickId);
			if (!trick) continue;
			if (!compatibleCategories.includes(trick.category)) continue;

			// Quality-declaring devices (triad-pair families) align to a
			// progression chord matching one of the variant's qualities — most
			// characteristic first — and transpose to THAT chord's root, so an
			// altered pair lands re-rooted on the V bar of a long ii-V-I while
			// a diatonic pair takes the I, and a minor-type enclosure lands on
			// a full-bar min7 chord. No matching full-bar chord ⇒ the variant
			// does not belong on this progression at all. Devices without the
			// hook keep the category-registration alignment and the local key.
			let templateAlignmentOffset: Fraction;
			let targetKey: PitchClass;
			const variantQualities = trick.compatibleQualitiesFor?.(variant.params);
			if (variantQualities) {
				const role = resolveQualityRoleEntry(type, variantQualities);
				if (!role) continue;
				templateAlignmentOffset = role.offset;
				// Substitutions deliberately bypassed: the family already
				// encodes its own color; a substitution shift would distort it.
				targetKey =
					getChordRootAtOffset(type, detected.localKey, role.offset) ?? detected.localKey;
			} else {
				templateAlignmentOffset = resolveLickAlignmentOffset(
					type,
					trick.category,
					enableSubstitutions
				);
				// Trick categories are not chord-quality categories, so this
				// resolves to the detection's local key.
				targetKey = resolveTransposeTarget(
					detected.localKey,
					trick.category,
					type,
					templateAlignmentOffset,
					enableSubstitutions
				);
			}
			const slot = slotAtTemplateOffset(detected, templateAlignmentOffset);
			if (!slot) continue;
			const insertionOffset = slot.startOffset;

			// Harmonic context: the template chord the trick aligns to (falling
			// back to the template's first chord), rooted at the target key.
			const template = PROGRESSION_TEMPLATES[type];
			const chord =
				template.harmony.find(
					(seg) => compareFractions(seg.startOffset, templateAlignmentOffset) === 0
				) ?? template.harmony[0];
			const context: TrickContext = {
				chordRoot: targetKey,
				chordQuality: chord.chord.quality,
				scaleId: chord.scaleId,
				key: targetKey,
				timeSignature: deps.timeSignature,
				level: 50,
				tempo: options.sessionTempo ?? 120,
				swing: 0.5,
				// Tune windows are sized by the detected progression span, so
				// devices with a span distinction demo AND score their short
				// insertion gesture here — never the multi-bar drill figure.
				figure: 'compact'
			};
			// A null preview must not produce an unplayable window — skip the variant.
			const phrase = trick.generateExample(variant.params, context);
			if (!phrase) continue;

			// Mirror classifyMasteryTier's per-key rule (tricks anchor the entry
			// key at the player's written C — `deps.trickEntryKey`): a variant
			// practiced only at its anchor is NOT "learning" in Db unless the
			// unlock ramp has reached it.
			const perKey = trickProgress[variantKey];
			const atKey = perKey?.[targetKey];
			const unlockedCount = deps.getTrickUnlockedKeyCount?.(variantKey) ?? 1;
			const masteryTier: MasteryTier = atKey
				? atKey.passCount >= 1
					? 'known'
					: 'learning'
				: perKey &&
					  Object.keys(perKey).length > 0 &&
					  planUnlockedKeys(
							// The instrument resolves BOTH the anchor and the signatures it
							// counts (`trickUnlockRamp`), so the two cannot drift apart; the
							// literal stands in only for instrument-less deps.
							deps.instrument
								? trickUnlockRamp(deps.instrument)
								: { entryKey: deps.trickEntryKey ?? 'C', mode: 'major', instrument: INSTRUMENTS.concert },
							unlockedCount
					  ).includes(targetKey)
					? 'learning'
					: 'unknown';

			suggestions.push({
				lickId: `trick-suggestion:${variantKey}`,
				lickName: `${trick.name} · ${variant.label}`,
				category: trick.category,
				targetKey,
				insertionOffset,
				insertionBar: Math.floor(fractionToFloat(insertionOffset) / barFloat + EPSILON),
				templateAlignmentOffset,
				masteryTier,
				matchSources: ['category'],
				substitution: null,
				inPracticeSet: true,
				difficultyLevel: phrase.difficulty.level,
				lengthBars: phrase.difficulty.lengthBars,
				mode: MINOR_TONIC_QUALITIES.includes(chord.chord.quality) ? 'minor' : 'major',
				trick: { trickId: variant.trickId, parameters: variant.params, context },
				phrase
			});
		}
	}

	return { suggestions: rankSuggestions(suggestions, deps, options, type), uncategorized };
}

/** Shared readiness, tempo, ordering and deduplication for both kinds of target. */
function rankSuggestions(
	suggestions: LickSuggestion[], deps: LickMatcherDeps, options: SuggestLicksOptions,
	type?: ChordProgressionType
): LickSuggestion[] {
	const { limit } = options;
	const phrases = new Map(deps.licks.map(lick => [lick.id, lick]));
	// Retain the same evidence for setup and automatic selection.
	let eligible = suggestions.map(s => {
		const variantKey = s.trick ? trickVariantKey(s.trick.trickId, s.trick.parameters) : null;
		const practicedTempo = variantKey
			? (deps.trickProgress?.[variantKey]?.[s.targetKey]?.currentTempo ?? getTrickTempo(deps.trickProgress ?? {}, variantKey))
			: (deps.progress[s.lickId]?.[s.targetKey]?.currentTempo ?? getLickTempo(deps.progress, s.lickId));
		const phrase = s.phrase ?? phrases.get(s.lickId);
		const phraseFit = phrase && deps.harmony
			? assessPhraseFit(phrase, s.phrase ? phrase.key : s.targetKey, s.insertionOffset, deps.harmony, deps.timeSignature)
			: null;
		return { ...s, phraseFit, readiness: { keyReady: s.masteryTier !== 'unknown',
			tempoReady: options.sessionTempo === undefined || practicedTempo >= options.sessionTempo, practicedTempo } };
	});
	if (!options.includeUnready) {
		if (options.playableKeysOnly) eligible = eligible.filter(s => s.readiness.keyReady);
		if (options.sessionTempo !== undefined) eligible = eligible.filter(s => s.readiness.tempoReady);
	}

	eligible.sort(
		(a, b) =>
			TIER_RANK[a.masteryTier] - TIER_RANK[b.masteryTier] ||
			SOURCE_RANK[a.matchSources[0]] - SOURCE_RANK[b.matchSources[0]] ||
			comparePhraseFit(a.phraseFit, b.phraseFit) ||
			Number(b.inPracticeSet) - Number(a.inPracticeSet) ||
			(type ? categorySpecificity(type, a.category) - categorySpecificity(type, b.category) : 0) ||
			a.difficultyLevel - b.difficultyLevel ||
			a.lickName.localeCompare(b.lickName) ||
			a.lickId.localeCompare(b.lickId)
	);

	const seenBase = new Set<string>();
	const deduped = eligible.filter((s) => {
		const base = baseLickId(s.lickId);
		if (seenBase.has(base)) return false;
		seenBase.add(base);
		return true;
	});

	return limit !== undefined ? deduped.slice(0, limit) : deduped;
}

/** Positive major identity only; the legacy default-to-major is not evidence. */
function isRegionMajorLick(lick: Phrase, tags: ChordProgressionType[]): boolean {
	if (lick.mode === 'minor' || CADENCE_CATEGORIES.has(lick.category)) return false;
	// A line written for changing chord roots keeps its existing progression-fit path.
	if (lick.harmony.some((segment) => segment.chord.root !== lick.key)) return false;
	if (lick.mode === 'major' || lick.category === 'major-chord' || tags.includes('major-vamp')) return true;
	const tonic = [...lick.harmony].sort((a, b) => compareFractions(b.startOffset, a.startOffset))[0];
	return tonic !== undefined && chordEvidence(tonic)?.majorTonic === true;
}

/** Even a line on one root can depend on a change of chord quality. */
function hasStaticMajorHarmony(lick: Phrase): boolean {
	const [first] = lick.harmony;
	return lick.harmony.every(segment =>
		chordEvidence(segment)?.majorTonic === true &&
		segment.chord.quality === first.chord.quality &&
		segment.chord.bass === first.chord.bass &&
		segment.symbol === first.symbol
	);
}

/** Sounding length includes authored pickup time, but excludes trailing rest padding. */
function soundingLengthBars(lick: Phrase, meter: [number, number]): number | null {
	if (lick.timeSignature[0] !== meter[0] || lick.timeSignature[1] !== meter[1]) return null;
	const notes = lick.notes.filter(note => note.pitch !== null);
	if (!notes.length || notes.some(note => {
		const start = fractionToFloat(note.offset);
		const duration = fractionToFloat(note.duration);
		return !Number.isFinite(start) || !Number.isFinite(duration) || start < 0 || duration <= 0;
	})) return null;
	return Math.max(...notes.map(note => fractionToFloat(note.offset) + fractionToFloat(note.duration))) /
		(meter[0] / meter[1]);
}

/**
 * Suggest ordinary major lines over a compatible region. Notes retain their
 * authored offsets (including pickup rests); neither pickups nor padding move
 * the line across a region boundary. No progression substitution or trick is
 * inferred from scale compatibility alone.
 */
export function suggestLicksForMajorRegion(
	region: MajorRegion, deps: LickMatcherDeps, options: SuggestLicksOptions = {}
): LickSuggestionResult {
	const suggestions: LickSuggestion[] = [];
	const uncategorized: Phrase[] = [];
	const barLength = deps.timeSignature[0] / deps.timeSignature[1];
	const available = fractionToFloat(region.duration);
	for (const lick of deps.licks) {
		if (options.ownBookOnly && !isInPlayersBook(lick.id, deps.practiceLickIds, deps.progress)) continue;
		const tags = deps.getProgressionTags(lick.id);
		if (!isRegionMajorLick(lick, tags)) {
			if (lick.category === 'user' && tags.length === 0) uncategorized.push(lick);
			continue;
		}
		const lengthBars = soundingLengthBars(lick, deps.timeSignature);
		if (lengthBars === null || lengthBars * barLength > available + EPSILON) continue;
		suggestions.push({
			lickId: lick.id, lickName: lick.name, category: lick.category,
			...(hasStaticMajorHarmony(lick) ? { flexibleDuration: region.duration } : {}),
			targetKey: region.key, insertionOffset: region.startOffset,
			insertionBar: Math.floor(fractionToFloat(region.startOffset) / barLength + EPSILON),
			templateAlignmentOffset: [0, 1],
			masteryTier: classifyMasteryTier({ progress: deps.progress, lickId: lick.id,
				ramp: lickUnlockRamp(lick, deps.instrument ?? INSTRUMENTS.concert), targetKey: region.key,
				unlockedCount: deps.getUnlockedKeyCount(deps.progress, lick.id) }),
			matchSources: ['major-region'], substitution: null,
			inPracticeSet: deps.practiceLickIds.has(lick.id), difficultyLevel: lick.difficulty.level,
			lengthBars, mode: 'major'
		});
	}
	return { suggestions: rankSuggestions(suggestions, deps, options), uncategorized };
}

/**
 * Live deps assembler — reads the lick pool and practice stores once. Strictly
 * read-only: loaders only, never setters (setters enqueue cloud pushes). The
 * instrument is passed in (not read here) because this module stays free of
 * state imports; it anchors the trick ramp at the player's written C.
 */
export function buildLickMatcherDeps(
	tune: Pick<Tune, 'timeSignature'>,
	instrument: InstrumentConfig
): LickMatcherDeps {
	const licks = getAllLicks();
	return {
		licks,
		timeSignature: tune.timeSignature,
		progress: loadLickPracticeProgress(),
		getProgressionTags,
		getUnlockedKeyCount,
		practiceLickIds: getEffectivePracticeLickIds(licks),
		trickProgress: loadTrickPracticeProgress(),
		selectedTrickVariants: new Set(loadSelectedTrickVariants()),
		getTrickUnlockedKeyCount,
		trickEntryKey: trickEntryKey(instrument),
		instrument
	};
}
