import { FOUR_NOTE_EXCHANGE } from './blues-call';
import { FLY_SNARE_VARIATION } from './scenarios/fly-snare-variation';
import { RHYTHM_REPLY } from './scenarios/rhythm-reply';
import { BLUES_DRUM_SPACE } from './scenarios/blues-drum-space';
import { BLUES_LISTENING_BAND, BLUES_SOLO_ARC, SOLO_ARC_CHORUSES } from './scenarios/blues-solo-arc';
import { RHYTHM_LISTENING_BAND, RHYTHM_SOLO_SETUPS, SETUP_SOLO_CHORUSES } from './scenarios/rhythm-solo-setups';
import { FLY_KEYS_ANSWER, FLY_LISTENING_BAND, KEYS_ANSWER_CHORUSES } from './scenarios/fly-keys-answer';
import { SYNTHETIC_SAX_TUNE } from './scenarios/synthetic-sax';
import { LISTENING_SCENARIOS } from './listening-scenarios';
import { ALL_CURATED_TUNES } from '$lib/data/tunes';
import { transposeTune } from '$lib/tunes/book-loader';
import { sectionPlaybackRules } from '$lib/tunes/section-labels';
import { flattenTune } from '$lib/tunes/flatten';
import { buildSessionPhrase, headBarsForFlat } from '$lib/state/tune-practice-plan';
import { PITCH_CLASSES, type Fraction, type Note, type Phrase, type PitchClass } from '$lib/types/music';
import { performanceBarContext, type PerformanceBarContext, type PerformanceForm } from '$lib/audio/performance-form';
import { addFractions, fractionToFloat } from '$lib/music/intervals';
import { chordSymbol, CHORD_DEFINITIONS } from '$lib/music/chords';
import type { Tune } from '$lib/types/tune';
import { validateAdoptedTune } from '$lib/tunes/adopted-tune-validator';
import { getScale } from '$lib/music/scales';
import { quarterBeatsPerBar } from '$lib/tunes/meter';

/**
 * The length of one bar in quarter-note beats for a meter full-tune listening
 * supports. Throws for any meter other than 4/4 or 3/4.
 */
function listeningBarLength(meter: Tune['timeSignature']): number {
	if (meter[1] !== 4 || (meter[0] !== 3 && meter[0] !== 4)) {
		throw new Error('Full-tune listening supports 4/4 and Swing in 3/4.');
	}
	return quarterBeatsPerBar(meter);
}

/** Built-in tunes use the coordinated band. Saved charts also support basic Swing in three. */
export const LISTENING_TUNES = ALL_CURATED_TUNES
	.filter((tune) => tune.timeSignature[0] === 4 && tune.timeSignature[1] === 4)
	.map(({ id, title, composer, key }) => ({ id, title, composer, key }));

export interface ListeningTuneOptions {
	tuneId: string;
	key?: PitchClass;
	/** Solo passes between the head in and head out. Defaults to two. */
	soloChoruses?: number;
	/** Write the score out as the whole take, pass after pass, so a guide can mark any bar of it. */
	fullScore?: true;
}

export interface ListeningTuneBar {
	/** Zero-based position in the complete finite performance. */
	barIndex: number;
	/** One-based number suitable for display. */
	barNumber: number;
	sectionLabel: string;
	context: PerformanceBarContext;
	chordSymbols: string[];
	changes: { symbol: string; beatOffset: number; durationBeats: number; held: boolean }[];
}

export interface ListeningTuneSession {
	tune: Tune;
	phrase: Phrase & { performanceForm: PerformanceForm };
	bars: ListeningTuneBar[];
	/** Expanded notation when a solo has its own written part. */
	performedScore?: Tune;
	headBars: number;
	chorusBars: number;
	sessionBarMap?: number[];
	soloChoruses: number;
}

/** Build a finite, explicitly labelled performance from the app's real chart. */
export function buildListeningTuneSession(options: ListeningTuneOptions): ListeningTuneSession {
	const scenario = LISTENING_SCENARIOS.find(entry => entry.tune.id === options.tuneId);
	if (scenario) return buildListeningTuneSessionFromTune(scenario.tune, { ...options, soloChoruses: options.soloChoruses ?? scenario.maxSolos });
	const original = ALL_CURATED_TUNES.find((tune) => tune.id === options.tuneId);
	if (!original) throw new Error('Unknown listening tune');
	return buildSessionFromSource(original, options);
}

/**
 * The whole performance as a chart: one written section for each section played, in order, with its
 * pass named at the top of each. The heads keep the melody and the solo choruses show the changes.
 */
