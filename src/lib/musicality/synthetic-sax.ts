/** Concert-pitch score shared by the listening test and its audition WAV. Beats start at zero. */
export interface SaxCue { beat: number; beats: number; midi: number }

export const syntheticSoloTempo = 120;
export const syntheticSoloBars = 12;
export const syntheticSoloScore: SaxCue[] = [
	{ beat: 0.5, beats: 1, midi: 62 }, { beat: 2, beats: 1.5, midi: 65 },
	...[67, 69, 71, 74, 72, 71, 69, 67, 64, 67, 69, 71, 72, 74, 71, 67]
		.map((midi, i) => ({ beat: 4 + i / 2, beats: 0.47, midi })),
	{ beat: 12, beats: 0.8, midi: 64 }, { beat: 13.5, beats: 0.8, midi: 67 },
	// A4 sustains through Dm7 into G7, where its function changes from fifth to ninth.
	{ beat: 16, beats: 8, midi: 69 },
	// Bars 7 and 8 are empty. Two offbeat pairs follow in bars 9 and 10.
	{ beat: 32.5, beats: 0.65, midi: 65 }, { beat: 33.5, beats: 0.65, midi: 69 },
	{ beat: 36.5, beats: 0.65, midi: 67 }, { beat: 37.5, beats: 0.65, midi: 71 },
	{ beat: 40, beats: 2, midi: 72 }, { beat: 42.5, beats: 0.75, midi: 67 },
	{ beat: 44, beats: 3, midi: 69 }
];

/** A deterministic monophonic reed-like waveform with a shaped attack and light vibrato. */
export function renderSyntheticSax(score: readonly SaxCue[], sampleRate: number, tempo = syntheticSoloTempo): Float32Array<ArrayBuffer> {
	const secondsPerBeat = 60 / tempo;
	const samples = new Float32Array(syntheticSoloBars * 4 * secondsPerBeat * sampleRate);
	for (const note of score) {
		const start = Math.round(note.beat * secondsPerBeat * sampleRate);
		const length = Math.round(note.beats * secondsPerBeat * sampleRate);
		const hz = 440 * 2 ** ((note.midi - 69) / 12);
		let phase = 0;
		for (let i = 0; i < length; i++) {
			const t = i / sampleRate;
			const vibrato = 8 * Math.min(1, t * 3) * Math.sin(2 * Math.PI * 5.2 * t);
			phase += 2 * Math.PI * hz * 2 ** (vibrato / 1200) / sampleRate;
			const envelope = Math.min(1, t / 0.014, (length - i) / (sampleRate * 0.035));
			samples[start + i] = 0.22 * envelope * (Math.sin(phase) + 0.5 * Math.sin(phase * 2)
				+ 0.31 * Math.sin(phase * 3) + 0.14 * Math.sin(phase * 4));
		}
	}
	return samples;
}
