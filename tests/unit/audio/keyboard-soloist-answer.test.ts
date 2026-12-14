import { describe, expect, it } from 'vitest';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { FLY_LISTENING_BAND, KEYS_ANSWER_RECIPE } from '$lib/musicality/scenarios/fly-keys-answer';
import { createRollingBacking, advanceRollingBacking, type RollingBackingBar, type RollingBackingCheckpoint, type RollingBackingOptions } from '$lib/audio/backing-rolling';
import type { SoloFeature } from '$lib/audio/ensemble-plan';
import { answerTop, proposeSoloistAnswer, SOLOIST_ANSWER_FIGURE, SOLOIST_ANSWER_POLICY } from '$lib/audio/backing-keyboard-soloist-answer';
import { resolveCoordinatedVoicing } from '$lib/audio/coordinated-voicing';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { releasedBackingOptions } from '$lib/audio/backing-release';

// Head (bars 1–32), two solo choruses (33–96), head (97–128). Indexes below are zero-based.
const { phrase, bars } = buildListeningTuneSession({ tuneId: FLY_LISTENING_BAND.id });
const { tempo, swing, seed } = KEYS_ANSWER_RECIPE;
const inSolo = (bar: number) => bar >= 32 && bar < 96;

function take(features: (bar: number) => SoloFeature[], extra: RollingBackingOptions = {}, style: 'swing' | 'straight' | 'bossa-nova' = 'swing'): RollingBackingBar[] {
	const definition = createRollingBacking(phrase.harmony, BACKING_STYLES[style], {
		phraseId: phrase.id, tempo, ppq: 192, beatsPerBar: 4, swing,
		sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm, ensemble: {}
	}, { ...releasedBackingOptions('piano', seed), ...extra });
	let checkpoint: RollingBackingCheckpoint | undefined;
	return bars.map((_, i) => {
		const bar = advanceRollingBacking(definition, checkpoint, features(i));
		checkpoint = bar.checkpoint;
		return bar;
	});
}
/** What the band is told as it commits `bar`: the sax is playing in the bar before it. */
const playing = (bar: number, noteDensity = 0.5): SoloFeature =>
	({ barIndex: bar, observedAtBar: bar - 1, source: 'microphone', confidence: 0.95, noteDensity, restBeats: 0 });
/** The sax stopped on `midi` at beat three of the bar before `bar` and has been silent since. */
const ended = (bar: number, midi: number): SoloFeature =>
	({ ...playing(bar, 0.25), restBeats: 0.9, release: { beat: 2, midi } });
const heardAt = (bar: number) => 55 + bar * 5 % 22;
const notes = (bar: RollingBackingBar) => JSON.stringify([bar.bassEvents, bar.compEvents, bar.drumEvents]);
const answered = (played: readonly RollingBackingBar[]) => played.flatMap((bar, i) => bar.compEvents.some(event => event.soloistAnswer) ? [i] : []);
const reason = (bar: RollingBackingBar) => bar.ensembleDevelopment.pianoMotifs[0]?.reason;

// A phrase ends in every bar of the solo. This is far more than a soloist plays, to exercise every bar.
const everyBar = take(i => inSolo(i - 1) ? [ended(i, heardAt(i))] : [], { soloistKeys: true });
const answerBars = answered(everyBar);