function writtenTake(tune: Tune, phrase: ListeningTuneSession['phrase'], form: PerformanceForm): Tune {
	const solos = form.choruses.filter(pass => pass.role === 'solo');
	// A first or second ending continues the section before it. Written as one section, an A of six
	// bars and a two-bar ending reads as two lines of four.
	const spans: { chorusIndex: number; sourceSection: number | null; startBar: number; endBarExclusive: number }[] = [];
	for (const section of form.sections) {
		const source = section.sourceSection === null ? undefined : tune.sections[section.sourceSection];
		const previous = spans.at(-1);
		if (source?.ending && previous?.chorusIndex === section.chorusIndex) previous.endBarExclusive = section.endBarExclusive;
		else spans.push({ chorusIndex: section.chorusIndex, sourceSection: section.sourceSection, startBar: section.startBar, endBarExclusive: section.endBarExclusive });
	}
	return { ...tune, sections: spans.map((section) => {
		const pass = form.choruses[section.chorusIndex], solo = solos.indexOf(pass);
		const name = solo >= 0 ? (solos.length > 1 ? 'Solo ' + (solo + 1) : 'Solo') : pass.index === 0 ? 'Head in' : 'Head out';
		const source = section.sourceSection === null ? undefined : tune.sections[section.sourceSection];
		const [n, d] = tune.timeSignature;
		const from = section.startBar * n / d, to = section.endBarExclusive * n / d;
		const offset: Fraction = [-section.startBar * n, d];
		const label = source?.label ? `${name} · ${source.label}` : name;
		return { label, labelExplicit: true, bars: section.endBarExclusive - section.startBar,
			notes: phrase.notes.filter(note => { const at = fractionToFloat(note.offset); return at >= from - 1e-9 && at < to - 1e-9; })
				.map(note => ({ ...note, offset: addFractions(note.offset, offset) })),
			harmony: phrase.harmony.flatMap((segment) => {
				const start = fractionToFloat(segment.startOffset), end = start + fractionToFloat(segment.duration);
				if (end <= from + 1e-9 || start >= to - 1e-9) return [];
				// A chord held across a section seam is cut at the seam.
				const first: Fraction = start < from ? [section.startBar * n, d] : segment.startOffset;
				const last: Fraction = end > to + 1e-9 ? [section.endBarExclusive * n, d] : addFractions(segment.startOffset, segment.duration);
				return [{ ...segment, startOffset: addFractions(first, offset), duration: addFractions(last, [-first[0], first[1]]) }];
			}) };
	}) };
}

/** Curated charts obey the same finite renderer budget; rejected options remain a visible UI state. */
export function assessCuratedListeningTune(options: ListeningTuneOptions): ListeningTuneAssessment {
	try {
		return { ok: true, session: buildListeningTuneSession(options) };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : 'This chart cannot be used for listening' };
	}
}

/** Retain the listening studio’s admission policy for other explicit solo omissions. */
function assertSupportedListeningArrangement(tune: Tune): void {
	const rules = sectionPlaybackRules(tune.sections);
	if (tune.sections.some((section, i) => section.omitFromSolos === true && !rules[i].omitFromOutro)) {
		throw new Error('Full-tune listening does not yet support sections omitted from solos; use an arrangement that keeps every section');
	}
}

/** Charts played once through as a single solo pass, with no head on either side. */
const SOLO_STUDIES: ReadonlySet<Tune> = new Set([FOUR_NOTE_EXCHANGE, BLUES_DRUM_SPACE, RHYTHM_REPLY, FLY_SNARE_VARIATION, BLUES_SOLO_ARC, RHYTHM_SOLO_SETUPS, FLY_KEYS_ANSWER]);

/** Whole performances whose solo choruses are written out and recorded. The sax plays only those. */
const RECORDED_SOLOS = new Map<Tune, readonly (readonly Note[])[]>([
	[BLUES_LISTENING_BAND, SOLO_ARC_CHORUSES], [RHYTHM_LISTENING_BAND, SETUP_SOLO_CHORUSES], [FLY_LISTENING_BAND, KEYS_ANSWER_CHORUSES]
]);

/**
 * Expand one chart into a finite listening performance in the chosen concert
 * key: head in, one to four solo choruses and head out, or the chart played
 * once for a solo study. Returns the transposed tune, the phrase with its
 * performance form, one entry per performed bar with that bar's chord changes,
 * and a performed score when the solos have written lines or `fullScore` is
 * set. Throws when the arrangement, meter, key or chorus count is unsupported
 * or the performance exceeds `MAX_LISTENING_SOURCE_BARS`.
 */
