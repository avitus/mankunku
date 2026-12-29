import { getNativeAudioContext, initAudio } from './audio-context';

/** Channels are numbered from one, as on the interface. Empty deviceId follows the browser default. */
export interface SpectrumInput {
	deviceId: string;
	channel: number;
}

/** Ask for the widest available discrete signal. An ideal count still permits mono devices. */
export function spectrumConstraints(deviceId: string): MediaStreamConstraints {
	return {
		audio: {
			...(deviceId ? { deviceId: { exact: deviceId } } : {}),
			channelCount: { ideal: 32 },
			echoCancellation: false,
			noiseSuppression: false,
			autoGainControl: false
		}
	};
}

/** Reject silent fallback to a different interface or a downmixed channel. */
export function spectrumSource(input: SpectrumInput, settings: MediaTrackSettings): string {
	if (input.deviceId && settings.deviceId && settings.deviceId !== input.deviceId) {
		throw new Error('The browser opened a different microphone. Choose the input again.');
	}
	if (input.channel > (settings.channelCount ?? 1)) {
		throw new Error('Channel ' + input.channel + ' is unavailable. Check the input and choose an available channel.');
	}
	return (settings.deviceId || input.deviceId || 'default') + ':' + input.channel;
}

/** Both the check meter and the take use the same unprocessed stream and channel numbering. */
export async function openSpectrumMic(deviceId: string, signal: AbortSignal) {
	if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone unavailable. Use HTTPS or localhost, or import a clip.');
	const context = await getNativeAudioContext(await initAudio());
	signal.throwIfAborted();
	const stream = await navigator.mediaDevices.getUserMedia(spectrumConstraints(deviceId)).catch((error) => {
		if (error?.name === 'NotAllowedError') throw new Error('Allow microphone access in your browser, then try again.');
		throw new Error('Could not open this microphone. Check the connection or select another input.');
	});
	/** Release even a permission grant that arrives after cancellation. */
	const close = (): void => {
		for (const track of stream.getTracks()) track.stop();
	};
	try {
		signal.throwIfAborted();
		const track = stream.getAudioTracks()[0];
		const settings = track.getSettings();
		spectrumSource({ deviceId, channel: 1 }, settings);
		const source = context.createMediaStreamSource(stream);
		return { context, track, settings, source, close };
	} catch (error) {
		close();
		throw error;
	}
}
