import { expect, it } from 'vitest';
import { spectrumConstraints, spectrumSource } from '$lib/audio/spectrum-mic';

it('leaves the default device free and pins a selected interface without browser processing', () => {
	expect(spectrumConstraints('').audio).not.toHaveProperty('deviceId');
	expect(spectrumConstraints('apollo').audio).toMatchObject({
		deviceId: { exact: 'apollo' }, echoCancellation: false, noiseSuppression: false,
		autoGainControl: false, channelCount: { ideal: 32 }
	});
});

it('rejects a substituted device or a channel the browser did not deliver', () => {
	const input = { deviceId: 'apollo', channel: 2 };
	expect(() => spectrumSource(input, { deviceId: 'webcam', channelCount: 2 })).toThrow(/different/i);
	expect(() => spectrumSource(input, { deviceId: 'apollo', channelCount: 1 })).toThrow(/channel 2/i);
	expect(spectrumSource(input, { deviceId: 'apollo', channelCount: 16 })).toBe('apollo:2');
	expect(spectrumSource({ deviceId: '', channel: 1 }, { deviceId: 'apollo' })).toBe('apollo:1');
});
