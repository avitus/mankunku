import { describe, expect, it } from 'vitest';
import { appDecodeTable, decodeWavMono16, encodeWavMono16, mapMono16 } from '$lib/audio/wav';
import { loadWavFixture } from '../../helpers/audio-fixtures';

/**
 * `mapMono16` reads the capture's samples as a decoder would read them back
 * from the 16-bit WAV they are saved as, without writing the WAV
 * (2026-12-21). With the app's own table that must be the encode and decode
 * it stands in for, sample for sample; with a browser's table, that
 * browser's decode.
 */

/** A repeatable source of floats in [-1.2, 1.2). */
function noise(seed: number, count: number): Float32Array {
	let state = seed >>> 0;
	return Float32Array.from({ length: count }, () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return (state / 0x100000000) * 2.4 - 1.2;
	});
}

/** The WAV round trip the page used to make. */
const roundTrip = (samples: Float32Array): Float32Array => decodeWavMono16(encodeWavMono16(samples, 48000)).samples;

describe('mapMono16', () => {
	it('with the app\'s table is the WAV encoded and decoded, on 10,000 samples that reach past full scale', () => {
		const samples = noise(42, 10_000);
		expect(samples.some((s) => s > 1) && samples.some((s) => s < -1)).toBe(true);
		expect(mapMono16(samples.slice(), appDecodeTable())).toEqual(roundTrip(samples));
	});

	it('at the edges: full scale, either zero, the smallest steps, what is not a number', () => {
		const edges = Float32Array.of(1, -1, 0, -0, 1 / 32767, -1 / 32768, 0.99999, -0.99999, 2, -2, 1e-9, -1e-9, NaN, Infinity, -Infinity);
		const mapped = mapMono16(edges.slice(), appDecodeTable());
		expect(mapped).toEqual(roundTrip(edges));
		expect(mapped[0]).toBe(32767 / 32768);
		expect(mapped[1]).toBe(-1);
		expect(mapped[12]).toBe(0);
	});

	it('on a real capture\'s floats', () => {
		const { channel } = loadWavFixture('recordings/2026-12-18-step-up-blue.wav');
		expect(mapMono16(channel.slice(), appDecodeTable())).toEqual(roundTrip(channel));
	});

	it('works in place and hands back the array it was given', () => {
		const samples = noise(7, 100);
		expect(mapMono16(samples, appDecodeTable())).toBe(samples);
	});

	it('with another decoder\'s table is that decoder: Firefox divides a positive value by 32767', () => {
		const firefox = Float32Array.from({ length: 65536 }, (_, i) => {
			const value = i - 32768;
			return value < 0 ? value / 32768 : value / 32767;
		});
		const samples = noise(99, 5000);
		const stored = new DataView(encodeWavMono16(samples, 48000));
		const decoded = Float32Array.from(samples, (_, i) => {
			const value = stored.getInt16(44 + i * 2, true);
			return value < 0 ? value / 32768 : value / 32767;
		});
		const mapped = mapMono16(samples.slice(), firefox);
		expect(mapped).toEqual(decoded);
		// And that is not what the app's own decoder gives.
		expect(mapped).not.toEqual(roundTrip(samples));
	});
});

describe('appDecodeTable', () => {
	it('holds decodeWavMono16\'s float for every 16-bit value, lowest first', () => {
		const table = appDecodeTable();
		expect(table).toHaveLength(65536);
		expect(table[0]).toBe(-1);
		expect(table[32768]).toBe(0);
		expect(table[65535]).toBe(32767 / 32768);
	});
});
