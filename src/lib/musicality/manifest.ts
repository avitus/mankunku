import { CURRENT_MUSICALITY_RELEASE, WALTZ_DIALOGUE, WALTZ_PREVIEW, WALTZ_WALKING, WALTZ_COMPING, WALTZ_CONNECTED } from './release';
import {
	parseMusicalitySpec, validateMusicalityManifest,
	type ImplementationStatus, type MusicalityAudit, type MusicalityEvidence, type MusicalityRequirement
} from './spec';

/** Evidence is pinned to the inspected engine, independently of the serving app build. */
export const MUSICALITY_AUDIT_DATE = '2026-10-15';
export const MUSICALITY_AUDIT_REVISION = 'ced5186931aafc4b75151d8704db88217861672c';

const source = (file: string, line = 1): MusicalityEvidence => ({ kind: 'source', path: `src/lib/audio/${file}.ts`, line, revision: 'musicality' });
const test = (file: string): MusicalityEvidence => ({ kind: 'test', path: `tests/unit/audio/${file}.test.ts`, revision: 'musicality' });
const generation = [source('backing-generation', 516), test('backing-generation')];
const comp = [source('backing-comp-figures', 45), source('backing-generation', 350), test('backing-comp-figures')];
const voicings = [source('voicings', 41), source('backing-generation', 320), test('voicings')];
const bass = [source('backing-bass', 191), source('backing-generation', 541), test('backing-bass')];
const drums = [source('backing-drum-vocab', 30), source('backing-styles', 198), test('backing-drum-vocab')];
const timing = [source('backing-timing', 92), test('backing-timing')];
const energy = [source('backing-intensity', 40), test('backing-intensity')];
const evaluation = [source('backing-report', 73), test('backing-report'), test('backing-golden')];
const listening: MusicalityEvidence[] = [{ kind: 'listening', path: 'documentation/contributing/backing-listening.md', label: 'Historical listening protocol and milestone log' }];

/** Every row is an evidence-backed claim; adding vocabulary does not automatically promote it. */
function row(id: string, status: ImplementationStatus, assessment: string, remaining: string, evidence: MusicalityEvidence[], scope = 'Swing accompaniment in 4/4; other styles may use different policies.'): MusicalityAudit {
	return { id, status, assessment, remaining, scope, evidence, validation: { method: 'source-audit', listening: 'not-assessed' } };
}

type SectionReview = [number, ImplementationStatus, string, string, MusicalityEvidence[]];
const sections: SectionReview[] = [
	[1, 'partial', 'Form metadata, intensity and multi-bar comp planning already influence generation.', 'A shared phrase intention and instrument role assignment are not yet the organizing pipeline.', generation],
	[2, 'partial', 'All players receive bar position, section flags, chorus index, swing and intensity.', 'Add solo observations, explicit phrase state, tension, shared memory and ensemble decisions.', generation],
	[3, 'partial', 'Weighted seeded choices, comp repetition penalties and form cues exist.', 'Density balancing, solo response and a common phrase hierarchy remain incomplete.', [...comp, ...energy]],
	[4, 'partial', 'Swing varies with tempo and instruments have separate timing profiles.', 'Timing still adds independent event jitter; correlated phrase timing is absent.', timing],
	[5, 'partial', 'Comping includes silence, short and sustained figures, anticipation and voiced harmony.', 'Comping cannot yet listen to the soloist or negotiate space with the drummer.', comp],
	[6, 'partial', 'Several one- and two-bar rhythmic devices are reachable.', 'See each P1–P15 row for missing vocabulary and context.', comp],
	[7, 'partial', 'Shell, rootless A/B, guide-tone, drop-2 and selected quartal shapes are reachable.', 'Several voicing families and context-aware selection policies remain absent.', voicings],
	[8, 'partial', 'The voicing sequence minimizes movement and tracks a register target.', 'Common-tone, guide-tone and top-note lines need explicit musical objectives.', voicings],
	[9, 'partial', 'Existing altered chord qualities can color voicings.', 'No shared reharmonization plan or contextual substitution devices.', voicings],
	[10, 'partial', 'Comp silence, intensity weighting and anticipations exist.', 'No live soloist response, register avoidance or piano response to drums.', comp],
	[11, 'partial', 'A target-and-approach walking planner establishes pulse and connects harmonies.', 'Solo-aware restraint and shared phrase intentions remain incomplete.', bass],
	[12, 'partial', 'Walking, initial two-feel, a structural switch to walking and occasional triplets exist.', 'Several time devices and explicit head/solo role conditioning remain absent.', bass],
	[13, 'partial', 'Chord-tone targets, scale motion, chromatic approaches and register arcs exist.', 'More deliberate multi-bar contour and repetition development are still needed.', bass],
	[14, 'not-implemented', 'No bass harmonic-substitution device policy was found in the reachable planner.', 'Add shared bass/piano harmonic agreement before substitutions.', bass],
	[15, 'partial', 'Note lengths and velocity shape walking; occasional pitched ghosts exist.', 'Muted notes, slides and other articulations require event and renderer support.', bass],
	[16, 'partial', 'Section endings and intensity affect bass activity.', 'No soloist listening; a two-bar turnaround trajectory is not explicitly planned.', bass],
	[17, 'partial', 'Ride-based timekeeping, commentary and form punctuation exist.', 'The drummer lacks shared phrase memory, solo listening and turn-taking.', drums],
	[18, 'partial', 'Ride patterns vary by bar and intensity.', 'Develop 2–4-bar ride phrases rather than independent bar choices.', drums],
	[19, 'partial', 'Backbeat hats and some offbeat accents exist.', 'Swing uses stick-hat samples rather than the specified foot hi-hat; other textures are absent.', drums],
	[20, 'partial', 'Soft snare commentary, offbeat notes, triplets and piano echoes exist.', 'Multi-bar motifs, solo phrase responses and advanced articulations are absent.', drums],
	[21, 'partial', 'Feathering, comp catches, bombs and form punctuation exist.', 'Several rhythmic devices and deliberate dialogue development remain incomplete.', drums],
	[22, 'partial', 'Existing kit voices are combined into short fills.', 'The kit has no tom voices or general orchestration transformations.', drums],
	[23, 'partial', 'Additions are limited and crashes displace coincident ride strokes.', 'No general limb model or coordinated ensemble-hit contract.', drums],
	[24, 'partial', 'Section/chorus flags drive setups, fills and accents.', 'Full 4/8-bar hierarchy, structural dropout and arrangement-aware setup ownership are missing.', drums],
	[25, 'partial', 'Drums can echo piano attacks and catch bass pickups.', 'No reciprocal dialogue, solo listening, reasoned full-kit silence or peak-release memory.', drums],
	[26, 'partial', 'Some onset coupling and drum collision constraints already coordinate the band.', 'Allocate responses, protect space, balance commentary and share harmonic interpretation.', generation],
	[27, 'not-implemented', 'Pitch and onset capture exist elsewhere, but no solo-feature model feeds accompaniment.', 'Add causal, confidence-aware activity/rest/density/register observations and bleed protection.', [source('pitch-detector', 86), source('onset-detector', 33), ...generation]],
	[28, 'partial', 'Intensity can change probabilities and color.', 'Solo-density response, rest windows and register avoidance are absent.', energy],
	[29, 'partial', 'Comp figures have IDs, weights, tags and busyness metadata.', 'General device requirements, compatibility, cooldowns and context metadata are not shared across players.', comp],
	[30, 'partial', 'Related rhythmic figures and some variants exist.', 'A reusable cross-instrument family/transform contract is missing.', comp],
	[31, 'partial', 'Comp figures and bass register arcs span several bars.', 'No shared phrase intention assigns coordinated behaviors to all instruments.', [...comp, ...bass]],
	[32, 'partial', 'Timing profiles separate swing placement, role offset and random jitter.', 'Shared phrase drift and intent-aware coordinated timing are absent.', timing],
	[33, 'partial', 'Velocity hierarchy, intensity changes and sample layers shape dynamics.', 'A shared dynamic phrase and soloist-relative intensity model remain incomplete.', [...drums, ...energy]],
	[34, 'partial', 'Bass and piano have bounded registers and voice-leading targets.', 'No soloist register avoidance or general cross-instrument collision resolver.', [...bass, ...voicings]],
	[35, 'partial', 'Swing, straight, bossa and ballad profiles have distinct generators and timing.', 'The specification’s traditional/bebop/post-bop vocabulary profiles are not represented.', [source('backing-styles', 122), test('backing-straight'), test('backing-bossa'), test('backing-ballad')]],
	[36, 'not-implemented', 'No musical-complexity level selects available accompaniment vocabulary.', 'Separate vocabulary eligibility from note density before adding complexity levels.', generation],
	[37, 'partial', 'Existing guards address repeated bass notes, comp repetition and impossible drum doubling.', 'Several ensemble anti-patterns remain possible without intent, response ownership and shared memory.', [...bass, ...comp, ...drums]],
	[38, 'partial', 'Comp remembers recent figures; bass retains local contour history.', 'Shared 1–2-bar, 4–16-bar and whole-performance musical memory is missing.', [...comp, ...bass]],
	[39, 'partial', 'Fixed multi-bar figures provide recognizable related material.', 'Transform and develop motifs explicitly rather than only choosing another figure.', comp],
	[40, 'partial', 'Piano rest and sparse figures are explicit choices; some drum voices may omit hits.', 'Silence needs duration, reason and ensemble-level ownership.', [...comp, ...drums]],
	[41, 'partial', 'Deterministic generation is separated from rendering and timing.', 'Insert shared intention, role allocation, conflict resolution and validation before event commitment.', generation],
	[42, 'partial', 'Drum hits are deduplicated and crashes replace conflicting ride/hats.', 'Add ensemble density, register, harmonic and response-conflict checks.', [source('backing-generation', 465), ...drums]],
	[43, 'reference', 'These probabilities are proposed starting points, not fixed implementation requirements.', 'Tune context-dependent distributions through measured outputs and listening.', evaluation],
	[44, 'partial', 'Property tests, golden outputs, statistics and a listening lab exist.', 'Ensemble, interaction and phrase-development metrics need coverage.', evaluation],
	[45, 'partial', 'The report measures bass intervals/roots/repeats, piano density/rests and drum activity.', 'Add solo-gap responses, register overlap, device repetition, fill frequency and ensemble density.', evaluation],
	[46, 'partial', 'Six seeded golden cases cover swing, bossa, ballad and straight styles.', 'Add the specification’s A–F situations, especially dense/sparse soloists and chorus release.', [test('backing-golden'), source('backing-lab-presets', 1)]],
	[47, 'partial', 'Blind A/B, WAV bounce, event replay and historical listening milestones exist.', 'The new specification has not received a fresh human acceptance pass.', listening],
	[48, 'reference', 'This is the proposed implementation sequence.', 'Track evidence per requirement as phases are implemented; phase completion alone is not musical acceptance.', generation],
	[49, 'reference', 'This is the proposed minimum vocabulary and interaction set.', 'Use its linked device and ensemble requirements to assess delivery.', generation],
	[50, 'reference', 'These are listening acceptance criteria, not a checklist satisfied by legal notes.', 'A fresh, recorded listening review must establish whether the complete rhythm section meets them.', listening]
];

const pianoImplemented = [2, 3, 5, 6, 11, 14, 18, 19, 23, 57];
const pianoPartial: Record<number, string> = {
	4: 'A related displaced figure exists, but not the specified and-of-1 / beat-3 reverse Charleston.',
	12: 'Fixed two-bar figures exist; no generated motif is varied across 2–4 bars.',
	13: 'Displaced variants are separate fixed figures rather than transformations of remembered motifs.',
	16: 'Shell shapes exist, but roots are not conditionally omitted when a bassist is present.',
	17: 'Guide-tone shapes exist; their motion is not a dominant sequence-level constraint.',
	21: 'Drop-2 spreads some voicings, without the specified solo-register/texture conditions.',
	22: 'Compact rootless shapes exist; attack character does not select closed voicings.',
	25: 'Quartal shapes are restricted to supported qualities; no modal/static/post-bop context policy.',
	31: 'Movement minimization can retain common tones, without an explicit retention objective.',
	35: 'Voice leading minimizes movement, without planning a melodic line through guide tones.',
	36: 'Register targets influence inversions, without an explicit coherent top-note contour.',
	48: 'Existing altered chord qualities supply color; no solo/harmony-aware tension choice.',
	49: 'Some bars use guide-tone voicings, but not in response to harmonically active soloing.',
	56: 'Intensity changes weights, voicings and register; no coordinated multi-bar build intent.',
	58: 'Anticipation and push figures exist; no explicit shared phrase-launch intention.'
};

const bassImplemented = [1, 5, 10, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 29, 33, 34, 47, 58];
const bassPartial: Record<number, string> = {
	2: 'Two-feel can occur on the first mapped chorus; no head-role, solo-density or energy conditioning.',
	3: 'A two-feel section can escape to a whole walking bar, without a within-bar broken-two device.',
	7: 'Offbeat pickups exist, but need not anticipate the upcoming harmony.',
	8: 'A chord may start on its third or fifth, without planning a delayed root arrival.',
	26: 'Sevenths are candidates, without a deliberate root-to-seventh device.',
	27: 'Chord-tone candidates exist, without arpeggio-continuation intention.',
	28: 'Direction history crosses segments, but each harmonic target is still planned separately.',
	30: 'Independent four-bar register arcs do not constitute a coordinated long wave contour.',
	35: 'Third/fifth starts exist, without seventh targets, repeated-harmony weighting or a later root plan.',
	38: 'Strong beats favor chord tones and weak beats favor connectors; no named bebop connection plan.',
	50: 'A soft pitched ghost exists; there is no muted-note articulation capability.',
	57: 'Intensity affects ornaments; approach weights and contour amplitude do not share a full build plan.',
	59: 'Generic final-bar approaches and triplets exist, without a planned two-bar turnaround trajectory.'
};
const bassLines: Record<number, number> = { 1: 472, 2: 191, 3: 344, 5: 191, 7: 606, 8: 251, 10: 617, 14: 247, 15: 488, 16: 84, 17: 280, 18: 299, 19: 295, 20: 284, 21: 293, 22: 280, 23: 282, 24: 543, 25: 558, 26: 488, 27: 488, 28: 519, 29: 140, 30: 165, 33: 180, 34: 401, 35: 251, 38: 485, 47: 583, 50: 597, 57: 630, 58: 617, 59: 617 };

