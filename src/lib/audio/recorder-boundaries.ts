import { midiToFrequency } from '$lib/music/intervals';
import type { DetectedNote } from '$lib/types/audio';
import type { PitchReading } from './pitch-frame';

export type BoundaryReason = 'brief pitch excursion' | 'unstable octave' | 'continuous tone' | 'sample discontinuity';

export interface BoundaryEvidence {
	notes: DetectedNote[];
	/** Cost of reading this attack as a continuation. Infinity protects it. */
	skipCosts: number[];
	reasons: (BoundaryReason | null)[];
}

export interface RecorderSignal {
	samples: Float32Array;
	sampleRate: number;
	/** Index time of the scheduled entrance, in seconds from sample zero. */
	anchorOffset: number;
}

/** How far the cycle after a missing packet may differ from the one before
 * it, as a share of the tone's level. Neighbouring cycles of a held note are
 * alike; a tone that resumes elsewhere in its cycle differs by its whole
 * level and more. */
const RESUME_DIFFERENCE = 0.35;
/** Level of the half cycle at the cut against the two cycles at that edge.
 * A fade or an attack is under it: the tone was not cut, it stopped. */
const CUT_LEVEL = 0.5;
/** Web Audio renders in blocks this long, and a stream that falls behind
 * drops samples one block ahead of the zeros it puts in (about a quarter of
 * the takes one browser test saved, 2026-12-16). Only the last block before the zeros is sure
 * to belong to one piece of the tone. */
const RENDER_BLOCK = 128;

type PacketEvidence = 'missing packet' | 'separate stop' | null;

/** A missing microphone packet can insert a short run of exact zeros. Only
 * identify a digital pause if the tone ran at its level right up to both cut
 * edges and, with the zeros taken out, goes on from where it stopped.
 * A fading release or a new attack fails those checks. Both are read from
 * the cycles around the cut and not from the two samples at it: until
 * 2026-12-16 a cut near a zero crossing was never recognised. */
function packetEvidence(samples: Float32Array, start: number, end: number, center: number, sampleRate: number, hz: number): PacketEvidence {
	const period = sampleRate / hz;
	const cycle = Math.round(period);
	const half = Math.round(cycle / 2);
	// Compare the last whole block and not the cycle that reaches back over
	// the cut. On a low note a block is too little of the cycle to tell a
	// tone that resumed from one that did not, so there the cycle stands.
	const low = cycle > 2 * RENDER_BLOCK;
	const span = low ? cycle : Math.min(cycle, RENDER_BLOCK);
	/** RMS level of the samples in `[from, to)`. */
	const rms = (from: number, to: number): number => {
		let power = 0;
		for (let i = from; i < to; i++) power += samples[i] ** 2;
		return Math.sqrt(power / (to - from));
	};
	/** RMS of the difference between `count` samples from `a` and the `count` from `b`. */
	const difference = (a: number, b: number, count: number): number => {
		let power = 0;
		for (let k = 0; k < count; k++) power += (samples[a + k] - samples[b + k]) ** 2;
		return Math.sqrt(power / count);
	};
	for (let i = start; i < end; i++) {
		if (samples[i] !== 0) continue;
		const left = i;
		while (i < end && samples[i] === 0) i++;
		const length = i - left;
		if (length < 0.002 * sampleRate || length > 0.025 * sampleRate || i >= end) continue;
		if (left < 2 * cycle || i + 2 * cycle > samples.length) continue;
		const before = rms(left - 2 * cycle, left);
		const after = rms(i, i + 2 * cycle);
		if (Math.min(before, after) < 0.01 || rms(left - half, left) < CUT_LEVEL * before ||
			rms(i, i + half) < CUT_LEVEL * after) continue;
		const allowed = RESUME_DIFFERENCE * Math.min(before, after);
		const resumed = difference(i + cycle - span, left - span, span) <= allowed;
		if (!resumed && !low) continue;
		// A low note the stream cut one block before the zeros. The stream
		// skips ahead, plays one block, is silent for as long as it skipped
		// and is then back on its own timeline: all 16 events in 60 takes of
		// a held C3 (2026-12-22), and the cuts of 2026-12-16 measured again.
		// So where the block is too little to compare, two things must hold.
		// The block runs on into the tone after the zeros, as on a higher
		// note; and a whole cycle of that tone continues the tone from BEFORE
		// the cut, with the zeros and the block left in place. The second is
		// what a tone that came back anywhere else cannot do. Put into the
		// corpora's steady low tones: 343 of 348 recognised, 0 of 1,039 that
		// resume a quarter, third or half cycle away (the block alone: 3).
		const back = Math.round(Math.ceil((length + RENDER_BLOCK + cycle) / period) * period);
		const skippedBlock = low && i >= back &&
			difference(i + cycle - RENDER_BLOCK, left - RENDER_BLOCK, RENDER_BLOCK) <= allowed &&
			difference(i, i - back, cycle) <= allowed;
		if (!resumed && !skippedBlock) continue;
		// The split can lag both a real attack and the lost packet. Look
		// back to the start of this tone, excluding the packet itself.
		const stopped = (from: number, to: number): boolean => {
			for (let j = from; j + cycle <= to; j += half) {
				if (rms(j, j + cycle) < CUT_LEVEL * Math.min(before, after)) return true;
			}
			return false;
		};
		if (stopped(start, left) || stopped(i, Math.min(center, samples.length))) return 'separate stop';
		return 'missing packet';
	}
	return null;
}

