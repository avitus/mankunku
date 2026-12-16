/**
 * The Settings microphone check has no pitch detector, so something else has
 * to carry the analyser's samples to the ceiling monitor: watchMicLevel, one
 * read per animation frame, each sample once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { watchMicLevel } from '$lib/audio/mic-level-watch';
import { createCeilingMonitor } from '$lib/audio/input-ceiling';

let frames: Array<(time: number) => void> = [];
/** Run the animation frames that are due. */
const pump = () => { const due = frames; frames = []; due.forEach((cb) => cb(0)); };

beforeEach(() => {
	frames = [];
	vi.stubGlobal('requestAnimationFrame', vi.fn((cb: (time: number) => void) => { frames.push(cb); return frames.length; }));
	vi.stubGlobal('cancelAnimationFrame', vi.fn(() => { frames = []; }));
});

/** An analyser whose window is a full-scale tone, on a clock the test moves. */
function analyser(amplitude: number) {
	const context = { sampleRate: 48000, currentTime: 10 };
	return {
		fftSize: 4096,
		context,
		getFloatTimeDomainData: vi.fn((buffer: Float32Array) => {
			for (let i = 0; i < buffer.length; i++) buffer[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / 48000);
		})
	};
}

describe('watchMicLevel', () => {
	it('feeds the monitor frame by frame until it says the microphone is at its limit', () => {
		const node = analyser(0.99);
		const monitor = createCeilingMonitor(48000);
		watchMicLevel(node as unknown as AnalyserNode, monitor);
		for (let i = 0; i < 60; i++) { node.context.currentTime += 1 / 60; pump(); }
		expect(monitor.state().atLimit).toBe(true);
		// One second of clock is one second of audio: nothing counted twice.
		expect(monitor.state().loudSeconds).toBeGreaterThan(0.9);
		expect(monitor.state().loudSeconds).toBeLessThan(1.01);
	});

	it('leaves a microphone with room above it alone', () => {
		const node = analyser(0.5);
		const monitor = createCeilingMonitor(48000);
		watchMicLevel(node as unknown as AnalyserNode, monitor);
		for (let i = 0; i < 120; i++) { node.context.currentTime += 1 / 60; pump(); }
		expect(monitor.state().atLimit).toBe(false);
		expect(monitor.levelDb()).toBeCloseTo(-6, 0);
	});

	it('stops reading when told to', () => {
		const node = analyser(0.99);
		const monitor = createCeilingMonitor(48000);
		const stop = watchMicLevel(node as unknown as AnalyserNode, monitor);
		node.context.currentTime += 0.1; pump();
		const reads = node.getFloatTimeDomainData.mock.calls.length;
		stop();
		node.context.currentTime += 0.1; pump();
		expect(node.getFloatTimeDomainData.mock.calls.length).toBe(reads);
	});
});