describe('the piano answers the end of a phrase', () => {
	it('plays one or two chords at the top of the next bar with the sax\'s note, or its nearest neighbour, on top', () => {
		expect(answerBars.length).toBeGreaterThan(6);
		let exact = 0;
		for (const i of answerBars) {
			const bar = everyBar[i];
			expect(reason(bar)).toBe('soloist_answer');
			const answer = bar.compEvents.filter(event => event.soloistAnswer);
			expect(answer.length).toBeGreaterThanOrEqual(1);
			expect(answer.length).toBeLessThanOrEqual(2);
			const target = answerTop(heardAt(i));
			for (const chord of answer) {
				const mark = chord.soloistAnswer!;
				expect(mark).toMatchObject({ fromBar: i - 1, releaseBeat: 2, heardMidi: heardAt(i) });
				expect(chord.absBeat - i * 4).toBeLessThan(SOLOIST_ANSWER_POLICY.windowBeats);
				expect(chord.notes.length).toBeGreaterThanOrEqual(3);
				expect(chord.notes.length).toBeLessThanOrEqual(5);
				expect(Math.max(...chord.notes)).toBe(mark.topMidi);
				expect(chord.notes.at(-1)).toBe(mark.topMidi);
				expect(Math.abs(mark.topMidi - target)).toBeLessThanOrEqual(3);
				expect(mark.exact).toBe(mark.topMidi === target);
				if (mark.exact) exact++;
			}
			// Both chords of an answer carry the same top note.
			expect(new Set(answer.map(chord => chord.soloistAnswer!.topMidi)).size).toBe(1);
			// Whatever else the piano plays in the bar comes after the answer.
			for (const chord of bar.compEvents.filter(event => !event.soloistAnswer)) {
				expect(chord.absBeat - i * 4).toBeGreaterThanOrEqual(SOLOIST_ANSWER_POLICY.windowBeats);
			}
			// The drummer keeps time under it.
			expect(bar.drumEvents.filter(event => event.role === 'commentary')).toEqual([]);
			expect(bar.checkpoint.piano.recentFigures.at(-1)).toBe(SOLOIST_ANSWER_FIGURE);
		}
		// Some of these arbitrary notes belong to the chord and are matched exactly; some do not and take a neighbour.
		expect(exact).toBeGreaterThan(0);
		expect(answerBars.some(i => everyBar[i].compEvents.some(event => event.soloistAnswer && !event.soloistAnswer.exact))).toBe(true);
	});

	it('is firmer than the comping around it', () => {
		const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
		const answers = answerBars.flatMap(i => everyBar[i].compEvents.filter(event => event.soloistAnswer).map(event => event.velocity));
		const comping = everyBar.slice(32, 96).flatMap(bar => bar.compEvents.filter(event => !event.soloistAnswer).map(event => event.velocity));
		expect(mean(answers)).toBeGreaterThan(mean(comping) + 4);
	});

	it('answers about a third of the breaths, never two in a row and never twice within four bars', () => {
		for (let i = 1; i < answerBars.length; i++) expect(answerBars[i] - answerBars[i - 1]).toBeGreaterThanOrEqual(4);
		expect(answerBars.length).toBeLessThanOrEqual(13);
		// A real soloist ends a phrase every four bars or so: sixteen breaths in these two choruses.
		const breaths = (i: number) => inSolo(i - 1) && i % 4 === 2;
		let total = 0;
		for (const seed of [1, 2, 3, 4, 5, 6]) {
			const played = take(i => breaths(i) ? [ended(i, heardAt(i))] : inSolo(i - 1) ? [playing(i)] : [], { ...releasedBackingOptions('piano', seed), soloistKeys: true });
			const bars = answered(played);
			expect(bars.every(breaths)).toBe(true);
			// The breath after an answered one is always left alone.
			for (let i = 1; i < bars.length; i++) expect(bars[i] - bars[i - 1]).toBeGreaterThanOrEqual(8);
			// The memory says so, and holds between breaths.
			for (const [i, bar] of played.entries()) {
				const last = bars.filter(answer => answer <= i).at(-1);
				const passedSince = last !== undefined && Array.from({ length: i - last }, (_, k) => last + 1 + k).some(breaths);
				expect(bar.checkpoint.soloistBreath, `seed ${seed} bar ${i + 1}`).toEqual({ version: 1, answered: last !== undefined && !passedSince });
			}
			total += bars.length;
		}
		// Half of the breaths that follow an unanswered one, which comes to a third of them all: 32 of 96 here.
		expect(total).toBeGreaterThanOrEqual(22);
		expect(total).toBeLessThanOrEqual(42);
	});

	it('stays out of the heads, the last bar of a section and any bar another player has', () => {
		expect(answerBars.every(i => inSolo(i))).toBe(true);
		for (const i of answerBars) {
			const plan = everyBar[i].ensemblePlan.bars[0];
			expect((i + 1) % 16).not.toBe(0);
			expect(plan.responseOwner).toBe('nobody');
			expect(plan.drums.allowFill).toBe(false);
			expect(plan.setupFor).toBeUndefined();
			expect(plan.coordinatedAccent).toBeUndefined();
		}
		// A phrase that ends in the head is the melody, and gets no answer.
		expect(answered(take(i => i > 0 && i < 32 ? [ended(i, heardAt(i))] : [], { soloistKeys: true }))).toEqual([]);
	});

	it('leaves the last bar of a section to the drummer', () => {
		const last = (i: number) => inSolo(i) && (i + 1) % 16 === 0;
		let elsewhere = 0;
		for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
			const options = { ...releasedBackingOptions('piano', seed), soloistKeys: true as const };
			// A phrase that ends in the bar before the last bar of a section is not answered in that last bar.
			expect(answered(take(i => last(i) ? [ended(i, 67)] : inSolo(i - 1) ? [playing(i)] : [], options)), `seed ${seed}`).toEqual([]);
			// The same phrase ending two bars sooner is answered about half the time.
			elsewhere += answered(take(i => last(i + 2) ? [ended(i, 67)] : inSolo(i - 1) ? [playing(i)] : [], options)).length;
		}
		expect(elsewhere).toBeGreaterThan(6);
	});

	it('answers only a phrase that ended in the bar just before', () => {
		const late = (bar: number): SoloFeature => ({ ...ended(bar, heardAt(bar)), observedAtBar: bar - 2 });
		expect(answered(take(i => inSolo(i - 2) ? [late(i)] : [], { soloistKeys: true }))).toEqual([]);
		const unsure = (bar: number): SoloFeature => ({ ...ended(bar, heardAt(bar)), confidence: 0.5 });
		expect(answered(take(i => inSolo(i - 1) ? [unsure(i)] : [], { soloistKeys: true }))).toEqual([]);
	});

	it('is played in Straight as well, and not in Bossa', () => {
		const straight = take(i => inSolo(i - 1) ? [ended(i, heardAt(i))] : [], { soloistKeys: true }, 'straight');
		expect(answered(straight).length).toBeGreaterThan(4);
		const withOption = take(i => inSolo(i - 1) ? [ended(i, heardAt(i))] : [], { soloistKeys: true }, 'bossa-nova');
		const without = take(i => inSolo(i - 1) ? [ended(i, heardAt(i))] : [], {}, 'bossa-nova');
		expect(answered(withOption)).toEqual([]);
		expect(withOption.map(notes)).toEqual(without.map(notes));
	});
});

