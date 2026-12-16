import { describe, it, expect } from 'vitest';
import {
	MIC_SEGMENT_FLOORS, METER_LIMIT_DB, litSegments, micMeterText,
	micCheckVerdict, MIC_CHECK_MIN_LOUD_SECONDS, MIC_CHECK_MESSAGES
} from '$lib/ui/mic-meter';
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

	it('keeps every regular segment below the shared red peak threshold', () => {
		expect(MIC_SEGMENT_FLOORS.slice(0, -1).every(db => db < METER_LIMIT_DB)).toBe(true);
		expect(MIC_SEGMENT_FLOORS.at(-1)).toBe(METER_LIMIT_DB);
	});

	it('says what it shows', () => {
		expect(micMeterText(-Infinity, false)).toBe('Microphone quiet');
		expect(micMeterText(-10.2, false)).toBe('Microphone 10 decibels below its limit');
		expect(micMeterText(-10.2, true)).toBe('Microphone at its limit');
	});
});

describe('the Settings microphone check\'s verdict', () => {
	/** A ceiling state after so much loud playing. */
	const state = (loudSeconds: number, atLimit: boolean) => ({ atLimit, share: atLimit ? 0.5 : 0, loudSeconds, ceilingSeconds: atLimit ? 1 : 0 });

	it('asks for playing when it has heard none', () => {
		expect(micCheckVerdict(state(0, false))).toBe('quiet');
		expect(micCheckVerdict(state(MIC_CHECK_MIN_LOUD_SECONDS - 0.1, false))).toBe('quiet');
	});

	it('passes a microphone with room above the playing', () => {
		expect(micCheckVerdict(state(MIC_CHECK_MIN_LOUD_SECONDS, false))).toBe('ok');
	});

	it('calls the limit as soon as the monitor does, however little was played', () => {
		expect(micCheckVerdict(state(0.4, true))).toBe('limit');
	});

	it('gives a short verdict with an action for each problem', () => {
		expect(MIC_CHECK_MESSAGES.quiet).toMatch(/louder note/);
		expect(MIC_CHECK_MESSAGES.ok).toMatch(/Good level/);
		expect(MIC_CHECK_MESSAGES.limit).toMatch(/Step back or lower the gain/);
	});
});