const drumsImplemented = [2, 3, 5, 19, 21, 22, 25, 32, 37, 38, 40, 41, 42, 45, 46, 47, 54, 55, 58, 59, 60, 62, 67, 68, 70, 76, 84];
const drumsPartial: Record<number, string> = {
	1: 'Ride skips and velocity vary, but note length and a developing multi-bar phrase are absent.',
	7: 'Bell color appears at boundaries, without a sustained energy-driven bell texture.',
	13: 'Quarter-only ride is sparser than swung ride, but still fills every quarter-note pulse.',
	15: 'The 2/4 pattern uses the stick hi-hat voice, although a separate pedal sample exists.',
	29: 'A single delayed piano-onset echo exists; no solo or multi-bar phrase response.',
	52: 'Fixed fills change kit voices, without motif orchestration transformations.',
	56: 'Time and commentary are combined, without a general limb model; swing hats use stick samples.',
	57: 'Some simultaneous-voice conflicts are suppressed, without general physical independence constraints.',
	61: 'Only commentary additions are limited to one voice per offset; the whole kit is not linear.',
	64: 'Section fills exist, without a target ensemble-hit or shared setup contract.',
	65: 'Piano onset catches exist, without shared strong-accent metadata.',
	69: 'Section-boundary fills exist, without an explicit 8-bar phrase hierarchy.',
	72: 'Individual voices may omit hits; no structural dropout/re-entry device.',
	77: 'Bass offbeat pickups can trigger kick responses; register and accent listening are absent.',
	79: 'Chorus intensity steps affect activity, without a planned multi-bar rise and release.',
	82: 'Crash probability grows across choruses, without the specified ride-to-full-kit trajectory.',
	83: 'Some commentary voices may be silent; no reasoned silence plan for the whole kit.'
};
const drumLines: Record<number, number> = { 1: 30, 2: 30, 3: 30, 5: 62, 7: 225, 13: 62, 15: 87, 19: 261, 21: 115, 22: 115, 25: 251, 29: 145, 32: 294, 37: 115, 38: 97, 40: 159, 41: 276, 42: 215, 45: 276, 46: 215, 47: 257, 52: 250, 58: 215, 59: 257, 60: 257, 61: 303, 64: 237, 65: 161, 67: 204, 68: 276, 69: 237, 70: 237, 72: 100, 76: 145, 77: 166, 79: 30, 82: 205, 83: 100, 84: 237 };

/** Expand the reviewed device decisions into one explicit row for every original ID. */
function deviceRows(prefix: 'P' | 'B' | 'D', count: number, implemented: number[], partial: Record<number, string>): MusicalityAudit[] {
	return Array.from({ length: count }, (_, index) => {
		const n = index + 1;
		const status: ImplementationStatus = implemented.includes(n) ? 'implemented' : partial[n] ? 'partial' : 'not-implemented';
		const evidence = prefix === 'P' ? n >= 16 && n <= 49 ? voicings : comp
			: prefix === 'B' ? [source('backing-bass', bassLines[n] ?? 191), test('backing-bass')]
				: [source('backing-drum-vocab', drumLines[n] ?? 30), source('backing-styles', 198), test('backing-drum-vocab')];
		return row(`${prefix}${n}`, status,
			status === 'implemented' ? 'The core device is reachable in the current accompaniment generator.'
				: status === 'partial' ? 'Related behavior is reachable, with the limitations below.'
					: 'No reachable implementation of this device was found in the audited generator.',
			partial[n] ?? (status === 'not-implemented' ? 'Add the device and its musical selection conditions, then verify integration and listening behavior.' : ''),
			evidence);
	});
}

const baselineAudit: MusicalityAudit[] = [
	...sections.map(([id, status, assessment, remaining, evidence]) => row(`S${id}`, status, assessment, remaining, evidence, 'Cross-cutting specification; individual device rows give narrower scope.')),
	...deviceRows('P', 58, pianoImplemented, pianoPartial),
	...deviceRows('B', 59, bassImplemented, bassPartial),
	...deviceRows('D', 85, drumsImplemented, drumsPartial)
].map(entry => ({ ...entry, evidence: entry.evidence.map(evidence => ({ ...evidence, revision: MUSICALITY_AUDIT_REVISION })) }));