/** How far before and after a boundary a packet the stream lost is looked
 * for, in seconds. The boundary can sit a whole analyser window after the
 * loss: frames are stamped at their window's end, and one that holds the
 * loss may not read. */
const PACKET_BEFORE = 0.105;
const PACKET_AFTER = 0.08;

/** Inspect packet continuity near the onset, as far as the recording reaches. */
function packetEvidenceNear(signal: RecorderSignal, previousOnset: number, onset: number, hz: number): PacketEvidence {
	const { samples, sampleRate, anchorOffset } = signal;
	const center = Math.round((onset + anchorOffset) * sampleRate);
	// On a short note the lookback can reach silence or a packet that
	// preceded the note itself. Neither explains this split.
	const previous = Math.round((previousOnset + anchorOffset) * sampleRate);
	const start = Math.max(2, previous, center - Math.round(PACKET_BEFORE * sampleRate));
	const end = Math.min(samples.length, center + Math.round(PACKET_AFTER * sampleRate));
	return start < end ? packetEvidence(samples, start, end, center, sampleRate, hz) : null;
}

/** A stream clock can splice two samples in a held note. The resulting click
 * disturbs pitch periodicity just like a tongue. Look for the two adjacent
 * curvature outliers of a waveform step, surrounded by a steady envelope.
 * Musical attacks and fades carry energy over many more samples. */
function hasSampleDiscontinuity(signal: RecorderSignal, onset: number): boolean {
	const { samples, sampleRate, anchorOffset } = signal;
	const center = Math.round((onset + anchorOffset) * sampleRate);
	const radius = Math.round(0.08 * sampleRate);
	const start = center - radius;
	const end = center + radius;
	if (start < 2 || end >= samples.length) return false;
	const curvature = (i: number) => Math.abs(samples[i] - 2 * samples[i - 1] + samples[i - 2]);
	let peak = start;
	for (let i = start + 1; i <= end; i++) {
		if (curvature(i) > curvature(peak)) peak = i;
	}
	const spike = curvature(peak);
	const block = Math.round(0.02 * sampleRate);
	if (spike < 0.01 || peak - 3 * block < 2 || peak + 3 * block >= samples.length) return false;
	let minPower = Infinity;
	let maxPower = 0;
	for (let j = -3; j < 3; j++) {
		let power = 0;
		for (let i = peak + j * block; i < peak + (j + 1) * block; i++) {
			if (Math.abs(i - peak) > 2 && curvature(i) * 16 > spike) return false;
			power += samples[i] ** 2;
		}
		minPower = Math.min(minPower, power);
		maxPower = Math.max(maxPower, power);
	}
	return minPower >= 0.85 * maxPower && spike >= 0.10 * Math.sqrt(maxPower / block);
}

