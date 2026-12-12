import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { FLY_KEYS_ANSWER, FLY_LISTENING_BAND, KEYS_ANSWER_BARS, KEYS_ANSWER_CHORUSES, KEYS_ANSWER_DENSE_BARS, KEYS_ANSWER_PHRASE_ENDS, KEYS_ANSWER_RECIPE } from '$lib/musicality/scenarios/fly-keys-answer';
import { answerTop, SOLOIST_ANSWER_POLICY } from '$lib/audio/backing-keyboard-soloist-answer';
import { resolveCoordinatedVoicing } from '$lib/audio/coordinated-voicing';
import { fractionToFloat } from '$lib/music/intervals';
import { createDrySoloReader } from '$lib/musicality/drum-space-trial';
import { FOLLOW_SOLOS, placeSolo, SOLO_FOLLOW_INPUT_GAIN } from '$lib/musicality/solo-follow-trial';
import { latestListeningGuide, listeningGuides } from '$lib/musicality/listening-cues';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import type { SoloFeature } from '$lib/audio/ensemble-plan';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { describeMusicianDecisions } from '$lib/musicality/musician-decisions';

const { phrase, bars } = buildListeningTuneSession({ tuneId: FLY_LISTENING_BAND.id });
const { tempo, swing } = KEYS_ANSWER_RECIPE;
const barSeconds = 240 / tempo;
const soloStart = phrase.performanceForm.choruses.find(pass => pass.role === 'solo')!.startBar;
const wav = readFileSync('static/musicality/fly-keys-answer/tenor.wav');
const rate = wav.readUInt32LE(24);
const stem = Float32Array.from(new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2), n => n / 32768);
const microphone = stem.map(sample => sample * SOLO_FOLLOW_INPUT_GAIN);

// Each pass analyses the full recorded solo on the CI worker.
const soloAnalysisTimeout = 60_000;

async function hear(lead = 0.45, releases = true): Promise<SoloFeature[][]> {
	const reader = await createDrySoloReader(placeSolo(microphone, rate, tempo, soloStart), rate, 'keys-answer', bars.length, tempo, releases);
	const inSolo = (bar: number) => bar >= soloStart && bar < soloStart + KEYS_ANSWER_BARS;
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
		if (early && inSolo(early.barIndex)) features.push(early.feature!);
		schedule.push([...features]);
	}
	return schedule;
}
function take(seed: number, schedule?: SoloFeature[][], keys = true): RollingBackingBar[] {
	const definition = createRollingBacking(phrase.harmony, BACKING_STYLES.swing, {
		phraseId: phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing,
		sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
	}, { ...releasedBackingOptions('piano', seed), ...(keys ? { soloistKeys: true as const } : {}) });
	let checkpoint: RollingBackingCheckpoint | undefined;
	return bars.map((_, i) => {
		const bar = schedule ? advanceRollingBacking(definition, checkpoint, schedule[i]) : advanceRollingBacking(definition, checkpoint);
		checkpoint = bar.checkpoint;
		return bar;
	});
}

const beats = (value: readonly [number, number]) => fractionToFloat([value[0], value[1]]) * 4;
/** The chord sounding on beat one of a one-based bar of the chorus. */
const chordAt = (bar: number) => phrase.harmony.find(segment => beats(segment.startOffset) <= (bar - 1) * 4 && beats(segment.startOffset) + beats(segment.duration) > (bar - 1) * 4)!.chord;
const inBar = (chorus: number, bar: number) => KEYS_ANSWER_CHORUSES[chorus].filter(note => Math.floor(fractionToFloat(note.offset)) === bar - 1)
	.sort((a, b) => fractionToFloat(a.offset) - fractionToFloat(b.offset));

