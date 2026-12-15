import { describe, expect, it } from 'vitest';
import { Soundfont, type Storage } from 'smplr';
import { GENERATED_COMP_NOTES, GENERATED_COMP_RANGE } from '$lib/audio/backing-piano-samples';
import { SOUNDFONT_OPTIONS } from '$lib/audio/mixer-policy';

/**
 * The listening desk loads only the organ files its band can reach
 * (2026-12-14: 40 of the bank's 88, one file a key). smplr is the real library
 * here and only the audio context and the download are stand-ins, so an
 * upgrade that changes which file a key plays, or leaves a key past the range
 * silent, fails this test.
 */

const PITCH_CLASSES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** The name MIDI.js gives a key's file: A0 for MIDI 21, C8 for 108. */
const fileName = (midi: number) => `${PITCH_CLASSES[midi % 12]}${Math.floor(midi / 12) - 1}`;
/** The 88 keys a MusyngKite bank holds. */
const BANK_KEYS = Array.from({ length: 88 }, (_, index) => 21 + index);

/** A bank in the MIDI.js file format; each note's audio is its own name. */
const BANK_SOURCE = `if (typeof(MIDI) === 'undefined') var MIDI = {};\nMIDI.Soundfont.drawbar_organ = {\n${
	BANK_KEYS.map(midi => `"${fileName(midi)}": "data:audio/mp3;base64,${btoa(fileName(midi))}",`).join('\n')}\n}`;

/** What one sounding voice was given. */
interface Sounded { buffer?: { name: string }; detune: { value?: number } }

/** An audio node or parameter that takes whatever smplr asks of it. */
function standIn(known: Record<string, unknown> = {}): unknown {
	const held = new Map<string | symbol, unknown>(Object.entries(known));
	return new Proxy(function () {}, {
		/** Hand back the held value, making a stand-in for anything not yet asked for. */
		get(_target, property) {
			// Not a promise and not a primitive: awaiting or printing one stays inert.
			if (property === 'then' || typeof property === 'symbol') return undefined;
			if (!held.has(property)) held.set(property, standIn());
			return held.get(property);
		},
		/** Keep whatever smplr assigns. */
		set(_target, property, value) { held.set(property, value); return true; },
		// A call makes a node (`createGain()`) or hands back something to chain on (`connect()`).
		apply: () => standIn()
	});
}

/** A real smplr organ over a stand-in context, with what it decoded and sounded. */
async function organWith(notesToLoad?: { notes: number[]; fallback: 'nearest' }) {
	const decoded: string[] = [];
	const sounded: Sounded[] = [];
	const context = standIn({
		currentTime: 0,
		sampleRate: 48000,
		createBufferSource: () => { const source = standIn(); sounded.push(source as Sounded); return source; },
		decodeAudioData: async (data: ArrayBuffer) => {
			const name = new TextDecoder().decode(data);
			decoded.push(name);
			return { name, duration: 3, length: 144000, numberOfChannels: 2, sampleRate: 48000 };
		}
	}) as AudioContext;
	const storage = { fetch: async () => ({ status: 200, text: async () => BANK_SOURCE }) } as unknown as Storage;
	// The options `backing-track.ts` gives its organ, less the app's graph.
	const organ = new Soundfont(context, { instrument: 'drawbar_organ', ...SOUNDFONT_OPTIONS, kit: 'MusyngKite', storage,
		...(notesToLoad ? { notesToLoad } : {}) });
	await organ.load;
	/** The file and retuning one key sounds with, or nothing when it is silent. */
	const play = (midi: number) => {
		const before = sounded.length;
		organ.start({ note: midi, velocity: 80 });
		const voices = sounded.slice(before);
		return voices.map(voice => ({ file: voice.buffer?.name, cents: voice.detune.value }));
	};
	return { decoded, play };
}

describe('the listening desk organ bank', () => {
	const [low, high] = GENERATED_COMP_RANGE;
	const desk = { notes: [...GENERATED_COMP_NOTES], fallback: 'nearest' as const };

	it('decodes one file for each key of the generated register and no other', async () => {
		const whole = await organWith();
		const trimmed = await organWith(desk);
		expect([...whole.decoded].sort()).toEqual(BANK_KEYS.map(fileName).sort());
		expect([...trimmed.decoded].sort()).toEqual(GENERATED_COMP_NOTES.map(fileName).sort());
		expect(trimmed.decoded).toHaveLength(40);
	});

	it('plays every key of the generated register from its own file, as the whole bank does', async () => {
		const whole = await organWith();
		const trimmed = await organWith(desk);
		for (const key of GENERATED_COMP_NOTES) {
			expect(whole.play(key), `key ${key}`).toEqual([{ file: fileName(key), cents: 0 }]);
			expect(trimmed.play(key), `key ${key}`).toEqual([{ file: fileName(key), cents: 0 }]);
		}
	});

	it('plays a key past either end from the nearest loaded file, retuned, never silence', async () => {
		const trimmed = await organWith(desk);
		for (const key of BANK_KEYS.filter(midi => midi < low)) {
			expect(trimmed.play(key), `key ${key}`).toEqual([{ file: fileName(low), cents: (key - low) * 100 }]);
		}
		for (const key of BANK_KEYS.filter(midi => midi > high)) {
			expect(trimmed.play(key), `key ${key}`).toEqual([{ file: fileName(high), cents: (key - high) * 100 }]);
		}
	});

	it('leaves those keys silent without the nearest-file fallback', async () => {
		const silent = await organWith({ notes: [...GENERATED_COMP_NOTES] } as unknown as { notes: number[]; fallback: 'nearest' });
		expect(silent.play(low - 1)).toEqual([]);
		expect(silent.play(high + 1)).toEqual([]);
		expect(silent.play(low)).toEqual([{ file: fileName(low), cents: 0 }]);
	});
});
