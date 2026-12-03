import { OPENAI_PIXEL_ID, SIGN_IN_COOKIE, SIGN_IN_EVENT } from './conversion';

type Pixel = {
	(command: 'init', config: { pixelId: string; debug: boolean }): void;
	(command: 'measure', name: typeof SIGN_IN_EVENT, data: { type: 'customer_action' },
		options: { event_id: string }): void;
};

declare global {
	interface Window { oaiq?: Pixel }
}

let loading: Promise<Pixel> | undefined;

function loadPixel(): Promise<Pixel> {
	if (!loading) {
		loading = new Promise<Pixel>((resolve, reject) => {
			const script = document.createElement('script');
			script.async = true;
			script.src = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';
			script.onload = () => window.oaiq ? resolve(window.oaiq) : reject();
			script.onerror = () => reject();
			document.head.append(script);
		});
	}
	return loading;
}

function pendingEvent(): string | undefined {
	return document.cookie.split('; ').find(cookie => cookie.startsWith(SIGN_IN_COOKIE + '='))?.slice(SIGN_IN_COOKIE.length + 1);
}

/** Called after the verified home page mounts, including any auth namespace reload. */
export async function measureSignIn(): Promise<void> {
	const marker = pendingEvent();
	if (!marker) return;
	try {
		const response = await fetch('/api/ads/registration', { cache: 'no-store' });
		if (!response.ok) return;
		const eventId: unknown = await response.json();
		if (typeof eventId !== 'string' || pendingEvent() !== marker) return;
		const pixel = await loadPixel();
		if (pendingEvent() !== marker) return;
		pixel('init', { pixelId: OPENAI_PIXEL_ID, debug: true });
		pixel('measure', SIGN_IN_EVENT, { type: 'customer_action' }, { event_id: eventId });
		document.cookie = SIGN_IN_COOKIE + '=; Max-Age=0; Path=/; SameSite=Lax';
	} catch {
		// A blocked or unavailable SDK must never interrupt sign-in. A new home
		// visit can retry with the same ID until the marker expires.
		loading = undefined;
	}
}
