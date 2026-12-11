import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import {
	RHYTHM_LISTENING_BAND, RHYTHM_SOLO_SETUPS, SETUP_SOLO_BARS, SETUP_SOLO_CHORUSES, SETUP_SOLO_RECIPE
} from '$lib/musicality/scenarios/rhythm-solo-setups';
import { createDrySoloReader } from '$lib/musicality/drum-space-trial';
import { FOLLOW_SOLOS, placeSolo, SOLO_FOLLOW_INPUT_GAIN } from '$lib/musicality/solo-follow-trial';
import { latestListeningGuide, listeningGuides } from '$lib/musicality/listening-cues';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { SOLO_SETUP_POLICY, type SoloFeature } from '$lib/audio/ensemble-plan';
import { SIZED_SETUPS } from '$lib/audio/backing-drum-phrases';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { fractionToFloat } from '$lib/music/intervals';

const session = buildListeningTuneSession({ tuneId: RHYTHM_LISTENING_BAND.id });
const { phrase, bars } = session;
const { tempo, swing, seed } = SETUP_SOLO_RECIPE;
const barSeconds = 240 / tempo;
const soloStart = phrase.performanceForm.choruses.find(pass => pass.role === 'solo')!.startBar;
const wav = readFileSync('static/musicality/rhythm-solo-setups/tenor.wav');
const rate = wav.readUInt32LE(24);
const stem = Float32Array.from(new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2), n => n / 32768);
const microphone = stem.map(sample => sample * SOLO_FOLLOW_INPUT_GAIN);
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * The player's loop. Each bar is committed just before it sounds. By then the
 * listener has finished every earlier bar but the one still sounding, and has
 * an early reading of that one when the sax is playing in it.
 */
/** How many bars the last `hear` read while they were still sounding. */
let earlyReadings = 0;
async function hear(lead = 0.45): Promise<SoloFeature[][]> {
	earlyReadings = 0;
	const reader = await createDrySoloReader(placeSolo(microphone, rate, tempo, soloStart), rate, 'solo-setups', bars.length, tempo);
	const inSolo = (bar: number) => bar >= soloStart && bar < soloStart + SETUP_SOLO_BARS;
	const features: SoloFeature[] = [];
	const schedule: SoloFeature[][] = [];
	let delivered = 0;
	for (let i = 0; i < bars.length; i++) {
		const now = Math.max(0, i * barSeconds - lead);
		reader.advance(now);
		const windows = reader.windows();
		while (delivered < windows.length) {
			const window = windows[delivered++];
			if (inSolo(window.barIndex) && window.feature) features.push(window.feature);
		}
		const early = reader.preview(now);
		if (early && inSolo(early.barIndex)) { earlyReadings++; features.push(early.feature!); }
		schedule.push([...features]);
	}
	return schedule;
}

/** Both bands are the released band. `marks: false` gives the band as it was before 0.48.0. */
function take(schedule?: SoloFeature[][], marks = true): RollingBackingBar[] {
	const definition = createRollingBacking(phrase.harmony, BACKING_STYLES.swing, {
		phraseId: phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing,
		sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
	}, { ...releasedBackingOptions('piano', seed), ...(marks ? {} : { sectionMarks: undefined }) });
	let checkpoint: RollingBackingCheckpoint | undefined;
	return bars.map((_, i) => {
		const bar = schedule ? advanceRollingBacking(definition, checkpoint, schedule[i]) : advanceRollingBacking(definition, checkpoint);
		checkpoint = bar.checkpoint;
		return bar;
	});
}

/** One-based performance bars throughout, as the listening desk numbers them. */
const at = (played: readonly RollingBackingBar[], bar: number) => played[bar - 1];
const drums = (played: readonly RollingBackingBar[], bar: number) => at(played, bar).ensemblePlan.bars[0].drums;
const beatOf = (bar: RollingBackingBar, event: RollingBackingBar['drumEvents'][number]) => (parseInt(event.time, 10) - bar.startTick) / 192;
const setUp = (played: readonly RollingBackingBar[], bar: number) => at(played, bar).drumEvents.filter(event => event.role === 'commentary');
const crashOnOne = (played: readonly RollingBackingBar[], bar: number) =>
	at(played, bar).drumEvents.some(event => event.drum === 'crash' && beatOf(at(played, bar), event) < 0.25);
const notes = (bar: RollingBackingBar) => JSON.stringify([bar.bassEvents, bar.compEvents, bar.drumEvents]);

