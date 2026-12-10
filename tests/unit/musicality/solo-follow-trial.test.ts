import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { BLUES_LISTENING_BAND, BLUES_SOLO_ARC, SOLO_ARC_BARS, SOLO_ARC_CHORUSES, SOLO_ARC_RECIPE } from '$lib/musicality/scenarios/blues-solo-arc';
import { createDrySoloReader } from '$lib/musicality/drum-space-trial';
import { placeSolo, SOLO_FOLLOW_INPUT_GAIN, type SoloFollowCondition } from '$lib/musicality/solo-follow-trial';
import { latestListeningGuide, listeningGuides } from '$lib/musicality/listening-cues';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint } from '$lib/audio/backing-rolling';
import { soloistDense, type SoloFeature } from '$lib/audio/ensemble-plan';
import type { SoloObservationWindow } from '$lib/audio/solo-observer';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';
import { fractionToFloat } from '$lib/music/intervals';

const session = buildListeningTuneSession({ tuneId: BLUES_LISTENING_BAND.id });
const { phrase, bars } = session;
const { tempo, swing, seed } = SOLO_ARC_RECIPE;
const barSeconds = 240 / tempo;
const soloStart = phrase.performanceForm.choruses.find(pass => pass.role === 'solo')!.startBar;
const wav = readFileSync('static/musicality/blues-solo-arc/tenor.wav');
const rate = wav.readUInt32LE(24);
const stem = Float32Array.from(new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2), n => n / 32768);
const microphone = stem.map(sample => sample * SOLO_FOLLOW_INPUT_GAIN);

/** Every band here is the released band, which marks each transition in the form. */
const score = () => createRollingBacking(phrase.harmony, BACKING_STYLES.swing, {
	phraseId: phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing,
	sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
}, releasedBackingOptions('piano', seed));

/**
 * The player's loop. Each bar is committed just before it sounds. By then the
 * listener has finished every earlier bar but the one still sounding, and
 * `following` also takes its early reading of that one. `bar-line` waits for
 * each bar to finish, which is the band before the early reading existed.
 */
async function take(condition: SoloFollowCondition | 'no-listener' | 'bar-line') {
	const definition = score();
	const reader = condition === 'following' || condition === 'bar-line'
		? await createDrySoloReader(placeSolo(microphone, rate, tempo, soloStart), rate, definition.sessionId, bars.length, tempo) : null;
	const inSolo = (bar: number) => bar >= soloStart && bar < soloStart + SOLO_ARC_BARS;
	let checkpoint: RollingBackingCheckpoint | undefined;
	let delivered = 0;
	const played: RollingBackingBar[] = [];
	const features: SoloFeature[] = [];
	const early: SoloObservationWindow[] = [];
	for (let i = 0; i < bars.length; i++) {
		const now = Math.max(0, i * barSeconds - 0.45);
		if (reader) {
			reader.advance(now);
			const windows = reader.windows();
			while (delivered < windows.length) {
				const window = windows[delivered++];
				if (inSolo(window.barIndex) && window.feature) features.push(window.feature);
			}
			const heardSoFar = condition === 'following' ? reader.preview(now) : undefined;
			if (heardSoFar && inSolo(heardSoFar.barIndex)) { early.push(heardSoFar); features.push(heardSoFar.feature!); }
		}
		const bar = condition === 'no-listener' ? advanceRollingBacking(definition, checkpoint) : advanceRollingBacking(definition, checkpoint, features);
		checkpoint = bar.checkpoint;
		played.push(bar);
	}
	return { played, early, windows: reader?.windows() ?? [], energy: played.map(bar => bar.ensemblePlan.bars[0].energy) };
}
const notes = (bar: RollingBackingBar) => JSON.stringify([bar.bassEvents, bar.compEvents, bar.drumEvents]);
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
/** Mean piano and bass strike strength over one-based performance bars, inclusive. */
const touch = (played: readonly RollingBackingBar[], from: number, to: number) =>
	mean(played.slice(from - 1, to).flatMap(bar => [...bar.compEvents, ...bar.bassEvents].map(event => event.velocity)));

