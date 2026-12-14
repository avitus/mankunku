import type { Fraction, HarmonicSegment, Mode, Note, PhraseCategory, PitchClass } from '$lib/types/music';
import type { ChordProgressionType } from '$lib/types/lick-practice';
import type { Grade, Score } from '$lib/types/scoring';
import type { FlattenedTune } from '$lib/tunes/flatten';
import { sessionFromPasses, soloPlaybackFlat } from '$lib/tunes/solo-form';
import type { Tune, TuneSection } from '$lib/types/tune';
import { SHAPE_PRIORITY, type DetectedProgression } from '$lib/tunes/progression-detector';
import type { LickSuggestion } from '$lib/tunes/lick-matcher';
import type { HarmonicAnalysis, MajorRegion } from '$lib/tunes/harmonic-analysis';
import { majorRegionTargets, practiceTargetName, type PracticeTarget, type PracticeTargetType } from '$lib/tunes/practice-target';
import {
	addFractions,
	compareFractions,
	fractionToFloat,
	multiplyFraction,
	subtractFractions
} from '$lib/music/intervals';
import { PROGRESSION_TEMPLATES, isChordQualityCategory } from '$lib/data/progressions';
import { baseLickId } from '$lib/phrases/library-loader';
import { keyLabel } from '$lib/music/notation';
import { scoreToGrade } from '$lib/scoring/grades';
import { KEY_PROFICIENT_THRESHOLD } from '$lib/persistence/lick-practice-store';
import { isInPickupLeadIn } from '$lib/music/pickup';
import { buildPerformanceForm, type PerformanceForm, type PerformanceChorus } from '$lib/audio/performance-form';

/**
 * Pure planning + accumulation logic for the tune-practice session
 * (`tune-practice.svelte.ts` is the thin runes wrapper; the route owns audio
 * orchestration). Mirrors the lick-practice split where testable logic lives
 * in plain modules (`lick-practice-picker.ts`).
 */

export type TunePracticeMode = 'suggest' | 'points' | 'freestyle';
export type TunePracticeStrictness = 'guided' | 'standard' | 'solo';
export type TunePracticePhase = 'setup' | 'count-in' | 'head' | 'running' | 'outro' | 'complete';

export interface InsertionPoint {
	/** Zero-based solo pass for a Suggest plan, excluding the head. */
	soloIndex?: number;
	/** Uses the closing chart on a melody-free session’s last solo. */
	closingPass?: boolean;
	id: string;
	/**
	 * What the window is FOR — the band's colour and name. A
	 * cadence window carries its progression; a single-chord role carved out
	 * of a longer progression carries the chord's own vamp type (a Minor Chord
	 * lick on the i of a ii-V-i is a `minor-vamp` window on those bars).
	 */
	progressionType: PracticeTargetType;
	/**
	 * What the band says the window is for: the band type's short name, or
	 * the chord's for a single-chord role with no vamp type of its own
	 * ("Diminished").
	 */
	bandName: string;
	/** The detected progression the window was carved from. */
	detectedType: PracticeTargetType;
	/** Analysis-timeline evidence for a major region; repeats retain the source evidence. */
	harmonicRegion?: MajorRegion;
	localKey: PitchClass;
	/**
	 * The concert key the window is named in: the top suggestion's target
	 * (the chord root for a single-chord role), else the progression's local
	 * key for a bare window.
	 */
	keyCenter: PitchClass;
	/** Tune-key degree label of the local key, e.g. '4' = "the IV key". */
	degreeLabel: string;
	/** Playback-timeline span of the WINDOW (whole-note units). */
	startOffset: Fraction;
	duration: Fraction;
	playbackBarRange: { start: number; endExclusive: number };
	/** Projection onto the notation timeline (chart markers). */
	notationSegmentIndices: number[];
	notationBarRange: { start: number; endExclusive: number };
	/** First musical bar of the window, which can follow its resolution on the page. */
	notationLabelBar: number;
	/**
	 * Notation-timeline span in whole-note units (half-open). Used to clip
	 * chart bands to mid-bar boundaries so abutted progressions split a bar
	 * instead of stacking full-bar washes.
	 */
	notationTimeRange: { start: number; end: number };
	/** Groups repeat occurrences: one notation marker ↔ N playback windows. */
	markerKey: string;
	suggestions: LickSuggestion[];
	uncategorizedCount: number;
	/** Absolute transport ticks (count-in included). */
	openTick: number;
	closeTick: number;
}

export interface InsertionResult {
	insertionId: string;
	/** Name of the lick the window was scored against; null for a skipped window. */
	lickName: string | null;
	/** null = no notes captured in the window (skipped, not failed). */
	score: Score | null;
	grade: Grade | null;
	basePoints: number;
	connectionBonus: number;
}

export interface BuildPlanDeps {
	/** Enable alternating cadence choices in Suggest mode, including a separately planned final pass. */
	suggestSoloOffset?: number;
	/** Setup inventory: retain overlapping fitting alternatives before window selection. */
	includeAlternatives?: boolean;
	/** Playback-order flatten (expandRepeats), with provenance. */
	flat: FlattenedTune;
	/** Notation-order flatten (chart markers). */
	notationFlat: FlattenedTune;
	timeSignature: [number, number];
	ppq: number;
	/**
	 * The optional head chorus. 'shift' (repeat-free charts): the practice
	 * chorus is an appended duplicate, so every detection shifts by the head's
	 * length. 'filter' (whole-form repeat charts): the expanded timeline
	 * ALREADY contains head pass + solo pass — keep only detections in the
	 * solo pass, unshifted. 'skip' drops that head pass entirely and rebases
	 * the solo pass to the count-in when Head is off.
	 */
	head?: { bars: number; mode: 'shift' | 'filter' | 'skip' };
	/** Number of practice choruses, excluding the optional head. */
	choruses?: number;
	/**
	 * Every progression the detector finds, overlaps included — the planner
	 * resolves them once it knows which have a lick (an already-selected set
	 * plans identically).
	 */
	detect: (flat: FlattenedTune) => DetectedProgression[];
	/** The same performed timeline used by detection, including any omitted solo sections. */
	match: (detection: DetectedProgression, flat: FlattenedTune) => {
		suggestions: LickSuggestion[];
		uncategorized: unknown[];
	};
	/** Live harmony analysis, separate from lick availability and legacy shape-only callers. */
	harmonicAnalysis?: {
		key: PitchClass;
		analyze: (flat: FlattenedTune) => HarmonicAnalysis;
		/** Assess phrase notes against this region's actual performed harmony. */
		match: (region: MajorRegion, flat: FlattenedTune) => { suggestions: LickSuggestion[]; uncategorized: unknown[] };
	};
	/** Cap on suggestions per window, applied after the window is chosen. Absent = unlimited. */
	suggestionLimit?: number;
	/** Bars of drum count-in before the tune (drum-count-in.ts); absent = 1. */
	countInBars?: number;
	/**
	 * Pickup bars at the front of the solo pass (`soloPassPickupBars`). A
	 * practice chorus skips them — a band plays the pickup once, with the
	 * head — so its windows run a bar sooner. Absent = 0.
	 */
	pickupBars?: number;
}

const EPSILON = 1e-9;

/** Keep session lengths within the setup control's whole-number range. */
export function normalizeChoruses(choruses = 1): number {
	return Number.isFinite(choruses) ? Math.max(1, Math.min(12, Math.round(choruses))) : 1;
}