function buildSessionFromSource(original: Tune, options: ListeningTuneBuildOptions): ListeningTuneSession {
	assertSupportedListeningArrangement(original);
	const barBeats = listeningBarLength(original.timeSignature);
	const soloStudy = SOLO_STUDIES.has(original);
	const soloChoruses = options.soloChoruses ?? (soloStudy ? 1 : 2);
	if (soloStudy && soloChoruses !== 1) throw new Error('This listening guide uses one solo chorus.');
	if (!Number.isInteger(soloChoruses) || soloChoruses < 1 || soloChoruses > 4) {
		throw new Error('Choose between 1 and 4 solo choruses');
	}
	const key = options.key ?? original.key;
	if (!PITCH_CLASSES.includes(key)) throw new Error('Unknown concert key');
	const tune = structuredClone(transposeTune(original, key));
	const flat = flattenTune(tune, { expandRepeats: true });
	const built = buildSessionPhrase({ flat, timeSignature: tune.timeSignature, playHead: !soloStudy, playOutro: !soloStudy, choruses: soloChoruses });
	const chorusBars = built.soloBars ?? ((built.outroStartBar ?? built.phraseBars) - built.headBars) / soloChoruses;
	const totalBars = built.phraseBars;
	if (!Number.isSafeInteger(totalBars) || chorusBars <= 0 || totalBars < 1 || totalBars > MAX_LISTENING_SOURCE_BARS) {
		throw new Error(`This arrangement exceeds the ${MAX_LISTENING_SOURCE_BARS}-bar listening limit; choose fewer solo choruses or a shorter chart`);
	}
	const { performanceForm, sectionMap } = built;
	const phrase: ListeningTuneSession['phrase'] = {
		id: `musicality-${original.id}-${key}-${soloChoruses}`,
		name: tune.title,
		key,
		timeSignature: tune.timeSignature,
		notes: built.notes,
		harmony: built.harmony,
		difficulty: { level: 1, pitchComplexity: 1, rhythmComplexity: 1, ...tune.difficulty, lengthBars: totalBars },
		category: 'user', tags: [...tune.tags], source: tune.source,
		sectionMap, performanceForm
	};
	const bars: ListeningTuneBar[] = Array.from({ length: totalBars }, (_, barIndex) => {
		const context = performanceBarContext(performanceForm, barIndex)!;
		const changes = phrase.harmony.flatMap((segment) => {
			const start = fractionToFloat(segment.startOffset) * 4;
			const end = start + fractionToFloat(segment.duration) * 4;
			const from = barIndex * barBeats;
			if (end <= from || start >= from + barBeats) return [];
			const symbol = segment.symbol ?? `${chordSymbol(segment.chord.root, segment.chord.quality)}${segment.chord.bass ? `/${segment.chord.bass}` : ''}`;
			return [{ symbol, beatOffset: Math.max(start, from) - from,
				durationBeats: Math.min(end, from + barBeats) - Math.max(start, from), held: start < from }];
		});
		return { barIndex, barNumber: barIndex + 1, context,
			sectionLabel: context.sourceSection === null ? 'Unlabelled' : tune.sections[context.sourceSection].label,
			chordSymbols: changes.map((change) => change.symbol), changes };
	});
	let performedScore: Tune | undefined;
	const recordedSolo = RECORDED_SOLOS.get(original);
	if (soloStudy) {
		performedScore = tune;
		// A study written across several sections plays them in order as one solo pass.
		let startBar = 0;
		phrase.notes = tune.sections.flatMap((section) => {
			const from = startBar;
			startBar += section.bars;
			return from === 0 ? section.notes : section.notes.map(note => ({ ...note, offset: addFractions([from, 1], note.offset) }));
		});
	} else if (recordedSolo) {
		// The head is written in the chart. Each solo chorus has its own written line, and only those are played.
		if (key !== original.key || soloChoruses !== recordedSolo.length) {
			throw new Error(`This listening guide uses its recorded ${['one', 'two', 'three', 'four'][recordedSolo.length - 1]}-chorus solo in ${original.key}.`);
		}
		const solos = performanceForm.choruses.filter(pass => pass.role === 'solo');
		performedScore = { ...tune, sections: performanceForm.choruses.flatMap(pass => {
			const solo = solos.indexOf(pass);
			const name = solo >= 0 ? 'Solo ' + (solo + 1) : pass.index === 0 ? 'Head in' : 'Head out';
			let fromBar = 0;
			return tune.sections.map(section => {
				const start = fromBar;
				fromBar += section.bars;
				return { ...section, label: tune.sections.length > 1 ? `${name} · ${section.label}` : name,
					notes: solo < 0 ? section.notes : recordedSolo[solo]
						.filter(note => { const at = fractionToFloat(note.offset); return at >= start && at < start + section.bars; })
						.map(note => ({ ...note, offset: addFractions(note.offset, [-start, 1]) })) };
			});
		}) };
		phrase.notes = solos.flatMap((pass, solo) => recordedSolo[solo].map(note => ({ ...note, offset: addFractions([pass.startBar, 1], note.offset) })));
	} else if (original === SYNTHETIC_SAX_TUNE) {
		const chorus = tune.sections[0];
		performedScore = { ...tune, sections: performanceForm.choruses.map(pass => ({
			...chorus, label: pass.role === 'solo' ? 'Solo' : pass.index === 0 ? 'Head in' : 'Head out',
			notes: pass.role === 'solo' ? chorus.notes : []
		})) };
		phrase.notes = performanceForm.choruses.filter(pass => pass.role === 'solo').flatMap(pass =>
			chorus.notes.map(note => ({ ...note, offset: addFractions([pass.startBar, 1], note.offset) })));
	}
	if (options.fullScore && !performedScore) performedScore = writtenTake(tune, phrase, performanceForm);
	return { tune, phrase, bars, ...(performedScore && { performedScore }), headBars: built.headBars, chorusBars, soloChoruses, ...(built.sessionBarMap && { sessionBarMap: built.sessionBarMap }) };
}

