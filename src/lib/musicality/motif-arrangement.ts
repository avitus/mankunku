import type { RollingBackingBar, RollingBackingDefinition } from '$lib/audio/backing-rolling';
import type { HeardMotif, MotifPlayer } from '$lib/audio/solo-motif';
import { CHORD_DEFINITIONS } from '$lib/music/chords';
import { pitchClassToNumber } from '$lib/audio/voicings';

export interface MotifAnswer {
	motif: HeardMotif;
	player: MotifPlayer;
	responseBar: number;
	pitches: number[];
}

function chordAt(score: RollingBackingDefinition, beat: number): number[] {
	const segment = score.harmony.findLast(s => 4 * s.startOffset[0] / s.startOffset[1] <= beat)!;
	const root = pitchClassToNumber(segment.chord.root);
	return CHORD_DEFINITIONS[segment.chord.quality].intervals.map(i => (root + i) % 12);
}

const registers = { bass: { low: 28, middle: 44, high: 55 }, piano: { low: 55, middle: 69, high: 83 } };

function register(pitches: number[], player: MotifPlayer): number[] {
	const { low, middle, high } = registers[player];
	const min = Math.min(...pitches), max = Math.max(...pitches);
	const shift = Math.round((middle - (min + max) / 2) / 12);
	const octaves = Math.max(Math.ceil((low - min) / 12), Math.min(shift, Math.floor((high - max) / 12)));
	return pitches.map(p => {
		const shifted = p + 12 * octaves;
		return shifted > high ? shifted - 12 : shifted;
	});
}

function voiceBelow(top: number, chord: number[]): number[] {
	const lower: number[] = [];
	// Prefer the third and seventh. Keep the harmony close enough for one hand.
	for (const pc of [chord[1], chord.at(-1)!, ...chord]) {
		const n = top - (top - pc + 120) % 12;
		if (n <= top - 2 && !lower.includes(n) && lower.every(other => Math.abs(n - other) >= 3)) lower.push(n);
		if (lower.length === 2) break;
	}
	return [...lower.sort((a, b) => a - b), top];
}

/** Voice-lead the last attack from the third heard note. Keys favour the third,
 * bass the fifth, leaving beat four free for the approach to the next root. */
function resolveEnding(pitches: number[], chord: number[], player: MotifPlayer): number {
	const third = pitches[2];
	const { low, high } = registers[player];
	const target = chord[player === 'piano' ? 1 : 2];
	const candidates = [];
	for (let n = Math.max(low, third - 6); n <= Math.min(high, third + 6); n++) {
		if (n !== third && n % 12 !== pitches[3] % 12 && chord.includes(n % 12)) candidates.push(n);
	}
	candidates.sort((a, b) => Math.abs(a - third) - Math.abs(b - third));
	return candidates.find(n => n % 12 === target) ?? candidates[0] ?? pitches[3];
}

/** Keep the walk and comp steady beneath the heard phrase. */
export function arrangeExchangeBar(score: RollingBackingDefinition, bar: RollingBackingBar,
	call?: { motif: HeardMotif; player: MotifPlayer }, exactEcho = false): { bar: RollingBackingBar; answer?: MotifAnswer } {
	const start = bar.fromBar * 4;
	const beat = 60 / score.tempo;
	const event = (offset: number, beats: number, velocity: number) => ({
		time: Math.round((start + offset) * score.ppq) + 'i', absBeat: start + Math.round(offset * 2) / 2,
		duration: beats * beat, velocity
	});
	const nextRoot = chordAt(score, start + 4)[0];
	const landing = bar.toBarExclusive === score.totalBars ? 36 + nextRoot : 35 + nextRoot;
	const bassEvents = [0, 1, 2, 3].map(offset => {
		const chord = chordAt(score, start + offset);
		const pc = chord[offset === 1 ? 1 : offset === 2 ? 2 : 0];
		const midi = offset === 3 ? landing : 36 + pc;
		return { ...event(offset, 0.84, 80), midi };
	});
	const compEvents = [{ ...event(1 + score.swing, 0.45, 54), notes: voiceBelow(60 + chordAt(score, start)[2], chordAt(score, start + 1)) }];
	let answer: MotifAnswer | undefined;
	if (call) {
		const { motif, player } = call;
		const pitches = register(motif.pitches, player);
		if (!exactEcho) pitches[3] = resolveEnding(pitches, chordAt(score, start + motif.offsets[3]), player);
		answer = { ...call, responseBar: bar.fromBar, pitches };
		compEvents.length = 0;
		if (player === 'bass') bassEvents.splice(0, 3); // Beat four approaches the next downbeat.
		for (const [i, offset] of motif.offsets.entries()) {
			const attack = event(offset, Math.min(i === 3 ? 0.69 : 0.48,
				(motif.offsets[i + 1] ?? 3) - offset - 0.06), i === 3 ? 105 : i === 0 ? 99 : 92);
			if (player === 'piano') {
				const shell = voiceBelow(pitches[i], chordAt(score, start + offset)).slice(0, -1);
				compEvents.push({ ...attack, velocity: attack.velocity - 23, notes: shell },
					{ ...attack, notes: [pitches[i]] });
			} else bassEvents.push({ ...attack, midi: pitches[i] });
		}
		bassEvents.sort((a, b) => a.absBeat - b.absBeat);
	}
	const ticks = [...bassEvents, ...compEvents, ...bar.drumEvents].map(e => parseInt(e.time, 10));
	return { bar: { ...bar, bassEvents, compEvents, earliestTick: Math.min(...ticks) }, answer };
}