/** Project any session chorus back onto the original expanded chart timeline. */
export function playbackBarForSessionBar(
	bar: number,
	formBars: number,
	headBars: number,
	practiceStartBar: number,
	outroStartBar?: number | null,
	outroSourceStartBar = practiceStartBar,
	sessionBarMap?: number[]
): number {
	if (sessionBarMap && bar >= 0) {
		const whole = Math.floor(bar);
		return whole < sessionBarMap.length ? sessionBarMap[whole] + bar - whole : -1;
	}
	if (outroStartBar != null && bar >= outroStartBar) return outroSourceStartBar + bar - outroStartBar;
	if (bar < headBars) return bar;
	const start = practiceStartBar;
	const chorusBars = formBars - start;
	return chorusBars > 0 ? start + ((bar - headBars) % chorusBars) : bar;
}

/**
 * A single-chord role is drawn as the chord's own vamp band. No diminished
 * vamp exists, so that role keeps its parent's type (and colour) and only
 * takes its own name — a 1-bar "Long ii-V-I (Min)" on the iiø7 alone would
 * misname the window.
 */
const CHORD_ROLE_BAND: Partial<
	Record<PhraseCategory, { type?: ChordProgressionType; name: string }>
> = {
	'minor-chord': { type: 'minor-vamp', name: PROGRESSION_TEMPLATES['minor-vamp'].shortName },
	'major-chord': { type: 'major-vamp', name: PROGRESSION_TEMPLATES['major-vamp'].shortName },
	'dominant-chord': {
		type: 'dominant-vamp',
		name: PROGRESSION_TEMPLATES['dominant-vamp'].shortName
	},
	'diminished-chord': { name: 'Diminished' }
};

/** A window the planner may keep: a lick-bearing role, or a bare progression. */
interface CandidateWindow {
	det: PracticeTarget;
	bandType: PracticeTargetType;
	bandName: string;
	start: Fraction;
	end: Fraction;
	/** Playback harmony indices the window covers (overlap is decided on these). */
	segmentIndices: number[];
	suggestions: LickSuggestion[];
	uncategorizedCount: number;
}

/** Rank general regions after named shapes when other window scores tie. */
function targetPriority(type: PracticeTargetType): number {
	return type === 'major-region' ? 5 : SHAPE_PRIORITY[type];
}

function spanBars(w: CandidateWindow): number {
	return fractionToFloat(w.end) - fractionToFloat(w.start);
}

/**
 * A window the player can actually fill: it holds a lick they HAVE in the
 * window's key — passed there, or unlocked there on Side B (`masteryTier`
 * known or learning). Points mode admits the player's whole book, so a long
 * cadence may hold a lick of theirs they have never played in that key;
 * without this a known 2-bar minor lick lost its window to such material.
 */
function hasReadyLick(w: CandidateWindow): boolean {
	return w.suggestions.some((s) => s.masteryTier !== 'unknown');
}

/**
 * The windows a detection's suggestions carve out of it, one per ROLE — the
 * alignment offset the licks share, split by kind. A single-chord lick's
 * window is the chord it aligns to (the slot's coalesced run), offered only
 * to licks no longer than that chord and drawn as the chord's own vamp band.
 * A phrase-shaped lick's window runs from its aligned bar to the end of the
 * progression, stretched to hold the group's longest lick (an unresolved
 * ii-V's resolution bar) and taking the harmony segments that fall inside
 * the stretch, so the band and the scorer cover what the player is asked for.
 */
function roleWindowsFor(
	det: DetectedProgression,
	suggestions: readonly LickSuggestion[],
	uncategorizedCount: number,
	flat: FlattenedTune,
	timeSignature: [number, number]
): CandidateWindow[] {
	const groups = new Map<string, { kind: 'chord' | 'phrase'; suggestions: LickSuggestion[] }>();
	for (const s of suggestions) {
		const kind = s.placement === 'progression' ? 'phrase' : isChordQualityCategory(s.category) ? 'chord' : 'phrase';
		const key = `${fractionToFloat(s.templateAlignmentOffset)}|${kind}`;
		const group = groups.get(key) ?? { kind, suggestions: [] };
		group.suggestions.push(s);
		groups.set(key, group);
	}
	const detEnd = addFractions(det.startOffset, det.duration);
	const barWholeNotes = timeSignature[0] / timeSignature[1];
	const windows: CandidateWindow[] = [];
	for (const group of groups.values()) {
		const alignment = group.suggestions[0].templateAlignmentOffset;
		const slot = det.slots.find((sl) => compareFractions(sl.templateOffset, alignment) === 0) ?? null;
		if (group.kind === 'chord') {
			if (!slot) continue;
			// The chord the lick aligns to, and no further: a tonic blues
			// region's one slot also holds the bVII7 neighbours, and a
			// Mixolydian line's sixth is that chord's major seventh.
			const head = flat.harmony[slot.segmentIndices[0]];
			const chordIndices: number[] = [];
			let runEnd = slot.startOffset;
			for (const index of slot.segmentIndices) {
				const segment = flat.harmony[index];
				if (segment.chord.root !== head.chord.root || segment.chord.quality !== head.chord.quality ||
					compareFractions(segment.startOffset, runEnd) !== 0) break;
				chordIndices.push(index);
				runEnd = addFractions(segment.startOffset, segment.duration);
			}
			const runBars = (fractionToFloat(runEnd) - fractionToFloat(slot.startOffset)) / barWholeNotes;
			const fitting = group.suggestions.filter((s) => s.lengthBars <= runBars + EPSILON);
			if (fitting.length === 0) continue;
			const band = CHORD_ROLE_BAND[fitting[0].category];
			windows.push({
				det,
				bandType: band?.type ?? det.type,
				bandName: band?.name ?? PROGRESSION_TEMPLATES[det.type].shortName,
				start: slot.startOffset,
				end: runEnd,
				segmentIndices: chordIndices,
				suggestions: fitting,
				uncategorizedCount
			});
			continue;
		}
		const start = slot ? slot.startOffset : det.startOffset;
		const longest = Math.max(...group.suggestions.map((s) => s.lengthBars));
		const lickEnd = addFractions(start, [longest * timeSignature[0], timeSignature[1]]);
		const end = compareFractions(lickEnd, detEnd) > 0 ? lickEnd : detEnd;
		let segmentIndices = det.segmentIndices;
		if (slot) {
			const at = det.segmentIndices.indexOf(slot.segmentIndices[0]);
			if (at > 0) segmentIndices = det.segmentIndices.slice(at);
		}
		if (compareFractions(end, detEnd) > 0) {
			const extension: number[] = [];
			flat.harmony.forEach((h, idx) => {
				if (
					compareFractions(h.startOffset, detEnd) >= 0 &&
					compareFractions(h.startOffset, end) < 0 &&
					!segmentIndices.includes(idx)
				) {
					extension.push(idx);
				}
			});
			segmentIndices = [...segmentIndices, ...extension];
		}
		windows.push({
			det,
			bandType: det.type,
			bandName: PROGRESSION_TEMPLATES[det.type].shortName,
			start,
			end,
			segmentIndices,
			suggestions: group.suggestions,
			uncategorizedCount
		});
	}
	return windows;
}

/**
 * Turn detected progressions into scheduled insertion points.
 *
 * Selection is lick-aware (2026-09-17): the longest window with a lick the
 * player has ready wins an overlap, and the bars it leaves are filled by
 * shorter ones — so a long ii-V-i with no cadence lick ready hands its i
 * chord to a single-chord lick as that chord's own window, instead of naming
 * that lick across the whole cadence. Live harmonic analysis reserves
 * cornerstones before general regions, even without a ready lick. Within each
 * tier, windows with a lick are placed first:
 * one holding a lick the player HAS in the key (`hasReadyLick`) before one
 * holding only unknown material, then longest first (shape specificity, then
 * chart position, break ties); the bare progressions are placed after them by
 * the same rule, so an untouched stretch still shows its harmony (the band
 * names the progression) but never over a filled window. Overlap is decided on harmony segments, as
 * `selectNonOverlapping` decides it, so an already-selected set plans
 * identically and wrapped detections stay safe.
 *
 * Tick math matches playback.ts exactly: `countInBars` bars of count-in (the
 * lead-in the route hands playPhrase) and `wholeNotes * 4 * ppq` per
 * offset. No lead-in — the scorer's DTW + median-latency correction absorb
 * early entries; a 1-beat lead-out captures the resolution's tail, clamped so
 * a window never overlaps the next open or runs past the end of the form.
 * Major regions close at their exact harmonic boundary without a lead-out.
 */