const FOUNDATION_REVISION = 'dfa5421a6f198152595a094a11b7414e3d8d9d7c';
const CHECKPOINT_TIMING_REVISION = '19ab6bf3b23ae74fa35d4ae37c7993f1a2c4bad0';
const PIANO_BASS_DEVELOPMENT_REVISION = '7f6692f6ee29398d42ad083be1c73fa9c2b0c878';
const DRUM_DEVELOPMENT_REVISION = '546627edb29a9c5c6f356fbea0e6e3e2fa6cc260';
// The real-time listening specs were split one take to a file after the 0.48.0
// baseline that 'musicality' resolves to. A file that split created is linked here.
const SPEC_SPLIT_REVISION = '5f67a85ffb33a0202ac3970d663ddefa6f55ba46';
const foundationEvidence: MusicalityEvidence[] = [
	{ ...source('ensemble-plan'), revision: FOUNDATION_REVISION },
	{ ...source('backing-generation'), revision: FOUNDATION_REVISION },
	{ ...test('ensemble-plan'), revision: FOUNDATION_REVISION },
	{ ...test('backing-ensemble'), revision: FOUNDATION_REVISION }
];
const checkpointEvidence: MusicalityEvidence[] = [
	{ ...source('ensemble-plan'), revision: CHECKPOINT_TIMING_REVISION },
	{ ...test('ensemble-plan'), revision: CHECKPOINT_TIMING_REVISION },
	{ ...test('backing-ensemble'), revision: CHECKPOINT_TIMING_REVISION }
];
const phraseTimingEvidence: MusicalityEvidence[] = [
	{ ...source('ensemble-timing'), revision: CHECKPOINT_TIMING_REVISION },
	{ ...test('ensemble-timing'), revision: CHECKPOINT_TIMING_REVISION }
];
const formEvidence: MusicalityEvidence[] = [
	{ ...source('performance-form'), revision: FOUNDATION_REVISION },
	{ ...test('performance-form'), revision: FOUNDATION_REVISION }
];
const scriptedEvidence: MusicalityEvidence[] = [
	{ ...source('backing-lab-scenarios'), revision: FOUNDATION_REVISION },
	{ ...test('backing-lab-scenarios'), revision: FOUNDATION_REVISION }
];
const pianoDevelopmentEvidence: MusicalityEvidence[] = [
	{ ...source('backing-comp-figures'), revision: PIANO_BASS_DEVELOPMENT_REVISION },
	{ ...source('backing-generation'), revision: PIANO_BASS_DEVELOPMENT_REVISION },
	{ ...test('backing-comp-motifs'), revision: PIANO_BASS_DEVELOPMENT_REVISION }
];
const pianoRecallEvidence: MusicalityEvidence[] = [
	{ ...source('backing-piano-motif-memory'), revision: 'musicality' },
	{ ...source('backing-rolling-piano'), revision: 'musicality' },
	{ ...source('backing-keyboard-decorations'), revision: 'musicality' },
	{ ...test('backing-piano-phrase-recall'), revision: 'musicality' },
	{ ...test('backing-piano-phrase-recall-integration'), revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-solo-memory.spec.ts', revision: 'musicality' }
];
const terminalEvidence: MusicalityEvidence[] = [
	{ ...source('backing-terminal'), revision: 'musicality' },
	{ ...test('backing-terminal'), revision: 'musicality' },
	{ ...test('backing-terminal-integration'), revision: 'musicality' },
	{ ...test('backing-ballad-terminal'), revision: 'musicality' },
	{ ...test('backing-ballad-terminal-integration'), revision: 'musicality' },
	{ ...test('backing-bossa-terminal'), revision: 'musicality' },
	{ ...test('backing-bossa-terminal-integration'), revision: 'musicality' },
	{ kind: 'test', path: 'tests/unit/musicality/listening-ending.test.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-terminal.spec.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-bossa-terminal.spec.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-bossa-terminal-f-sharp.spec.ts', revision: SPEC_SPLIT_REVISION }
];
const bassDevelopmentEvidence: MusicalityEvidence[] = [
	{ ...source('backing-bass-turnaround'), revision: PIANO_BASS_DEVELOPMENT_REVISION },
	{ ...source('backing-bass'), revision: PIANO_BASS_DEVELOPMENT_REVISION },
	{ ...test('backing-bass-turnaround'), revision: PIANO_BASS_DEVELOPMENT_REVISION }
];
const developmentEvidence: MusicalityEvidence[] = [
	...pianoDevelopmentEvidence, ...bassDevelopmentEvidence,
	{ ...test('backing-ensemble'), revision: PIANO_BASS_DEVELOPMENT_REVISION }
];
const drumDevelopmentEvidence: MusicalityEvidence[] = [
	{ ...source('backing-drum-phrases'), revision: DRUM_DEVELOPMENT_REVISION },
	{ ...source('backing-drum-vocab'), revision: DRUM_DEVELOPMENT_REVISION },
	{ ...source('backing-styles'), revision: DRUM_DEVELOPMENT_REVISION },
	{ ...source('backing-generation'), revision: DRUM_DEVELOPMENT_REVISION },
	{ ...test('backing-drum-phrases'), revision: DRUM_DEVELOPMENT_REVISION },
	{ ...test('backing-ensemble'), revision: DRUM_DEVELOPMENT_REVISION }
];
const observationEvidence: MusicalityEvidence[] = [
	{ ...source('solo-observer'), revision: 'd349207b31ebc944ece398c08570566e94a72acf' },
	{ ...source('solo-listener'), revision: 'd349207b31ebc944ece398c08570566e94a72acf' },
	{ kind: 'source', path: 'src/routes/diagnostics/backing-mixer/+page.svelte', revision: 'd349207b31ebc944ece398c08570566e94a72acf' },
	{ ...test('solo-observer'), revision: 'd349207b31ebc944ece398c08570566e94a72acf' },
	{ ...test('solo-listener'), revision: 'd349207b31ebc944ece398c08570566e94a72acf' },
	{ kind: 'test', path: 'tests/e2e/solo-listening.spec.ts', revision: 'd349207b31ebc944ece398c08570566e94a72acf' }
];

const rollingEvidence: MusicalityEvidence[] = [
	...['backing-rolling', 'backing-rolling-session', 'backing-rolling-renderer', 'backing-track', 'backing-drum-phrases'].map((file) => ({ ...source(file), revision: '99dcda41d394a46cf3013953223f8db536a2e737' })),
	...['backing-rolling', 'backing-rolling-session', 'backing-rolling-renderer', 'backing-drum-phrases-window'].map((file) => ({ ...test(file), revision: '99dcda41d394a46cf3013953223f8db536a2e737' })),
	{ kind: 'source', path: 'src/routes/diagnostics/backing-mixer/+page.svelte', revision: '99dcda41d394a46cf3013953223f8db536a2e737' },
	{ kind: 'test', path: 'tests/e2e/solo-listening.spec.ts', revision: '99dcda41d394a46cf3013953223f8db536a2e737' }
];

const crossLoopEvidence: MusicalityEvidence[] = [
	...['backing-rolling', 'backing-rolling-session', 'backing-rolling-renderer', 'solo-observer'].map((file) => ({ ...source(file), revision: 'musicality' })),
	...['backing-rolling-loop', 'backing-rolling-loop-session', 'solo-observer'].map((file) => ({ ...test(file), revision: 'musicality' })),
	{ kind: 'source', path: 'src/routes/diagnostics/backing-mixer/+page.svelte', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/solo-listening.spec.ts', revision: 'musicality' }
];

const bassSampleEvidence: MusicalityEvidence[] = [
	...['backing-bass-samples', 'backing-bass-instrument', 'backing-sample-loader'].map(file => ({ ...source(file), revision: 'musicality' })),
	...['backing-bass-samples', 'backing-bass-instrument'].map(file => ({ ...test(file), revision: 'musicality' })),
	{ kind: 'test', path: 'tests/e2e/backing-bass-selection.diagnostic.ts', revision: 'musicality' }
];

const rootlessTextureEvidence: MusicalityEvidence[] = [
	...['ensemble-plan', 'coordinated-voicing', 'backing-generation', 'backing-rolling-piano', 'backing-rolling'].map(file => ({ ...source(file), revision: 'musicality' })),
	...['coordinated-rootless-texture', 'ensemble-rootless-texture', 'backing-rootless-texture-integration'].map(file => ({ ...test(file), revision: 'musicality' })),
	{ kind: 'source', path: 'src/lib/musicality/musician-decisions.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/unit/musicality/musician-decisions.test.ts', revision: 'musicality' }
];

const reciprocalFeedbackEvidence: MusicalityEvidence[] = [
	{ kind: 'source', path: 'src/lib/musicality/listening-player.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/unit/musicality/listening-causal-integration.test.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-lifecycle.spec.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-replies.spec.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-returns.spec.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/musicality-listening-drum-returns.spec.ts', revision: SPEC_SPLIT_REVISION },
	...['backing-ensemble-feedback', 'backing-rolling', 'backing-generation', 'backing-rolling-take'].map(file => ({ ...source(file), revision: 'musicality' })),
	...['backing-drum-piano-feedback', 'backing-drum-piano-feedback-integration', 'backing-development-immutability'].map(file => ({ ...test(file), revision: 'musicality' })),
	{ kind: 'source', path: 'src/lib/musicality/musician-decisions.ts', revision: 'musicality' },
	{ kind: 'source', path: 'src/routes/diagnostics/backing-mixer/+page.svelte', revision: 'musicality' },
	{ kind: 'test', path: 'tests/e2e/solo-listening.spec.ts', revision: 'musicality' }
];

const waltzVoiceEvidence = [source('backing-waltz-voicing'), test('backing-rolling-waltz')]
 .map(item => ({...item,revision:WALTZ_CONNECTED.engineRevision}));

const causalVoicingEvidence: MusicalityEvidence[] = [
	...['coordinated-voicing', 'coordinated-voicing-family', 'backing-generation', 'backing-rolling-piano', 'backing-rolling'].map(file => ({ ...source(file), revision: 'musicality' })),
	...['coordinated-voicing', 'coordinated-voicing-family', 'backing-voicing-policy-integration', 'backing-voicing-causality'].map(file => ({ ...test(file), revision: 'musicality' })),
	{ kind: 'source', path: 'src/lib/musicality/musician-decisions.ts', revision: 'musicality' },
	{ kind: 'test', path: 'tests/unit/musicality/musician-decisions.test.ts', revision: 'musicality' }
];

const structuralTextureEvidence: MusicalityEvidence[] = [
	...['backing-bass-feel', 'backing-drum-phrases', 'backing-generation', 'backing-rolling'].map(file => ({ ...source(file), revision: 'musicality' })),
	...['backing-bass-feel', 'backing-drum-texture', 'backing-structural-texture'].map(file => ({ ...test(file), revision: 'musicality' }))
];

/** Foundations delivered after the baseline audit; these do not imply listening acceptance. */
const returningMelodyEvidence: MusicalityAudit['evidence'] = [
 { ...source('backing-rolling'), revision: 'musicality' },
 { ...source('ensemble-plan'), revision: 'musicality' },
 { ...test('returning-melody-space'), revision: 'musicality' },
 { ...test('backing-head-return-contract'), revision: 'musicality' },
 { kind: 'source', path: 'src/lib/musicality/musician-decisions.ts', revision: 'musicality' },
 { kind: 'test', path: 'tests/unit/musicality/returning-melody-decisions.test.ts', revision: 'musicality' },
 { kind: 'test', path: 'tests/e2e/musicality-performance-arc.spec.ts', revision: 'musicality' }
];

const foundationAssessments: Record<string, string> = {
	S1: 'Coordinated mode now plans phrase intention and player roles before generating notes.',
	S2: "Explicit form and head/solo context feed ensemble roles, energy, density and tension. A rolling take retains instrument and ensemble checkpoints across declared playback loops while accepting completed microphone evidence.",
	S4: 'Coordinated mode layers bounded shared phrase motion, stable player placement and small event residuals over the existing tempo-aware swing grid. Sample-attack calibration separately removes the pedal lead-in and restores ten documented piano sample start offsets; the bass recordings need no timing trim.',
	S3: '0.40.0 lets the keyboard spend two available chord attacks answering a drum call and leaves the drummer’s commentary slot free during the reply. 0.30.0 preserves Bossa and Ballad attack budgets and yields to held notes and reserved gestures. 0.29.0 finishes a keyboard reply on existing chord attacks, subject to the response budget, competing gestures and soloist veto. 0.28.0 fits a complete melodic answer to a free walking bar and yields to reserved gestures, recent answers and soloist activity. 0.27.0 admits a displaced answer only when both snare strokes fit the commentary budget, clear the keyboard and leave reserved gestures free. In 0.26.0 a seeded choice among feasible rhythmic answers favors players who have had space, with reduced weights for a recent answer. One musician can answer at a time. Coordinated mode adds commentary budgets, turn-taking, reasoned silence and fill cooldowns. The 0.3.0 listening desk now uses regular, light piano support as its midpoint, with occasional seeded sparse phrases. Ordinary support admits native rhythmic cells and quiet harmony beneath bass/drum replies, while explicit sparse contrasts, melody breaths and terminal reservations remain protected. Explicit performed forms now supply restrained heads, solo build/peak/release and a returning-head energy contour before phrase choices.',
	S8: 'Explicit coordinated piano placement follows the previous emitted voicing, prioritizing legal guide-tone motion and exact common-note retention before register distance. Unplayed harmony does not update its memory. Fixed and rolling explicit-form playback share the same energy-aware family selection and native style biases. Swing/Straight/Bossa phrase top-note targets break ties only after the existing harmonic and movement priorities.',
	S10: "0.40.0 lets a Swing keyboard echo two independent drum strokes as chords in the following solo bar. Qualified microphone density and rests can change upcoming piano attack budgets and selective response ownership during a rolling lab take. Explicit-form rolling piano can choose a one-bar breath after independent drum commentary; selected Swing/Straight fallback chords can instead become short replies with drummer commentary space.",
	S15: 'Existing note duration and velocity shaping now reaches source-defined Smolken velocity layers and round robins: one recording per note in the supported register instead of unintended stacked layers.',
	S16: 'Bass ornament activity follows the ensemble plan while its pulse remains protected. Eligible two-bar walking passages now plan a directional path into the root of an actual following chorus.',
	S17: 'The coordinated drummer develops ride cells across two to four bars and selected commentary motifs within shared budgets. It can answer the previous bar of emitted piano attacks while preserving timekeeping and agreed arrivals.',
	S12: '0.39.0 can break Ballad two with a three-note chord outline leading toward the next bass register. 0.36.0 lets a Swing bassist repeat the minor root as the following dominant’s fifth in a split two-feel bar. 0.33.0 uses a straight eighth-note pickup for selected Bossa resolutions (B7). 0.32.0 lets the Swing upright reach the next root on beat four of selected two-feel cadences (B6). Explicit coordinated Swing/Straight heads and returning heads now use bass two-feel, solos walk, selected head-to-solo transitions begin walking early, and quiet final phrases can return to two.',
	S18: '0.41.2 sets the Swing and Straight timekeeping ride 3 dB above its original level. Ride and bell sit slightly inside the hi-hat. 0.41.0 stretches three ride strokes across four walking beats in selected Straight solo phrases. 0.31.0 adds a short quarter-note triplet against walking bass in a Swing solo. Selected complete solo-peak phrases sustain ride-bell color, with a return to ride and no consecutive bell phrases. Coordinated ride phrases retain a skip-note cell, then repeat, vary or release it with modest velocity shaping while preserving quarter-note pulse.',
	S19: 'In 0.35.0 a Ballad drummer can move the pulse from ride to pedal hi-hat for one or two bars of a quiet head. Ordinary coordinated pedal time marks beats 2 and 4. Its decoded sample removes 40 ms of pedal-mechanism lead-in so the chick aligns with the cymbal pulse; the original mode retains its stick-hat pattern and existing offbeat accents.',
	S20: '0.38.0 adds an occasional Straight cross-stick backbeat under D31–32. Selected snare cells now repeat, displace or change orchestration over a phrase. A recent emitted piano rhythm can supply the source for a drum answer.',
	S22: 'A remembered commentary rhythm can change between existing snare, cross-stick, kick and ride-bell voices; accepted gestures have explicit limb occupancy.',
	S23: 'Coordinated bars resolve coincident strokes by a fixed hand/foot assignment. Commentary and agreed accents replace conflicting ostinato strokes before the complete bar is exported.',
	S24: 'Musicality 0.5.0 gives declared chorus endings priority over an internal section split within the last two bars, so a ten-plus-two-bar Blues chart does not spend its fill cooldown before bar 11. Setups remain selective and use the existing compact drum vocabulary. Explicit form metadata and shared setup/arrival reservations supplement form punctuation. A separately declared terminal hold can coordinate the final bass root, piano chord and restrained drum catch without stopping intermediate repeat seams. Since 0.48.0 a coordinated Swing drummer marks every section end that leads into another section with two soft taps, so the larger set-ups stay selective and no transition passes unmarked.',
	S25: 'Shared response ownership and silence reasons constrain whole commentary cells. The drummer can retain and transform a rhythm from the previous bar of actual emitted piano attacks.',
	S26: 'Coordinated mode now assigns response ownership, suppresses competing commentary, protects bass time and reserves bass/drum arrivals.',
	S27: "The lab captures completed microphone bars as active, resting or unknown. Qualified density/rest evidence can drive upcoming uncommitted bars across selected loops during a bounded adaptive take, or a separate recorded-feature replay.",
	S28: "Completed density/rest observations can restrain future piano/drum commentary and bass ornament admission, or reserve a selective response during the same take. Missing or uncertain input retains a form-led accompaniment.",
	S31: 'The planner assigns multi-bar phrase intentions and instrument roles before realization. A whole-performance energy target now biases phrase choices and restraint budgets while qualified solo evidence retains priority.',
	S32: 'Coordinated notes share smooth phrase motion, player placement and smaller independent residuals. Bass/drum arrivals share an exact tick, and the lab exports phrase timing decisions.',
	S33: 'In 0.21.0 a plain four-quarter walking bass shares the current arc with the keyboard and ride. The bass changes note length, offbeat chords gain definition, and the ride leans on beats two and four. Explicit-form performance arcs now shape shared energy through heads, solo build/peak/release and the ending. The listening desk opts into seeded solo waves that span chorus boundaries, with varied delays, crests and releases; replay keeps the captured arc and New energy arc chooses another. It plots the complete nominal contour with actual pass lengths and a live or silent-review cursor; Original shows form only. Eligible Coordinated listening-studio returning heads can reserve the two bars after the arrival for piano space; native comping then resumes when admitted. Smaller phrase movement feeds existing dynamic, density and color weights, with native style ceilings retained.',
	S37: 'Shared budgets and response/fill cooldowns now address simultaneous busyness and repeated reactions.',
	S38: "0.30.0 remembers lighter bass patterns and up to six bars of sounding keyboard tops within the solo chorus. 0.29.0 retains up to four solo bars of bass calls and the actual sounding keyboard top notes. 0.28.0 retains up to five actual keyboard top notes in the solo chorus. 0.27.0 can draw from the previous two solo bars. In 0.26.0 a shared memory retains performed two-attack rhythms, their stress and their player for up to 16 solo bars. Versioned JSON checkpoints retain ensemble cooldowns and arrivals, piano motif/voicing history, bass pitch history and accepted launches, drum phrase state and prior emitted piano onsets. Rolling realization resumes one absolute bar at a time across declared loops without resetting observation times or instrument history. Immutable renderer evidence is reused between state changes. Accepted rolling bars are armed on the native audio clock with owned cancellation, so a late UI callback cannot delay already committed notes; causal generation, exact musical events and deadline guards remain unchanged. Failed committed playback retains diagnostic evidence.",
	S39: '0.30.0 passes a contour either way on straight Bossa syncopations and spacious Ballad attacks. 0.29.0 lets a chordal upper voice complete a four- or five-note contour previously heard in the upright. 0.28.0 transfers a four- or five-note keyboard contour into the walking line, fitting its intervals to the chord under each attack (B31–32). 0.27.0 can move a performed two-attack cell one full beat earlier or later onto the snare in Swing and Straight. The original swing subdivision and relative stress are retained. In 0.26.0 another musician can take up the spacing and stress of a two-note cell in a later solo chorus using existing attacks and current harmony. Piano and drum motifs now develop through scoped repetition, displacement, shortening, orchestration and space. Later cells must fit their current bar; withheld material has an explicit reason and does not rewrite its earlier source.',
	S40: 'The plan represents reasoned piano/commentary silence while ordinary bass and drums continue time. In eligible Coordinated listening-studio heads immediately after a solo, piano leaves two bars after the arrival; reserved accents, responses, setups and stronger silence retain priority. A deliberately selected terminal hold can instead reserve final-bar space after one complete shared chord, with explicit pulse/time exceptions and a bounded release.',
	S41: "Rolling generation adds one causal instrument window to the shared plan, validates it against the scheduling horizon, and publishes scheduled events and bleed evidence together. Scheduled attacks and releases remain fixed.",
	S42: 'Shared budgets and response/arrival reservations prevent some ensemble conflicts. The coordinated drum planner also resolves simultaneous hand/foot occupancy and exports the accepted bar.',
	S44: "Planner, instrument checkpoints, causal observations and rolling clock/lifecycle tests complement existing event and form checks. Adaptive exports retain committed windows, actual dispatch records, loop/source-bar identities and absolute observation receipt times.",
	S46: "Scripted and microphone scenarios exercise restraint and selective responses. Rolling tests cover immutable committed notes, checkpoint restoration, scheduling deadlines and stop/restart ownership.",
};
const foundationRemaining: Record<string, string> = {
	S2: "Indefinite looping, changing form during a take, richer register and motif listening, and general arrangement negotiation remain incomplete.",
	S4: 'Listening acceptance and explicit musical intent controls for timing remain incomplete; the original mode retains independent event jitter.',
	S8: 'Phrase targets do not compose a melody or avoid a soloist’s register. Quartal shapes retain their distinct structure; broader melodic development and human listening acceptance remain pending.',
	S10: "Solo phrase-end recognition, complete motif imitation and solo-register avoidance remain incomplete. Swing can echo a pair on one harmony. Longer drum phrases and imitation across changing chords remain open.",
	S15: 'Muted/dead notes, slides and other articulations still require distinct event/renderer support. Source velocity-curve opcodes remain unsupported; final bass balance and listening acceptance are pending.',
	S16: "Rolling bass retains pitch history and accepted following-chorus launches while adapting ornament admission. Declared repeat seams can be launch targets; the final loop remains terminal. Broader trajectories and listening acceptance remain incomplete.",
	S17: "Broader kit vocabulary, articulation lengths and musical acceptance remain incomplete. Rolling memory continues across declared loops; new motifs still follow phrase boundaries.",
	S12: 'Further bass time devices, solo-density-led feel negotiation and human listening acceptance remain incomplete.',
	S18: 'Bell color requires a complete eligible peak phrase; short peaks retain ride. Cymbal note-length control, other metric and displacement devices and broader modern ride textures remain incomplete.',
	S19: 'Dedicated splash and bark articulations and longer pedal-led passages remain open.',
	S20: 'Live solo motif recognition, solo phrase-end detection, rolls and grace-note articulations remain incomplete.',
	S22: 'Tom voices and a general orchestration/limb-transition model remain absent.',
	S23: 'The fixed assignment checks simultaneous strokes only; stick travel, recovery times, rolls and more flexible limb allocation remain incomplete. Shared arrivals can include a single piano catch in explicit Swing/Straight; a general arrangement-hit contract remains incomplete.',
	S24: 'Shared piano catches are scoped to explicit Swing/Straight. Native-style catches, structural dropout/re-entry and richer phrase-boundary hierarchy remain incomplete.',
	S25: "Explicit-form rolling piano can leave a breathing bar or, in selected Swing/Straight passages, reply with one chord while optional drums leave space. Fixed parity, complete motif imitation, dynamic/register following and deliberate whole-kit dropout remain incomplete.",
	S27: "Capture assumes headphones and fixed gain-dependent thresholds. Ambiguous or poorly covered input stays unknown. Acoustic calibration, source separation, MIDI and phrase/motif recognition remain incomplete.",
	S28: "Register and dynamics remain diagnostic observations. Solo-register avoidance, motif following and chart-relative held-note responses are specified in the soloist responsiveness companion. Real-sax calibration and live tune integration remain open.",
	S32: 'Live timing adaptation and richer context-aware placement remain incomplete. The modest build/release timing bias and other bounds still need listening acceptance.',
	S33: 'Soloist-relative dynamics, remembered climax selection, broader piano texture development and general ensemble dropout/re-entry remain incomplete. The returning-head piano breath is limited to explicit rolling forms with at least eight head bars and a first section of at least four bars. Common rootless chords now thin to three notes for support and qualified active-solo evidence, retaining their existing fuller shapes in eligible solo development. Bass feel and selected sustained bell textures now follow explicit form. The bass adapter now restores source velocity/round-robin selection; measured bank-specific compensation preserves reference levels, while source velocity curves and human balance review remain pending. The new finite-form contour needs human acceptance.',
	S38: "Checkpoints bind the same declared finite form, tempo and generation policy. One-use rolling Swing/Straight piano recall retains an accepted source across adjacent solo phrases. Whole-performance device-family frequencies, indefinite continuation and checkpoint migration across engines remain open.",
	S39: 'Selected rolling Swing/Straight piano phrases can recall one actually emitted rhythmic cell at the adjacent phrase; other development stays within its selected phrase using the existing kit. Rolling drum-to-piano response creates space or places one short reply after a source offset; Swing can also echo both strokes of a two-hit drum cell in the next solo bar (0.40.0). Longer drum shapes remain open. Richer cross-phrase dialogue and live solo imitation remain incomplete. That earlier piano recall clears at section, chorus and loop boundaries. The 0.26 cross-instrument answers can span adjacent solo choruses. Longer cells and additional transformations remain open.',
	S40: "Rolling mode owns attacks within each bar. Version 0.19 also carries at most two shared chord tones into changed harmony, clearing the other voices and explicitly supporting the new chord entrance. Version 0.18 whole-chord carries remain available over unchanged harmony; other pitched releases remain bar-owned. Sample and room tails can remain audible after release. General full-ensemble silence and phrase recognition remain incomplete.",
	S42: 'There is still no general post-generation register, harmonic-substitution or ensemble collision resolver.',
	S44: 'The full ensemble/phrase metric suite and a fresh human listening acceptance pass remain to do.',
	S41: "Rolling mode supports finite coordinated 4/4 lab takes in swing, straight, bossa nova and ballad. Declared loops share one audio clock and checkpoint chain. Bossa keeps its clave and root–fifth pulse; ballad keeps pads, two-feel and a 0.6 energy ceiling. Their native patterns do not use swing motif transforms. Normal playback now provides basic trio accompaniment in other valid meters, including 3/4, 5/4, 6/8 and 7/4. Advanced non-4/4 orchestration, indefinite adaptation and a general ensemble conflict resolver remain incomplete.",
	S46: "Complete the specification’s broader A–F matrix, varied acoustic capture conditions and human listening validation. Automated event/audio evidence does not establish musical acceptance.",
};

const drumDeviceUpdates: Record<string, [ImplementationStatus, string, string]> = {
	D1: ['partial', 'Coordinated ride time varies skip placement and velocity within a remembered two-to-four-bar phrase.', 'Cymbal note-length control remains absent; the renderer still uses its existing sample articulation.'],
	D7: ['implemented', 'In 0.23.0 a Swing ride skip can catch a bass pickup on the bell. Selected complete solo-peak phrases sustain bell timekeeping at higher energy, preserve quarter-note pulse and return to ride; consecutive bell phrases are excluded.', 'Scoped to explicit coordinated Swing/Straight. Short peaks, incomplete phrases, dense solo evidence at selection and quiet energy retain ordinary ride. Human listening acceptance remains pending.'],
	D4: ['implemented', 'The coordinated drummer retains a ride cell across two to four bars, with repetition, variation and release over its phrase.', 'Quarter-note time remains explicit. Broader ride textures, cross-phrase motif development and listening acceptance remain pending.'],
	D23: ['implemented', 'A named snare Charleston cell is available as a commentary motif source, subject to the current bar’s allowance.', 'Its reprises can be withheld for space, another response or a setup; listening acceptance remains pending.'],
	D24: ['implemented', 'An eighth-note displacement of the remembered snare Charleston produces its complementary and-of-1 / beat-3 rhythm as a complete commentary cell.', 'Available through motif displacement within the current phrase; a separate reverse-Charleston selection policy and listening acceptance remain pending.'],
	D27: ['implemented', 'A remembered commentary cell can return shifted by a beat or an eighth-note subdivision, admitted as a complete gesture.', 'This uses existing short cells within one phrase; live motif recognition and development beyond a phrase remain pending.'],
	D28: ['implemented', 'Selected commentary cells recur across a phrase through repetition, displacement, orchestration and reasoned gaps.', 'The source is a short vocabulary cell or recent emitted piano rhythm. Development across phrases or playback loops remains incomplete.'],
	D29: ['implemented', 'The previous bar’s emitted piano attack offsets can supply a remembered drum answer, subject to response ownership and the whole-cell allowance.', 'Limited to one or two beat/eighth-grid piano attacks; no live soloist imitation or reciprocal motif negotiation.'],
	D52: ['partial', 'A remembered commentary rhythm can distribute its attacks among existing snare, cross-stick, kick and ride-bell voices.', 'Tom voices and a general cross-drum orchestration model remain absent.'],
	D53: ['implemented', 'A repeated commentary rhythm can keep its attack offsets while changing its sound sources within the existing kit.', 'The available orchestration choices are limited; additional kit voices and listening acceptance remain pending.'],
	D56: ['partial', 'Ride time, foot hi-hat and commentary use separate fixed limbs, with coincident strokes resolved across the complete coordinated bar.', 'This checks simultaneous occupancy; it does not model stick travel, recovery times or more flexible hand allocation.'],
	D57: ['partial', 'Coordinated bars assign cymbals/stick hats, snare/cross-stick, kick and pedal hat to separate hands and feet before emission.', 'Physical credibility is limited to simultaneous occupancy. Stroke-rate limits, limb transitions and musical acceptance remain incomplete.'],
	D76: ['implemented', 'Alongside existing onset coupling, a previous bar of emitted piano rhythm can become a drum motif and develop across later bars.', 'Selected explicit rolling Swing/Straight piano chords can now answer independent drum commentary with drummer space. Complete reciprocal motif imitation and listening acceptance remain pending.']
};

export const MUSICALITY_AUDIT: MusicalityAudit[] = baselineAudit.map((entry) => {
 if (entry.id === 'B15') return { ...entry,
  assessment: entry.assessment + ' In 0.39.0 the upright can outline a full bar of Ballad harmony with its root, third and fifth.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), test('backing-ballad-outline')] };
 if (entry.id === 'D31') return { ...entry, status: 'partial',
  assessment: '0.38.0 gives selected Straight phrases a cross-stick on two and four, with a slightly stronger four.',
  scope: 'Coordinated 4/4 Straight. The upright supplies one and three, and both rim strokes must fit the drummer’s commentary budget.',
  remaining: 'Other backbeat orchestrations and full-tune listening acceptance remain open.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-rim-backbeat')] };
 if (entry.id === 'S14' || entry.id === 'B12' || entry.id === 'B45') return { ...entry, status: 'partial',
  assessment: '0.36.0 repeats the sounding minor root on beat three as the fifth of the next dominant chord. Both half-note pulses keep their original timing and articulation.',
  scope: 'Selected unreserved 4/4 Swing head bars with one minor seventh and one dominant seventh, each lasting two beats.',
  remaining: 'Longer pedals, vamps and human listening acceptance remain open. Harmonic substitutions still require shared bass and keyboard agreement.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), test('backing-common-bass-pedal')] };
 if (entry.id === 'D18') return { ...entry, status: 'implemented',
  assessment: 'In a quiet Ballad head, the drummer can switch from ringing ride quarters to a short foot hi-hat on every beat.',
  scope: '0.35.0, interior bars of selected phrases in authored 4/4 Ballad heads.',
  remaining: 'Human listening acceptance is pending.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-quarter-pedal')] };
 if (entry.id === 'P8') return { ...entry, status: 'implemented',
  assessment: 'In Straight solos the keyboard can continue a heard dotted-quarter pair over the bar line. Four chord attacks keep the same three-eighth spacing.',
  scope: '0.34.0, two existing keyboard attacks per bar in an unreserved 4/4 solo passage.',
  remaining: 'Other styles, longer groupings and full-tune listening acceptance remain open.',
  evidence: [...entry.evidence, source('backing-rolling-piano'), test('backing-dotted-quarter')] };
 if (entry.id === 'B7') return { ...entry, status: 'implemented',
  assessment: 'In a Bossa head the upright can play the destination root on the and of four before a written dominant resolution.',
  scope: '0.33.0, existing straight-eighth pickups in unreserved coordinated 4/4 Bossa heads.',
  remaining: 'Listening acceptance is pending. Other styles and arrival types remain open.',
  evidence: [...entry.evidence, source('backing-bass'), test('backing-eighth-anticipation')] };
 if (entry.id === 'B6') return { ...entry, status: 'implemented',
  assessment: 'On beat four of a selected dominant bar the upright plays the planned root of the following chord, then lands on that pitch on one.',
  scope: '0.32.0, coordinated 4/4 Swing heads in two, with a root-position dominant resolving up a fourth at the barline.',
  remaining: 'Human listening acceptance is pending. Other feels and harmonic contexts remain open.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), test('backing-quarter-anticipation')] };
 if (['D69', 'D70'].includes(entry.id)) return { ...entry,
  scope: entry.scope + ' The cross-rhythmic fill applies to coordinated Straight 4/4 solos.',
  assessment: entry.assessment + ' In 0.43.0 a reserved section or chorus arrival can draw a full bar of snare–kick–snare across four walking beats.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-extended-fill')] };
 if (entry.id === 'D10') return { ...entry, status: 'implemented',
  assessment: 'The drummer can play three equally spaced ride strokes across a full bar, and repeat that pulse in the next bar while the bass walks four. In 0.43.0 the same spacing can move across snare and kick as a section fill while the cymbal keeps time.',
  scope: 'Coordinated Straight 4/4 solos, interior ride phrases and selected section-ending kit fills over four sounding bass pulses.',
  remaining: 'Other styles, longer developments and human listening acceptance remain open.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-three-over-four'), test('backing-extended-fill')] };
 if (entry.id === 'D9') return { ...entry, status: 'implemented',
  assessment: 'In a selected Swing solo bar the ride plays three evenly spaced strokes across the first two walking beats and rejoins the bass on beat three.',
  scope: '0.31.0, coordinated 4/4 Swing solos with a clear ride entrance and a walking bass pulse.',
  remaining: 'The 0.31.0 listening example was accepted. Other placements and longer cross-rhythms remain open.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-ride-triplet')] };
 if (entry.id === 'B25') return { ...entry, status: 'partial',
  assessment: 'In 0.25.0 the Ballad bassist can keep the downbeat root and climb to the major or minor third on beat three.',
  scope: 'Unreserved solo builds and peaks over a full bar of one written chord in Ballad 4/4.',
  remaining: 'Further root–third figures and listening feedback are open.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), test('backing-ballad-third')] };
 const brokenTwo = {
  B3: '0.39.0 adds a third pluck in selected Ballad heads, outlining the current chord on one, three and four. On selected Straight head bars the bassist shortens beat three and rearticulates its pitch more softly on four.',
  P2: 'Piano or organ can answer a broken two with short chords on two and four when both attacks are available.',
  D39: 'The kick can feather one and three under the broken two while the hands and pedal hat retain their own parts.'
 };
 if (entry.id === 'B3' || entry.id === 'P2' || entry.id === 'D39') return { ...entry,
  status: entry.id === 'P2' ? 'implemented' : 'partial', assessment: brokenTwo[entry.id],
  scope: entry.id === 'B3' ? 'Straight and Ballad 4/4 heads with a two-beat foundation over one harmony.' : '0.24.0, declared Straight 4/4 heads with a two-beat bass foundation over a full bar of one harmony.',
  remaining: 'Further broken-two variations and full-performance listening feedback remain open.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), source('backing-rolling-piano'), source('backing-drum-phrases'), test('backing-broken-two'), ...(entry.id === 'B3' ? [test('backing-ballad-outline')] : [])] };
 if (entry.id === 'B13' || entry.id === 'P3') return { ...entry, status: entry.id === 'B13' ? 'partial' : 'implemented',
  assessment: entry.id === 'B13' ? 'The Swing bass can open the first bar of a long dominant by dropping beat two, anticipating the third pulse and keeping beat four.'
   : 'Alongside its existing Charleston figure, the Swing keyboard can play one and the swung and of two to catch an actual bass riff.',
  scope: '0.23.0 adds interaction over long dominant sevenths in an explicit Swing solo form.',
  remaining: 'Other omission patterns and full-tune listening feedback remain open.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), source('backing-rolling-piano'), test('backing-dominant-riff')] };
 if (entry.id === 'B4' || entry.id === 'D13') return { ...entry, status: 'partial',
  assessment: entry.id === 'B4'
   ? 'A Ballad out-head can open the pulse to one sustained bass attack over a settled chord.'
   : 'Over that held bass the Ballad drummer plays the ride on one and three, keeping the foot hat on two and four.',
  scope: '0.22.0, unreserved bars in the returning Ballad head over one written harmony.',
  remaining: 'Extending the device to other sections and human full-tune listening are pending.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), source('backing-drum-phrases'), test('backing-ballad-return')] };
 if (entry.id === 'B34') return { ...entry, status: 'partial',
  assessment: 'In 0.22.0 the Bossa bassist can lift a repeated pickup an octave on the and of two, then drop onto the low fifth on beat three.',
  scope: 'Bossa solo build and peak over a stable bar of harmony.',
  remaining: 'Other grooves and broader register choices remain open.',
  evidence: [...entry.evidence, source('backing-rolling-bass'), test('backing-bossa-pickup')] };
 const walkingAssessments: Record<string, string> = {
  B47: 'The bass releases walking quarters earlier in relaxed passages, then lets them ring longer as the performance builds.',
  P5: 'Over a bar of four walking quarters, an existing offbeat piano or organ chord can speak more strongly as the band builds.',
  D5: 'The ride cymbal emphasizes beats two and four over plain walking time. The strength follows the arc across choruses.'
 };
 if (walkingAssessments[entry.id]) return { ...entry, status: 'implemented',
  assessment: walkingAssessments[entry.id], scope: '0.21.0, ordinary Swing and Straight walking passages in a declared 4/4 form.',
  remaining: 'Full-tune listening feedback on the balance of the three players is pending.',
  evidence: [...entry.evidence, source('backing-rolling'), source('backing-rolling-piano'), source('backing-drum-phrases'), test('backing-performance-touch')] };
 const sentenceAssessments: Record<string,string> = {
  P12: '0.17.0 extends selected Swing/Straight keyboard motifs through an eight-bar solo sentence. A statement is retained only after it sounds, then returns, moves or answers against each current harmony. Protected arrivals may postpone the statement by up to two bars.',
  P13: 'In 0.22.0 the Bossa keyboard can move its second chord behind an octave bass pickup, keeping the first chord in place. 0.17.0 develops the same accepted keyboard source across adjacent four-bar units with seeded repetition, displacement, answer and a shortened conclusion. Current response and support permissions still own each bar.',
  B30: '0.17.0 gives selected Swing/Straight solo passages one eight-bar register contour rather than restarting the aim after four bars. Legal chord targets, approaches and stepwise interior choices follow that longer direction; committed launches retain priority.',
  D4: '0.17.0 can retain a Swing/Straight ride phrase across eight bars of a solo section. Its middle is a continuation, with release at the sentence end; timekeeping and current commentary allowances remain protected.',
  D28: '0.17.0 carries a drum commentary motif through an eight-bar sentence with repetition, displacement, optional gaps and concluding orchestration. Internal four-bar fill permission does not prematurely end that sentence; authored sections, chorus endings and reserved setups retain priority.'
 };
 if(sentenceAssessments[entry.id]) return { ...entry, status:'partial', assessment:sentenceAssessments[entry.id],
  remaining:'Four- and eight-bar phrases vary by seed and stay inside authored sections/choruses. Broader phrase lengths, pedal and sample-tail control, general solo imitation and human full-tune listening acceptance remain pending. Bossa/Ballad retain native bass/drum rhythm; their keyboard top-note direction can span eight bars.',
  scope:entry.id === 'P13' ? 'Swing and Straight develop the retained cell. Bossa can displace the second native chord in response to its bassist.' : 'Current Musicality uses these longer sentences app-wide. Load the 0.19 example for Mankunku Blues and common-tone keyboard connections through changing harmony; no microphone input is inferred.',
  evidence:[...entry.evidence,source('backing-sentences'),source('backing-rolling-piano'),source('backing-rolling-bass'),source('backing-drum-phrases'),test('backing-longer-sentences'),...(entry.id==='P13' ? [test('backing-bossa-pickup'), test('backing-ballad-third')] : [])] };

 if(['B36','P32','D17'].includes(entry.id))return {
  ...entry,status:'partial',
  assessment:entry.id==='B36'
   ? 'Musicality 0.16.0 occasionally puts a nearby ninth on the third walking pulse. Root entrance, accepted opening recall, quarter-note pulse and final approach remain; the actual changed pitch updates bass memory.'
   :entry.id==='P32'
    ? 'Musicality 0.16.0 resolves an inner flat ninth to ninth, or sharp eleventh to fifth, across two existing dominant-chord attacks. Defining 3/7 tones, outer voices, native rhythm and harmonic support remain.'
    : 'Musicality 0.16.0 occasionally lifts the existing beat-four foot hi-hat at a quiet phrase close, leaving ride, beat two and attack count intact. Late keyboard attacks and competing commentary veto the lift.',
  remaining:'Ninth-only bass extension targets; keyboard movement is a bounded lower-neighbor resolution on plain dominants; the hat uses the existing pedal sample rather than a dedicated bark articulation. Human listening acceptance remains pending.',
  scope:'Independent inner-motion policy. Omission preserves 48 captured 0.15 performances. Bass/drums are Swing/Straight; keyboards also use Bossa/Ballad native rhythm. The current release example is documented above the listening controls. Exported causal takes now include measured render attempts for playback diagnosis. 0.16.1 also enables the released trio in supported normal 4/4 playback (1–128 bars), through the shared playback engine. Normal loops repeat the prepared arrangement; live microphone and cross-loop adaptation remain lab-only. The 0.16.1 playback patch reduces keyboard ranking allocations and releases finished native-voice ownership, preserving 80 complete 0.16 output baselines. The subsequent dev scheduling fix admits slow bars only when sufficient actual scheduling lead remains, including time unseen by the audio clock. Release-review hardening adds bounded sample loading, colored-checkpoint replay, WAV/live policy parity and account-scoped blind reviews with recoverable replay ratings.',
  evidence:[...entry.evidence,source('backing-inner-motion'),source('backing-rolling-bass'),source('backing-rolling-piano'),source('backing-keyboard-decorations'),source('backing-rolling'),test('backing-inner-motion'),test('backing-inner-motion-performance'),source('backing-arrangement'),source('backing-release'),test('backing-arrangement')]
 };

 if(entry.id==='B31')return {
  ...entry,status:'partial',
  assessment:'0.30.0 extends the exchange to Bossa pickups and the Ballad two-feel. 0.29.0 also sequences a played bass line in the upper voice of a chord. 0.28.0 sequences four or five played keyboard top notes into the register of the upright. Every bass pitch fits its current chord and preserves the direction of each interval.',
  scope:'Existing bass and keyboard attacks in authored Swing, Straight, Bossa and Ballad 4/4 solos.',
  remaining:'Keyboard and upright can exchange contours in either direction. Human listening acceptance remains pending.',
  evidence:[...entry.evidence,source('backing-melodic-handoff'),test('backing-melodic-handoff'),source('backing-keyboard-melodic-handoff'),test('backing-keyboard-melodic-handoff'),source('backing-native-melodic-handoff'),test('backing-native-melodic-handoff')]
 };
 if(['B32','P25','D47'].includes(entry.id))return {
  ...entry,status:'partial',
  assessment:entry.id==='B32'
   ? '0.30.0 admits motifs that span bars in the Ballad two-feel and Bossa root–fifth pattern. 0.29.0 can use a four- or five-note walking statement as the source for a keyboard answer over later harmonies. 0.28.0 can carry a four- or five-note keyboard contour across chord changes in the walking line. Musicality 0.15.0 can reuse the actual previous walking bar’s opening contour on beat two. The interval can adjust by one semitone to fit the current scale; the entrance and final two approach notes remain. Recalled openings cannot seed another immediate recall.'
   :entry.id==='P25'
    ? 'Musicality 0.15.0 can place a 9–5–root stack of perfect fourths above the chord’s defining 3/7 shell. This colors settled plain major, minor and dominant harmony on an existing attack; accepted pitches enter voice-leading memory.'
    : 'Musicality 0.15.0 can move the last stroke of a complete two- or three-snare figure to the kick. Existing middle ghost notes, onsets and snare timing remain; both nominal and scheduled foot clearance are checked.',
  remaining:entry.id === 'B32' ? 'The four styles support short contour exchanges in authored solos. Human listening acceptance is pending.' : 'These are bounded gestures, not unrestricted improvisation. Bass and drums apply to Swing/Straight; keyboard color also respects Bossa/Ballad rhythm. Human listening acceptance remains pending.',
  scope:entry.id === 'B32' ? 'The 0.15 walking device applies to Swing and Straight. The 0.30 melodic exchange covers all four styles.' : 'Independent phrase-dialogue policy. Omission preserves 48 complete 0.14 event baselines; Original note generation remains unchanged. Shared Organ trim gains 0.51 dB in Bossa and loses 0.40 dB in Ballad for balance. Source-backed live cards and the repeatable 0.15 example support full-tune listening.',
  evidence:[...entry.evidence,...(entry.id === 'B32' ? [source('backing-native-melodic-handoff'),test('backing-native-melodic-handoff')] : []),source('backing-phrase-dialogue'),source('backing-rolling-bass'),source('backing-rolling-piano'),source('backing-keyboard-decorations'),source('backing-rolling'),test('backing-phrase-dialogue'),test('backing-phrase-dialogue-performance')]
 };

 if(['B27','P24','D32'].includes(entry.id))return {
  ...entry,status:'partial',
  assessment:entry.id==='B27'
   ? '0.39.0 outlines a Ballad harmony through root, third and fifth in either direction from the root. Musicality 0.14.0 can continue a Swing/Straight walking bar through root, third and fifth before its existing final approach. Actual accepted pitches update subsequent bass memory; four pulses and their envelopes remain.'
   :entry.id==='P24'
    ? 'Musicality 0.14.0 lowers the third voice from the top of a four-note keyboard chord by an octave, preserving its pitch classes and melody. The widened chord requires room above actually sounding bass and enters actual voice-leading memory.'
    : '0.38.0 uses the cross-stick for a Straight backbeat on two and four. Musicality 0.14.0 can replace an existing Swing/Straight snare comment with softer cross-stick beneath an actually held keyboard chord. Scheduled swing timing, gate overlap, limb and response reservations are checked before acceptance.',
  remaining:'Selections are occasional and protected responses, cadences and earlier colors take priority. Bass arpeggios cover Swing/Straight walking and Ballad two-feel. Drop-3 also uses native Bossa/Ballad rhythm. Broader arpeggios, voicing families and human listening acceptance remain pending.',
  scope:entry.id==='B27' ? 'Swing/Straight walking arpeggios and 4/4 Ballad head outlines, each with its own versioned policy.' : entry.id==='D32' ? 'Straight 4/4 backbeat and Swing/Straight cross-stick under held chords, each with an independent release option.' : 'Explicit independently fingerprinted ensemble-colors policy. Omission preserves complete 0.13 performances; Original is unchanged.',
  evidence:[...entry.evidence,...(entry.id==='B27' ? [test('backing-ballad-outline')] : []),...(entry.id==='D32' ? [source('backing-drum-phrases'),test('backing-rim-backbeat')] : []),source('backing-ensemble-colors'),source('backing-rolling-bass'),source('backing-rolling-piano'),source('backing-keyboard-decorations'),source('backing-rolling'),test('backing-ensemble-colors'),test('backing-ensemble-colors-performance')]
 };

 if (entry.id === 'D67') return { ...entry,
  assessment: entry.assessment + ' In 0.42.0 an eligible section entrance is the strongest cue to change the right-hand cymbal. In 0.48.0 the last bar of every Swing section that leads into a section of four bars or more ends with at least two soft snare taps on beat four, unless the bar already holds a set-up.',
  evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-form-ride'), test('solo-setups')] };
 if(['B26','P26','D20'].includes(entry.id))return {
  ...entry,status:'partial',
  assessment:entry.id==='B26'
   ? 'Musicality 0.13.0 occasionally dips from the root to the seventh below on beat two of a walking bar. Four pulses, the final two approach notes and gates remain intact; reserved bass figures take priority.'
   :entry.id==='P26'
    ? 'Musicality 0.13.0 can voice a plain dominant as a 3/7 shell under a major upper triad (9, sharp 11, 13) on an existing attack. The top may rise by up to seven semitones; actual notes enter voice-leading memory. Close bass clashes veto the color.'
    : 'Musicality 0.13.0 occasionally moves right-hand timekeeping from ride to quieter closed stick hi-hat for a two-to-four-bar head or solo-release phrase, preserving attack timing, pedal time, commentary and fills. 0.42.0 carries the sound across ordinary phrases. Authored section changes carry the most weight, followed by cadences that establish a different, sustained tonic. In 0.35.0 a quiet Ballad head can instead move the pulse to the pedal hat.',
  remaining:'The 0.13.0 bass and drum additions are Swing/Straight only. Keyboard color also uses native Bossa/Ballad rhythm. Other upper structures, broader bass motifs and human listening acceptance remain pending.',
  scope:'Explicit Coordinated phrase-colors policy, independently fingerprinted. Omission preserves complete 0.12 performances; Original is unchanged.',
  evidence:[...entry.evidence,...(entry.id === 'D20' ? [source('backing-ride-form'),test('backing-form-ride')] : []),source('backing-phrase-colors'),source('backing-rolling-bass'),source('backing-rolling-piano'),source('backing-keyboard-decorations'),source('backing-drum-phrases'),test('backing-phrase-colors'),test('backing-phrase-colors-performance'), ...(entry.id === 'D20' ? [test('backing-quarter-pedal')] : [])]
 };

 if(['B9','P48','D77'].includes(entry.id))return {
  ...entry,status:'partial',
  assessment:entry.id==='B9'
   ? 'Musicality 0.12.0 occasionally repeats a root on the second walking pulse, retaining the final approach, note count, gates and dynamics. Actual repeated notes can be heard by the drummer.'
   :entry.id==='D77'
    ? 'In 0.25.0 a Ballad cross-stick catches the bassist’s third while the keyboard holds. Bossa 0.22.0 reinforces the upright’s octave pickup with the existing kick on the and of two. Musicality 0.12.0 can give the existing beat-three kick more weight after an actually emitted bass repeat on beats one/two. A simultaneous keyboard attack, reserved response, setup or busy solo evidence prevents the catch. No extra drum onset is added.'
    : 'Musicality 0.12.0 can lower an existing inner ninth to a flat ninth on the last keyboard attack before a declared dominant-to-tonic change. Defining tones, top voice, native attacks and gates remain intact; actual colored notes become the voice-leading memory. Conflicting bass notes veto the color.',
  remaining: 'Occasional generated-event interaction, not microphone motif recognition. The 0.12 bass/drum additions are Swing/Straight only; keyboard color also uses existing Bossa/Ballad attacks. Other altered colors, broader bass motifs and human listening acceptance remain pending.',
  scope:entry.id === 'D77' ? 'Swing and Straight kick response since 0.12.0. Bossa pickup response since 0.22.0 and Ballad rim catch since 0.25.0.' : 'Explicit Coordinated 0.12.0 trio-conversation policy, independently fingerprinted. Omission retains complete 0.11 events, traces and checkpoints; Original generation is unchanged.',
  evidence:[...entry.evidence,source('backing-trio-conversation'),source('backing-rolling-bass'),source('backing-rolling-piano'),source('backing-keyboard-decorations'),source('backing-drum-phrases'),test('backing-trio-conversation'),test('backing-trio-conversation-performance'),...(entry.id==='D77' ? [test('backing-bossa-pickup'), test('backing-ballad-third')] : [])]
 };

	if (['B49','D37'].includes(entry.id)) return {
  ...entry, status: 'partial',
  assessment: entry.id === 'B49'
   ? 'Musicality 0.11.0 shapes selected walking phrases with lighter beats 1/3 and stronger 2/4. Pitches, attack times, gates and pulse count stay intact. Two-feel, ornaments and reserved launches keep their original dynamics.'
    : 'Musicality 0.11.0 can soften an existing inner snare stroke in a three-hit fill while retaining its launch and landing, or shape an eligible two-snare commentary pair into a stronger statement and ghosted answer. No new hit is inserted and timekeeping remains intact.',
  remaining: 'Scoped to selected explicit Coordinated Swing/Straight solo passages. Bossa, Ballad and Original retain their prior policy. Dense solo evidence and joint endings take priority. Velocity/gate shaping uses existing sample articulations; human listening acceptance and native-style expansion remain pending.',
  scope: '0.11.0 phrase-expression policy, separately fingerprinted. Omission preserves complete 0.10 event, trace and checkpoint baselines.',
  evidence: [...entry.evidence, source('backing-phrase-expression'), source('backing-rolling'), test('backing-phrase-expression'), test('backing-phrase-expression-performance')]
 };
	if (entry.id === 'P47') return {
		...entry, status: 'partial',
		assessment: 'Musicality 0.10.0 adds ninth-to-root and thirteenth-to-fifth resolutions to the 0.9 fourth-to-third vocabulary. Existing lower/inner color tones resolve on the next native attack; both defining tones and the top voice stay in place. The actual resolved chord becomes the next voice-leading memory. Bass conflicts at either attack can decline the complete pair, and only an accepted gesture spends the three-bar cooldown.',
		remaining: 'Plain-dominant, same-bar pairs during eligible solo passages only. No extra attacks, cross-bar promises, altered-harmony substitutions or acoustic solo recognition. Heads, responses, arrivals, busy solo evidence and endings retain priority. Ballad has fewer eligible paired pads. Human listening acceptance remains pending.',
		scope: 'Explicit Coordinated 0.10.0 Piano/Organ in Swing, Straight, Bossa and Ballad. The developed policy is independently fingerprinted; the earlier true option retains exact 0.9 events/traces/checkpoints. Original is unchanged.',
		evidence: [...entry.evidence, source('backing-keyboard-suspension'), source('backing-rolling-piano'),source('backing-keyboard-decorations'), test('backing-keyboard-suspension'), test('backing-keyboard-suspension-performance'), test('backing-keyboard-resolution-colors'), test('backing-keyboard-resolution-performance')]
	};
	if (entry.id === 'B35') return {
		...entry, status: 'partial',
		assessment: 'Musicality 0.8.0 deliberately resolves selected third/fifth bass entrances to a later root. Repeated harmony can also admit a chord-tone opening. The existing native pulse, timing, gates and dynamics stay intact; actual emitted entrance and landing support the musician card.',
		remaining: 'Bounded third/fifth openings only; no seventh-led entry or harmonic substitution. Committed approaches, turnarounds, shared arrivals, dense activity and endings retain priority. Human listening acceptance of this release remains pending.',
		scope: 'Explicit Coordinated 0.8.0 listening in Swing, Straight, Bossa and Ballad. Bossa keeps its native rhythmic pattern and Ballad its two-feel. Omitted policy and Original remain unchanged.',
		evidence: [...entry.evidence, source('backing-bass-delayed-root'), source('backing-rolling-bass'), test('backing-bass-delayed-root'), test('backing-bass-delayed-root-integration'), test('backing-release-eight')]
	};
	if (entry.id === 'P33') return {
		...entry, status: 'partial',
		assessment: 'Musicality 0.8.0 can choose a bounded inner voice moving against the actual upper voice, within the selected legal family and spacing. It preserves the connected-line target distance and uses actual preceding chords rather than planned unplayed harmony.',
		remaining: 'Only equal voice counts with eligible non-guide/non-quartal placement qualify. Opportunities are intentionally limited by harmonic legality and motion bounds. This is contrary movement within the keyboard, not counterpoint against bass or a human solo. Human acceptance remains pending.',
		scope: 'Explicit Coordinated 0.8.0 Piano and Organ in all four styles; native attacks and articulation retained. Omitted policy retains 0.7.0.',
		evidence: [...entry.evidence, source('coordinated-voicing'), source('backing-rolling-piano'),source('backing-keyboard-decorations'), test('backing-keyboard-contrary'), test('backing-keyboard-contrary-performance'), test('backing-release-eight')]
	};
	if (entry.id === 'D85') return {
		...entry, status: 'partial',
		assessment: 'Musicality 0.8.0 cushions selected structural phrase resolutions around an actually scheduled keyboard chord. Swing/Straight ease optional ride/commentary activity; Bossa eases offbeat hats while preserving its groove; Ballad softens its native ride. The card reports only actual removed or softened hits.',
		remaining: 'This follows declared release/head-return/ending context and accepted keyboard gates; it does not recognize a live soloist’s melodic resolution. Setup, arrival, response ownership, dense activity and terminal arrangements retain priority. Human listening acceptance remains pending.',
		scope: 'Explicit Coordinated 0.8.0 listening in all four styles; omitted policy and Original remain unchanged.',
		evidence: [...entry.evidence, source('backing-drum-phrases'), test('backing-drum-cushioning'), test('backing-release-eight')]
	};

	if (entry.id === 'S48') return {
		...entry, status: 'partial',
		assessment: '0.53.0 connects thirds and sevenths, keeping common tones close and shaping the highest note across changes (S7 P16–18, S8 P31 and P35–36). 0.52.0 repeats a short keyboard chord on the and of two, then shifts it to the and of one and lands on three (S6 P5, P12–14). Both comparisons use the 0.51.1 kick trim and sampler correction. 0.51.0 connects walking bass across three-beat bars with scale steps, chromatic approaches and close solo turnarounds (B14–17, B19–20, B28–29, B59). The 0.50.0 jazz-waltz preview applies S3.3, S26 and S40. Keys support busy written lines. When the line settles, keys or drums may answer, or both leave space. Both preserve the 0.49.0 pulse. Four- and eight-bar phrase positions shape the trio. The bass walks into solos, the keyboard varies its replies and the drums lead into section changes without dropping the ride.',
		scope: 'Swing in 3/4 on the listening desk. Compare Voice leading against Keyboard rhythm with the same clock and chart. Live soloist density remains outside this trial.',
		remaining: 'Human listening across charts and tempos, normal playback comparisons and later roadmap phases remain open.',
		evidence: [...entry.evidence, ...[source('backing-waltz-phrasing'), test('backing-rolling-waltz')]
			.map(item => ({ ...item, revision: WALTZ_PREVIEW.engineRevision })),
			...[source('backing-waltz-space'), test('backing-rolling-waltz')].map(item => ({ ...item, revision: WALTZ_DIALOGUE.engineRevision })),
			...[source('backing-waltz-bass'), test('backing-rolling-waltz')].map(item => ({ ...item, revision: WALTZ_WALKING.engineRevision })),
			...[source('drum-mixer'), source('mixer-policy'), test('backing-track-coverage')].map(item => ({ ...item, revision: WALTZ_WALKING.engineRevision })),
			...[source('backing-waltz-comping'), test('backing-rolling-waltz')].map(item => ({ ...item, revision: WALTZ_COMPING.engineRevision })),
			...waltzVoiceEvidence]
	};
	if (entry.id === 'S47') return {
		...entry, status: 'partial',
		assessment: 'The jazz-waltz selector compares 0.53.0 voice leading, 0.52.0 keyboard rhythm, 0.51.1 walking bass, 0.50.0 keyboard and drum replies and 0.49.0 phrasing on the same clock. Score cues track performed sections and feedback captures the selected version. Compare the same 3/4 chart on a fixed or rolling schedule. Review and save marks on performed bars. The Sax fader appears during virtual melody passes. The trio follows written eighth-note changes. An optional tenor plays the written melody on the heads and rests during solo choruses. The musicality studio plays complete curated and eligible local tune-book 4/4 forms: Musicality uses causal rolling orchestration with audio-clock musician decisions, listening marks and committed-event exports. Local charts use the existing form builders and are checked for complete harmony and the 128-bar arrangement limit before playback. After a take, a bounded bar selector and existing marks revisit captured decisions without starting audio. The former Original-versus-Musicality blind comparison has been retired. The 0.44 guide plays the written sax solo between the heads on the regular listening desk. The recorded comparison provides three matched labelled mixes, linked cue and response bars and exportable listening marks. In the three soloist-following guides you can switch between the full mix, band alone and sax alone during one continuous take. The band receives the same input at every monitor setting. The advanced lab retains historical WAV comparison and adaptive capture/replay.',
		remaining: 'Recorded human acceptance across styles and varied real repertoire, local-chart blind comparisons, deliberately counterbalanced review sets and matched same-solo comparisons, saved Freestyle cue review and microphone-driven adaptation in the simple studio remain pending.',
		scope: 'Two curated 4/4 tunes plus eligible saved 4/4 and 3/4 charts. Saved 3/4 takes support basic Swing and a phrase-aware preview. Energy arcs and musician decisions remain 4/4 features. Both meters support concert transposition and one to four solo choruses within 128 total bars. A regular 32-bar form fits one or two solos. No acceptance is inferred from decision text or tests.',
		// 'musicality' resolves to the 0.48.0 baseline. The waltz files and the guide
		// monitor were added after it, so their links name the 0.53.0 revision, which holds them.
		evidence: [...entry.evidence, { kind: 'test', path: 'tests/e2e/musicality-waltz.spec.ts', revision: WALTZ_CONNECTED.engineRevision },
			{ kind: 'source', path: 'src/lib/audio/backing-rolling-waltz.ts', revision: WALTZ_CONNECTED.engineRevision },
			{ kind: 'test', path: 'tests/unit/audio/backing-rolling-waltz.test.ts', revision: WALTZ_CONNECTED.engineRevision },
			...['guide-monitor', 'listening-tunes', 'listening-library', 'listening-player', 'listening-review', 'musician-decisions'].flatMap(name => [
			{ kind: 'source' as const, path: `src/lib/musicality/${name}.ts`, revision: name === 'guide-monitor' ? WALTZ_CONNECTED.engineRevision : 'musicality' },
			{ kind: 'test' as const, path: `tests/unit/musicality/${name}.test.ts`, revision: name === 'guide-monitor' ? WALTZ_CONNECTED.engineRevision : 'musicality' }
		]), { kind: 'test', path: 'tests/unit/musicality/listening-tunes-library.test.ts', revision: 'musicality' }, { kind: 'test', path: 'tests/unit/musicality/listening-tune-book-integration.test.ts', revision: 'musicality' }, { kind: 'test', path: 'tests/e2e/musicality-listening-lifecycle.spec.ts', revision: 'musicality' }, { kind: 'test', path: 'tests/e2e/musicality-listening-local-aaba.spec.ts', revision: 'musicality' }]
	};
	if (entry.id === 'P57') return { ...entry, assessment: 'Existing rest figures withhold piano attacks. Eligible explicit Coordinated listening-studio returning heads can additionally reserve the two bars after the arrival for piano space while bass and drums carry the groove. Higher-priority reservations and stronger silence remain authoritative.', remaining: 'This is a bounded returning-head gesture, not general phrase recognition or whole-ensemble dropout. Fixed and Original policies remain unchanged; human listening acceptance is pending.', evidence: [...entry.evidence, ...returningMelodyEvidence] };
	const drumUpdate = drumDeviceUpdates[entry.id];
	if (drumUpdate) return {
		...entry, status: drumUpdate[0], assessment: drumUpdate[1], remaining: drumUpdate[2],
		scope: 'Coordinated swing/straight 4/4 listening-lab preview; current kit and complete cells within the performed harmony. Original practice generation is unchanged.',
		evidence: [...entry.evidence, ...drumDevelopmentEvidence, ...(entry.id === 'D7' ? [...structuralTextureEvidence, test('backing-dominant-riff')] : [])]
	};
	if (entry.id === 'P15' || entry.id === 'D65') return {
		...entry, status: 'partial',
		assessment: entry.id === 'P15'
			? 'An explicit Hold & release arrangement can place one shared final-bar chord, followed by space. The complete bass/piano/drum gesture uses current harmony and a release admitted against the known closing melody.'
			: 'Selected shared arrivals retain their existing catch behavior. An explicitly arranged terminal chord can also align the bass root and piano with style-specific punctuation: Swing/Straight ride/kick, Ballad’s selected quiet ride/optional kick, or Bossa’s selected kick/stick hat/optional crossstick.',
		remaining: 'Only a supported complete final four-beat harmony and compatible known melody qualify. General stop-time sequences, setup fills, expanded terminal harmonies, fermatas and human listening acceptance remain pending.',
		scope: 'Opt-in explicit Coordinated Swing/Straight/Bossa/Ballad 4/4, fixed and rolling, absolute final declared loop only. Native styles retain their voicing policies and selected kit; earlier Bossa clave bars remain exact. Keep groove to the end remains default; Original and implicit inputs retain their policies.',
		evidence: [...entry.evidence, ...terminalEvidence]
	};
	if (entry.id === 'P4') return {
		...entry, status: 'implemented',
		assessment: 'Musicality 0.4.0 adds a named reverse Charleston cell at and-of-1 / beat 3 to Coordinated Swing/Straight keyboard comping, alongside short–long, late-answer, anticipation-answer and offbeat-hold cells. Complete cells use existing phrase development and current attack budgets.',
		remaining: 'Human full-tune listening acceptance is pending. Bossa/Ballad keep their native patterns; triplets, richer cross-bar cells and harmonic substitutions remain future work.',
		scope: 'Explicit-form Coordinated Swing/Straight listening studio and blind review, piano or organ; Original and historical policies unchanged.',
		evidence: [...entry.evidence, ...pianoDevelopmentEvidence, { ...source('backing-keyboard-vocabulary'), revision: 'musicality' }, { ...test('backing-keyboard-variety'), revision: 'musicality' }]
	};
	if (entry.id === 'P14') return {
		...entry, status: 'partial',
		assessment: '0.37.0 contrasts a held beat-two chord with a clipped and-of-three chord on the two side of selected Bossa head phrases. In 0.25.0 the Ballad keyboard holds through the bass third and answers briefly on four. In 0.22.0, a Ballad keyboard can divide a sustained pad into two chords and take beat three when the bass holds. In 0.20.0, Swing and Straight organ simplify figures in quiet bars, and Ballad piano and organ can voice a new chord on beat three. Version 0.19.2 restored Swing and Straight piano support in quiet phrases. The preceding releases added longer piano gates and one-beat carries (0.19.1), shared chord tones through harmony changes (0.19), and sustain over unchanged bar-line harmony (0.18). Version 0.11.0 brought short-chord and held-answer contrast to Swing and Straight solo phrases. Version 0.7.0 established distinct piano and organ articulation, compact Bossa gates and slower Ballad pads.',
		remaining: 'Broader pedal technique, sample release envelopes and organ registration remain open. Full-tune listening feedback on articulation and balance is pending.',
		scope: 'Released 4/4 accompaniment in all four styles. Protected support, replies, arrivals and endings retain priority. Historical policies omit the new flag. Other meters currently use basic accompaniment.',
		evidence: [...entry.evidence, test('backing-bossa-long-short'), test('backing-ballad-third'), test('backing-ballad-return'), source('backing-keyboard-sustain'), test('backing-piano-continuity'), test('backing-piano-blues-support'), test('backing-ensemble-continuity'), test('backing-0191-compatibility'), test('backing-019-compatibility'), test('backing-common-tones'), test('backing-018-compatibility'), test('backing-cross-bar'), test('backing-meter'), { ...source('backing-keyboard-articulation'), revision: 'musicality' }, { ...test('backing-keyboard-articulation'), revision: 'musicality' }, { ...test('backing-keyboard-phrasing-contracts'), revision: 'musicality' }, source('backing-phrase-expression'), test('backing-phrase-expression-performance')]
	};
	if (entry.id === 'P31' || entry.id === 'P35') return {
		...entry, status: 'partial',
		assessment: entry.id === 'P31'
			? 'The 0.53.0 jazz waltz rewards a shared pitch in the same octave across written changes. Each attack plays again. The shared causal piano resolver explicitly favors exact common notes from the previous emitted chord, after minimizing eligible defining-tone motion. Rests do not introduce phantom voice-leading steps.'
			: 'The 0.53.0 jazz waltz keeps the defining tones in three-note inversions above the bass. Eligible selected voicing families use legal thirds and sevenths (or the chord’s sixth/suspension/triad roles) to minimize motion from the previous emitted harmony; bounded inversions make smooth ii–V–I lines reachable.',
		remaining: 'The objective stays within the selected family and current chord. Quartal shapes retain their fourth-stack character and do not claim a guide-tone objective. P36 describes the new bounded 0.7.0 top-voice connection policy. Broader melodic composition and human listening acceptance remain pending.',
		scope: 'Swing in 3/4 on the listening desk and explicit-form Coordinated 4/4 playback in all four styles. Original and metadata-free paths unchanged.',
		evidence: [...entry.evidence, ...causalVoicingEvidence, ...waltzVoiceEvidence]
	};
	if (entry.id === 'P36') return {
		...entry, status: 'partial',
		assessment: 'The 0.53.0 jazz waltz favors a stepwise top line and marks its clearest passage in each eligible chorus. 0.37.1 follows the preceding register for a fresh keyboard entrance over held guide tones (P31). Musicality 0.7.0 adds seeded short top-voice contours anchored to actual preceding chords. A bounded choice can improve the requested connection ahead of ordinary movement ranking, with at most two extra semitones of guide motion and four of total movement. Bossa repeats/cadences; Ballad moves at half-phrase pace. The musician view describes actual connections and declined targets.',
		remaining: 'Connections stay within each legal family and spacing. Guide and quartal shapes retain their native placement; unavailable melodic choices fall back. This is short causal contour development, not a through-composed melody, solo-register avoidance or completed human acceptance.',
		scope: '0.53.0 Swing in 3/4 and 0.7.0 Coordinated listening takes in all four styles. Native attack patterns remain intact. Original, fixed generation and omitted-policy histories retain their previous behavior.',
		evidence: [...entry.evidence, ...causalVoicingEvidence, ...waltzVoiceEvidence,
			{ ...source('backing-keyboard-line'), revision: 'musicality' },
			{ ...test('backing-keyboard-phrasing'), revision: 'musicality' },
			{ ...source('backing-piano-contour'), revision: 'musicality' },
			{ ...test('backing-piano-contour'), revision: 'musicality' },
			{ ...test('backing-piano-contour-integration'), revision: 'musicality' },
			{ ...test('backing-bossa-contour'), revision: 'musicality' },
			{ ...test('backing-bossa-contour-integration'), revision: 'musicality' }]
	};
	if (entry.id === 'P12' || entry.id === 'P13') return {
		...entry, status: 'implemented',
		assessment: entry.id === 'P12'
			? 'Musicality 0.5.0 develops selected keyboard ideas through varied four-bar phrase shapes, complementary answering cells, repetition, displacement and shortening, with short/held articulation and accent contrasts. Ordinary harmonic support and the existing attack budget remain intact.'
			: 'A remembered piano rhythm can return two bars later shifted by a beat or an eighth-note subdivision, retaining the complete cell when it fits.',
		remaining: 'Each later cell is admitted against its current bar, with a reason when withheld. One-use rolling Swing/Straight recall connects an accepted source to the adjacent phrase inside a solo section. Longer development, fixed recall parity, live solo motif imitation and listening acceptance remain pending.',
		scope: 'Coordinated Swing/Straight 4/4; the 0.5.0 listening policy adds varied four-bar development, alongside one-use adjacent-phrase recall in explicit rolling takes. Original practice generation is unchanged.',
		evidence: [...entry.evidence, ...pianoDevelopmentEvidence, ...pianoRecallEvidence, { ...source('backing-keyboard-development'), revision: 'musicality' }, { ...test('backing-keyboard-development'), revision: 'musicality' }]
	};
	if (entry.id === 'B2' || entry.id === 'B5') return {
		...entry, status: entry.id === 'B2' ? 'partial' : 'implemented',
		assessment: 'Explicit heads and returning heads use two-feel; solos walk. Selected two-bar head-to-solo transitions anticipate the declared arrival, and quiet final phrases can return to two. Fixed and rolling playback share the policy.',
		remaining: 'Harmonic changes may add attacks, and already committed launches retain their path. Density-led feel negotiation and human listening acceptance remain pending.',
		scope: 'Explicit coordinated Swing/Straight 4/4 forms. Original, metadata-free accompaniment and native Bossa/Ballad patterns retain their existing policies.',
		evidence: [...entry.evidence, ...structuralTextureEvidence]
	};
	if (entry.id === 'B59') return {
		...entry, status: 'implemented',
		assessment: 'Eligible final two-bar walking passages plan a bounded directional line into an actual following chorus, retaining the root octave selected by the existing register arc.',
		remaining: 'Requires two walking bars, aligned harmonic segment boundaries and a compatible role at the launch. Unsupported or conflicting opportunities keep the existing line and record why; the final declared loop ends without a further target. General long-wave walking and listening acceptance remain pending.',
		scope: 'Coordinated swing/straight 4/4 listening-lab preview with explicit consecutive chorus metadata and a following harmony. No forced two-feel change.',
		evidence: [...entry.evidence, ...bassDevelopmentEvidence, ...crossLoopEvidence]
	};
	if (['S11', 'S13', 'B16', 'B17'].includes(entry.id)) return {
		...entry,
		assessment: `${entry.assessment}${entry.id === 'S13' ? ' Ballad two-feel can outline a triad toward the next bass register (0.39.0).' : ''} Explicit rolling Swing/Straight can smooth the two free interior quarters into an existing one-note chromatic approach when the ordinary entry would leap more than five semitones. The downbeat, approach, next target and complete rhythmic footprint stay fixed.`,
		remaining: 'The walking connection requires complete bar-aligned four-beat segments. Safe ordinary lines, protected ensemble roles, accepted launches and two-note approaches retain their policies. General multi-bar contour, broader vocabulary and human listening acceptance remain pending.',
		scope: entry.id === 'S13' ? 'Coordinated Swing/Straight walking and selected 4/4 Ballad head phrases.' : 'Existing bass devices plus a narrow explicit Coordinated rolling Swing/Straight repair. Original, fixed, metadata-free, Bossa and Ballad paths remain unchanged.',
		evidence: [...entry.evidence, ...(entry.id === 'S13' ? [test('backing-ballad-outline')] : []),
			{ ...source('backing-bass-handoff'), revision: 'musicality' },
			{ ...source('backing-rolling-bass'), revision: 'musicality' },
			{ ...test('backing-bass-handoff'), revision: 'musicality' },
			{ ...test('backing-bass-handoff-contract'), revision: 'musicality' },
			{ ...test('backing-bass-handoff-integration'), revision: 'musicality' }]
	};
	if (entry.id === 'B28') return {
		...entry,
		assessment: 'Selected walking changes continue a preceding step through the new chord into an existing two-note approach. Eligible chorus launches also connect their harmonic changes.',
		remaining: 'The new cell covers one free quarter in a four-beat segment before an enclosure or double-chromatic approach. General scalar lines, other segment lengths and human listening acceptance remain pending.',
		scope: 'Explicit Coordinated Swing/Straight 4/4, fixed and rolling. Existing targets, approach pitches and pulse remain intact; intervening ornaments and protected ensemble roles withhold the cell. Original, metadata-free, Bossa and Ballad retain their previous behavior.',
		evidence: [...entry.evidence, ...bassDevelopmentEvidence,
			{ ...source('backing-bass-continuation'), revision: 'musicality' },
			{ ...test('backing-bass-continuation'), revision: 'musicality' },
			{ ...test('backing-bass-continuity-integration'), revision: 'musicality' }]
	};
	if (entry.id === 'D15') return {
		...entry, status: 'implemented',
		assessment: 'Coordinated mode uses the foot hi-hat sample on beats 2 and 4. Live playback and WAV bounce remove 40 ms of recorded pedal-mechanism lead-in before the chick, preserving the scheduled musical timing.',
		remaining: 'Human listening acceptance remains pending.', scope: 'Coordinated swing/straight listening-lab preview and existing ballad pedal time. Bossa retains stick hats; Original swing/straight retain their stick-hat voice.',
		evidence: [...entry.evidence, { ...source('backing-styles'), revision: FOUNDATION_REVISION }, { ...test('backing-ensemble'), revision: FOUNDATION_REVISION },
			{ ...source('backing-track'), revision: 'musicality' }, { ...test('backing-drum-samples'), revision: 'musicality' },
			{ kind: 'test', path: 'tests/e2e/backing-drum-timing.spec.ts', revision: 'musicality' }]
	};
	if (entry.id === 'D64') return {
		...entry,
		assessment: 'Coordinated mode reserves a preceding setup and a shared bass/drum arrival. Explicit Swing/Straight can admit one piano chord on the same tick when current silence and soloist priorities permit it.',
		remaining: 'Native Bossa/Ballad piano catches, multi-hit arrangement figures and human listening acceptance remain incomplete.',
		scope: 'Shared bass/drum arrivals in all four coordinated 4/4 styles; piano catches in explicit Swing/Straight only. Existing setup identity is preserved; qualified dense evidence, deliberate space and response recovery can withhold the piano.', evidence: [...entry.evidence, ...foundationEvidence,
			{ ...source('ensemble-plan'), revision: 'musicality' }, { ...source('backing-arrival'), revision: 'musicality' },
			{ ...test('backing-piano-arrivals'), revision: 'musicality' }, { ...test('backing-piano-arrival-integration'), revision: 'musicality' }]
	};
	if (entry.id === 'P55') return { ...entry, status: 'partial',
		assessment: 'In 0.40.0 a Swing pianist or organist can echo the placement of two independent drum strokes on the next written chord, while the drummer returns to timekeeping. A qualifying independent drum phrase can prompt a piano breath. Selected rolling Swing/Straight fallback chords in developing solo passages can instead become short replies with drummer commentary space. If that same drum motif returns in the following bar, the piano can leave one recovery bar. A separate native Ballad policy can move an existing whole pad to a late pad after one accepted late drum color, with unchanged current bass and drums.',
		remaining: 'The two-stroke echo needs a single harmony and room for both chord attacks during a Swing solo. Longer phrases and soloist imitation remain open. Fixed offline parity and human listening acceptance remain incomplete. Ballad replies require a late independent snare/crossstick, stable full-bar harmony, an existing whole pad and actual drummer space; slower-tempo benefit is unaccepted. Bossa currently has no qualifying optional commentary.',
		scope: 'Explicit-form Coordinated full-tune studio, blind comparison and rolling adaptive lab takes. Source hits must match accepted optional snare/cross-stick/kick events; timekeeping, setups and piano-derived drum answers do not trigger the response.',
		evidence: [...entry.evidence, ...reciprocalFeedbackEvidence,
			{ ...source('backing-piano-answer'), revision: 'musicality' },
			{ ...test('backing-piano-answer-integration'), revision: 'musicality' },
			{ ...test('backing-keyboard-drum-echo'), revision: 'musicality' },
			{ ...source('backing-piano-recovery'), revision: 'musicality' },
			{ ...test('backing-piano-recovery'), revision: 'musicality' },
			{ ...test('backing-piano-recovery-integration'), revision: 'musicality' },
			{ ...source('backing-ballad-reply'), revision: 'musicality' },
			{ ...test('backing-ballad-reply'), revision: 'musicality' },
			{ ...test('backing-ballad-native-reply-integration'), revision: 'musicality' }] };
	if (entry.id === 'P19') return { ...entry, status: 'partial',
		assessment: 'Qualified dense solo evidence requests third-and-seventh support for already-permitted selected rootless A/B chords on maj7/min7/7. Existing silence and attack budgets remain authoritative; the musician view requires matching emitted notes and dense evidence before describing an actual reduction.',
		remaining: 'Other families and qualities retain their existing shapes. Default studio takes contain no solo observations. Broader sparse comping, solo-register avoidance and human full-tune listening acceptance remain pending.',
		scope: 'Explicit-form Coordinated 4/4 in all four styles with qualified dense evidence; fixed and causal rolling generation. Original, metadata-free and no-observation events remain unchanged.',
		evidence: [...entry.evidence, ...rootlessTextureEvidence, { ...test('coordinated-dense-texture'), revision: 'musicality' }, { ...test('backing-dense-piano-support-integration'), revision: 'musicality' }] };
	if (entry.id === 'P21' || entry.id === 'P22') return { ...entry, status: 'partial',
		assessment: entry.id === 'P21'
			? 'Musicality 0.6.0 adds phrase-level open rootless voicings, with at least a fourteen-semitone span, alongside lighter and compact support. Answering rhythms can change the texture. Actual notes and spacing are shown in the musician view.'
			: 'Musicality 0.6.0 adds compact rootless voicings within an octave, contrasted with open shapes and light three-note support across phrases. The selected spacing admits candidates before the existing voice-leading ranking.',
		remaining: 'Eligible maj7/min7/7 rootless A/B; 0.7.0 extends compact/light color to Bossa and slower texture changes to Ballad while retaining more native families. Density and response constraints retain priority. Broader families, solo-register avoidance and human listening acceptance remain pending.',
		scope: 'New listening texture policy only; historical and Original event generation remain unchanged. Piano and organ share generated voicings; 0.7.0 separately captures instrument-specific articulation.',
		evidence: [...entry.evidence, ...causalVoicingEvidence, { ...source('backing-keyboard-texture'), revision: 'musicality' }, { ...test('backing-keyboard-texture'), revision: 'musicality' }]
	};
	if (entry.id === 'P20') return { ...entry, status: 'partial',
		assessment: 'Selected rootless A/B chords use third, seventh and ninth (or thirteenth for dominant B) as three-note support. Explicit heads/releases/endings request support; qualified non-dense active-solo evidence overrides fuller development. P19 covers the two-note request under qualified dense activity.',
		remaining: 'Altered, diminished, suspended and sixth chords retain their existing vocabulary. The 0.6.0 listening policy adds phrase-level light/compact/open rootless texture contrast. Broader harmonic language, native-style development and human listening acceptance remain pending.',
		scope: 'Explicit-form Coordinated 4/4 in all four styles, restricted to maj7/min7/7 and selected rootless A/B. Original and metadata-free generation remain unchanged.',
		evidence: [...entry.evidence, ...rootlessTextureEvidence] };
	if (entry.id === 'S35') return { ...entry, status: 'partial',
		assessment: 'The jazz-waltz amendment defines how to assess Swing in 3/4. 0.53.0 connects the keyboard voices over the changes. 0.52.0 adds displaced keyboard jabs to the walking lines introduced in 0.51.0. The 0.50.0 preview adds turn-taking to the 0.49.0 phrase shapes on a three-beat clock. All four styles now use shared 4/4 roles, silence budgets, phrase timing, causal adaptation and cross-loop planner memory. Native bossa clave/root–fifth and ballad pads/two-feel remain protected; straight uses motif development on even eighths.',
		remaining: 'Traditional/bebop/post-bop profiles, native bossa/ballad motif development and human listening acceptance remain incomplete.',
		scope: 'Coordinated 4/4 and fixed or rolling Swing for saved 3/4 charts. App-wide waltz phrasing awaits listening review.',
		evidence: [...entry.evidence, { ...test('backing-style-coordination'), revision: 'musicality' }, { ...source('backing-rolling'), revision: 'musicality' }] };
	if (!foundationAssessments[entry.id]) return entry;
	return {
		...entry, status: 'partial', assessment: foundationAssessments[entry.id],
		remaining: foundationRemaining[entry.id] ?? 'Broader vocabulary, general ensemble conflict resolution and human listening acceptance remain incomplete.',
		scope: 'Shared planning, timing and rolling adaptation: swing, straight, bossa nova and ballad in 4/4. Motif transformations and walking launches: swing/straight only. The released engine supplies normal playback: developed 4/4 orchestration and basic style-sensitive accompaniment in other valid meters. There is no legacy playback fallback. Human listening acceptance remains pending.',
		evidence: [
			...entry.evidence, ...foundationEvidence,
			...(entry.id === 'S12' ? [source('backing-rolling-bass'), test('backing-common-bass-pedal'), test('backing-ballad-outline')] : []),
			...(entry.id === 'S19' ? [source('backing-drum-phrases'), test('backing-quarter-pedal')] : []),
			...(['S3', 'S38', 'S39'].includes(entry.id) ? [source('backing-rhythm-memory'), test('backing-rhythm-memory'), test('backing-displaced-answer'), source('backing-melodic-handoff'), test('backing-melodic-handoff'),source('backing-keyboard-melodic-handoff'),test('backing-keyboard-melodic-handoff'),source('backing-native-melodic-handoff'),test('backing-native-melodic-handoff')] : []),
			...(['S25', 'S33', 'S38', 'S40', 'S41', 'S44', 'S46'].includes(entry.id) ? returningMelodyEvidence : []),
			...(['S15', 'S33', 'S44', 'S46'].includes(entry.id) ? bassSampleEvidence : []),
			...(['S8', 'S38', 'S44', 'S46'].includes(entry.id) ? causalVoicingEvidence : []),
			...(['S8', 'S33', 'S38', 'S44', 'S46'].includes(entry.id) ? rootlessTextureEvidence : []),
			...(['S10', 'S25', 'S26', 'S38', 'S40', 'S41', 'S44', 'S46'].includes(entry.id) ? reciprocalFeedbackEvidence : []),
			...(['S12', 'S18', 'S33', 'S38', 'S44', 'S46'].includes(entry.id) ? structuralTextureEvidence : []),
			{ ...test('backing-style-coordination'), revision: 'musicality' },
			...(['S2', 'S24', 'S44', 'S46'].includes(entry.id) ? formEvidence : []),
			...(['S24', 'S40'].includes(entry.id) ? terminalEvidence : []),
			...(entry.id === 'S24' ? [{ ...source('ensemble-plan'), revision: 'musicality' }, { ...test('backing-chorus-boundary-priority'), revision: 'musicality' }] : []),
			...(['S4', 'S32', 'S44'].includes(entry.id) ? phraseTimingEvidence : []),
			...(['S4', 'S32', 'S44'].includes(entry.id) ? [
				{ ...source('backing-piano-samples'), revision: 'musicality' },
				{ ...test('backing-piano-samples'), revision: 'musicality' },
				{ kind: 'test' as const, path: 'tests/e2e/backing-pitched-timing.diagnostic.ts', revision: 'musicality' }
			] : []),
			...(entry.id === 'S33' ? [{ kind: 'source' as const, path: 'documentation/contributing/backing-listening.md', revision: 'musicality' }] : []),
			...(['S3', 'S31', 'S33', 'S38', 'S44', 'S46'].includes(entry.id) ? [
				{ ...source('performance-energy'), revision: 'musicality' },
				{ ...source('ensemble-plan'), revision: 'musicality' },
				{ ...test('performance-energy'), revision: 'musicality' },
				{ ...test('performance-energy-waves'), revision: 'musicality' },
				{ ...test('backing-piano-presence'), revision: 'musicality' },
				{ ...test('backing-piano-steady'), revision: 'musicality' },
				{ ...test('backing-piano-accompaniment'), revision: 'musicality' },
				{ ...test('backing-performance-arc'), revision: 'musicality' },
				{ kind: 'source' as const, path: 'src/lib/components/musicality/ListeningArc.svelte', revision: 'musicality' },
				{ kind: 'source' as const, path: 'src/lib/musicality/listening-arc.ts', revision: 'musicality' },
				{ kind: 'test' as const, path: 'tests/unit/musicality/listening-arc.test.ts', revision: 'musicality' },
				{ kind: 'test' as const, path: 'tests/e2e/musicality-performance-arc.spec.ts', revision: 'musicality' },
				{ kind: 'test' as const, path: 'tests/e2e/musicality-listening-lifecycle.spec.ts', revision: 'musicality' }
			] : []),
			...(['S2', 'S38', 'S41', 'S44', 'S46'].includes(entry.id) ? [...checkpointEvidence, { ...test('backing-rolling-snapshot-contract'), revision: 'musicality' }] : []),
			...(['S27', 'S28', 'S44', 'S46'].includes(entry.id) ? scriptedEvidence : []),
			...(entry.id === 'S16' ? bassDevelopmentEvidence : []),
			...(['S39', 'S40'].includes(entry.id) ? pianoDevelopmentEvidence : []),
			...(['S38', 'S44', 'S46'].includes(entry.id) ? developmentEvidence : []),
			...(['S38', 'S39', 'S44', 'S46'].includes(entry.id) ? pianoRecallEvidence : []),
			...(['S17', 'S18', 'S20', 'S22', 'S23', 'S25', 'S38', 'S39', 'S42', 'S44', 'S46'].includes(entry.id) ? drumDevelopmentEvidence : []),
			...(['S2', 'S10', 'S16', 'S17', 'S25', 'S27', 'S28', 'S44', 'S46'].includes(entry.id) ? observationEvidence : []),
			...(['S2', 'S10', 'S16', 'S17', 'S25', 'S27', 'S28', 'S38', 'S40', 'S41', 'S44', 'S46'].includes(entry.id) ? [...rollingEvidence, ...crossLoopEvidence] : []),
			...(['S3', 'S10', 'S39'].includes(entry.id) ? [source('backing-piano-answer'), test('backing-keyboard-drum-echo')] : []),
			...(entry.id === 'S18' ? [source('backing-drum-phrases'), test('backing-three-over-four'), test('backing-extended-fill')] : []),
			...(entry.id === 'S41' ? [source('backing-meter'), test('backing-meter')] : []),
			...(entry.id === 'S40' ? [{ ...test('backing-ensemble-release'), revision: PIANO_BASS_DEVELOPMENT_REVISION }] : [])
		]
	};
});

/** Join the untouched specification to the separately reviewed evidence ledger. */
export function buildMusicalityRequirements(markdown: string): MusicalityRequirement[] {
	validateMusicalityManifest(markdown, MUSICALITY_AUDIT);
	const byId = new Map(MUSICALITY_AUDIT.map((entry) => [entry.id, entry]));
	return parseMusicalitySpec(markdown).map((entry) => ({ ...entry, ...byId.get(entry.id)! }));
}

/** Pin evidence links so later source movement cannot silently rewrite this audit. */
export function musicalityEvidenceUrl(evidence: MusicalityEvidence): string {
	const revision = evidence.revision === 'musicality' ? CURRENT_MUSICALITY_RELEASE.engineRevision : evidence.revision ?? MUSICALITY_AUDIT_REVISION;
	return `https://github.com/avitus/mankunku/blob/${revision}/${evidence.path}${evidence.line ? `#L${evidence.line}` : ''}`;
}