describe('the written solo', () => {
	const attacks = SETUP_SOLO_CHORUSES.map(chorus => {
		const count = new Array<number>(32).fill(0);
		for (const note of chorus) count[Math.floor(fractionToFloat(note.offset))]++;
		return count;
	});
	const loudness = (chorus: number, from: number, to: number) => mean(SETUP_SOLO_CHORUSES[chorus]
		.filter(note => fractionToFloat(note.offset) >= from - 1 && fractionToFloat(note.offset) < to).map(note => note.velocity!));

	it('is two choruses with at most five attacks in a bar, so the dense-line rule stays out of the comparison', () => {
		expect(SETUP_SOLO_CHORUSES).toHaveLength(2);
		for (const [index, chorus] of SETUP_SOLO_CHORUSES.entries()) {
			expect(Math.max(...attacks[index])).toBeLessThanOrEqual(5);
			const sorted = [...chorus].sort((a, b) => fractionToFloat(a.offset) - fractionToFloat(b.offset));
			for (let i = 1; i < sorted.length; i++) {
				expect(fractionToFloat(sorted[i - 1].offset) + fractionToFloat(sorted[i - 1].duration)).toBeLessThanOrEqual(fractionToFloat(sorted[i].offset) + 1e-9);
			}
			expect(fractionToFloat(sorted.at(-1)!.offset) + fractionToFloat(sorted.at(-1)!.duration)).toBeLessThanOrEqual(32);
		}
	});

	it('arrives at each new section in a different way', () => {
		// Chorus 1: drives into the bridge, fades out of it, then stops.
		expect(loudness(0, 15, 16)).toBeGreaterThan(loudness(0, 1, 8) + 30);
		expect(loudness(0, 23, 24)).toBeLessThan(loudness(0, 1, 8) - 10);
		expect(attacks[0].slice(29)).toEqual([0, 0, 0]);
		// The last phrase ends by beat three of its bar, so its tail dies before the rest begins.
		const last = SETUP_SOLO_CHORUSES[0].at(-1)!;
		expect(fractionToFloat(last.offset) + fractionToFloat(last.duration)).toBeLessThanOrEqual(28.5);
		// Chorus 2: drives into the bridge, harder into the last A, and winds down into the head.
		expect(loudness(1, 15, 16)).toBeGreaterThan(loudness(1, 1, 8) + 25);
		expect(loudness(1, 23, 24)).toBeGreaterThan(loudness(1, 15, 16) + 10);
		expect(loudness(1, 31, 32)).toBeLessThan(loudness(1, 1, 8) - 10);
	});
});

describe('the whole performance', () => {
	it('is the head, two solo choruses and the head again, in four eight-bar sections each', () => {
		expect(bars).toHaveLength(128);
		expect(bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(32) + 'solo'.repeat(64) + 'head'.repeat(32));
		expect(soloStart).toBe(32);
		expect(bars.filter(bar => bar.context.isSectionFinalBar).map(bar => bar.barNumber)).toEqual(Array.from({ length: 16 }, (_, i) => i * 8 + 8));
		expect(session.performedScore!.sections.map(section => section.label)).toEqual(
			['Head in', 'Solo 1', 'Solo 2', 'Head out'].flatMap(pass => ['A', 'A', 'B', 'A'].map(section => `${pass} · ${section}`)));
	});

	it('has the sax play only the solo choruses, where the recording is', () => {
		expect(phrase.notes).toHaveLength(SETUP_SOLO_CHORUSES.flat().length);
		expect(phrase.notes.every(note => { const bar = fractionToFloat(note.offset); return bar >= 32 && bar < 96; })).toBe(true);
		expect(FOLLOW_SOLOS['soloist-setups']).toEqual({ chart: 'rhythm-solo-setups', tempo, bars: SETUP_SOLO_BARS });
		expect(stem.length / rate).toBeGreaterThan(SETUP_SOLO_BARS * barSeconds - 1);
		expect(stem.length / rate).toBeLessThan(SETUP_SOLO_BARS * barSeconds + 2);
	});

	it('renders the recording from the solo alone', () => {
		const solo = buildListeningTuneSession({ tuneId: RHYTHM_SOLO_SETUPS.id });
		expect(solo.bars).toHaveLength(SETUP_SOLO_BARS);
		expect(solo.bars.every(bar => bar.context.role === 'solo')).toBe(true);
		expect(solo.phrase.notes).toHaveLength(SETUP_SOLO_CHORUSES.flat().length);
	});

	it('refuses another key or solo count, because the recording is fixed', () => {
		expect(() => buildListeningTuneSession({ tuneId: RHYTHM_LISTENING_BAND.id, key: 'C' })).toThrow(/recorded two-chorus solo in Bb/);
		expect(() => buildListeningTuneSession({ tuneId: RHYTHM_LISTENING_BAND.id, soloChoruses: 1 })).toThrow(/recorded/);
	});

	it('is a guide the desk still offers, with a cue on the last bar of every section', () => {
		// A later guide is the one the desk opens first.
		expect(latestListeningGuide).not.toBe('soloist-setups');
		const cues = listeningGuides['soloist-setups'];
		for (const cue of cues) {
			expect(cue.first).toBeGreaterThanOrEqual(1);
			expect(cue.last).toBeLessThanOrEqual(128);
			expect(cue.note.length).toBeLessThanOrEqual(15);
		}
		for (let bar = 8; bar < 128; bar += 8) expect(cues.some(cue => cue.first === bar), `bar ${bar}`).toBe(true);
	});
});