export type ListeningTuneBuildOptions = Omit<ListeningTuneOptions, 'tuneId'>;
export type ListeningTuneAssessment = { ok: true; session: ListeningTuneSession } | { ok: false; reason: string };

/** Existing renderer source limit; this adapter never expands or truncates it. */
export const MAX_LISTENING_SOURCE_BARS = 128;

// The finite waltz scheduler follows written eighths. The rolling 4/4
// planner still requires quarter-note boundaries.
/** True when a position or length in quarter-note beats lies on the harmony grid: half beats in a three-beat bar, whole beats otherwise. */
function onHarmonyGrid(beat: number, barBeats: number): boolean {
	return Number.isSafeInteger(beat * (barBeats === 3 ? 2 : 1));
}

/** Validate existing local data without repairing harmony or inferring repeat markers. */
function validateListeningSource(input: unknown, options: ListeningTuneBuildOptions): asserts input is Tune {
	const shape = validateAdoptedTune(input);
	if (!shape.valid) throw new Error(`This chart cannot be used for listening: ${shape.errors[0]}`);
	const tune = input as Tune;
	assertSupportedListeningArrangement(tune);
	const barBeats = listeningBarLength(tune.timeSignature);
	if (typeof tune.source !== 'string' || !tune.source.length) throw new Error('This chart has no source identity');
	const solos = options.soloChoruses ?? 2;
	if (!Number.isInteger(solos) || solos < 1 || solos > 4) throw new Error('Choose between 1 and 4 solo choruses');
	if (!PITCH_CLASSES.includes(options.key ?? tune.key)) throw new Error('Unknown concert key');
	let openRepeat = false;
	let firstEnding = false;
	let secondEndingAllowed = false;
	let needsSecondEnding = false;
	const invalidForm = () => { throw new Error('This chart has unsupported or incomplete repeat/ending markers'); };
	for (const section of tune.sections) {
		if ([section.repeatStart, section.repeatEnd].some(value => value !== undefined && typeof value !== 'boolean')) invalidForm();
		if (needsSecondEnding && section.ending !== 2) invalidForm();
		if (section.ending === 2) {
			if (!secondEndingAllowed || section.repeatStart || section.repeatEnd) invalidForm();
			needsSecondEnding = false;
		} else {
			secondEndingAllowed = false;
			if (section.repeatStart) {
				if (openRepeat) invalidForm();
				openRepeat = true;
			}
			if (section.ending === 1) {
				if (!openRepeat) invalidForm();
				firstEnding = true;
			} else if (firstEnding) invalidForm();
			if (section.repeatEnd) {
				if (!openRepeat) invalidForm();
				openRepeat = false;
				secondEndingAllowed = needsSecondEnding = firstEnding;
				firstEnding = false;
			}
		}
		let cursor = 0;
		for (const segment of section.harmony) {
			if (!Object.hasOwn(CHORD_DEFINITIONS, segment.chord.quality)) throw new Error('Unsupported chord quality');
			if (![...segment.startOffset, ...segment.duration].every(Number.isSafeInteger)) throw new Error('Harmony positions need safe rational quarter-note values');
			if (!getScale(segment.scaleId)) throw new Error(`Unsupported harmony scale: ${segment.scaleId}`);
			const start = fractionToFloat(segment.startOffset) * 4;
			const length = fractionToFloat(segment.duration) * 4;
			if (!onHarmonyGrid(start, barBeats) || !onHarmonyGrid(length, barBeats) || length <= 0 || start !== cursor || start + length > section.bars * barBeats) {
				throw new Error(barBeats === 3 ? 'Listening needs complete contiguous harmony on eighth-note boundaries' : 'Listening needs complete contiguous harmony on quarter-note boundaries');
			}
			cursor = start + length;
		}
		if (cursor !== section.bars * barBeats) throw new Error('Listening needs harmony covering every bar of each section');
		for (const note of section.notes) {
			if (![...note.offset, ...note.duration].every(Number.isSafeInteger)) throw new Error('Melody positions need safe rational values');
			const start = fractionToFloat(note.offset);
			const end = start + fractionToFloat(note.duration);
			if (!Number.isFinite(end) || start < 0 || end * 4 > section.bars * barBeats) throw new Error('A melody note extends beyond its chart section');
		}
	}
	if (openRepeat || needsSecondEnding) invalidForm();
	const flat = flattenTune(tune, { expandRepeats: true });
	const { headBars, formRepeats } = headBarsForFlat(flat);
	const passBars = formRepeats ? flat.totalBars - headBars : flat.totalBars;
	const omittedBars = (sections?: number[]) => flat.sectionMap.reduce((sum, entry, i) =>
		sum + (sections?.includes(entry.sourceSection) && (!formRepeats || entry.barOffset >= headBars)
			? (flat.sectionMap[i + 1]?.barOffset ?? flat.totalBars) - entry.barOffset : 0), 0);
	const chorusBars = passBars - omittedBars(flat.omittedSoloSections);
	// A solo study is its chart played once. Everything else has a head on each side of the solos.
	const totalBars = SOLO_STUDIES.has(tune) ? flat.totalBars : headBars + solos * chorusBars + passBars - omittedBars(flat.omittedOutroSections);
	if (!Number.isSafeInteger(totalBars) || chorusBars <= 0 || totalBars < 1 || totalBars > MAX_LISTENING_SOURCE_BARS) {
		throw new Error(`This arrangement exceeds the ${MAX_LISTENING_SOURCE_BARS}-bar listening limit; choose fewer solo choruses or a shorter chart`);
	}
}

