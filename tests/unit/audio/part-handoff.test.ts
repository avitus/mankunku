import { describe, it, expect } from 'vitest';
import { createHeadlessTransport, type HeadlessTransport } from '../../helpers/headless-tone';
import { endBefore, openEnd, playBefore, type PartEnd } from '$lib/audio/part-handoff';

/**
 * Ending a looping Part at a bar line still to come (2026-12-21, Andy: "a
 * stutter in the count-in, between 3 and 4").
 *
 * Tone's `Part.stop(barLine)` rebuilds every looping event from the
 * transport's position NOW. The clock has delivered ticks only up to its last
 * pass (a browser runs one every 25 ms), so a hit due between that pass and
 * now is neither delivered nor rebuilt. These tests run Tone's real Transport
 * and Clock (headless-tone): a mocked Tone cannot show what the clock
 * delivers. `idle` moves the audio clock on with no scheduler pass, which is
 * the time between two passes in a browser.
 */

const BPM = 100;
const PPQ = 192;
const BEAT = 60 / BPM;
/** How far short of a hit the scheduler's last pass stops before the Part is ended. */
const SHORT_OF_HIT = 0.004;

/** A one-bar looping Part with a hit on every beat, built as the band's Parts are. */
async function loopingBeats(end?: PartEnd): Promise<{
	h: HeadlessTransport;
	part: { stop(time: string): unknown };
	/** The beats heard, counted from the transport's start. */
	heard: number[];
	/** Run until the scheduler is about to deliver `beat`, then let `sincePass` seconds go by. */
	runToJustBefore: (beat: number, sincePass: number) => void;
}> {
	const h = await createHeadlessTransport({ sampleRate: 48000, bpm: BPM, startQuantum: 1 });
	const heard: number[] = [];
	const start = h.context.now();
	/** The Part's callback: note the hit as a beat counted from the transport's start, to a thousandth of a beat. */
	const hear = (time: number): void => { heard.push(Math.round(((time - start) / BEAT) * 1000) / 1000); };
	const part = new h.Tone.Part<{ time: string }>({
		context: h.context,
		callback: end ? playBefore(h.transport, end, hear) : hear,
		events: Array.from({ length: 4 }, (_, beat) => ({ time: `${beat * PPQ}i` }))
	});
	part.start(0);
	part.loop = true;
	part.loopStart = 0;
	part.loopEnd = `${4 * PPQ}i`;
	h.transport.start(start);
	return {
		h, part, heard,
		/**
		 * Run the scheduler to `SHORT_OF_HIT` seconds before `beat`, then move
		 * the audio clock on `sincePass` seconds with no scheduler pass.
		 */
		runToJustBefore(beat, sincePass) {
			h.run(start + beat * BEAT - h.context.now() - SHORT_OF_HIT);
			if (sincePass > 0) h.idle(sincePass);
		}
	};
}

const BAR_LINE = 8 * PPQ;
const WHOLE_TWO_BARS = [0, 1, 2, 3, 4, 5, 6, 7];

describe('ending a looping Part at the next bar line', () => {
	it("Tone's Part.stop drops the hit due between the scheduler's last pass and now", async () => {
		// Pins Tone's behaviour, not ours: if an upgrade stops dropping the
		// hit, this fails and `playBefore` can be reconsidered.
		const { h, part, heard, runToJustBefore } = await loopingBeats();
		runToJustBefore(6, 0.012);
		part.stop(`${BAR_LINE}i`);
		h.run(3 * BEAT);
		expect(heard).toEqual([0, 1, 2, 3, 4, 5, 7]);
	});

	it("Tone's Part.stop keeps every hit when it is set on a scheduler pass", async () => {
		// Why the fault hid from the first continuity test: a test that ends
		// the Part straight after a pass can never have a hit in between.
		const { h, part, heard, runToJustBefore } = await loopingBeats();
		runToJustBefore(6, 0);
		part.stop(`${BAR_LINE}i`);
		h.run(3 * BEAT);
		expect(heard).toEqual(WHOLE_TWO_BARS);
	});

	it.each([0, 0.003, 0.012, 0.025, 0.06, 0.15])(
		'an end written %s s after the last pass keeps every hit before the bar line and plays none from it',
		async (sincePass) => {
			const end = openEnd();
			const { h, heard, runToJustBefore } = await loopingBeats(end);
			runToJustBefore(6, sincePass);
			endBefore(end, BAR_LINE);
			h.run(4 * BEAT);
			expect(heard).toEqual(WHOLE_TWO_BARS);
		}
	);

	it('keeps every hit whichever beat the end is written across', async () => {
		for (const beat of [4, 5, 6, 7]) {
			const end = openEnd();
			const { h, heard, runToJustBefore } = await loopingBeats(end);
			runToJustBefore(beat, 0.012);
			endBefore(end, BAR_LINE);
			h.run(5 * BEAT);
			expect(heard, `ended across beat ${beat}`).toEqual(WHOLE_TWO_BARS);
		}
	});

	it('an open end plays on, and asks the transport nothing', async () => {
		const { h, heard } = await loopingBeats(openEnd());
		h.run(12 * BEAT);
		expect(heard.slice(0, 12)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
		const asked: number[] = [];
		const play = playBefore({ getTicksAtTime: (time) => { asked.push(time); return 0; } }, openEnd(), () => {});
		play(1);
		expect(asked).toEqual([]);
	});

	it('an end only ever moves earlier', () => {
		const end = openEnd();
		endBefore(end, 1536);
		endBefore(end, 2304);
		expect(end.tick).toBe(1536);
		endBefore(end, 768);
		expect(end.tick).toBe(768);
	});

	it('a hit whose time reads back a rounding error short of the end tick is not played', () => {
		const played: number[] = [];
		const end = openEnd();
		const play = playBefore({ getTicksAtTime: (time) => time }, end, (time: number) => { played.push(time); });
		endBefore(end, 768);
		play(767);
		play(767.9999999);
		play(768);
		play(768.0000001);
		expect(played).toEqual([767]);
	});
});