export function buildSessionPlan(deps: BuildPlanDeps): InsertionPoint[] {
	if (deps.flat.omittedSoloSections?.length) {
		const solo = soloPlaybackFlat(deps.flat, deps.timeSignature, deps.pickupBars ?? 0);
		return buildSessionPlan({ ...deps, flat: solo.flat, pickupBars: 0 });
	}
	const { flat, notationFlat, timeSignature, ppq, detect, match, suggestionLimit } = deps;
	const barTicks = timeSignature[0] * 4 / timeSignature[1] * ppq;
	const barWholeNotes = timeSignature[0] / timeSignature[1];
	const head = deps.head;
	const pickupBars = deps.pickupBars ?? 0;
	// Where a practice chorus starts on the detection timeline: after a head
	// pass that lives inside it, and after a pickup bar it skips.
	const soloStartBar = (head && head.mode !== 'shift' ? head.bars : 0) + pickupBars;
	// Ticks before the practice timeline's own zero: the count-in, plus
	// the head chorus when it is an appended-duplicate ('shift') head. A
	// 'filter' head lives INSIDE the detection timeline, so only the count-in
	// shifts. A skipped pickup bar is absent from the session, so everything
	// after it plays a bar sooner.
	const leadTicks = (deps.countInBars ?? 1) * barTicks + (head?.mode === 'shift' ? head.bars * barTicks :
		head?.mode === 'skip' ? -head.bars * barTicks : 0) - pickupBars * barTicks;
	const formEndTick = leadTicks + flat.totalBars * barTicks;
	const ticksOf = (f: Fraction) => Math.round(fractionToFloat(f) * 4 * ppq);

	const analysis = deps.harmonicAnalysis?.analyze(flat);
	const reserved = new Set(analysis?.reservedSegmentIndices ?? []);
	const progressions = analysis?.progressions;
	let detections = [...(progressions?.length ? progressions : detect(flat))].sort(
		(a, b) => compareFractions(a.startOffset, b.startOffset) || a.type.localeCompare(b.type)
	);
	const fallback = !!analysis && !progressions?.length;
	if (fallback) {
		// A malformed imported tail can invalidate strict scale analysis without
		// invalidating earlier template matches. Keep starts inside the played
		// form. Role windows and their suggestions are bounded below as well.
		detections = detections.filter(det => {
			const start = fractionToFloat(det.startOffset);
			const duration = fractionToFloat(det.duration);
			return Number.isFinite(start) && Number.isFinite(duration) && duration > 0 &&
				start >= 0 && start < flat.totalBars * barWholeNotes;
		});
	}
	if (soloStartBar > 0) {
		// Detections inside the head pass, or in a pickup bar the solo pass
		// skips, are heard, not practiced.
		const boundary = soloStartBar * barWholeNotes;
		detections = detections.filter((det) => fractionToFloat(det.startOffset) >= boundary - EPSILON);
	}

	const filled: CandidateWindow[] = [];
	const bare: CandidateWindow[] = [];
	for (const det of detections) {
		const { suggestions, uncategorized } = match(det, flat);
		const formEnd: Fraction = [flat.totalBars * timeSignature[0], timeSignature[1]];
		// Live windows never capture across choruses. Keep cyclic identity for
		// the final-bar label, but reserve only occurrences inside this form.
		const formScoped = fallback || (!!analysis && det.wrapsAround);
		/** Retain only chord occurrences inside this finite form. */
		const physicalIndices = (indices: number[]) => formScoped ? indices.filter(index =>
			compareFractions(flat.harmony[index].startOffset, det.startOffset) >= 0 &&
			compareFractions(flat.harmony[index].startOffset, formEnd) < 0) : indices;
		const roles = roleWindowsFor(det, suggestions, uncategorized.length, flat, timeSignature);
		for (const role of roles) {
			if (formScoped) {
				if (compareFractions(role.start, det.startOffset) < 0 ||
					compareFractions(role.start, formEnd) >= 0) continue;
				role.segmentIndices = physicalIndices(role.segmentIndices);
				role.end = compareFractions(role.end, formEnd) > 0 ? formEnd : role.end;
				if (compareFractions(role.end, role.start) <= 0) continue;
				role.suggestions = role.suggestions.filter(s => s.lengthBars > 0 &&
					compareFractions(s.insertionOffset, role.start) >= 0 &&
					fractionToFloat(s.insertionOffset) + s.lengthBars * barWholeNotes <= fractionToFloat(role.end) + EPSILON);
			}
			if (role.suggestions.length) filled.push(role);
		}
		const detEnd = addFractions(det.startOffset, det.duration);
		bare.push({
			det,
			bandType: det.type,
			bandName: PROGRESSION_TEMPLATES[det.type].shortName,
			start: det.startOffset,
			end: formScoped && compareFractions(detEnd, formEnd) > 0 ? formEnd : detEnd,
			segmentIndices: physicalIndices(det.segmentIndices),
			suggestions: [],
			uncategorizedCount: uncategorized.length
		});
	}
	if (analysis && deps.harmonicAnalysis) {
		for (const det of majorRegionTargets(analysis.majorRegions, deps.harmonicAnalysis.key)) {
			if (fractionToFloat(det.startOffset) < soloStartBar * barWholeNotes - EPSILON ||
				det.segmentIndices.some((index) => reserved.has(index))) continue;
			const result = deps.harmonicAnalysis.match(det.region, flat);
			// A region never grows to fit a lick. This also guards injected matcher results.
			const suggestions = result.suggestions.filter((suggestion) =>
				compareFractions(suggestion.insertionOffset, det.startOffset) === 0 &&
				suggestion.lengthBars * barWholeNotes <= fractionToFloat(det.duration) + EPSILON);
			const window: CandidateWindow = { det, bandType: 'major-region', bandName: practiceTargetName(det.type),
				start: det.startOffset, end: addFractions(det.startOffset, det.duration),
				segmentIndices: det.segmentIndices, suggestions, uncategorizedCount: result.uncategorized.length };
			if (suggestions.length) filled.push(window);
			else bare.push(window);
		}
	}

	/** Preserve readiness and span ordering within each reservation tier. */
	const rank = (a: CandidateWindow, b: CandidateWindow): number =>
		Number(hasReadyLick(b)) - Number(hasReadyLick(a)) ||
		spanBars(b) - spanBars(a) ||
		targetPriority(a.det.type) - targetPriority(b.det.type) ||
		compareFractions(a.start, b.start) ||
		a.det.type.localeCompare(b.det.type) ||
		a.bandType.localeCompare(b.bandType);
	// Preserve cornerstone priority, including bare reservations, on every pass.
	const inCornerstone = (w: CandidateWindow): boolean => w.det.type !== 'major-region' &&
		w.segmentIndices.some((index) => reserved.has(index));
	const ranked = [
		...filled.filter(inCornerstone).sort(rank),
		...bare.filter(inCornerstone).sort(rank),
		...filled.filter(w => !inCornerstone(w)).sort(rank),
		...bare.filter(w => !inCornerstone(w)).sort(rank)
	];
	/** Take windows in order, `preferred` first and then by rank, skipping any that shares a segment with one already taken. */
	function selectWindows(preferred: CandidateWindow[] = []): CandidateWindow[] {
		const used = new Set<number>();
		const selected: CandidateWindow[] = [];
		for (const w of [...preferred, ...ranked]) {
			if (w.segmentIndices.some(i => used.has(i))) continue;
			for (const i of w.segmentIndices) used.add(i);
			selected.push(w);
		}
		return selected;
	}

	const primary = deps.includeAlternatives ? filled : selectWindows();
	const count = normalizeChoruses(deps.choruses);
	const alternate: CandidateWindow[] = [];
	if (!deps.includeAlternatives && deps.suggestSoloOffset !== undefined && (count > 1 || deps.suggestSoloOffset % 2)) {
		// A resolved minor i can be the next short ii. Only exchange full
		// phrases that share this occurrence, never a standalone chord role.
		for (const cadence of primary) {
			const det = cadence.det;
			if ((det.type !== 'ii-V-I-minor-long' && det.type !== 'ii-V-I-minor') ||
				cadence.bandType !== det.type || !hasReadyLick(cadence) || det.wrapsAround ||
				!det.slots[2] || compareFractions(cadence.start, det.startOffset) !== 0) continue;
			const tonic = det.slots[2].segmentIndices[0];
			const approach = filled.find(w => w.bandType === 'ii-V-I-major' && w.det.type === 'ii-V-I-major' &&
				w.det.slots[0].segmentIndices[0] === tonic && w.segmentIndices[0] === tonic && hasReadyLick(w));
			if (!approach || primary.some(other => other !== cadence && hasReadyLick(other) &&
				other.segmentIndices.some(i => approach.segmentIndices.includes(i)))) continue;
			alternate.push(approach);
		}
	}
	/** Order windows by start, then by target priority and type, so equal starts sort the same way every time. */
	const chronological = (a: CandidateWindow, b: CandidateWindow) =>
		compareFractions(a.start, b.start) ||
		targetPriority(a.det.type) - targetPriority(b.det.type) ||
		a.det.type.localeCompare(b.det.type);

	/** Build a window's insertion point: its transport ticks, notation anchors and suggestions. */
	function toPoint(w: CandidateWindow, i: number, kept: CandidateWindow[]): InsertionPoint {
		const det = w.det;
		const openTick = leadTicks + ticksOf(w.start);
		// No region or tagged-cadence lead-out: it would capture the next cornerstone's first beat.
		const bounded = det.type === 'major-region' || w.suggestions.some(s => s.placement === 'progression');
		let closeTick = leadTicks + ticksOf(w.end) + (bounded ? 0 : ppq);
		const next = deps.includeAlternatives ? undefined : kept[i + 1];
		if (next) closeTick = Math.min(closeTick, leadTicks + ticksOf(next.start));
		closeTick = Math.min(closeTick, formEndTick);

		const notationSegmentIndices = w.segmentIndices
			.map((s) => flat.segmentSourceIndices[s])
			.filter((idx): idx is number => idx !== undefined);
		const startFloat = fractionToFloat(w.start);
		const endFloat = fractionToFloat(w.end);
		const clipNotation = fallback || (!!analysis && det.type !== 'major-region' && det.wrapsAround);
		let notationStart = Infinity;
		let notationEnd = -Infinity;
		for (const index of w.segmentIndices) {
			const seg = notationFlat.harmony[flat.segmentSourceIndices[index]];
			if (!seg) continue;
			let start = fractionToFloat(seg.startOffset);
			let end = fractionToFloat(addFractions(seg.startOffset, seg.duration));
			if (clipNotation) {
				const played = flat.harmony[index];
				const playedEnd = fractionToFloat(addFractions(played.startOffset, played.duration));
				// Align source and playback ends: a skipped pickup may have trimmed
				// the playback segment's beginning while retaining its source index.
				const shift = end - playedEnd;
				start = Math.max(startFloat, fractionToFloat(played.startOffset)) + shift;
				end = Math.min(endFloat, playedEnd) + shift;
				if (end <= start) continue;
			}
			notationStart = Math.min(notationStart, start);
			notationEnd = Math.max(notationEnd, end);
		}
		const notationBarRange = Number.isFinite(notationStart)
			? {
					start: Math.floor(notationStart / barWholeNotes + EPSILON),
					endExclusive: Math.ceil(notationEnd / barWholeNotes - EPSILON)
				}
			: {
					start: Math.floor(startFloat / barWholeNotes + EPSILON),
					endExclusive: Math.ceil(endFloat / barWholeNotes - EPSILON)
				};
		const notationTimeRange = Number.isFinite(notationStart)
			? { start: notationStart, end: notationEnd }
			: { start: startFloat, end: endFloat };
		const firstNotationSegment = notationFlat.harmony[notationSegmentIndices[0]];
		const notationLabelBar = clipNotation && Number.isFinite(notationStart)
			? Math.floor(notationStart / barWholeNotes + EPSILON)
			: firstNotationSegment
			? Math.floor(fractionToFloat(firstNotationSegment.startOffset) / barWholeNotes + EPSILON)
			: notationBarRange.start;

		const suggestions =
			suggestionLimit !== undefined ? w.suggestions.slice(0, suggestionLimit) : w.suggestions;

		return {
			id: `ip-${i}`,
			progressionType: w.bandType,
			bandName: w.bandName,
			detectedType: det.type,
			...(det.type === 'major-region' ? { harmonicRegion: det.region } : {}),
			localKey: det.localKey,
			keyCenter: suggestions[0]?.targetKey ?? det.localKey,
			degreeLabel: det.tuneKeyDegree.label,
			startOffset: w.start,
			duration: subtractFractions(w.end, w.start),
			playbackBarRange: {
				start: Math.floor(startFloat / barWholeNotes + EPSILON),
				endExclusive: Math.ceil(endFloat / barWholeNotes - EPSILON)
			},
			notationSegmentIndices,
			notationBarRange,
			notationLabelBar,
			notationTimeRange,
			// Group markers by their notation segment set; fall back to the unique
			// insertion id when provenance is missing, so points with no segment
			// indices don't all collapse under one empty '' key and mis-place.
			markerKey:
				notationSegmentIndices.length > 0
					? [...notationSegmentIndices].sort((a, b) => a - b).join(',')
					: `ip-${i}`,
			suggestions,
			uncategorizedCount: w.uncategorizedCount,
			openTick,
			closeTick
		};
	}
	const primaryPoints = primary.sort(chronological).map(toPoint);
	const alternatePoints = alternate.length ? selectWindows(alternate).sort(chronological).map(toPoint) : primaryPoints;
	const chorusBars = flat.totalBars - soloStartBar;
	let nextId = 0;
	return Array.from({ length: count }, (_, chorus) => {
		const soloIndex = (deps.suggestSoloOffset ?? 0) + chorus;
		const points = soloIndex % 2 ? alternatePoints : primaryPoints;
		const bars = chorus * chorusBars;
		// A skipped head is absent from the practice timeline, including the
		// relative offsets used to align suggestions inside their windows.
		const offsetBars = bars - (head?.mode === 'skip' ? head.bars : 0);
		const shift = multiplyFraction([timeSignature[0], timeSignature[1]], offsetBars);
		return points.map(ip => ({
			...ip,
			...(deps.suggestSoloOffset !== undefined && { soloIndex }),
			id: `ip-${nextId++}`,
			startOffset: addFractions(ip.startOffset, shift),
			playbackBarRange: {
				start: ip.playbackBarRange.start + offsetBars,
				endExclusive: ip.playbackBarRange.endExclusive + offsetBars
			},
			suggestions: ip.suggestions.map((suggestion) => ({
				...suggestion,
				insertionOffset: addFractions(suggestion.insertionOffset, shift),
				insertionBar: suggestion.insertionBar + offsetBars
			})),
			openTick: ip.openTick + bars * barTicks,
			closeTick: ip.closeTick + bars * barTicks
		}));
	}).flat();
}