describe('the answer level can be set for a listening lab', () => {
	/** A phrase end heard at bar `i` when the bar before it is in the solo; none otherwise. */
	const ends = (i: number) => inSolo(i - 1) ? [ended(i, heardAt(i))] : [];
	/** A bar's events with every piano velocity zeroed, so two takes compare on notes and timing alone. */
	const withoutVelocity = (bar: RollingBackingBar) => JSON.stringify([bar.bassEvents, bar.compEvents.map(event => ({ ...event, velocity: 0 })), bar.drumEvents]);

	it('moves only how hard the answer chords are struck', () => {
		for (const lift of [0, 16]) {
			const played = take(ends, { soloistKeys: true, soloistAnswerLift: lift });
			expect(answered(played)).toEqual(answerBars);
			expect(played.map(withoutVelocity)).toEqual(everyBar.map(withoutVelocity));
			let moved = 0;
			for (const [i, bar] of played.entries()) for (const [n, chord] of bar.compEvents.entries()) {
				const built = everyBar[i].compEvents[n];
				if (!chord.soloistAnswer) { expect(chord.velocity).toBe(built.velocity); continue; }
				// No answer chord in this take is struck hard enough to reach the top of the range.
				expect(built.velocity).toBeLessThan(127 - 16);
				expect(chord.velocity).toBe(built.velocity - SOLOIST_ANSWER_POLICY.lift + lift);
				moved++;
			}
			expect(moved).toBeGreaterThan(6);
		}
	});

	it('is the built level when omitted or set to it, and is ignored without the listening keyboard', () => {
		expect(take(ends, { soloistKeys: true, soloistAnswerLift: SOLOIST_ANSWER_POLICY.lift }).map(notes)).toEqual(everyBar.map(notes));
		expect(take(ends, { soloistAnswerLift: 16 }).map(notes)).toEqual(take(ends).map(notes));
	});

	it('refuses a level that is not a whole number from 0 to 24', () => {
		for (const lift of [-1, 25, 2.5, Number.NaN]) expect(() => take(() => [], { soloistKeys: true, soloistAnswerLift: lift })).toThrow('whole number from 0 to 24');
	});
});

describe('the released band is unchanged', () => {
	it('ignores a reported phrase end unless the keyboard was asked to listen for it', () => {
		const told = take(i => inSolo(i - 1) ? [ended(i, heardAt(i))] : []);
		const untold = take(i => inSolo(i - 1) ? [{ ...ended(i, heardAt(i)), release: undefined }] : []);
		expect(answered(told)).toEqual([]);
		expect(told.map(notes)).toEqual(untold.map(notes));
		expect(told.every(bar => bar.checkpoint.soloistBreath === undefined)).toBe(true);
	});

	it('plays the same notes with the option on when no phrase ends and no line is dense', () => {
		const features = (i: number) => inSolo(i - 1) ? [playing(i)] : [];
		expect(take(features, { soloistKeys: true }).map(notes)).toEqual(take(features).map(notes));
		expect(take(() => [], { soloistKeys: true }).map(notes)).toEqual(take(() => []).map(notes));
	});
});

