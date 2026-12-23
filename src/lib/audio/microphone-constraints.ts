/**
 * With echo cancellation off, opening the iPhone mic makes the speaker too
 * quiet to play along. iPadOS can identify as a desktop Mac in Safari.
 */
export function preferBrowserEchoCancellation(): boolean {
	const { userAgent = '', platform = '', maxTouchPoints = 0 } = globalThis.navigator ?? {};
	return /\b(iPhone|iPad)\b/.test(userAgent) || platform === 'iPhone' || platform === 'iPad'
		|| (maxTouchPoints > 1 && (platform === 'MacIntel' || /\bMacintosh\b/.test(userAgent)));
}

/** Use preferences so a browser without the requested processing can still open the mic. */
export function microphoneConstraints(): MediaStreamConstraints {
	return {
		audio: {
			echoCancellation: preferBrowserEchoCancellation(),
			noiseSuppression: false,
			autoGainControl: false
		}
	};
}
