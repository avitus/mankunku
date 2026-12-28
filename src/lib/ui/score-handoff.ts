import { onNavigate } from '$app/navigation';
import { onMount } from 'svelte';

/** Let an ended take reach local progress and the background save queue.
 * Only the bounded microphone check blocks an in-app transition. A browser
 * unload cannot await a promise, so request confirmation while it is pending. */
export function protectScoreHandoff(pending: () => Promise<void> | null | undefined): void {
	onNavigate(async () => {
		let score = pending();
		while (score) {
			await score;
			score = pending();
		}
	});

	onMount(() => {
		/** Include reloads and external links, even during an in-app transition. */
		function warn(event: BeforeUnloadEvent): void {
			if (!pending()) return;
			event.preventDefault();
			event.returnValue = true;
		}
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	});
}
