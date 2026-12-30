import { getClickGain, initAudio, setMasterVolume } from '$lib/audio/audio-context';
import { loadSampleLayer } from '$lib/audio/sample-loader';
import { DRUM_BUFFERS } from '$lib/audio/sample-maps';
import { settings } from '$lib/state/settings.svelte';
import { previewPhrase, type Clip } from './standard-prep';

export interface PreviewOptions {
	tempo: number;
	straight: boolean;
	ride: boolean;
}

/** The optional cymbal is a timing reference. It follows Click, independent of Melody. */
function ridePulse(context: AudioContext, sample: AudioBuffer, start: number, clip: Clip, tempo: number): () => void {
	const beat = 60 / tempo;
	const first = Math.floor(clip.offset / 24);
	const duration = (clip.offset % 24 + clip.notes.reduce((sum, [, d]) => sum + d, 0)) / 24;
	const sources: AudioBufferSourceNode[] = [];
	const end = start + duration * beat;
	function hit(position: number, volume: number): void {
		const time = start + position * beat;
		if (time >= end) return;
		const source = context.createBufferSource();
		const gain = context.createGain();
		source.buffer = sample;
		source.connect(gain).connect(getClickGain());
		gain.gain.setValueAtTime(volume, Math.max(time, end - 0.08));
		gain.gain.linearRampToValueAtTime(0, end);
		source.start(time);
		source.stop(end);
		sources.push(source);
	}
	for (let i = 0; i < duration; i++) {
		const backbeat = (first + i) % 2 === 1;
		hit(i, backbeat ? 0.32 : 0.22);
		if (backbeat) hit(i + clip.ratio, 0.15);
	}
	return () => sources.forEach(source => source.stop());
}

/** Play only the selected drafts. There is no practice session, recording or progress write. */
export function createStandardPlayer() {
	const state = $state({ id: '', note: -1, error: '' });
	let audio: typeof import('$lib/audio/playback') | undefined;
	const buffers: Record<string, AudioBuffer | undefined> = {};
	let stopRide: (() => void) | undefined;
	let generation = 0;

	function stop(): void {
		generation++;
		stopRide?.();
		stopRide = undefined;
		if (state.id) void audio?.stopPlayback();
		state.id = '';
		state.note = -1;
	}

	async function play(list: Clip[], options: PreviewOptions): Promise<void> {
		stop();
		if (!list.length) return;
		const request = generation;
		const current = () => generation === request;
		state.id = list[0].id;
		state.error = '';
		try {
			const context = await initAudio();
			if (!current()) return;
			audio ??= await import('$lib/audio/playback');
			if (!current()) return;
			if (!audio.isInstrumentLoaded('tenor-sax')) await audio.loadInstrument('tenor-sax', settings.masterVolume);
			if (!current()) return;
			setMasterVolume(settings.masterVolume);
			for (const clip of list) {
				const swing = options.straight ? 0.5 : clip.ratio;
				const ride = swing > 0.5 && options.ride;
				if (ride && !buffers.ride) {
					await loadSampleLayer({ ride: DRUM_BUFFERS.ride_soft })(context, buffers);
					if (!current()) return;
				}
				state.id = clip.id;
				state.note = -1;
				await audio.playPhrase(previewPhrase(clip), {
					tempo: options.tempo, swing, countInBeats: 0, metronomeEnabled: false, metronomeVolume: 0
				}, false, {
					tongueRepeats: true,
					countIn: { bars: 0, drums: false },
					onNote: event => { if (current()) state.note = event.sourceIndex; },
					onDemonstration: start => {
						if (current() && ride && buffers.ride) {
							stopRide = ridePulse(context, buffers.ride, start, clip, options.tempo);
						}
					}
				});
				if (!current()) return;
				stopRide?.();
				stopRide = undefined;
			}
		} catch {
			if (current()) state.error = 'Could not play this preview. Check the audio settings and try again.';
		} finally {
			if (current()) stop();
		}
	}

	return { state, play, stop };
}
