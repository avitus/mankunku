/**
 * Carries a microphone's samples to a ceiling monitor with no pitch detector
 * in between: one analyser read per animation frame, each sample once. The
 * practice pages feed the monitor from their detector; the Settings
 * microphone check has none and uses this.
 */
import { createFreshSampleReader, type CeilingMonitor } from './input-ceiling';

/** Start reading; the returned function stops it. */
export function watchMicLevel(analyser: AnalyserNode, monitor: CeilingMonitor): () => void {
	const buffer = new Float32Array(analyser.fftSize);
	const freshSamples = createFreshSampleReader(analyser.context.sampleRate, buffer.length);
	let frame = 0;
	let running = true;
	/** One animation frame: hand the monitor what the microphone heard since the last one. */
	const tick = () => {
		if (!running) return;
		analyser.getFloatTimeDomainData(buffer);
		const fresh = freshSamples(buffer, analyser.context.currentTime);
		if (fresh) monitor.push(fresh);
		frame = requestAnimationFrame(tick);
	};
	frame = requestAnimationFrame(tick);
	return () => {
		running = false;
		cancelAnimationFrame(frame);
	};
}
