import { CLICK_CALIBRATION } from './mixer-policy';
import { setMixerLevels } from './mixer';
/**
 * Jazz-style metronome using Tone.js.
 *
 * Ride cymbal on every beat, hi-hat "chick" on 2 & 4.
 * Synthesized from filtered noise bursts — no samples needed.
 */

import { getClickGain } from './audio-context';
import { endBefore, openEnd, playBefore, type PartEnd } from './part-handoff';

type ToneModule = typeof import('tone');

let tone: ToneModule | null = null;
let runningKit: ClickKit | null = null;
let openingKit: ClickKit | null = null;
let woodblockSynth: InstanceType<ToneModule['MembraneSynth']> | null = null;
let gainNode: InstanceType<ToneModule['Gain']> | null = null;
let sequence: import('tone').Sequence<number> | null = null;
/** Where the kit sequence ends; open until a change of meter hands the click over. */
let sequenceEnd: PartEnd = openEnd();
let loopingMeter: { numerator: number; denominator: number; startTick?: number } | null = null;
let retiringClicks: { sequence: import('tone').Sequence<number>; end: PartEnd }[] = [];
let countInSequence: import('tone').Sequence<number> | null = null;

async function getTone(): Promise<ToneModule> {
	if (!tone) tone = await import('tone');
	return tone;
}

/**
 * Output trim applied under the user's volume knob. The knob value (0–1,
 * default 0.5) is a mix position, not a raw gain: untrimmed, a mid knob puts
 * the synthesized ride on level terms with the horn, and the click should sit
 * under the music, not beside it. 0.6 ≈ −4.4 dB across the whole knob range.
 */
const METRONOME_TRIM = CLICK_CALIBRATION;


/** Build calibrated click voices behind the shared Click fader once. */
async function ensureSynths(): Promise<void> {
	if (runningKit) return;
	const Tone = await getTone();
	if (runningKit) return;

	// Fixed source calibration feeds the shared Click fader.
	const click = getClickGain();
	gainNode = new Tone.Gain(METRONOME_TRIM);
	gainNode.connect(click);

	runningKit = createKit(Tone, gainNode);

	// Count-in "woodblock": a high, dead-short membrane tock. Deliberately
	// nothing like the kit above — the switch from this to ride/kick/hi-hat
	// is the audible "your entrance" cue in record-a-lick.
	woodblockSynth = new Tone.MembraneSynth({
		pitchDecay: 0.008,
		octaves: 2,
		envelope: { attack: 0.001, decay: 0.06, sustain: 0, release: 0.02 }
	}).connect(gainNode);
}

interface ClickKit {
	play(time: number, beat: number): void;
	dispose(): void;
}

/** The opening count and the running click use the same voices and calibration. */
function createKit(Tone: ToneModule, gainNode: InstanceType<ToneModule['Gain']>): ClickKit {
	// Ride cymbal: bright filtered noise, longer decay
	const rideFilter = new Tone.Filter({ frequency: 8000, type: 'highpass' }).connect(gainNode);
	const rideSynth = new Tone.NoiseSynth({
		noise: { type: 'white' },
		envelope: { attack: 0.001, decay: 0.15, sustain: 0, release: 0.08 }
	}).connect(rideFilter);

	// Hi-hat chick: tight filtered noise, very short
	const hihatFilter = new Tone.Filter({ frequency: 6000, type: 'highpass' }).connect(gainNode);
	const hihatSynth = new Tone.NoiseSynth({
		noise: { type: 'pink' },
		envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.02 }
	}).connect(hihatFilter);

	// Kick drum on beat 1: short membrane thump to mark the downbeat
	const kickSynth = new Tone.MembraneSynth({
		pitchDecay: 0.04,
		octaves: 6,
		envelope: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.1 }
	}).connect(gainNode);

	return {
		/** Place one beat, including its accent, on the Web Audio clock. */
		play(time: number, beat: number): void {
			if (beat === 0) kickSynth.triggerAttackRelease('C1', '16n', time, 0.7);
			else rideSynth.triggerAttackRelease('16n', time, 0.4);
			if (beat === 1 || beat === 3) hihatSynth.triggerAttackRelease('32n', time, 0.5);
		},
		/** Disconnect even the hits already handed to Web Audio when a player stops. */
		dispose(): void {
			for (const node of [kickSynth, rideSynth, hihatSynth, rideFilter, hihatFilter]) node.dispose();
		}
	};
}