/**
 * Where the head ends inside an expanded playback form. THE JAZZ FORM RULE:
 * a repeat around the WHOLE tune outlines the form — head, then solo
 * choruses, then head out — it does NOT mean "play the melody twice". The
 * expanded flatten of such a chart is already "head with first ending, then
 * the form again with second ending", so the head is pass one (everything
 * before the second body begins) and the solo is pass two.
 *
 * Detection reads the EXPANDED section map (the same expansion the audio and
 * chart use) — never the raw repeat markers, which imported charts express
 * inconsistently. A whole-form outline is a repeat where, once the second
 * pass begins (the first revisited section), the replayed body runs to the
 * end with only a SHORT new tail (a second ending / coda) after it — shorter
 * than the pass it follows. An INTERNAL repeat is anything else: either NEW
 * form material interleaved with the replayed body (`|: A :| B A` in an AABA
 * chart — a new section followed by a replayed one), or a tail at least as
 * long as the pass (`|: A [1 :| [2 | B` — Autumn Leaves, where a 16-bar B
 * follows an 8-bar repeat; the closing A of an AABA chart authored as its own
 * section is the same shape, since it never reads as a replay). Both are
 * ordinary play-twice repeats, not form outlines; those charts head through
 * the whole form and get an appended solo chorus instead.
 */
