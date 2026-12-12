import { DRUM_SPACE_RECIPE } from './scenarios/blues-drum-space';
import { PitchDetector } from 'pitchy';
import { createOctaveStabilizer, detectFrame } from '$lib/audio/pitch-frame';
import { createSoloObserver, type SoloObservationWindow } from '$lib/audio/solo-observer';
import type { RollingBackingBar } from '$lib/audio/backing-rolling';
import type { DrumEvent } from '$lib/audio/backing-generation';

export type DrumSpaceCondition = 'listening' | 'withheld';
export interface DrumSpaceDecision {
	sourceBars: [number, number];
	attacks: [number, number];
	responseBar: number;
	strokes: Pick<DrumEvent, 'drum' | 'absBeat'>[];
}

/** Measure the fixed recording during setup. Release each frame to the observer only after it sounds. */
export async function createDrySoloReader(pcm: Float32Array, sampleRate: number, sessionId: string, totalBars: number, tempo: number = DRUM_SPACE_RECIPE.tempo,
	/** Have the early reading of a bar say where the sax stopped, and on which note. */
	reportReleases = false) {
	const size = 4096;
	const frame = new Float32Array(size);
	const detector = PitchDetector.forFloat32Array(size);
	const stabilizer = createOctaveStabilizer();
	const observer = createSoloObserver({ sessionId, tempo, beatsPerBar: 4, totalBars, ...(reportReleases ? { reportReleases: true as const } : {}) });
	const hop = Math.round(sampleRate / 60);
	const frames: { time: number; rms: number; midi: number | null; clarity: number }[] = [];
	for (let end = size; end <= pcm.length; end += hop) {
		frame.set(pcm.subarray(end - size, end));
		const time = end / sampleRate;
		const { reading } = detectFrame(frame, time, detector, stabilizer, { sampleRate, windowAnchor: 'end' });
		let energy = 0;
		for (const value of frame) energy += value * value;
		const pitched = reading && !reading.warmup && !reading.octaveUp;
		frames.push({ time, rms: Math.min(1, Math.sqrt(energy / size)),
			midi: pitched ? reading.midi : null, clarity: pitched ? reading.clarity : 0 });
		if (frames.length % 60 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
	}
	let next = 0;
	return {
		advance(seconds: number) {
			while (next < frames.length && frames[next].time <= seconds) {
				const { time, rms, midi, clarity } = frames[next++];
				observer.push({ timeSeconds: time, availableAtSeconds: seconds, inputAvailable: true,
					rms, midi, clarity, backingMidi: [], nearBackingTransient: false });
			}
		},
		windows: () => observer.snapshot(),
		/** What has been heard of the bar still sounding; see the observer's `preview`. */
		preview: (seconds: number) => observer.preview(seconds)
	};
}

/** At commit, two completed dense bars can affect the first bar still open after them. */
export function makeDrumSpace(bar: RollingBackingBar, windows: readonly SoloObservationWindow[], now: number) {
	const i = bar.fromBar;
	const first = windows[i - 3], second = windows[i - 2];
	const dense = (w?: SoloObservationWindow) => w?.status === 'active' && w.confidence >= .7 && w.noteDensity >= .75;
	if (!dense(first) || !dense(second) || second.availableAtSeconds > now || now >= second.endSeconds + (second.endSeconds - second.startSeconds)) return;
	const optional = (e: { role?: string; drum: string }) => e.role === 'commentary' && (e.drum === 'snare' || e.drum === 'kick');
	const strokes = bar.drumEvents.filter(optional);
	if (!strokes.length) return;
	const drumEvents = bar.drumEvents.filter(event => !optional(event));
	const development = bar.ensembleDevelopment;
	const drumPhrases = development.drumPhrases?.map(phrase => ({ ...phrase,
		hits: phrase.hits.filter(hit => !optional(hit)),
		commentary: { ...phrase.commentary, hits: phrase.commentary.hits.filter(hit => !optional(hit)) }
	}));
	const ticks = [...bar.bassEvents, ...bar.compEvents, ...drumEvents].map(e => parseInt(e.time, 10));
	const played: RollingBackingBar = { ...bar, drumEvents, earliestTick: ticks.length ? Math.min(...ticks) : bar.startTick,
		ensembleDevelopment: { ...development, ...(drumPhrases && { drumPhrases }) } };
	const decision: DrumSpaceDecision = { sourceBars: [first.barIndex, second.barIndex], attacks: [first.attackCount, second.attackCount],
		responseBar: i, strokes: strokes.map(({ drum, absBeat }) => ({ drum, absBeat })) };
	return { played, decision };
}

export async function prepareRecordedTenor(context: AudioContext, destination: AudioNode, chart: 'blues-drum-space' | 'rhythm-reply' | 'fly-snare-variation' | 'blues-solo-arc' | 'rhythm-solo-setups' | 'fly-keys-answer') {
	const response = await fetch('/musicality/' + chart + '/tenor.wav');
	if (!response.ok) throw new Error('The sax recording could not be loaded.');
	const buffer = await context.decodeAudioData(await response.arrayBuffer());
	let source: AudioBufferSourceNode | undefined;
	return { buffer, start(time: number) {
			source = context.createBufferSource(); source.buffer = buffer;
			source.connect(destination); source.start(time);
		},
		stop() { source?.stop(); source?.disconnect(); source = undefined; }
	};
}

export async function prepareBluesTrial(context: AudioContext, destination: AudioNode, sessionId: string, bars: number) {
	const tenor = await prepareRecordedTenor(context, destination, 'blues-drum-space');
	const reader = await createDrySoloReader(tenor.buffer.getChannelData(0), tenor.buffer.sampleRate, sessionId, bars);
	return { ...tenor, advance: reader.advance,
		respond(bar: RollingBackingBar, now: number) { return makeDrumSpace(bar, reader.windows(), now); }
	};
}