/** Build from a captured tune object; never reads or writes a tune-book store. */
export function buildListeningTuneSessionFromTune(tune: Tune, options: ListeningTuneBuildOptions = {}): ListeningTuneSession {
	validateListeningSource(tune, options);
	return validateExpandedSession(buildSessionFromSource(tune, options));
}

/** Safe admission for untrusted local/imported payloads; errors remain visible to the caller. */
export function assessListeningTune(input: unknown, options: ListeningTuneBuildOptions = {}): ListeningTuneAssessment {
	try {
		validateListeningSource(input, options);
		return { ok: true, session: validateExpandedSession(buildSessionFromSource(input, options)) };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : 'This chart cannot be used for listening' };
	}
}

/** Check the actual expanded result too; unsafe fraction arithmetic cannot escape admission. */
function validateExpandedSession(session: ListeningTuneSession): ListeningTuneSession {
	const totalBars = session.phrase.performanceForm.totalBars;
	const barBeats = listeningBarLength(session.phrase.timeSignature);
	if (!Number.isSafeInteger(totalBars) || totalBars < 1 || totalBars > MAX_LISTENING_SOURCE_BARS || session.bars.length !== totalBars) {
		throw new Error('The expanded listening form is invalid');
	}
	let cursor = 0;
	for (const segment of session.phrase.harmony) {
		const start = fractionToFloat(segment.startOffset) * 4;
		const length = fractionToFloat(segment.duration) * 4;
		if (!onHarmonyGrid(start, barBeats) || !onHarmonyGrid(length, barBeats) || length <= 0 || start !== cursor) {
			throw new Error(barBeats === 3 ? 'The expanded chart needs complete contiguous eighth-note harmony' : 'The expanded chart needs complete contiguous quarter-note harmony');
		}
		cursor = start + length;
	}
	if (cursor !== totalBars * barBeats) throw new Error('The expanded harmony does not cover the listening form');
	for (const note of session.phrase.notes) {
		if (note.pitch !== null && (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127)) {
			throw new Error('The transposed melody contains a pitch outside MIDI range');
		}
		const start = fractionToFloat(note.offset);
		const end = start + fractionToFloat(note.duration);
		if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end * 4 > totalBars * barBeats) {
			throw new Error('The expanded melody does not fit the listening form');
		}
	}
	return session;
}