export function headBarsForFlat(flat: FlattenedTune): { headBars: number; formRepeats: boolean } {
	const noRepeat = { headBars: flat.totalBars, formRepeats: false };
	if (flat.omittedSoloSections?.some(i => !flat.omittedOutroSections?.includes(i))) return noRepeat;
	const sm = flat.sectionMap;

	const seen = new Set<number>();
	let revisitIdx = -1;
	for (let i = 0; i < sm.length; i++) {
		if (seen.has(sm[i].sourceSection)) {
			revisitIdx = i;
			break;
		}
		seen.add(sm[i].sourceSection);
	}
	if (revisitIdx === -1) return noRepeat;
	// A repeated intro is internal to the opening head. An intro before the
	// repeat is already outside the solo form and leaves its voltas intact.
	if (sm.slice(revisitIdx).some(entry => flat.omittedOutroSections?.includes(entry.sourceSection))) return noRepeat;

	// From the second pass onward, a NEW section (never seen in pass one)
	// followed later by a replayed one means new form material is sandwiched
	// inside the repeat → internal repeat, not a whole-form outline.
	let firstNewIdx = -1;
	for (let i = revisitIdx; i < sm.length; i++) {
		if (seen.has(sm[i].sourceSection)) {
			if (firstNewIdx !== -1) return noRepeat;
		} else if (firstNewIdx === -1) {
			firstNewIdx = i;
		}
	}

	// The new sections are now a contiguous tail. A second ending or a coda is
	// shorter than the pass it follows; a tail at least as long as pass one is
	// the rest of the form, and the repeat only enclosed a section of it.
	const headBars = sm[revisitIdx].barOffset;
	const tailBars = firstNewIdx === -1 ? 0 : flat.totalBars - sm[firstNewIdx].barOffset;
	const repeatStart = sm.find(entry => entry.sourceSection === sm[revisitIdx].sourceSection)!;
	if (tailBars >= headBars - repeatStart.barOffset) return noRepeat;
	return { headBars, formRepeats: true };
}

/**
 * Pickup bars at the front of the solo pass — 1 when it opens on a pickup bar,
 * else 0. The solo pass starts the form again (after a whole-form repeat's
 * head pass, or as an appended chorus), and a band plays a pickup once, on
 * the way in: coming round, bar 1 follows the last bar (the desk's form loop,
 * `formLoopRegion`; Andy, 2026-10-25 — a practice chorus that kept the pickup
 * bar dropped the band out for a bar after the head and before every chorus).
 */
export function soloPassPickupBars(sheet: Pick<Tune, 'sections' | 'timeSignature'>, flat: FlattenedTune): number {
	const { headBars, formRepeats } = headBarsForFlat(flat);
	const chartBar = notationBarForPlaybackBar(flat.sectionMap, sheet.sections, formRepeats ? headBars : 0);
	return chartBar !== null && isInPickupLeadIn(sheet, chartBar) ? 1 : 0;
}

/**
 * The playback flatten with no chord in a pickup bar a session opens on —
 * the form's first bar, and the solo pass's when a whole-form repeat replays
 * the pickup. The band sits a pickup out, as on the desk, where it never
 * plays that bar: the pickup is the melody's, over the count. A chord the
 * chart writes from the pickup bar (When the Saints' C6) sounds from bar 1,
 * so the window it opens survives the solo chorus skipping the bar; a chord
 * only in the pickup bar is dropped with its provenance. A pickup mid-form is
 * left alone — the band plays on through it. Returns `flat` itself when
 * nothing changes.
 */
export function clearPickupBarHarmony(sheet: Pick<Tune, 'sections' | 'timeSignature'>, flat: FlattenedTune): FlattenedTune {
	const barDuration: Fraction = [sheet.timeSignature[0], sheet.timeSignature[1]];
	const barWholeNotes = sheet.timeSignature[0] / sheet.timeSignature[1];
	const { headBars, formRepeats } = headBarsForFlat(flat);
	const leadIns = (formRepeats ? [0, headBars] : [0]).filter((bar) => {
		const chartBar = notationBarForPlaybackBar(flat.sectionMap, sheet.sections, bar);
		return chartBar !== null && isInPickupLeadIn(sheet, chartBar);
	});
	if (leadIns.length === 0) return flat;
	let changed = false;
	const harmony: HarmonicSegment[] = [];
	const segmentSourceIndices: number[] = [];
	flat.harmony.forEach((h, i) => {
		const startBar = fractionToFloat(h.startOffset) / barWholeNotes;
		const leadIn = leadIns.find((bar) => startBar > bar - EPSILON && startBar < bar + 1 - EPSILON);
		let kept: HarmonicSegment | null = h;
		if (leadIn !== undefined) {
			changed = true;
			const barOne = multiplyFraction(barDuration, leadIn + 1);
			const end = addFractions(h.startOffset, h.duration);
			kept = compareFractions(end, barOne) > 0
				? { ...h, chord: { ...h.chord }, startOffset: barOne, duration: subtractFractions(end, barOne) }
				: null;
		}
		if (!kept) return;
		harmony.push(kept);
		if (i < flat.segmentSourceIndices.length) segmentSourceIndices.push(flat.segmentSourceIndices[i]);
	});
	return changed ? { ...flat, harmony, segmentSourceIndices } : flat;
}

/**
 * The audio material for a session: an optional head chorus (the written
 * melody, played ONCE — see `headBarsForFlat`) followed by melody-free solo
 * material. On a whole-form-repeat chart the expanded timeline already holds
 * head pass + solo pass, so only the second pass's melody is dropped; on a
 * repeat-free chart the practice chorus is an appended duplicate of the
 * changes. Melody notes are always a prefix of `flat.notes`, so
 * `PlaybackEvent.sourceIndex` values keep indexing `flat.notes` and
 * provenance stays valid.
 */
