/**
 * The microphone's level, shared by the practice pages and the meter that
 * shows it (MicMeter.svelte), the way `roomStatus` is shared with SpeakerLed.
 *
 * One monitor for the page's microphone: every practice page hands it to its
 * pitch detector (`createPitchDetector(..., { inputCeiling })`), so it keeps
 * its memory across the takes of a session, and the meter reads it on its own
 * animation frame. Only `atLimit` is reactive; the level changes sixty times
 * a second and is read, not subscribed to.
 */
import { createCeilingMonitor, type CeilingMonitor, type InputCeiling } from './input-ceiling';

export const micInput = $state({ atLimit: false });

let monitor: CeilingMonitor | undefined;
let monitorRate = 0;

/** The monitor for a microphone running at `sampleRate`, made on first use. */
export function micCeilingMonitor(sampleRate: number): CeilingMonitor {
	if (!monitor || monitorRate !== sampleRate) {
		monitor = createCeilingMonitor(sampleRate, (state) => {
			micInput.atLimit = state.atLimit;
		});
		monitorRate = sampleRate;
		micInput.atLimit = false;
	}
	return monitor;
}

/** The level coming in now, in dB below full scale; −Infinity with no microphone. */
export function micLevelDb(): number {
	return monitor ? monitor.levelDb() : -Infinity;
}

/** Blocks the monitor has seen; unchanged between two reads means the stream has stopped. */
export function micBlocks(): number {
	return monitor ? monitor.blocks() : 0;
}

/** What the monitor has heard so far; null with no microphone yet. */
export function micCeilingState(): InputCeiling | null {
	return monitor ? monitor.state() : null;
}

/** Forget the last session's playing: a new practice session starts with a clear meter. */
export function resetMicInput(): void {
	monitor?.reset();
	micInput.atLimit = false;
}
