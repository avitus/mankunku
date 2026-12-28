const key = 'mankunku.speaker-room-correction.v1';
let temporaryPreference: boolean | undefined;
export const roomStatus = $state({ active: false });
let practiceSource: MediaStreamAudioSourceNode | undefined;

/** Show correction status for the microphone that started the current practice session. */
export function beginPracticeRoom(source: MediaStreamAudioSourceNode): void {
	practiceSource = source;
	roomStatus.active = false;
}

/** Ignore calibration callbacks from an earlier microphone. */
export function setRoomActive(source: MediaStreamAudioSourceNode, active: boolean): void {
	if (practiceSource === source) roomStatus.active = active;
}

/** Explicit browser preference. Backing enables correction by default. */
export function roomPreference(): boolean | undefined {
	if (temporaryPreference !== undefined) return temporaryPreference;
	try {
		const stored = localStorage.getItem(key);
		return stored === null ? undefined : stored === 'on';
	} catch { return undefined; }
}
export function roomCorrectionEnabled(backing = false): boolean {
	return roomPreference() ?? backing;
}
/** When storage is restricted, keep the switch usable for this page session. */
export function setRoomCorrection(enabled: boolean): void {
	try {
		localStorage.setItem(key, enabled ? 'on' : 'off');
		temporaryPreference = undefined;
	} catch {
		temporaryPreference = enabled;
	}
}

/** Route only the scorers connected to this exact capture through the room graph. */
export const roomInputs = new WeakMap<MediaStreamAudioSourceNode, AudioNode>();

const nativeInputs = new WeakMap<MediaStreamAudioSourceNode, AudioNode>();

/** Reuse Tone's native source. Each new source can have its own input clock in Safari. */
export function rawMicrophoneInput(context: AudioContext, source: MediaStreamAudioSourceNode): AudioNode {
	const raw = (source as AudioNode & { _nativeAudioNode?: AudioNode })._nativeAudioNode ?? source;
	if (raw.context === context) return raw;
	// A wrapper that doesn't expose its input still needs just one native bridge.
	let input = nativeInputs.get(source);
	if (!input) {
		input = context.createMediaStreamSource(source.mediaStream);
		nativeInputs.set(source, input);
	}
	return input;
}

/** Corrected audio is exclusively for scoring. */
export function nativeMicrophoneInput(context: AudioContext, source: MediaStreamAudioSourceNode): AudioNode {
	return roomInputs.get(source) ?? rawMicrophoneInput(context, source);
}

export const roomChecks = new WeakMap<
	MediaStreamAudioSourceNode,
	{ measure: (start: number, seconds: number, phraseId?: string) => Promise<void>; cancel: () => void }
>();
const cleanups = new WeakMap<MediaStreamAudioSourceNode, () => void>();
/** Bind teardown to the same microphone track and clock as calibration. */
export function ownRoomGraph(source: MediaStreamAudioSourceNode, dispose: () => void): void {
	cleanups.set(source, dispose);
}
/** Stop measurements and detach the reference taps when the microphone closes. */
export function releaseRoomGraph(source: MediaStreamAudioSourceNode): void {
	cleanups.get(source)?.();
	cleanups.delete(source);
	nativeInputs.get(source)?.disconnect();
	nativeInputs.delete(source);
	roomInputs.delete(source);
	roomChecks.delete(source);
	if (practiceSource === source) {
		practiceSource = undefined;
		roomStatus.active = false;
	}
}