/**
 * Queue the entire opening bar before the page starts drawing the session.
 * A single busy page task can outlast Tone's lookahead and swallow a click.
 * Use a separate kit so a stop can silence future beats without leaving
 * automation on the running metronome or the next count after Resume.
 */
export function queuePracticeCountIn(
	start: number, [numerator, denominator]: readonly [number, number], tempo: number
): void {
	if (!tone || !gainNode) throw new Error('Warm up the metronome before counting in');
	openingKit?.dispose();
	openingKit = createKit(tone, gainNode);
	const beatSeconds = 60 / tempo * 4 / denominator;
	for (let beat = 0; beat < numerator; beat++) {
		openingKit.play(start + beat * beatSeconds, beat);
	}
}

/**
 * Wrap a Sequence callback so a beat Tone delivers twice sounds once.
 *
 * Tone's clock can process one tick in two consecutive passes. Each pass
 * covers [previous end, currentTime + lookAhead), and `TickSource` walks it by
 * adding tick durations; when a pass ends exactly on a tick, accumulated
 * rounding can put the tick inside that pass AND, recomputed from scratch,
 * inside the next. The render-quantum clock pins where a pass CAN end on a
 * beat: at 240 BPM, beat 102 at 44.1 kHz (all three recorded failures,
 * 2026-10-01) and beat 3 of every bar at 48 kHz. A synth started twice at one
 * instant throws in `Source.start` ("Start time must be strictly greater than
 * previous start time"), and the throw makes Tone skip the rest of that pass's
 * ticks. The re-delivery is the same tick recomputed, so its time can come
 * back a rounding error LATER than the first — Tone's check calls anything
 * within 1e-6 s the same instant. Beats within one sequence are a beat apart
 * (0.2 s at lick practice's 300 BPM ceiling), so a time within
 * SAME_BEAT_SECONDS of the last one played is a re-delivery.
 *
 * Since the same day `guardTickRedelivery` (tick-redelivery.ts) drops the
 * re-delivered tick at the transport clock, before it reaches any event, so
 * this no longer sees one. It stays as the inner layer: the metronome is the
 * one consumer where a duplicate THROWS rather than doubling a note, and this
 * guard does not depend on a hook into Tone's private clock.
 */
const SAME_BEAT_SECONDS = 0.001;

/** Deduplicate near-identical Sequence callback times before a synth can be started twice. */
function playEachBeatOnce(
	play: (time: number, beat: number) => void
): (time: number, beat: number) => void {
	let lastTime = -Infinity;
	return (time, beat) => {
		if (time < lastTime + SAME_BEAT_SECONDS) return;
		lastTime = time;
		play(time, beat);
	};
}

/**
 * Pre-create metronome synths so the audio graph is stable before the
 * first beat needs to fire. Call this during instrument loading, well
 * before the first playPhrase().
 */
export async function warmUpMetronome(): Promise<void> {
	await ensureSynths();
}

/**
 * Schedule a jazz metronome pattern for a given number of bars.
 * Ride on every beat, hi-hat chick on 2 & 4.
 * Must be called before Transport.start().
 *
 * @param beatsPerBar - Beats per bar (typically 4)
 * @param bars - Number of bars (null = loop indefinitely)
 * @param startAt - Transport time of the first beat. Prefer tick notation
 *   (e.g. `` `${8 * transport.PPQ}i` ``) over '2m': bar-based times convert
 *   through the STICKY global Transport.timeSignature, which a prior
 *   playback in another meter may have left at 3.
 * @param isStillCurrent - Optional predicate checked after the internal
 *   awaits, before the sequence slot is touched. `playPhrase` passes its
 *   generation guard: a `stopPlayback()` or a newer phrase landing in those
 *   awaits has already released the slot — or is about to own it — so a
 *   stale continuation must neither leave a sequence started on the stopped
 *   transport nor dispose the newer phrase's.
 */
