import type { BackingInstrument, BackingStyle } from '$lib/types/instruments';
import { backingKeyboardTrim } from './backing-keyboard-level';
import { BACKING_BASE_TRIMS, BACKING_BUS_COMPRESSOR, BACKING_PANS, DRUM_FAMILIES, ROOM_RETURN_GAIN, ROOM_SENDS, type BackingMixLevels, type DrumFamily } from './backing-mix';
import { backingOutputGain, connectBackingOutput } from './backing-output';
import { BACKING_INPUT_REFERENCE } from './mixer-policy';

/** The live scheduler and the offline bounce feed the same calibrated signal path. */
export function createBackingBus(context: BaseAudioContext, destination: AudioNode, volume: number) {
	const compressor = context.createDynamicsCompressor();
	for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release'] as const) {
		compressor[key].value = BACKING_BUS_COMPRESSOR[key];
	}
	const output = connectBackingOutput(compressor, destination, volume);
	const input = context.createGain();
	input.gain.value = BACKING_INPUT_REFERENCE;
	input.connect(compressor);

	const bass = context.createGain();
	bass.connect(input);
	const compPan = context.createStereoPanner();
	compPan.pan.value = BACKING_PANS.comp;
	compPan.connect(input);
	const comp = context.createGain();
	comp.connect(compPan);
	const drums = context.createGain();
	drums.connect(input);
	const pans = {} as Record<DrumFamily, StereoPannerNode>;
	for (const family of DRUM_FAMILIES) {
		const pan = context.createStereoPanner();
		pan.pan.value = BACKING_PANS[family];
		pan.connect(drums);
		pans[family] = pan;
	}

	const room = context.createGain();
	room.connect(input);
	const taps = { bass, comp: compPan, ...pans };
	const sends = new Map<keyof typeof taps, GainNode>();
	let convolver: ConvolverNode | undefined;
	return {
		bass, comp, drums, pans, room, output,
		/** Insert a take-local band fader after compression, including room tails. */
		attachMonitor(monitor: GainNode): () => void {
			// Connect first so a rejected cross-context connection leaves the dry route intact.
			monitor.connect(output);
			compressor.connect(monitor);
			compressor.disconnect(output);
			return () => {
				compressor.connect(output);
				compressor.disconnect(monitor);
				monitor.disconnect();
			};
		},
		/** Connect post-pan sends when the impulse response becomes available. */
		attachRoom(impulse: AudioBuffer) {
			if (convolver) return;
			const node = context.createConvolver();
			node.buffer = impulse;
			node.connect(room);
			convolver = node;
			for (const key of ['bass', 'comp', ...DRUM_FAMILIES] as const) {
				const send = context.createGain();
				taps[key].connect(send);
				send.connect(node);
				sends.set(key, send);
			}
		},
		/** Apply the kit fader to its pre-fader sends as well as the dry bus. */
		setMix(mix: BackingMixLevels, volume: number, instrument: BackingInstrument | null, style?: BackingStyle) {
			output.gain.value = backingOutputGain(volume);
			bass.gain.value = BACKING_BASE_TRIMS.bass * mix.bass;
			comp.gain.value = backingKeyboardTrim(instrument, style) * mix.comp;
			drums.gain.value = BACKING_BASE_TRIMS.drums * mix.drums;
			room.gain.value = ROOM_RETURN_GAIN * mix.room;
			for (const [key, send] of sends) {
				const scale = key === 'bass' || key === 'comp' ? 1 : drums.gain.value;
				send.gain.value = ROOM_SENDS[key] * scale;
			}
		},
		/** Detach every node this bus owns, including any late room sends. */
		dispose() {
			for (const node of [bass, comp, compPan, ...Object.values(pans), drums, ...sends.values(), room, input, compressor, output]) node.disconnect();
			convolver?.disconnect();
		}
	};
}