function buildSingleChorusPhrase(args: {
	flat: FlattenedTune;
	timeSignature: [number, number];
	playHead: boolean;
	/** Pickup bars at the front of the solo pass, which it skips (`soloPassPickupBars`). */
	pickupBars?: number;
}): {
	notes: Note[];
	harmony: HarmonicSegment[];
	/** The sections of the emitted timeline, in session bars — what the band reads. */
	sectionMap: FlattenedTune['sectionMap'];
	phraseBars: number;
	headBars: number;
	duplicatedForm: boolean;
} {
	const { flat, timeSignature, playHead } = args;
	const pickupBars = args.pickupBars ?? 0;
	const barDuration: Fraction = [timeSignature[0], timeSignature[1]];
	const barWholeNotes = timeSignature[0] / timeSignature[1];
	const harmony = flat.harmony.map((h) => ({ ...h, chord: { ...h.chord } }));
	const { headBars, formRepeats } = headBarsForFlat(flat);
	if (!playHead) {
		const start = (formRepeats ? headBars : 0) + pickupBars;
		const practice = harmonyFrom(harmony, multiplyFraction(barDuration, start), [0, 1]);
		return {
			notes: [], harmony: practice, sectionMap: sectionMapFrom(flat.sectionMap, start, 0),
			phraseBars: flat.totalBars - start, headBars: 0, duplicatedForm: false
		};
	}
	if (formRepeats) {
		// The head is pass one of the timeline; keep only its melody (a prefix
		// of flat.notes — sections are emitted in ascending-offset order).
		const boundary = headBars * barWholeNotes;
		const notes = flat.notes
			.filter((n) => fractionToFloat(n.offset) < boundary - EPSILON)
			.map((n) => ({ ...n }));
		if (pickupBars === 0) {
			return { notes, harmony, sectionMap: sectionMapFrom(flat.sectionMap, 0, 0), phraseBars: flat.totalBars, headBars, duplicatedForm: false };
		}
		// A pickup the repeat replays opens the solo pass again: drop that bar,
		// so the solo pass follows the head's last bar with its bar 1.
		const headEnd = multiplyFraction(barDuration, headBars);
		const head = harmony.flatMap((h) => {
			if (compareFractions(h.startOffset, headEnd) >= 0) return [];
			const end = addFractions(h.startOffset, h.duration);
			return [compareFractions(end, headEnd) > 0 ? { ...h, duration: subtractFractions(headEnd, h.startOffset) } : h];
		});
		const solo = harmonyFrom(harmony, multiplyFraction(barDuration, headBars + pickupBars), headEnd);
		const sectionMap = [
			...flat.sectionMap.filter((e) => e.barOffset < headBars).map((e) => ({ ...e })),
			...sectionMapFrom(flat.sectionMap, headBars + pickupBars, headBars)
		];
		return { notes, harmony: [...head, ...solo], sectionMap, phraseBars: flat.totalBars - pickupBars, headBars, duplicatedForm: false };
	}
	// The appended chorus runs from bar 1: the pickup is played once, with the head.
	const practiceChorus = harmonyFrom(
		flat.harmony,
		multiplyFraction(barDuration, pickupBars),
		multiplyFraction(barDuration, flat.totalBars)
	);
	return {
		notes: flat.notes.map((n) => ({ ...n })),
		harmony: [...harmony, ...practiceChorus],
		sectionMap: [...sectionMapFrom(flat.sectionMap, 0, 0), ...sectionMapFrom(flat.sectionMap, pickupBars, flat.totalBars)],
		phraseBars: flat.totalBars * 2 - pickupBars,
		headBars,
		duplicatedForm: true
	};
}

/**
 * The harmony from whole-note offset `from` on, a chord sounding across it
 * clipped there, moved so that `from` lands on `to`.
 */
function harmonyFrom(harmony: readonly HarmonicSegment[], from: Fraction, to: Fraction): HarmonicSegment[] {
	return harmony.flatMap((h) => {
		const end = addFractions(h.startOffset, h.duration);
		if (compareFractions(end, from) <= 0) return [];
		const start = compareFractions(h.startOffset, from) < 0 ? from : h.startOffset;
		return [{
			...h,
			chord: { ...h.chord },
			startOffset: addFractions(to, subtractFractions(start, from)),
			duration: subtractFractions(end, start)
		}];
	});
}

/**
 * The section map from bar `from` on, a section running across it starting
 * there, moved so that `from` lands on `to` — `harmonyFrom` in bars.
 */
function sectionMapFrom(map: FlattenedTune['sectionMap'], from: number, to: number): FlattenedTune['sectionMap'] {
	return map.flatMap((entry, i) => {
		const end = map[i + 1]?.barOffset ?? Infinity;
		if (end <= from) return [];
		return [{ sourceSection: entry.sourceSection, barOffset: to + Math.max(entry.barOffset, from) - from }];
	});
}

/**
 * Repeat only the practice material; the optional head always plays once. A
 * pickup is part of the head alone: every practice chorus runs bar 1 to the
 * end (`pickupBars`, from `soloPassPickupBars`).
 */
export function buildSessionPhrase(args: {
	flat: FlattenedTune;
	timeSignature: [number, number];
	playHead: boolean;
	choruses?: number;
	pickupBars?: number;
	/** Append the melody on the way out. */
	playOutro?: boolean;
	/** A written opening repeat that leads into a solo break. */
	openingFlat?: FlattenedTune;
	/** The resolved way-out form. Without a head, the last solo takes this ending. */
	closingFlat?: FlattenedTune;
	closingPickupBars?: number;
}): ReturnType<typeof buildSingleChorusPhrase> & {
	outroStartBar: number | null;
	outroSourceStartBar: number;
	noteSourceIndices: number[];
	closingStartBar: number | null;
	performanceForm: PerformanceForm;
	soloBreaks: number[];
	sessionBarMap?: number[];
	soloBars?: number;
} {
	// A resolved repeat can already remove the intro from both returning passes.
	const hasOmissionsAfter = (flat: FlattenedTune, omitted: number[] | undefined, start: number) =>
		omitted?.length && flat.sectionMap.some((entry, i) => omitted.includes(entry.sourceSection) &&
			(flat.sectionMap[i + 1]?.barOffset ?? flat.totalBars) > start);
	const { headBars, formRepeats } = headBarsForFlat(args.flat);
	const passStart = formRepeats ? headBars : 0;
	const closingFlat = args.closingFlat ?? args.flat;
	const soloStart = passStart + (args.pickupBars ?? 0);
	const outroSourceStartBar = args.closingFlat ? (args.closingPickupBars ?? 0) : soloStart;
	if ((args.playHead && args.openingFlat) || hasOmissionsAfter(args.flat, args.flat.omittedSoloSections, soloStart) ||
		hasOmissionsAfter(closingFlat, args.playOutro ? closingFlat.omittedOutroSections : closingFlat.omittedSoloSections, outroSourceStartBar)) {
		const count = normalizeChoruses(args.choruses);
		return sessionFromPasses({ ...args, headBars, soloStart, closingStart: outroSourceStartBar, choruses: count });
	}
	const built = buildSingleChorusPhrase(args);
	const chorusBars = built.phraseBars - built.headBars;
	const count = normalizeChoruses(args.choruses);
	const barDuration: Fraction = [args.timeSignature[0], args.timeSignature[1]];
	const boundary = multiplyFraction(barDuration, built.headBars);
	// Clip a sustained chord crossing the head boundary before copying it.
	const practice = built.harmony.flatMap((h) => {
		const end = addFractions(h.startOffset, h.duration);
		if (compareFractions(end, boundary) <= 0) return [];
		const startOffset = compareFractions(h.startOffset, boundary) < 0 ? boundary : h.startOffset;
		return [{ ...h, startOffset, duration: subtractFractions(end, startOffset) }];
	});
	const sectionMap = [...built.sectionMap];
	for (let chorus = 1; chorus < count; chorus++) {
		const shift = multiplyFraction(barDuration, chorus * chorusBars);
		built.harmony.push(...practice.map((h) => ({
			...h,
			chord: { ...h.chord },
			startOffset: addFractions(h.startOffset, shift)
		})));
		sectionMap.push(...sectionMapFrom(built.sectionMap, built.headBars, built.headBars + chorus * chorusBars));
	}
	const soloEnd = built.headBars + chorusBars * count;
	const noteSourceIndices = args.flat.noteSourceIndices.slice(0, built.notes.length);
	const outroStartBar = args.playOutro ? soloEnd : null;
	const closingStartBar = outroStartBar ?? (args.closingFlat ? built.headBars + chorusBars * (count - 1) : null);
	if (closingStartBar !== null) {
		// A melody-free session still resolves on its last solo. Replace that
		// chorus rather than appending an extra, unrequested pass.
		if (outroStartBar === null) {
			const boundary = multiplyFraction(barDuration, closingStartBar);
			built.harmony = built.harmony.filter(h => compareFractions(h.startOffset, boundary) < 0)
				.map(h => compareFractions(addFractions(h.startOffset, h.duration), boundary) > 0
					? { ...h, duration: subtractFractions(boundary, h.startOffset) } : h);
			const closingSection = sectionMap.findIndex(entry => entry.barOffset >= closingStartBar);
			if (closingSection >= 0) sectionMap.splice(closingSection);
		}
		const from = multiplyFraction(barDuration, outroSourceStartBar);
		const to = multiplyFraction(barDuration, closingStartBar);
		if (outroStartBar !== null) closingFlat.notes.forEach((note, index) => {
			const end = addFractions(note.offset, note.duration);
			if (compareFractions(end, from) <= 0) return;
			const start = compareFractions(note.offset, from) < 0 ? from : note.offset;
			built.notes.push({ ...note, offset: addFractions(to, subtractFractions(start, from)), duration: subtractFractions(end, start) });
			noteSourceIndices.push(closingFlat.noteSourceIndices[index]);
		});
		built.harmony.push(...harmonyFrom(closingFlat.harmony, from, to));
		sectionMap.push(...sectionMapFrom(closingFlat.sectionMap, outroSourceStartBar, closingStartBar));
	}
	const phraseBars = closingStartBar === null ? soloEnd : closingStartBar + closingFlat.totalBars - outroSourceStartBar;
	// Describe the timeline after pickup trimming and final-pass resolution.
	// A closing solo remains a solo even when its resolved ending changes length;
	// only an explicitly appended melody pass becomes a closing head.
	const choruses: Omit<PerformanceChorus, 'index'>[] = [];
	if (built.headBars > 0) choruses.push({ role: 'head', startBar: 0, endBarExclusive: built.headBars });
	for (let chorus = 0; chorus < count && chorusBars > 0; chorus++) {
		const startBar = built.headBars + chorus * chorusBars;
		const endBarExclusive = chorus === count - 1 && outroStartBar === null && closingStartBar !== null
			? phraseBars : startBar + chorusBars;
		if (endBarExclusive > startBar) choruses.push({ role: 'solo', startBar, endBarExclusive });
	}
	if (outroStartBar !== null && phraseBars > outroStartBar) {
		choruses.push({ role: 'head', startBar: outroStartBar, endBarExclusive: phraseBars });
	}
	const soloBreaks = choruses.flatMap(chorus => {
		const closing = chorus.startBar === closingStartBar;
		const source = closing ? closingFlat : args.flat;
		const from = closing ? outroSourceStartBar : chorus.role === 'head' ? 0 : soloStart;
		const length = chorus.endBarExclusive - chorus.startBar;
		return (source.soloBreaks ?? []).filter(start => start >= from && start < from + length)
			.map(start => chorus.startBar + start - from);
	});
	return { ...built, sectionMap, noteSourceIndices, soloBreaks, outroStartBar, outroSourceStartBar, closingStartBar, phraseBars,
		performanceForm: buildPerformanceForm({ totalBars: phraseBars, sectionMap, choruses }) };
}

