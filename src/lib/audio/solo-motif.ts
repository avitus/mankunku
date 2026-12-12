import { matchesBacking, type SoloObservationFrame } from './solo-observer';

export interface HeardMotif {
	pitches: number[];
	/** Relative attack beats on the swung performance clock. */
	offsets: number[];
	sourceBar: number;
}
interface PitchRun {
	center: number;
	frames: number;
	time: number;
}

function includePitch(run: PitchRun, pitch: number): void {
	run.frames++;
	run.center += (pitch - run.center) / run.frames;
}

export type MotifPlayer = 'piano' | 'bass';

function matches(a: HeardMotif, b: HeardMotif): boolean {
	return a.pitches.every((pitch, i) => pitch - a.pitches[0] === b.pitches[i] - b.pitches[0]
		&& Math.abs(a.offsets[i] - b.offsets[i]) < 0.22);
}

interface MotifListener {
	observe(frame: SoloObservationFrame): void;
	claim(now: number): { motif: HeardMotif; player: MotifPlayer } | undefined;
	heard(now: number): { pitches: number[]; breath: number } | undefined;
	sounded(motif: HeardMotif, player: MotifPlayer): void;
}

/** One continuous phrase stream. Only a fresh measured breath can present a call. */
export function createMotifListener(tempo: number, swing: number): MotifListener {
	const beat = 60 / tempo;
	let attacks: PitchRun[] = [];
	let candidate: PitchRun | null = null;
	let active: PitchRun | null = null;
	let quietSince = -1;
	let lastFrame = -1;
	let onset: number | null = null;
	// A finite take can finish at most one answer per bar. Intervening material
	// does not erase who last played a particular cell.
	const answers: { motif: HeardMotif; player: MotifPlayer }[] = [];
	const grid = [0, swing, 1, 1 + swing, 2, 2 + swing];

	function clear(): void {
		attacks = [];
		active = null;
		candidate = null;
		quietSince = -1;
		onset = null;
	}
	function observe(frame: SoloObservationFrame): void {
		const t = frame.timeSeconds;
		if (lastFrame >= 0 && t - lastFrame > 0.15) clear();
		lastFrame = t;
		if (!frame.inputAvailable) { clear(); return; }
		if (frame.rms < 0.004) {
			if (quietSince < 0) quietSince = t;
			if (t - quietSince > 0.1) active = null;
			candidate = null;
			return;
		}
		const gap = quietSince < 0 ? 0 : t - quietSince;
		if (gap > beat * 1.05) clear();
		if (gap >= 0.045) {
			onset = t;
			active = null;
		}
		quietSince = -1;
		const pitch = frame.midi;
		if (pitch === null || frame.clarity < 0.86 || frame.nearBackingTransient || matchesBacking(pitch, frame.backingMidi)) { candidate = null; return; }
		// Vibrato and a scooped entrance can cross the rounding boundary between
		// two MIDI notes. Track the continuous pitch before naming the attack.
		if (active && Math.abs(pitch - active.center) < 0.72) {
			includePitch(active, pitch);
			candidate = null;
			onset = null;
			return;
		}
		if (!candidate || Math.abs(pitch - candidate.center) >= 0.72) {
			candidate = { center: pitch, frames: 1, time: t };
			return;
		}
		includePitch(candidate, pitch);
		if (t - candidate.time < 0.035) return;
		active = { ...candidate, time: onset ?? candidate.time };
		if (attacks.length <= 4) attacks.push(active);
		candidate = null;
		onset = null;
	}
	function claim(now: number): ReturnType<MotifListener['claim']> {
		if (attacks.length !== 4 || now < lastFrame || now - attacks[3].time > 3.8 * beat ||
			quietSince < 0 || now - quietSince < 0.17 ||
			now - lastFrame > 0.12 || now - quietSince > 2 * beat) return;
		const first = attacks[0].time;
		const pitches = attacks.map(a => Math.round(a.center));
		const measured = attacks.map(a => (a.time - first) / beat);
		clear(); // An expired or consumed opening cannot ring again in a later bar.
		if (Math.max(...pitches) - Math.min(...pitches) > 17 || measured[3] > 2.82) return;
		const offsets = measured.map(value => grid.reduce((a, b) => Math.abs(a - value) <= Math.abs(b - value) ? a : b));
		if (offsets.some((v, i) => Math.abs(v - measured[i]) > 0.24 || (i > 0 && v <= offsets[i - 1]))) return;
		const motif: HeardMotif = { pitches, offsets, sourceBar: Math.floor(first / beat / 4) };
		const last = answers.findLast(a => matches(a.motif, motif));
		const player: MotifPlayer = last?.player === 'piano' ? 'bass' : 'piano';
		return { motif, player };
	}
	function heard(now: number): ReturnType<MotifListener['heard']> {
		return attacks.length && now - attacks.at(-1)!.time <= 3.8 * beat
			? { pitches: attacks.map(a => Math.round(a.center)), breath: quietSince < 0 ? 0 : now - quietSince } : undefined;
	}
	return { observe, claim, heard, sounded(motif: HeardMotif, player: MotifPlayer) { answers.push({ motif, player }); } };
}