describe('the written solo', () => {
	it('is a firm statement, then a whisper, then a climb to the top of the horn', () => {
		expect(SOLO_ARC_CHORUSES).toHaveLength(3);
		const loudness = SOLO_ARC_CHORUSES.map(chorus => mean(chorus.map(note => note.velocity!)));
		const register = SOLO_ARC_CHORUSES.map(chorus => mean(chorus.map(note => note.pitch!)));
		expect(loudness[0]).toBeGreaterThan(loudness[1] + 35);
		expect(loudness[2]).toBeGreaterThan(loudness[0] + 10);
		expect(register[0]).toBeGreaterThan(register[1] + 8);
		expect(register[2]).toBeGreaterThan(register[0]);
	});

	it('never writes more than four attacks in a bar, so a miscount of one cannot read as a dense line', () => {
		for (const chorus of SOLO_ARC_CHORUSES) {
			const attacks = new Array<number>(12).fill(0);
			for (const note of chorus) attacks[Math.floor(fractionToFloat(note.offset))]++;
			expect(Math.max(...attacks)).toBeLessThanOrEqual(4);
			expect(chorus.every(note => fractionToFloat(note.offset) + fractionToFloat(note.duration) <= 12)).toBe(true);
		}
	});
});

describe('the whole performance', () => {
	it('is the head, three solo choruses and the head again, with the sax playing only the solo', () => {
		expect(bars.map(bar => bar.context.role).join('')).toBe('head'.repeat(12) + 'solo'.repeat(36) + 'head'.repeat(12));
		expect(soloStart).toBe(12);
		expect(phrase.notes).toHaveLength(SOLO_ARC_CHORUSES.flat().length);
		expect(phrase.notes.every(note => fractionToFloat(note.offset) >= 12 && fractionToFloat(note.offset) + fractionToFloat(note.duration) <= 48)).toBe(true);
		expect(session.performedScore!.sections.map(section => section.label)).toEqual(['Head in', 'Solo 1', 'Solo 2', 'Solo 3', 'Head out']);
		// The heads show the written melody; nobody plays it.
		expect(session.performedScore!.sections[0].notes.length).toBeGreaterThan(0);
		expect(session.performedScore!.sections[4].notes).toEqual(session.performedScore!.sections[0].notes);
	});

	it('is the same solo the recording was rendered from', () => {
		const alone = buildListeningTuneSession({ tuneId: BLUES_SOLO_ARC.id });
		expect(alone.bars).toHaveLength(SOLO_ARC_BARS);
		expect(alone.phrase.notes.map(note => [note.pitch, note.velocity, fractionToFloat(note.offset) + 12, fractionToFloat(note.duration)]))
			.toEqual(phrase.notes.map(note => [note.pitch, note.velocity, fractionToFloat(note.offset), fractionToFloat(note.duration)]));
		// 36 bars at 132 BPM, with the last note allowed to ring.
		expect(stem.length / rate).toBeGreaterThan(SOLO_ARC_BARS * barSeconds);
		expect(stem.length / rate).toBeLessThan(SOLO_ARC_BARS * barSeconds + 2);
	});

	it('refuses another key or solo count, because the recording is fixed', () => {
		expect(() => buildListeningTuneSession({ tuneId: BLUES_LISTENING_BAND.id, key: 'G' })).toThrow(/recorded/);
		expect(() => buildListeningTuneSession({ tuneId: BLUES_LISTENING_BAND.id, soloChoruses: 2 })).toThrow(/recorded/);
	});

	it('keeps its cues inside the solo, after a later guide became the one the desk opens', () => {
		expect(latestListeningGuide).not.toBe('soloist-follow');
		for (const cue of listeningGuides['soloist-follow']) {
			expect(cue.first).toBeGreaterThan(24);
			expect(cue.last).toBeLessThanOrEqual(48);
		}
		// The band's cue opens one bar after the sax's, which is how soon it answers.
		const first = (note: string) => listeningGuides['soloist-follow'].find(cue => cue.note === note)!.first;
		expect(first('Band comes down')).toBe(first('Sax whispers') + 1);
	});
});

describe('placing the recording after the head', () => {
	it('puts silence in front and leaves the solo untouched', () => {
		const pcm = Float32Array.from({ length: 50 }, (_, i) => i + 1);
		const placed = placeSolo(pcm, 10, 240, 3);
		expect(placed).toHaveLength(80);
		expect([...placed.slice(0, 30)].every(value => value === 0)).toBe(true);
		expect([...placed.slice(30)]).toEqual([...pcm]);
		expect(placeSolo(pcm, 10, 240, 0)).toBe(pcm);
	});
});

