import { getProgramGain, getMelodyGain } from '$lib/audio/audio-context';
import { createSoloListener } from '$lib/audio/solo-listener';
import { createMotifListener } from '$lib/audio/solo-motif';
import { buildSchedule } from '$lib/audio/backing-track-schedule';
import type { BackingSignalSnapshot } from '$lib/audio/backing-signal-monitor';
import type { RollingBackingBar, RollingBackingDefinition } from '$lib/audio/backing-rolling';
import { arrangeExchangeBar, type MotifAnswer } from './motif-arrangement';

export interface PassedOpening {
	bar: number;
	pitches: number[];
	reason: 'The line continued' | 'No clear four-note cell' | 'No reply signal';
}

export interface MotifExchange {
	start(time: number): void;
	stop(): void;
	recording: Promise<Blob>;
	answers: MotifAnswer[];
	passes: PassedOpening[];
	arrange(bar: RollingBackingBar): RollingBackingBar;
	measure(read: () => BackingSignalSnapshot | null): void;
}

/** No sax score enters the exchange. Both inputs feed the same analyser and frame observer. */
export async function prepareMotifExchange(context: AudioContext, source: 'tenor' | 'microphone',
	score: RollingBackingDefinition, current: () => boolean, exactEcho = false): Promise<MotifExchange> {
	if (!current()) throw new DOMException('Cancelled', 'AbortError');
	if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record the exchange.');
	const beat = 60 / score.tempo;
	const ear = createMotifListener(score.tempo, score.swing);
	const destination = context.createMediaStreamDestination();
	const recorder = new MediaRecorder(destination.stream);
	const chunks: Blob[] = [];
	let finish!: (data: Blob) => void;
	const recording = new Promise<Blob>(resolve => { finish = resolve; });
	recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
	recorder.onstop = () => finish(new Blob(chunks, { type: recorder.mimeType }));
	let start = Infinity;
	let stopped = false;
	const program = getProgramGain();
	// Headphone mode uses an isolated input. The mic joins only the recorder.
	const isolated = buildSchedule([], [], [], 0, score.ppq, score.tempo);
	const answers: MotifAnswer[] = [];
	const passes: PassedOpening[] = [];
	let pending: MotifAnswer | undefined;
	const observed = new Set<number>();
	let listener: ReturnType<typeof createSoloListener> | undefined;
	function stop() {
		if (stopped) return;
		stopped = true;
		listener?.stop();
		if (recorder.state !== 'inactive') recorder.stop();
		else finish(new Blob());
		try { program.disconnect(destination); } catch { /* Setup was interrupted. */ }
		destination.stream.getTracks().forEach(track => track.stop());
	}
	try {
		program.connect(destination);
		listener = createSoloListener({ sessionId: score.sessionId, tempo: score.tempo, totalBars: score.totalBars, beatsPerBar: 4,
			...(source === 'tenor' ? { input: getMelodyGain() } : { onMicrophone: (mic: AudioNode) => mic.connect(destination) }),
			getPositionSeconds: t => t < start ? null : t - start,
			getBackingSchedule: () => isolated, onFrame: ear.observe });
		await listener.start();
		if (!current()) throw new DOMException('Cancelled', 'AbortError');
	} catch (error) { stop(); throw error; }

	return {
		start(time: number) { start = time; recorder.start(); },
		stop, recording, answers, passes,
		arrange(bar: RollingBackingBar) {
			const now = context.currentTime - start;
			const heard = ear.heard(now);
			const call = ear.claim(now);
			if (heard && !call) passes.push({ bar: bar.fromBar, pitches: heard.pitches,
				reason: heard.breath < .17 ? 'The line continued' : 'No clear four-note cell' });
			const arranged = arrangeExchangeBar(score, bar, call, exactEcho);
			if (arranged.answer) { pending = arranged.answer; observed.clear(); }
			return arranged.bar;
		},
		measure(read: () => BackingSignalSnapshot | null) {
			if (!pending) return;
			const offset = (context.currentTime - start) / beat - pending.responseBar * 4;
			if (offset > 3) {
				passes.push({ bar: pending.responseBar, pitches: pending.motif.pitches, reason: 'No reply signal' });
				pending = undefined;
				return;
			}
			const i = pending.motif.offsets.findIndex((v, i) => !observed.has(i) && offset >= v + 0.09 && offset < v + 0.32);
			if (i < 0) return;
			const signal = read()?.[pending.player === 'piano' ? 'comp' : 'bass'];
			if (!signal || signal.peak < 0.0001) return;
			observed.add(i);
			if (observed.size === 4) {
				ear.sounded(pending.motif, pending.player);
				answers.push(pending);
				pending = undefined;
			}
		}
	};
}