describe('the drummer sets up each new section as hard as the sax is playing', () => {
	let schedule: SoloFeature[][];
	let following: RollingBackingBar[];
	let released: RollingBackingBar[];
	let before: RollingBackingBar[];
	let early = 0;
	/** What the band knew of the sax when it committed a bar. */
	const known = (bar: number) => schedule[bar - 1].filter(feature => feature.barIndex === bar - 1).at(-1);
	beforeAll(async () => {
		schedule = await hear();
		early = earlyReadings;
		following = take(schedule);
		released = take();
		before = take(undefined, false);
	}, 120_000);

	it('hears how hard the sax is playing as each section ends', () => {
		for (const bar of [48, 80, 88]) expect(known(bar)!.intensity).toBeGreaterThanOrEqual(SOLO_SETUP_POLICY.fullFrom);
		for (const bar of [56, 96]) expect(known(bar)!.intensity).toBeLessThan(SOLO_SETUP_POLICY.pickupBelow);
		// In bar 64 the last thing heard is a bar of silence.
		expect(known(64)!.restBeats).toBeGreaterThanOrEqual(SOLO_SETUP_POLICY.withholdRestBeats);
		expect(known(64)!.noteDensity).toBe(0);
		// Most solo bars are also read while they sound, which is what reaches the very next bar.
		expect(early).toBeGreaterThanOrEqual(50);
	});

	it('plays a half-bar fill and a crash on one where the sax drives into a section', () => {
		for (const bar of [48, 80, 88]) {
			expect(drums(following, bar)).toMatchObject({ allowFill: true, fillSize: 'full' });
			const fill = setUp(following, bar);
			expect(fill).toHaveLength(SIZED_SETUPS.full.length);
			expect(fill.every(event => beatOf(at(following, bar), event) >= 2)).toBe(true);
			expect(fill.at(-1)!.drum).toBe('kick');
			expect(crashOnOne(following, bar + 1)).toBe(true);
			expect(at(following, bar).ensemblePlan.trace[0].reasons).toContain('arrival:soloist_driving');
		}
	});

	it('plays two soft taps and no crash where the sax fades out of the bridge', () => {
		expect(drums(following, 56)).toMatchObject({ allowFill: true, fillSize: 'pickup' });
		const taps = setUp(following, 56);
		expect(taps).toHaveLength(SIZED_SETUPS.pickup.length);
		// The band's phrasing answers the snare with the foot, and its shared feel may place a stroke a few ticks early.
		expect(taps.map(event => event.drum)).toEqual(['snare', 'kick']);
		expect(taps.every(event => beatOf(at(following, 56), event) >= 2.9)).toBe(true);
		expect(Math.max(...taps.map(event => event.velocity))).toBeLessThan(Math.min(...[48, 80, 88].map(bar => Math.max(...setUp(following, bar).map(event => event.velocity)))));
		expect(crashOnOne(following, 57)).toBe(false);
	});

	it('gives only the two soft taps of the mark, and no crash, where the sax has stopped or is winding down', () => {
		expect(drums(following, 64).allowFill).toBe(false);
		expect(at(following, 64).ensemblePlan.trace[0].reasons).toContain('setup:soloist_stopped');
		expect(drums(following, 96).allowFill).toBe(false);
		for (const bar of [64, 96]) {
			const taps = setUp(following, bar);
			expect(taps.map(event => event.drum)).toEqual(['snare', 'snare']);
			expect(taps.every(event => beatOf(at(following, bar), event) >= 2.9)).toBe(true);
			expect(Math.max(...taps.map(event => event.velocity))).toBeLessThan(0.3);
			expect(crashOnOne(following, bar + 1)).toBe(false);
		}
	});

	it('marks every one of the fifteen transitions in the form in both bands, where the band before 0.48.0 left eleven plain', () => {
		/** Strokes that announce the bar line: anything but timekeeping in the second half of the bar. */
		const announced = (played: readonly RollingBackingBar[], bar: number) =>
			setUp(played, bar).filter(event => beatOf(at(played, bar), event) >= 1.9).length > 0;
		const transitions = Array.from({ length: 15 }, (_, i) => i * 8 + 8);
		expect(transitions.filter(bar => announced(following, bar))).toEqual(transitions);
		expect(transitions.filter(bar => announced(released, bar))).toEqual(transitions);
		expect(transitions.filter(bar => !announced(before, bar))).toEqual([8, 16, 32, 48, 56, 64, 72, 80, 96, 104, 120]);
		// The tune's last bar leads nowhere.
		for (const played of [following, released]) {
			expect(at(played, 128).drumEvents.map(event => `${event.drum}@${event.time}`)).toEqual(at(before, 128).drumEvents.map(event => `${event.drum}@${event.time}`));
		}
	});

	it('differs from the released band, which reads only the form', () => {
		// Under the two hardest drives into the bridge the released band plays only the two soft taps, and no crash.
		for (const bar of [48, 80]) {
			expect(drums(released, bar).allowFill).toBe(false);
			expect(setUp(released, bar).map(event => event.drum)).toEqual(['snare', 'snare']);
			expect(setUp(released, bar).every(event => beatOf(at(released, bar), event) >= 2.9)).toBe(true);
			expect(Math.max(...setUp(released, bar).map(event => event.velocity))).toBeLessThan(0.35);
			expect(at(released, bar).ensembleDevelopment.drumPhrases[0].sectionMark).toBe(true);
			expect(at(following, bar).ensembleDevelopment.drumPhrases[0].sectionMark).toBeUndefined();
			expect(crashOnOne(released, bar + 1)).toBe(false);
		}
		// It plays a figure under the sax's last quiet notes, where the following band stays out.
		expect(drums(released, 60).allowFill).toBe(true);
		expect(drums(following, 60).allowFill).toBe(false);
		// Neither band is given a size by the form.
		expect(released.every(bar => bar.ensemblePlan.bars[0].drums.fillSize === undefined)).toBe(true);
	});

	it('plays the head in exactly as the released band does', () => {
		for (let bar = 1; bar <= 32; bar++) expect(notes(at(following, bar)), `bar ${bar}`).toBe(notes(at(released, bar)));
		// The marks are all the release changed in the head: two snare strokes in bars 8, 16 and 32.
		for (let bar = 1; bar <= 32; bar++) {
			if (![8, 16, 32].includes(bar)) { expect(notes(at(released, bar))).toBe(notes(at(before, bar))); continue; }
			expect(JSON.stringify([at(released, bar).bassEvents, at(released, bar).compEvents])).toBe(JSON.stringify([at(before, bar).bassEvents, at(before, bar).compEvents]));
			const added = at(released, bar).drumEvents.filter(event => !at(before, bar).drumEvents.some(other => other.drum === event.drum && other.time === event.time));
			expect(added.map(event => [event.drum, event.role])).toEqual([['snare', 'commentary'], ['snare', 'commentary']]);
			expect(at(released, bar).drumEvents).toHaveLength(at(before, bar).drumEvents.length + 2);
		}
		// Sizes are chosen only while the sax solos.
		for (const bar of following) {
			if (bar.fromBar < 32 || bar.fromBar >= 96) expect(bar.ensemblePlan.bars[0].drums.fillSize).toBeUndefined();
		}
	});

	it('makes the same choices when the band commits each bar a little earlier or later', async () => {
		const choices = (played: readonly RollingBackingBar[]) => played.map(bar => {
			const plan = bar.ensemblePlan.bars[0];
			return [plan.drums.allowFill, plan.drums.fillSize ?? null, plan.setupFor !== undefined];
		});
		for (const lead of [0.3, 0.6]) {
			const heard = await hear(lead);
			const key = (bar: number) => heard[bar - 1].filter(feature => feature.barIndex === bar - 1).at(-1)!.intensity!;
			for (const bar of [48, 80, 88]) expect(key(bar)).toBeGreaterThanOrEqual(SOLO_SETUP_POLICY.fullFrom + 0.05);
			for (const bar of [56, 96]) expect(key(bar)).toBeLessThan(SOLO_SETUP_POLICY.pickupBelow - 0.1);
			expect(choices(take(heard))).toEqual(choices(following));
		}
	}, 120_000);

	it('marks on the desk the bars where each of these happens', () => {
		const first = (note: string) => listeningGuides['soloist-setups'].filter(cue => cue.note === note).map(cue => cue.first);
		expect(first('Half-bar fill')).toEqual([48, 80]);
		expect(first('Fill again')).toEqual([88]);
		expect(first('Crash')).toEqual([49, 81, 89]);
		expect(first('Two soft taps')).toEqual([8, 16, 32, 56, 64, 72, 96, 104, 120]);
		expect(first('Fill and crash')).toEqual([24, 40]);
	});
});