/**
 * Rotate the underlying lick across the entire session, independent of key or
 * progression. Avoid consecutive repeats whenever another eligible lick exists;
 * then prefer the least used, breaking ties by the matcher's musical ranking.
 */
export function assignSuggestRotation(plan: readonly InsertionPoint[]): Record<string, number> {
	const uses = new Map<string, number>();
	const picks: Record<string, number> = {};
	let previous: string | undefined;
	for (const ip of plan) {
		if (ip.suggestions.length === 0) continue;
		const alternatives = ip.suggestions.some(s => baseLickId(s.lickId) !== previous);
		let bestIdx = 0;
		let bestUses = Infinity;
		ip.suggestions.forEach((s, idx) => {
			const id = baseLickId(s.lickId);
			if (alternatives && id === previous) return;
			const count = uses.get(id) ?? 0;
			if (count < bestUses) { bestUses = count; bestIdx = idx; }
		});
		picks[ip.id] = bestIdx;
		previous = baseLickId(ip.suggestions[bestIdx].lickId);
		uses.set(previous, (uses.get(previous) ?? 0) + 1);
	}
	return picks;
}

/**
 * Map a playback-form bar (0-based, within one pass of the expanded form) to
 * its notation-chart bar via the flatten's `sectionMap`. Both passes of a
 * repeated section land on the same chart bar. Returns null outside the form.
 */
export function notationBarForPlaybackBar(
	sectionMap: FlattenedTune['sectionMap'],
	sections: readonly Pick<TuneSection, 'bars'>[],
	playbackBar: number
): number | null {
	if (playbackBar < 0) return null;
	const notationBases: number[] = [];
	let acc = 0;
	for (const sec of sections) {
		notationBases.push(acc);
		acc += sec.bars;
	}
	for (const entry of sectionMap) {
		const bars = sections[entry.sourceSection]?.bars ?? 0;
		if (playbackBar >= entry.barOffset && playbackBar < entry.barOffset + bars) {
			return notationBases[entry.sourceSection] + (playbackBar - entry.barOffset);
		}
	}
	return null;
}

/**
 * The chart bar the session's playhead marks at fractional session bar
 * `sessionBar`, or null: before the form (the count-in), past it, and inside a
 * pickup bar's silent lead-in, where nothing is engraved and the count is
 * still running — the pickup is marked from its first printed beat (Black
 * Orpheus, 2026-10-25: it lit on beat 1 of its timeline bar).
 */
export function playheadChartBar(args: {
	sessionBar: number;
	formBars: number;
	headBars: number;
	practiceStartBar: number;
	outroStartBar?: number | null;
	outroSourceStartBar?: number;
	sectionMap: FlattenedTune['sectionMap'];
	sheet: Pick<Tune, 'sections' | 'timeSignature'>;
}): number | null {
	const formBar = playbackBarForSessionBar(args.sessionBar, args.formBars, args.headBars, args.practiceStartBar, args.outroStartBar, args.outroSourceStartBar);
	if (!(formBar >= 0 && formBar < args.formBars)) return null;
	const chartBar = notationBarForPlaybackBar(args.sectionMap, args.sheet.sections, formBar);
	if (chartBar === null || isInPickupLeadIn(args.sheet, chartBar)) return null;
	return Math.floor(chartBar);
}

/**
 * Whether the chart carries its insertion bands, lick names and the pick card
 * yet. While a head plays, the sheet is the melody and nothing prompts for a
 * lick — the count-in before it included (Andy, 2026-09-17); everything
 * appears with the solo chorus. Without a head there is nothing to hear
 * first, so the annotations show from the count-in as before.
 */
export function annotationsVisible(args: { phase: TunePracticePhase; playHead: boolean }): boolean {
	if (args.phase === 'outro') return false;
	if (!args.playHead) return true;
	return args.phase !== 'count-in' && args.phase !== 'head';
}

/**
 * The text a lick window carries: the lick and the key it is played in, in
 * the player's written pitch — a single-chord lick may sit on a chord two
 * bars from where its progression began, so the name alone left the key to
 * guesswork.
 */
export function windowLabel(lickName: string, writtenKey: PitchClass, mode: Mode): string {
	return `${lickName} · ${keyLabel(writtenKey, mode)}`;
}

/** What the chart names over an insertion band. */
export type CueLevel = 'lick' | 'progression' | 'none';

export interface StrictnessKnobs {
	octaveInsensitive: boolean;
	/**
	 * What the bands name: the lick (and, in points mode, the pick card), the
	 * progression alone, or nothing.
	 */
	cueLevel: CueLevel;
}

