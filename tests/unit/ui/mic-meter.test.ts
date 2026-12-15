import { describe, it, expect } from 'vitest';
import { MIC_SEGMENT_FLOORS, MIC_WARM_FROM, litSegments, micMeterText } from '$lib/ui/mic-meter';
import { CEILING_PEAK } from '$lib/audio/input-ceiling';

describe('the mic meter\'s twelve lamps', () => {
	it('has twelve, 4 dB apart, the last at the ceiling', () => {
		expect(MIC_SEGMENT_FLOORS).toHaveLength(12);
		expect(MIC_SEGMENT_FLOORS[0]).toBe(-44);
		expect(MIC_SEGMENT_FLOORS[10]).toBe(-4);
		// The top lamp lights exactly where the monitor calls a block "on the ceiling".
		expect(10 ** (MIC_SEGMENT_FLOORS[11] / 20)).toBeCloseTo(CEILING_PEAK, 10);
	});

	it('lights none for silence and for the room', () => {
		expect(litSegments(-Infinity)).toBe(0);
		expect(litSegments(-50)).toBe(0);
	});

	it('lights one lamp per 4 dB', () => {
		expect(litSegments(-44)).toBe(1);
		expect(litSegments(-10)).toBe(9);
		expect(litSegments(-8)).toBe(10);
		expect(litSegments(-1.5)).toBe(11);
	});

	it('lights the top lamp only within 1 dB of full scale', () => {
		expect(litSegments(-1.01)).toBe(11);
		expect(litSegments(-1)).toBe(12);
		expect(litSegments(0.5)).toBe(12);
	});

	it('turns brass for the two lamps under the top one', () => {
		expect(MIC_WARM_FROM).toBe(9);
	});

	it('says what it shows', () => {
		expect(micMeterText(-Infinity, false)).toBe('Microphone quiet');
		expect(micMeterText(-10.2, false)).toBe('Microphone 10 decibels below its limit');
		expect(micMeterText(-10.2, true)).toBe('Microphone at its limit');
	});
});