describe('two bands under the recorded solo', () => {
	it('hears the whisper as playing, at the bottom of the player\'s range, and the climb at the top', async () => {
		const { windows } = await take('following');
		const solo = windows.slice(soloStart, soloStart + SOLO_ARC_BARS);
		expect(solo.filter(window => window.status === 'active' && window.confidence >= 0.9).length).toBeGreaterThanOrEqual(33);
		expect(Math.max(...solo.map(window => window.noteDensity))).toBeLessThan(0.75);
		const intensity = (from: number, to: number) => mean(windows.slice(from - 1, to).flatMap(window => window.feature?.intensity ?? []));
		expect(windows.slice(0, soloStart + 7).every(window => window.feature?.intensity === undefined)).toBe(true);
		expect(intensity(27, 36)).toBeLessThan(0.25);
		expect(intensity(41, 48)).toBeGreaterThan(0.8);
	});

	it('without the stem at microphone level, the whisper is not heard at all', async () => {
		const reader = await createDrySoloReader(placeSolo(stem, rate, tempo, soloStart), rate, 'dry-level', bars.length, tempo);
		reader.advance(bars.length * barSeconds);
		expect(reader.windows().slice(24, 36).filter(window => window.status === 'unknown').length).toBeGreaterThanOrEqual(6);
	});

	it('plays the released band when nothing reaches it', async () => {
		const [formOnly, released] = [await take('form-only'), await take('no-listener')];
		expect(formOnly.played.map(notes)).toEqual(released.played.map(notes));
		expect(formOnly.played.every(bar => bar.ensemblePlan.bars[0].soloistLead === undefined)).toBe(true);
	});

	it('comes down under the whisper and builds under the climb, where the released band does the opposite', async () => {
		const [following, formOnly] = [await take('following'), await take('form-only')];
		// The head in and the first solo bars are the same band.
		for (const [from, to] of [[0, 12], [12, 20]]) {
			expect(following.played.slice(from, to).map(notes)).toEqual(formOnly.played.slice(from, to).map(notes));
		}
		// The head out is planned at the same energy. Its first bar differs, as the next test shows.
		for (let bar = 49; bar <= 60; bar++) expect(following.energy[bar - 1]).toBeCloseTo(formOnly.energy[bar - 1], 10);
		// The released band reads the form: it builds through the middle chorus and winds down in the last.
		expect(formOnly.energy[35]).toBeGreaterThan(formOnly.energy[24] + 0.05);
		expect(formOnly.energy[47]).toBeLessThan(formOnly.energy[36] - 0.15);
		// Bars 27–36: the sax whispers and the band is down with it.
		for (let bar = 27; bar <= 36; bar++) expect(following.energy[bar - 1]).toBeLessThan(formOnly.energy[bar - 1] - 0.05);
		expect(mean(following.energy.slice(26, 36))).toBeLessThan(mean(formOnly.energy.slice(26, 36)) - 0.12);
		expect(touch(following.played, 27, 36)).toBeLessThan(touch(formOnly.played, 27, 36) - 10);
		// Bars 41–48: the sax climbs and the band stays up with it.
		for (let bar = 41; bar <= 48; bar++) expect(following.energy[bar - 1]).toBeGreaterThan(formOnly.energy[bar - 1] + 0.04);
		expect(mean(following.energy.slice(40, 48))).toBeGreaterThan(mean(formOnly.energy.slice(40, 48)) + 0.08);
		expect(touch(following.played, 43, 48)).toBeGreaterThan(touch(formOnly.played, 43, 48) + 5);
	});

	it('sets up each chorus as hard as the sax is playing into it', async () => {
		const [following, formOnly] = [await take('following'), await take('form-only')];
		const plan = (band: typeof following, bar: number) => band.played[bar - 1].ensemblePlan.bars[0];
		// Under the whisper the released band sets up bar 37 and accents it. The following band reserves no set-up.
		expect(plan(formOnly, 36).drums.allowFill).toBe(true);
		expect(plan(formOnly, 37).coordinatedAccent).toBeDefined();
		expect(plan(following, 36).drums.allowFill).toBe(false);
		expect(plan(following, 37).coordinatedAccent).toBeUndefined();
		// At the top of the climb the following band plays a half-bar fill into the head and marks its first bar.
		expect(plan(following, 48).drums).toMatchObject({ allowFill: true, fillSize: 'full' });
		expect(plan(following, 49).coordinatedAccent).toBeDefined();
		expect(plan(formOnly, 48).drums.allowFill).toBe(false);
		expect(plan(formOnly, 49).coordinatedAccent).toBeUndefined();
	});

	it('marks the end of every chorus in both bands, and sizes the mark only in the band that hears the sax', async () => {
		const [following, formOnly] = [await take('following'), await take('form-only')];
		const announced = (band: typeof following, bar: number) => band.played[bar - 1].drumEvents
			.filter(event => event.role === 'commentary' && (parseInt(event.time, 10) - band.played[bar - 1].startTick) / 192 >= 1.9);
		const drumsOf = (band: typeof following, bar: number) => announced(band, bar).map(event => event.drum);
		// Bar 12 is the form's own fill in both bands, and bar 24 the two soft taps in both.
		expect(drumsOf(following, 12)).toEqual(drumsOf(formOnly, 12));
		expect(drumsOf(formOnly, 24)).toEqual(['snare', 'snare']);
		expect(drumsOf(following, 24)).toEqual(['snare', 'snare']);
		// Under the whisper the released band plays a three-stroke set-up. The band that hears the sax plays only the mark.
		expect(drumsOf(formOnly, 36)).toHaveLength(3);
		expect(drumsOf(following, 36)).toEqual(['snare', 'snare']);
		expect(Math.max(...announced(following, 36).map(event => event.velocity))).toBeLessThan(0.3);
		// At the top of the climb it plays the half-bar fill, where the released band plays only the mark.
		expect(drumsOf(following, 48)).toHaveLength(5);
		expect(drumsOf(formOnly, 48)).toEqual(['snare', 'snare']);
		for (const band of [following, formOnly]) for (const bar of [12, 24, 36, 48]) expect(announced(band, bar).length, `bar ${bar}`).toBeGreaterThanOrEqual(1);
	});

	it('answers in the bar after the sax changes, a bar sooner than a band that waits for the bar line', async () => {
		const [following, barLine, formOnly] = [await take('following'), await take('bar-line'), await take('form-only')];
		// Bar 25 was committed before the whisper began, so no band can be down in it.
		expect(following.energy[24]).toBeGreaterThan(0.65);
		// Bar 26: the early reading of bar 25 has brought this band down. The other is still up.
		expect(following.energy[25]).toBeLessThan(0.6);
		expect(following.energy[25]).toBeLessThan(formOnly.energy[25] - 0.15);
		expect(barLine.energy[25]).toBeGreaterThan(following.energy[25] + 0.1);
		expect(following.played[25].ensemblePlan.bars[0].soloistLead).toBeLessThan(-0.15);
		expect(mean([...following.played[25].compEvents, ...following.played[25].bassEvents].map(event => event.velocity)))
			.toBeLessThan(mean([...barLine.played[25].compEvents, ...barLine.played[25].bassEvents].map(event => event.velocity)) - 8);
		// By bar 27 both are down.
		expect(barLine.energy[26]).toBeLessThan(0.6);
		// The climb starts in bar 37. The band may rise only a step a bar, so it is on its way in bar 38 and up in bar 39.
		expect(following.energy[36]).toBeLessThan(0.65);
		expect(following.energy[37]).toBeGreaterThan(following.energy[36] + 0.05);
		expect(following.energy[38]).toBeGreaterThan(0.72);
	});

	it('takes an early reading of most solo bars, and it agrees with the reading at the bar line', async () => {
		const { early, windows } = await take('following');
		expect(early.length).toBeGreaterThanOrEqual(30);
		const differences: number[] = [];
		for (const heardSoFar of early) {
			const bar = heardSoFar.barIndex;
			expect(heardSoFar.provisional).toBe(true);
			expect(heardSoFar.status).toBe('active');
			// Addressed to the very next bar, from at least half of this one.
			expect(heardSoFar.feature).toMatchObject({ barIndex: bar + 1, observedAtBar: bar });
			expect(heardSoFar.endSeconds - heardSoFar.startSeconds).toBeGreaterThanOrEqual(barSeconds / 2);
			expect(heardSoFar.endSeconds).toBeLessThan((bar + 1) * barSeconds);
			// It claims no more notes than the finished bar turned out to hold.
			expect(heardSoFar.attackCount).toBeLessThanOrEqual(windows[bar].attackCount);
			const [sooner, later] = [heardSoFar.feature!.intensity, windows[bar].feature?.intensity];
			if (sooner !== undefined && later !== undefined) differences.push(Math.abs(sooner - later));
		}
		expect(differences.length).toBeGreaterThanOrEqual(24);
		expect(mean(differences)).toBeLessThan(0.06);
		expect(Math.max(...differences)).toBeLessThan(0.15);
		// Bar 27 holds one note, at the very end. There is nothing to read early, so the band waits for the bar line.
		expect(early.some(heardSoFar => heardSoFar.barIndex === 26)).toBe(false);
	});

	it('keeps the same players at work: time, pulse and comping stay, and nothing is treated as a dense line', async () => {
		const [following, formOnly] = [await take('following'), await take('form-only')];
		following.played.forEach((bar, index) => {
			expect(soloistDense(bar.ensemblePlan.trace[0])).toBe(false);
			expect(bar.drumEvents.filter(event => event.role === 'timekeeping').length).toBeGreaterThanOrEqual(4);
			expect(bar.bassEvents.length).toBeGreaterThanOrEqual(formOnly.played[index].bassEvents.length - 1);
			for (const event of [...bar.bassEvents, ...bar.compEvents]) expect(event.velocity).toBeGreaterThanOrEqual(1);
			for (const event of bar.drumEvents) expect(event.velocity).toBeLessThanOrEqual(1);
		});
	});
});