describe('the written solo', () => {
	it('is two choruses, with five attacks in a bar at most outside the one dense passage', () => {
		expect(KEYS_ANSWER_CHORUSES).toHaveLength(2);
		for (const [chorus, written] of KEYS_ANSWER_CHORUSES.entries()) {
			const sorted = [...written].sort((a, b) => fractionToFloat(a.offset) - fractionToFloat(b.offset));
			for (let i = 1; i < sorted.length; i++) {
				expect(fractionToFloat(sorted[i - 1].offset) + fractionToFloat(sorted[i - 1].duration)).toBeLessThanOrEqual(fractionToFloat(sorted[i].offset) + 1e-9);
			}
			expect(fractionToFloat(sorted.at(-1)!.offset) + fractionToFloat(sorted.at(-1)!.duration)).toBeLessThanOrEqual(32);
			for (let bar = 1; bar <= 32; bar++) {
				const dense = chorus === 1 && (KEYS_ANSWER_DENSE_BARS as readonly number[]).includes(bar);
				expect(inBar(chorus, bar).length, `chorus ${chorus + 1} bar ${bar}`).toBe(dense ? 8 : Math.min(5, inBar(chorus, bar).length));
			}
		}
	});

	it('ends each phrase on a one-beat note that stops by beat three, and breathes until beat four of the next bar', () => {
		expect(KEYS_ANSWER_PHRASE_ENDS.map(ends => ends.length)).toEqual([7, 7]);
		for (const [chorus, ends] of KEYS_ANSWER_PHRASE_ENDS.entries()) for (const bar of ends) {
			const last = inBar(chorus, bar).at(-1)!;
			const stops = (fractionToFloat(last.offset) + fractionToFloat(last.duration) - (bar - 1)) * 4;
			expect(stops, `chorus ${chorus + 1} bar ${bar}`).toBeLessThanOrEqual(2);
			expect(fractionToFloat(last.duration) * 4).toBeLessThanOrEqual(1);
			// Half a beat of sound at least, or the band has nothing to hear in the bar.
			expect(inBar(chorus, bar).reduce((sum, note) => sum + fractionToFloat(note.duration) * 4, 0)).toBeGreaterThanOrEqual(1);
			const next = inBar(chorus, bar + 1);
			expect(next.length).toBeGreaterThan(0);
			expect((fractionToFloat(next[0].offset) - bar) * 4).toBeGreaterThanOrEqual(3);
			// No answer is possible in the last bar of a section, so no phrase ends in the bar before one.
			expect((bar + 1) % 16).not.toBe(0);
		}
	});

	it('ends every phrase but one on a note the next bar\'s chord holds', () => {
		const outside: string[] = [];
		for (const [chorus, ends] of KEYS_ANSWER_PHRASE_ENDS.entries()) for (const bar of ends) {
			const last = inBar(chorus, bar).at(-1)!.pitch!;
			const chord = chordAt(bar + 1);
			const held = (['rootless-a', 'rootless-b', 'drop2', 'shell'] as const).some(family => {
				try { return resolveCoordinatedVoicing({ chord, family, registerMidi: 62, soloistTop: answerTop(last) }).notes.at(-1)! % 12 === last % 12; } catch { return false; }
			});
			if (!held) outside.push(`${chorus + 1}:${bar}`);
		}
		expect(outside).toEqual(['1:7']);
	});
});

