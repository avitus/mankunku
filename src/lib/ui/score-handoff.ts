import { onNavigate } from '$app/navigation';
import { onMount } from 'svelte';

type PendingScore = () => Promise<void> | null | undefined;
let active: PendingScore | undefined;

/** A deployment refresh cancels client navigation before onNavigate runs.
 * The layout and the router must wait for the same mounted practice page. */
export function pendingScoreHandoff(): Promise<void> | undefined {
	const owner = active;
	const score = owner?.();
	if (!score || !owner) return;
	return score.then(() => {
		if (active === owner && owner() !== score) return pendingScoreHandoff();
	});
}

/** Let an ended take reach local progress and the background save queue.
 * Only the bounded microphone check blocks an in-app transition. A browser
 * unload cannot await a promise, so request confirmation while it is pending. */
export function protectScoreHandoff(pending: PendingScore): void {
	onNavigate(pendingScoreHandoff);

	onMount(() => {
		active = pending;
		/** Include reloads and external links, even during an in-app transition. */
		function warn(event: BeforeUnloadEvent): void {
			if (!pending()) return;
			event.preventDefault();
			event.returnValue = true;
		}
		window.addEventListener('beforeunload', warn);
		return () => {
			if (active === pending) active = undefined;
			window.removeEventListener('beforeunload', warn);
		};
	});
}
