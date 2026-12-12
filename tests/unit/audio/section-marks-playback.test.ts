import { describe, expect, it } from 'vitest';
import { loopBodyPhrase } from '$lib/audio/phrase-loop';
import { buildSchedule } from '$lib/audio/backing-track-schedule';
import { BACKING_STYLES } from '$lib/audio/backing-styles';
import { resolveBackingSwing, type GeneratedBacking } from '$lib/audio/backing-generation';
import { performanceBarContext } from '$lib/audio/performance-form';
import { preparePhraseArrangement } from '$lib/audio/written-harmony';
import { buildListeningTuneSession } from '$lib/musicality/listening-tunes';
import { buildJamForm } from '$lib/tunes/jam-form';
import { MANKUNKU_BLUES, RHYTHM_CHANGES } from '$lib/data/tunes';
import type { BackingStyle } from '$lib/types/instruments';
import type { Phrase } from '$lib/types/music';

const PPQ = 480;
/** The arrangement normal playback schedules for a phrase: the call `scheduleBackingTrack` makes. */
function scheduled(phrase: Phrase, style: BackingStyle, tempo: number, seed = 0, loops = false): GeneratedBacking {
	const definition = BACKING_STYLES[style];
	return preparePhraseArrangement(phrase, phrase.harmony, definition, { phraseId: phrase.id, tempo, ppq: PPQ, beatsPerBar: 4,
		swing: resolveBackingSwing(0.62, definition, tempo), sectionMap: phrase.sectionMap, performanceForm: phrase.performanceForm,
		ensemble: {}, ...(loops ? { formLoops: true as const } : {}) }, 'piano', seed, 0.62);
}
const trace = (take: GeneratedBacking, bar: number) => take.ensembleDevelopment!.drumPhrases[bar];
const intoBarLine = (take: GeneratedBacking, bar: number) => take.drumEvents.filter(event => event.role === 'commentary' &&
	event.absBeat >= bar * 4 + 1.9 && event.absBeat < bar * 4 + 4);
/** Zero-based last bars of the sections that lead into another section of at least four bars. */
function sectionEnds(phrase: Phrase): number[] {
	const form = phrase.performanceForm!;
	return Array.from({ length: form.totalBars - 1 }, (_, bar) => bar).filter(bar =>
		performanceBarContext(form, bar)!.isSectionFinalBar && (performanceBarContext(form, bar + 1)!.barsInSection ?? 0) >= 4);
}

describe('the section marks under normal playback', () => {
	const pages = [
		['the tune page, Rhythm Changes', buildJamForm(RHYTHM_CHANGES, 2).phrase, 176],
		['the tune page, Mankunku Blues', buildJamForm(MANKUNKU_BLUES, 3).phrase, 132],
		['tune practice, Rhythm Changes', buildListeningTuneSession({ tuneId: RHYTHM_CHANGES.id, soloChoruses: 2 }).phrase, 176],
		['tune practice, Mankunku Blues', buildListeningTuneSession({ tuneId: MANKUNKU_BLUES.id, soloChoruses: 3 }).phrase, 132]
	] as const;

	it.each(pages)('%s: every Swing section end leads into the next section with a set-up or the two taps', (_name, phrase, tempo) => {
		const ends = sectionEnds(phrase);
		expect(ends.length).toBeGreaterThanOrEqual(4);
		let taps = 0;
		for (const seed of [0, 1, 2, 3]) {
			const take = scheduled(phrase, 'swing', tempo, seed);
			for (const bar of ends) {
				expect(intoBarLine(take, bar).length, `seed ${seed} bar ${bar + 1}`).toBeGreaterThanOrEqual(1);
				if (trace(take, bar).sectionMark) {
					expect(trace(take, bar).sectionMark).toBe(true);
					expect(take.drumEvents.filter(event => event.role === 'commentary' && event.drum === 'snare' && event.absBeat >= bar * 4 + 3 && event.absBeat < bar * 4 + 4)
						.map(event => event.absBeat - bar * 4).sort()).toEqual([3, 3.5]);
					taps++;
				}
			}
			// The last bar of the performance is an ending, not a section end, and no other bar is marked.
			const last = phrase.performanceForm!.totalBars - 1;
			for (let bar = 0; bar <= last; bar++) if (!ends.includes(bar)) expect(trace(take, bar).sectionMark, `seed ${seed} bar ${bar + 1}`).toBeUndefined();
		}
		expect(taps).toBeGreaterThanOrEqual(4);
	});

	it('plays no mark outside Swing in the released band', () => {
		for (const style of ['straight', 'bossa-nova', 'ballad'] as const) {
			const take = scheduled(pages[0][1], style, style === 'ballad' ? 84 : 160);
			expect(take.ensembleDevelopment!.drumPhrases.every(bar => !bar.sectionMark)).toBe(true);
		}
	});

	it('hands every tap to scoring as a backing transient, so a tap the microphone hears is not taken for a note', () => {
		const phrase = pages[2][1], tempo = 176, countInTicks = 4 * PPQ;
		const take = scheduled(phrase, 'swing', tempo);
		const schedule = buildSchedule(take.bassEvents, take.compEvents, take.drumEvents, countInTicks, PPQ, tempo, null);
		const marked = sectionEnds(phrase).filter(bar => trace(take, bar).sectionMark);
		expect(marked.length).toBeGreaterThanOrEqual(3);
		for (const bar of marked) for (const beat of [3, 3.5]) {
			const event = take.drumEvents.find(hit => hit.role === 'commentary' && hit.drum === 'snare' && Math.abs(hit.absBeat - bar * 4 - beat) < 1e-6)!;
			const seconds = (parseInt(event.time, 10) + countInTicks) * 60 / tempo / PPQ;
			// Two hits closer than the schedule's merge window count as one transient.
			expect(schedule.transientOnsets.some(onset => Math.abs(onset - seconds) < 0.03), `bar ${bar + 1} beat ${beat + 1}`).toBe(true);
		}
	});

	it('leaves the released band unchanged when the tune editor loops a form', () => {
		const sheet = buildJamForm(RHYTHM_CHANGES, 0, true, false).phrase;
		const body = loopBodyPhrase(sheet, { startBar: 0, endBar: 32 });
		expect(body.sectionMap?.length).toBeGreaterThanOrEqual(4);
		for (const style of ['swing', 'bossa-nova'] as const) {
			const once = scheduled(body, style, 160), looped = scheduled(body, style, 160, 0, true);
			expect(JSON.stringify([looped.bassEvents, looped.compEvents, looped.drumEvents])).toBe(JSON.stringify([once.bassEvents, once.compEvents, once.drumEvents]));
		}
	});
});