describe('the piano-answer listening guide', () => {
	const { seed } = KEYS_ANSWER_RECIPE;
	const cues = listeningGuides['keys-answer'];
	const cued = (note: string | RegExp) => cues.filter(cue => typeof note === 'string' ? cue.note === note : note.test(cue.note));
	/** One-based performed bars in which a phrase ends, with the written last note. */
	const ends = KEYS_ANSWER_PHRASE_ENDS.flatMap((bars, chorus) => bars.map(bar => ({ bar: soloStart + chorus * 32 + bar, pitch: inBar(chorus, bar).at(-1)!.pitch! })));
	const answerBars = (played: readonly RollingBackingBar[]) => played.flatMap((bar, i) => bar.compEvents.some(event => event.soloistAnswer) ? [i + 1] : []);
	const run = KEYS_ANSWER_DENSE_BARS.map(bar => soloStart + 32 + bar);
	let schedule: SoloFeature[][], answering: RollingBackingBar[], before: RollingBackingBar[];
	beforeAll(async () => {
		schedule = await hear();
		answering = take(seed, schedule);
		before = take(seed, schedule, false);
	}, soloAnalysisTimeout);

	it('is the guide the desk opens first: Fly Me to the Moon with the recorded solo after the head', () => {
		expect(latestListeningGuide).toBe('keys-answer');
		expect(bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(32) + 'solo'.repeat(64) + 'head'.repeat(32));
		expect(soloStart).toBe(32);
		expect(FOLLOW_SOLOS['keys-answer']).toEqual({ chart: 'fly-keys-answer', tempo, bars: KEYS_ANSWER_BARS, releases: true });
		expect(stem.length / rate).toBeGreaterThan(KEYS_ANSWER_BARS * barSeconds - 1);
		expect(stem.length / rate).toBeLessThan(KEYS_ANSWER_BARS * barSeconds + 2);
		expect(phrase.notes).toHaveLength(KEYS_ANSWER_CHORUSES.flat().length);
		expect(phrase.notes.every(note => { const bar = fractionToFloat(note.offset); return bar >= 32 && bar < 96; })).toBe(true);
		const solo = buildListeningTuneSession({ tuneId: FLY_KEYS_ANSWER.id });
		expect(solo.bars).toHaveLength(KEYS_ANSWER_BARS);
		expect(solo.bars.every(bar => bar.context.role === 'solo')).toBe(true);
		expect(solo.phrase.notes).toHaveLength(KEYS_ANSWER_CHORUSES.flat().length);
	});

	it.each([0.45, 0.41])('hears all fourteen phrase ends on their written notes when the band commits %f s ahead', async lead => {
		const pass = lead === 0.45 ? schedule : await hear(lead);
		const heard = pass.at(-1)!.filter(feature => feature.release);
		expect(heard.map(feature => [feature.observedAtBar + 1, feature.release!.midi])).toEqual(ends.map(end => [end.bar, end.pitch]));
		for (const feature of heard) {
			// The note is written to stop on beat three. The recording rings a little past it.
			expect(feature.release!.beat).toBeGreaterThan(2);
			expect(feature.release!.beat).toBeLessThan(2.6);
			expect(feature.barIndex).toBe(feature.observedAtBar + 1);
			expect(feature.restBeats).toBeLessThan(1);
		}
		// The same breaths are answered either way.
		expect(answerBars(take(seed, pass))).toEqual(answerBars(answering));
	}, soloAnalysisTimeout);

	it('hears no phrase end when the reader is not asked for them, and then the piano answers nothing', async () => {
		const plain = await hear(0.45, false);
		expect(plain.at(-1)!.some(feature => feature.release)).toBe(false);
		expect(answerBars(take(seed, plain))).toEqual([]);
	}, soloAnalysisTimeout);

	it('answers five of the fourteen breaths, in the bars the guide cues, with the sax\'s note on top', () => {
		expect(answerBars(answering)).toEqual([40, 54, 62, 82, 89]);
		expect(cued('Piano answers').map(cue => cue.first)).toEqual(answerBars(answering));
		expect(cued('Piano answers').every(cue => cue.last === cue.first)).toBe(true);
		const letters: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
		for (const bar of answerBars(answering)) {
			const end = ends.find(entry => entry.bar === bar - 1)!;
			const chords = answering[bar - 1].compEvents.filter(event => event.soloistAnswer);
			const mark = chords[0].soloistAnswer!;
			expect(mark).toMatchObject({ fromBar: bar - 2, heardMidi: end.pitch });
			for (const chord of chords) {
				expect(chord.notes.at(-1)).toBe(mark.topMidi);
				expect(chord.notes.length).toBeGreaterThanOrEqual(3);
				expect(chord.absBeat - (bar - 1) * 4).toBeLessThan(SOLOIST_ANSWER_POLICY.windowBeats);
			}
			// The sax is silent until beat four of the bar, so the answer sounds alone.
			expect((fractionToFloat(inBar(Math.floor((bar - 1 - soloStart) / 32), (bar - 1 - soloStart) % 32 + 1)[0].offset) % 1) * 4).toBeGreaterThanOrEqual(3);
			// The cue on the bar before names the note the sax ended on.
			const cue = cues.find(entry => entry.first === bar - 1)!;
			const named = /^Sax ends on ([A-G])(♭?)$/.exec(cue.note)!;
			expect((letters[named[1]] + (named[2] ? 11 : 0)) % 12).toBe(end.pitch % 12);
		}
		// Bar 39 ends on G sharp. A minor does not hold it, and the piano takes the G below.
		expect(answering[39].compEvents.find(event => event.soloistAnswer)!.soloistAnswer).toMatchObject({ heardMidi: 68, topMidi: 67, exact: false });
		for (const bar of [54, 62, 82, 89]) {
			const mark = answering[bar - 1].compEvents.find(event => event.soloistAnswer)!.soloistAnswer!;
			expect(mark.exact).toBe(true);
			expect(mark.topMidi % 12).toBe(mark.heardMidi % 12);
		}
		// Two chords in bars 40, 54 and 62, one in bars 82 and 89.
		expect(answerBars(answering).map(bar => answering[bar - 1].compEvents.filter(event => event.soloistAnswer).length)).toEqual([2, 2, 2, 1, 1]);
		// No two breaths in a row.
		const order = ends.map(end => end.bar + 1);
		const places = answerBars(answering).map(bar => order.indexOf(bar));
		for (let i = 1; i < places.length; i++) expect(places[i] - places[i - 1]).toBeGreaterThan(1);
	});

	it('keeps one soft two-note chord a bar under the run, where the 0.48.0 piano stops', () => {
		expect(run).toEqual([76, 77, 78, 79, 80]);
		expect(cued('Sax run begins').map(cue => cue.first)).toEqual([76]);
		expect(cued('One soft chord').map(cue => [cue.first, cue.last])).toEqual([[77, 80]]);
		// The band answers a bar behind, so the light chords run from bar 77 to bar 81, where the run lands.
		const velocities: number[] = [];
		for (const bar of [77, 78, 79, 80, 81]) {
			const chords = answering[bar - 1].compEvents;
			expect(chords, `bar ${bar}`).toHaveLength(1);
			expect(chords[0].notes).toHaveLength(2);
			expect(chords[0].absBeat).toBe((bar - 1) * 4);
			expect(answering[bar - 1].ensemblePlan.bars[0].piano).toMatchObject({ maxAttacks: 1, harmonicSupport: 'under_response', rootlessTexture: { request: 'two', reason: 'dense_soloist' } });
			expect(before[bar - 1].compEvents, `0.48.0 bar ${bar}`).toHaveLength(0);
			velocities.push(chords[0].velocity);
		}
		const ordinary = answering.slice(32, 96).flatMap(bar => bar.compEvents).filter(chord => chord.notes.length >= 3).map(chord => chord.velocity);
		expect(Math.max(...velocities)).toBeLessThan(ordinary.reduce((sum, value) => sum + value, 0) / ordinary.length - 5);
		// Bar 76 is the first bar of the run. Neither band has heard it yet.
		expect(answering[75].compEvents).toEqual(before[75].compEvents);
	});

	it('plays what the 0.48.0 band plays until the first answer, and that band never answers', () => {
		expect(answerBars(before)).toEqual([]);
		// The 0.48.0 piano carries on comping through the five answered bars.
		for (const bar of answerBars(answering)) expect(before[bar - 1].compEvents.length, `bar ${bar}`).toBeGreaterThan(0);
		expect(before.every(bar => bar.checkpoint.soloistBreath === undefined)).toBe(true);
		// Up to the first answer the two bands play the same notes. After it the piano's voice leading has its own memory.
		expect(JSON.stringify(answering[39].compEvents)).not.toBe(JSON.stringify(before[39].compEvents));
		expect(answering.slice(0, 39).map(bar => [bar.compEvents, bar.bassEvents, bar.drumEvents])).toEqual(before.slice(0, 39).map(bar => [bar.compEvents, bar.bassEvents, bar.drumEvents]));
	});

	it('says on the piano\'s card what it did, and nothing of the kind for the 0.48.0 band', () => {
		const card = (played: readonly RollingBackingBar[], bar: number) => describeMusicianDecisions({
			bassEvents: played.flatMap(entry => entry.bassEvents), compEvents: played.flatMap(entry => entry.compEvents), drumEvents: played.flatMap(entry => entry.drumEvents),
			ensemblePlan: { version: 1 as const, bars: played.flatMap(entry => entry.ensemblePlan.bars), trace: played.flatMap(entry => entry.ensemblePlan.trace) },
			ensembleDevelopment: { version: 1 as const, pianoMotifs: played.flatMap(entry => entry.ensembleDevelopment.pianoMotifs), bassTurnarounds: [], drumPhrases: [] }
		}, { barIndex: bar - 1, ppq: 192, beatsPerBar: 4, style: 'swing', orchestration: 'coordinated' })[1];
		expect(card(answering, 40)).toMatchObject({ instrument: 'piano', action: 'Answer the sax',
			detail: 'The sax stopped on A♭4 in performed bar 39. Two short chords answer with G4 on top, the nearest note this chord holds.' });
		expect(card(answering, 82).detail).toBe('The sax stopped on E5 in performed bar 81. One chord answers with E5 on top.');
		expect(card(answering, 82).evidence).toContain('Sax phrase ended at beat 3.3 of bar 81');
		const actions = ['Answer the sax', 'Stay light under the sax'];
		for (let bar = 1; bar <= 128; bar++) {
			const expected = [40, 54, 62, 82, 89].includes(bar) ? actions[0] : [69, 77, 78, 79, 80, 81].includes(bar) ? actions[1] : undefined;
			if (expected) expect(card(answering, bar).action, `bar ${bar}`).toBe(expected);
			else expect(actions, `bar ${bar}`).not.toContain(card(answering, bar).action);
			expect(actions).not.toContain(card(before, bar).action);
		}
	});

	it('cues bars inside the solo, in order', () => {
		for (const [i, cue] of cues.entries()) {
			expect(cue.first).toBeGreaterThan(32);
			expect(cue.last).toBeLessThanOrEqual(96);
			if (i) expect(cue.first).toBeGreaterThan(cues[i - 1].last);
		}
		expect(cued(/^Sax ends on /).map(cue => cue.first + 1)).toEqual(answerBars(answering));
		// A label is drawn in the width of one bar. The first browser run cut a twenty-letter cue short.
		for (const cue of cues) expect(cue.note.length, cue.note).toBeLessThanOrEqual(16);
	});
});