/**
 * Strictness is about how much the chart TELLS the player, never about how
 * the app listens. Every level scores any octave — nothing is demonstrated in
 * tune practice, so there is no heard register to match, and a lick
 * legitimately moves an octave to stay on the horn — and every level scores
 * the bleed-filtered notes (forgiving on speakers, inert on headphones). The
 * grading scale never changes. Guided names the lick over each band; Standard
 * names only the progression, so the vocabulary is the player's choice and
 * every fitting lick is a valid answer (`windowCandidates`); Solo names
 * nothing.
 */
export function strictnessKnobs(strictness: TunePracticeStrictness): StrictnessKnobs {
	const listening = { octaveInsensitive: true };
	switch (strictness) {
		case 'guided':
			return { ...listening, cueLevel: 'lick' };
		case 'standard':
			return { ...listening, cueLevel: 'progression' };
		case 'solo':
			return { ...listening, cueLevel: 'none' };
	}
}

/**
 * The suggestions a window is scored against. When the chart names the lick,
 * that lick (the user's pick, else the top rank) is the one answer. When it
 * names only the progression, or nothing, the player was never told which
 * lick to play, so every fitting suggestion is a candidate — the take is
 * scored against each and `bestCandidateResult` keeps the best.
 */
export function windowCandidates(
	suggestions: readonly LickSuggestion[],
	pickedIndex: number | undefined,
	cueLevel: CueLevel
): LickSuggestion[] {
	if (cueLevel === 'lick') {
		const picked = resolvePickedSuggestion(suggestions, pickedIndex);
		return picked ? [picked] : [];
	}
	return [...suggestions];
}

/**
 * The text drawn over an insertion band, if any: the lick at the lick cue
 * level (the progression when no lick fits, so the player still knows what
 * to blow over), the progression alone at the progression level, nothing at
 * none — and nothing in freestyle, whatever the level.
 */
export function insertionLabel(args: {
	mode: TunePracticeMode;
	cueLevel: CueLevel;
	lickName: string | null;
	progressionName: string;
}): string | undefined {
	if (args.mode === 'freestyle' || args.cueLevel === 'none') return undefined;
	if (args.cueLevel === 'lick') return args.lickName ?? args.progressionName;
	return args.progressionName;
}

export interface CandidateResult {
	lickName: string;
	score: Score | null;
}

/**
 * The candidate the take matched best. An unscorable candidate (its lick could
 * not be resolved) ranks below any scored one; when none scored, the first
 * stands, unscored, so the window still records which lick it was for.
 */
export function bestCandidateResult(results: readonly CandidateResult[]): CandidateResult {
	if (results.length === 0) throw new Error('bestCandidateResult: no candidates');
	let best = results[0];
	for (const r of results.slice(1)) {
		if (r.score && (!best.score || r.score.overall > best.score.overall)) best = r;
	}
	return best;
}

/**
 * The suggestion an insertion window scores against: the user's pick when it
 * is a valid index, else the top-ranked suggestion, else null.
 */
export function resolvePickedSuggestion(
	suggestions: readonly LickSuggestion[],
	pickedIndex: number | undefined
): LickSuggestion | null {
	if (suggestions.length === 0) return null;
	if (pickedIndex !== undefined && pickedIndex >= 0 && pickedIndex < suggestions.length) {
		return suggestions[pickedIndex];
	}
	return suggestions[0];
}

export interface ResultTally {
	results: InsertionResult[];
	totalPoints: number;
	/** Consecutive windows at or above KEY_PROFICIENT_THRESHOLD. */
	streak: number;
	bestStreak: number;
}

export function emptyResultTally(): ResultTally {
	return { results: [], totalPoints: 0, streak: 0, bestStreak: 0 };
}

/**
 * Fold one closed window into the running tally. Points mode awards
 * `round(overall * 100)` base points, doubled by a connection bonus when this
 * window AND the previous one both clear `KEY_PROFICIENT_THRESHOLD` (the
 * existing pass bar — no new thresholds). Suggest mode records grades only.
 * A null score is a skipped window: no points, streak resets.
 */
export function applyInsertionResult(
	tally: ResultTally,
	insertionId: string,
	lickName: string | null,
	score: Score | null,
	mode: TunePracticeMode
): ResultTally {
	const passed = score !== null && score.overall >= KEY_PROFICIENT_THRESHOLD;
	const prevConnected = tally.streak > 0;
	const basePoints = score !== null && mode === 'points' ? Math.round(score.overall * 100) : 0;
	const connectionBonus = mode === 'points' && passed && prevConnected ? basePoints : 0;
	const streak = passed ? tally.streak + 1 : 0;
	return {
		results: [
			...tally.results,
			{
				insertionId,
				lickName,
				score,
				grade: score !== null ? scoreToGrade(score.overall) : null,
				basePoints,
				connectionBonus
			}
		],
		totalPoints: tally.totalPoints + basePoints + connectionBonus,
		streak,
		bestStreak: Math.max(tally.bestStreak, streak)
	};
}

/**
 * Index results by their `insertionId` for plan-point lookup. Results accrue in
 * play order and a skipped window contributes none, so reading them by array
 * position (`results[i]`) maps every later plan point to the WRONG result after
 * any gap — grades, colours, and the report all shift by one. Keyed lookup is
 * gap-safe; each plan entry's id (`ip-<i>`) is unique, so there are no
 * collisions. Later writes for the same id win (a re-annotated repeat pass).
 */
export function indexResultsByInsertion(
	results: readonly InsertionResult[]
): Map<string, InsertionResult> {
	const byId = new Map<string, InsertionResult>();
	for (const r of results) byId.set(r.insertionId, r);
	return byId;
}

/**
 * Whether a planned window's cue belongs on the chart now. A window that
 * belongs to no particular solo always does. Otherwise only the sounding
 * solo's windows do, because the same printed bars can hold a different
 * window on the next solo, with one exception: a window of the NEXT solo
 * that opens within `aheadBars` (default one) of the sounding bar. Without
 * it a window in a solo's first bar was named on the downbeat it opened on.
 *
 * `openTick` is an absolute session tick behind `countInTicks` of count-in
 * (default one bar), as in `insertionMarkerCleared`.
 */
export function soloCueVisible(args: {
	soloIndex: number | undefined;
	activeSoloIndex: number;
	openTick: number;
	barTicks: number;
	currentBar: number;
	countInTicks?: number;
	aheadBars?: number;
}): boolean {
	if (args.soloIndex === undefined || args.soloIndex === args.activeSoloIndex) return true;
	if (args.soloIndex !== args.activeSoloIndex + 1 || args.barTicks <= 0) return false;
	const countInTicks = args.countInTicks ?? args.barTicks;
	const openBar = Math.floor((args.openTick - countInTicks) / args.barTicks);
	return openBar - args.currentBar <= (args.aheadBars ?? 1);
}

/**
 * Whether a played insertion's chart band has aged out — cleared shortly after
 * its scoring window passes so the chart behind the playhead stays clean.
 *
 * `closeTick` is an absolute session tick behind `countInTicks` of count-in
 * (default one bar), so `closeBar` and `currentBar` land in the same real-bar
 * space. Unplayed points never clear; a later repeat pass of the same chart
 * position re-annotates through its own (still-upcoming) occurrence.
 */
export function insertionMarkerCleared(args: {
	played: boolean;
	closeTick: number;
	barTicks: number;
	currentBar: number;
	clearAfterBars: number;
	countInTicks?: number;
}): boolean {
	if (!args.played || args.barTicks <= 0) return false;
	const countInTicks = args.countInTicks ?? args.barTicks;
	const closeBar = Math.floor((args.closeTick - countInTicks) / args.barTicks);
	return args.currentBar - closeBar >= args.clearAfterBars;
}