export async function scheduleMetronome(
	beatsPerBar: number,
	bars: number | null,
	startAt: string | number = 0,
	isStillCurrent: () => boolean = () => true,
	denominator = 4
): Promise<void> {
	await ensureSynths();
	const Tone = await getTone();
	if (!isStillCurrent()) return;

	disposeKitSequences();
	sequenceEnd = openEnd();
	sequence = createKitSequence(Tone, beatsPerBar, denominator, bars, startAt, sequenceEnd);
	if (bars === null) loopingMeter = { numerator: beatsPerBar, denominator };
}

/** The kit's click on every beat of the meter, playing only before `end` (part-handoff.ts). */
function createKitSequence(
	Tone: ToneModule, numerator: number, denominator: number, bars: number | null, startAt: string | number, end: PartEnd
) {
	const transport = Tone.getTransport();
	const subdivision = `${transport.PPQ * 4 / denominator}i` as const;
	const beats = Array.from({ length: numerator * (bars ?? 1) }, (_, i) => i % numerator);
	const clicks = new Tone.Sequence(playBefore(transport, end, playEachBeatOnce(runningKit!.play)), beats, subdivision);
	clicks.loop = bars === null;
	clicks.start(startAt);
	return clicks;
}

/** Hand an open click loop over at the phrase downbeat, preserving a finite count-in. */
export function continueMetronome([numerator, denominator]: readonly [number, number], startTick: number): void {
	if (!loopingMeter || !sequence || !tone) return;
	if (loopingMeter.numerator === numerator && loopingMeter.denominator === denominator && startTick >= (loopingMeter.startTick ?? 0)) return;

	const now = tone.getTransport().ticks;
	retiringClicks.push({ sequence, end: sequenceEnd });
	// The outgoing click plays every beat before the new downbeat and none from
	// it. Never `sequence.stop`: on a running transport that drops the looping
	// beat due between the scheduler's last pass and now (part-handoff.ts).
	retiringClicks = retiringClicks.filter(click => {
		endBefore(click.end, startTick);
		if (click.end.tick <= now) { click.sequence.dispose(); return false; }
		return true;
	});
	sequenceEnd = openEnd();
	sequence = createKitSequence(tone, numerator, denominator, null, `${startTick}i`, sequenceEnd);
	loopingMeter = { numerator, denominator, startTick };
}

function disposeKitSequences(): void {
	openingKit?.dispose();
	openingKit = null;
	sequence?.dispose();
	sequence = null;
	loopingMeter = null;
	for (const click of retiringClicks) click.sequence.dispose();
	retiringClicks = [];
}

/**
 * Schedule a finite run of count-in clicks from transport 0: woodblock tocks,
 * downbeats accented. A distinct voice on purpose — pair with
 * `scheduleMetronome(beatsPerBar, bars, startAt)` (startAt in ticks — see its
 * doc) so the kit enters exactly where the tocks stop and the texture change
 * marks the entrance.
 * Must be called before Transport.start(). Clicks stay on the same quarter
 * grid as the kit, so `getMetronomeBleedOnsets` needs no special casing.
 */
export async function scheduleCountInClicks(
	beatsPerBar: number, bars: number, isStillCurrent: () => boolean = () => true
): Promise<void> {
	await ensureSynths();
	const Tone = await getTone();
	if (!isStillCurrent()) return;

	if (countInSequence) {
		countInSequence.dispose();
		countInSequence = null;
	}

	const totalBeats = beatsPerBar * bars;
	const allBeats = Array.from({ length: totalBeats }, (_: unknown, i: number) => i % beatsPerBar);

	countInSequence = new Tone.Sequence(
		playEachBeatOnce((time: number, beat: number) => {
			woodblockSynth!.triggerAttackRelease(beat === 0 ? 'A5' : 'E5', '32n', time, beat === 0 ? 0.9 : 0.6);
		}),
		allBeats,
		'4n'
	);
	countInSequence.start(0);
	countInSequence.loop = false;
}

/** Set metronome volume from the settings knob (0-1); METRONOME_TRIM applies underneath. */
export async function setMetronomeVolume(volume: number): Promise<void> {
 setMixerLevels({ click: volume });
 await ensureSynths();
}

/** Stop and dispose the metronome sequences (kit and count-in) */
export function disposeMetronome(): void {
	disposeKitSequences();
	if (countInSequence) {
		countInSequence.dispose();
		countInSequence = null;
	}
}