describe('under a dense line', () => {
	const dense = (i: number) => inSolo(i - 1) ? [playing(i, 1)] : [];
	const released = take(dense), listening = take(dense, { soloistKeys: true });
	const ordinary = take(i => inSolo(i - 1) ? [playing(i)] : []);
	const chords = (played: readonly RollingBackingBar[]) => played.slice(33, 96).map(bar => bar.compEvents.length);

	it('the released band lays the piano out except at a strong boundary', () => {
		expect(chords(released).filter(count => count === 0).length).toBeGreaterThan(50);
		expect(Math.max(...chords(released))).toBe(1);
	});

	it('the listening keyboard keeps one soft two-note chord in nearly every bar', () => {
		const counts = chords(listening);
		expect(counts.filter(count => count === 1).length).toBeGreaterThan(50);
		expect(Math.max(...counts)).toBe(1);
		const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
		const light = listening.slice(33, 96).flatMap(bar => bar.compEvents);
		for (const chord of light.filter((_, index) => index > 0)) expect(chord.notes.length).toBeLessThanOrEqual(2);
		expect(light.filter(chord => chord.notes.length === 2).length).toBeGreaterThan(45);
		expect(mean(light.map(chord => chord.velocity))).toBeLessThan(mean(ordinary.slice(33, 96).flatMap(bar => bar.compEvents).map(chord => chord.velocity)) - 6);
		// The bar is still planned as a dense one: the drummer adds nothing and no one answers.
		for (const bar of listening.slice(33, 96).filter(bar => bar.compEvents.length)) {
			const plan = bar.ensemblePlan.bars[0];
			expect(plan.piano.rootlessTexture).toEqual({ request: 'two', reason: 'dense_soloist' });
			expect(plan.piano.harmonicSupport).toBe('under_response');
			expect(plan.piano.maxAttacks).toBe(1);
			expect(plan.drums.maxCommentaryHits).toBe(0);
		}
		expect(answered(listening)).toEqual([]);
	});
});

describe('the pieces', () => {
	it('folds the sax\'s note into the top of the comping range', () => {
		expect([57, 60, 63, 64, 69, 76, 77, 78, 88].map(answerTop)).toEqual([69, 72, 75, 64, 69, 76, 77, 66, 76]);
	});

	it('proposes nothing for a closed bar, a malformed reading or a bar soon after an answer', () => {
		const base = { phraseId: 'tune', seed: 3, open: true, recentFigures: [] as string[] };
		const offered = Array.from({ length: 200 }, (_, bar) => proposeSoloistAnswer({ ...base, bar: bar + 1, feature: ended(bar + 1, 67) }));
		const share = offered.filter(Boolean).length / offered.length;
		expect(share).toBeGreaterThan(SOLOIST_ANSWER_POLICY.chance - 0.12);
		expect(share).toBeLessThan(SOLOIST_ANSWER_POLICY.chance + 0.12);
		const bar = offered.findIndex(Boolean) + 1;
		const request = proposeSoloistAnswer({ ...base, bar, feature: ended(bar, 67) })!;
		expect(request).toMatchObject({ fromBar: bar - 1, releaseBeat: 2, heardMidi: 67, topMidi: 67 });
		expect(SOLOIST_ANSWER_POLICY.figures.map(figure => figure.id)).toContain(request.figure);
		expect(request.hits.every(hit => hit.b < SOLOIST_ANSWER_POLICY.windowBeats)).toBe(true);
		expect(proposeSoloistAnswer({ ...base, bar, feature: ended(bar, 67) })).toEqual(request);
		for (const changed of [
			{ open: false }, { afterAnswer: true }, { recentFigures: ['charleston', SOLOIST_ANSWER_FIGURE, 'rest'] }, { feature: undefined }, { feature: playing(bar) },
			{ feature: { ...ended(bar, 67), release: { beat: 4, midi: 67 } } }, { feature: { ...ended(bar, 67), release: { beat: 0, midi: 67 } } },
			{ feature: { ...ended(bar, 67), release: { beat: 2, midi: 67.5 } } }, { feature: { ...ended(bar, 67), release: { beat: 2, midi: 12 } } },
			{ feature: { ...ended(bar, 67), release: { beat: Number.NaN, midi: 67 } } }
		]) expect(proposeSoloistAnswer({ ...base, bar, feature: ended(bar, 67), ...changed })).toBeUndefined();
	});

	it('voices a chord for a requested top note, taking the nearest it can place', () => {
		const chord = { root: 'C', quality: 'maj7' } as const;
		const plain = resolveCoordinatedVoicing({ chord, family: 'rootless-a', registerMidi: 62 });
		expect(plain.decision.soloistTop).toBeUndefined();
		// D is the ninth of the rootless voicing; C sharp is not in it and takes the D beside it.
		for (const [asked, top] of [[74, 74], [62, 62], [73, 74]] as const) {
			const voiced = resolveCoordinatedVoicing({ chord, family: 'rootless-a', registerMidi: 62, previous: plain.memory, soloistTop: asked });
			expect(voiced.notes.at(-1)).toBe(top);
			expect(voiced.decision.soloistTop).toEqual({ targetMidi: asked, actualMidi: top });
		}
		expect(() => resolveCoordinatedVoicing({ chord, family: 'rootless-a', registerMidi: 62, soloistTop: 90 })).toThrow();
	});
});