/** Use pitch windows as independent evidence for the recorder's candidate notes.
 * The scoring segmenter keeps its own interpretation. Frame times here are
 * window ENDS, as supplied by live capture and the recorder's PCM replay. */
export function recorderBoundaries(input: DetectedNote[], readings: PitchReading[], tempo: number, signal?: RecorderSignal): BoundaryEvidence {
	const frames = readings.map(r => ({ r, t: r.time - (r.analysisWindowSeconds ?? 0.086) / 2 }));
	const beat = 60 / tempo;
	const notes = input.map(n => ({ ...n }));
	const skipCosts = input.map(() => Infinity);
	const reasons = input.map((): BoundaryReason | null => null);
	for (const [i, note] of input.entries()) {
		const prev = input[i - 1];
		const next = input[i + 1];
		const end = note.onsetTime + note.duration;
		const inside = frames.filter(f => f.t >= note.onsetTime && f.t < end);
		const matching = inside.filter(f => (f.r.midi - note.midi) % 12 === 0);
		// Time every note by ONE measure: the first pitched window on it. A
		// boundary reaches here from an attack onset, from a re-articulation
		// check that fired where the fingers moved, or from the pitch change,
		// which the segmenter stamps at the END of the first window on the new
		// pitch. Those differ by up to 100 ms on the same slur, and which one
		// a note got moved with the frame phase: Dexter Gordon - Go's last 54
		// started at 5.924 s at one phase of five and 6.022 s at the others,
		// and its pickup was fitted as a triplet or as eighths (0 edits or 5).
		// Until 2026-12-16 a boundary within 65 ms of that window was left
		// alone, which kept both. Over the 14 recorder takes at five frame
		// phases the corrections needed fell from 111 to 85, the same 12 at
		// the phase the baseline replays at, and no take is worse at any.
		// Over 277 other practice takes of the same licks (a private
		// archive, not in the repository) the effect is small: 6579
		// corrections before and 6548 after at five phases, 3460 and 3458 on
		// the 208 that scored 90% or more, and 119 takes read alike at every
		// phase where 106 did.
		// A repeated note keeps its attack: no window can see that boundary.
		if (!prev || prev.midi % 12 !== note.midi % 12) {
			const left = Math.max(note.onsetTime - 0.14, prev ? (prev.onsetTime + note.onsetTime) / 2 : 0);
			const near = frames.filter(f => f.t >= left && f.t < Math.min(end, note.onsetTime + 0.22));
			const stable = near.find((f, j) => (f.r.midi - note.midi) % 12 === 0 &&
				j + 1 < near.length && (near[j + 1].r.midi - note.midi) % 12 === 0 &&
				near[j + 1].t - f.t < 0.04);
			if (stable && (!next || stable.t < (note.onsetTime + next.onsetTime) / 2)) {
				notes[i].onsetTime = stable.t;
				notes[i].duration = end - stable.t;
			}
		}
		// The last segment can extend to a much later click or file end.
		// A sustained note still has pitched energy near that end; a long
		// empty tail is silence, irrespective of the notation prior.
		if (matching.length >= 3) {
			const peak = Math.max(...matching.map(f => f.r.rms));
			const last = matching.filter(f => f.r.rms >= 0.10 * peak).at(-1);
			if (last && end - last.t > Math.max(0.30, beat * 0.70)) {
				notes[i].duration = Math.max(0.01, last.t + 0.025 - notes[i].onsetTime);
			}
		}
		if (prev && next && !note.ghost && note.duration < Math.min(0.23, beat * 0.34) &&
			inside.length >= 2 && matching.length <= 1) {
			// A short pitch excursion with almost no windows on that pitch can
			// explain a transition. A real short note with a stable pitch wins.
			skipCosts[i] = 0.015;
			reasons[i] = 'brief pitch excursion';
		}
		if (prev && next && !note.ghost && note.duration < Math.min(0.28, beat * 0.38) &&
			(Math.abs(prev.midi - note.midi) === 12 || Math.abs(next.midi - note.midi) === 12)) {
			const exact = inside.filter(f => f.r.midi === note.midi);
			const otherOctave = matching.length - exact.length;
			if ((otherOctave >= 2 && otherOctave > exact.length) ||
				(exact.length >= 2 && exact.at(-1)!.r.rms < 0.6 * exact[0].r.rms && note.clarity < 0.95)) {
				skipCosts[i] = 0.025;
				reasons[i] = 'unstable octave';
			}
		}
		if (note.ghost || !prev || prev.midi !== note.midi) continue;
		const near = frames.filter(f => Math.abs(f.t - note.onsetTime) <= 0.095);
		const onPitch = near.every(f => f.r.midi === note.midi);
		// A packet the stream lost is read from the samples, and it is asked
		// before the windows are: the windows that hold the loss are the ones
		// that fail. On a C3 a block out of place and a block of zeros leave
		// no window a reading for a tenth of a second (2026-12-22), and the
		// hole they leave is the boundary being judged.
		const packet = signal && onPitch &&
			packetEvidenceNear(signal, prev.onsetTime, note.onsetTime, midiToFrequency(note.midi + note.cents / 100));
		if (packet === 'separate stop') {
			// Override even a short candidate marked optional above.
			skipCosts[i] = Infinity;
			reasons[i] = null;
			continue;
		}
		const tracked = near.length >= 6 && !near.some((f, j) => j && f.t - near[j - 1].t > 0.038);
		// A tracked, continuously periodic tone through the boundary can be
		// one note. Never make a gap, tongue disturbance, or energy stop
		// optional solely because two adjacent notes share a pitch.
		if (packet === 'missing packet' || (tracked && signal && onPitch && hasSampleDiscontinuity(signal, note.onsetTime))) {
			// The exact sample discontinuity is positive evidence for a single
			// note, even when its click happens to land on a legal grid slot.
			skipCosts[i] = -0.12;
			reasons[i] = 'sample discontinuity';
			continue;
		}
		if (!tracked) continue;
		const floors = near.map(f => f.r.bandRmsMin);
		if (floors.some(v => v == null) || near.some(f =>
			(f.r.midi - note.midi) % 12 !== 0 || (f.r.shapeBreak ?? 0) < 0.90)) continue;
		const middle = near.filter(f => Math.abs(f.t - note.onsetTime) < 0.035);
		const before = near.filter(f => f.t < note.onsetTime - 0.035);
		const after = near.filter(f => f.t > note.onsetTime + 0.035);
		if (!middle.length || !before.length || !after.length) continue;
		// A bright transient followed by a persistently brighter tone is an
		// audible reed reset even if its envelope stays level.
		const brightness = (part: typeof frames) => {
			const values = part.flatMap(f => f.r.brightness == null ? [] : [f.r.brightness]);
			return values.reduce((a, b) => a + b, 0) / values.length;
		};
		if (near.some(f => (f.r.brightnessLift ?? 0) >= 4.25) && brightness(after) - brightness(before) >= 3.6) continue;
		const valley = Math.min(...middle.map(f => f.r.bandRmsMin!));
		const shoulders = Math.min(Math.max(...before.map(f => f.r.bandRmsMin!)),
			Math.max(...after.map(f => f.r.bandRmsMin!)));
		if (valley >= 0.70 * shoulders) {
			reasons[i] = 'continuous tone';
			skipCosts[i] = near.every(f => (f.r.shapeBreak ?? 0) >= 0.95) ? 0.015 : 0.045;
		}
	}
	return { notes, skipCosts, reasons };
}
