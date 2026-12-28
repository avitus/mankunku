import { onNavigate } from '$app/navigation';
import { onMount } from 'svelte';
import { scopeLifetime } from '$lib/persistence/user-scope';
import { pendingScoreHandoff, registerPracticePage } from './practice-reload';

/** Let an ended take reach local progress and the background save queue.
 * Only the bounded microphone check blocks an in-app transition. A browser
 * unload cannot await a promise, so request confirmation while it is pending. */
export function protectScoreHandoff(
	pending: () => Promise<void> | null | undefined,
	onAccountChange: () => void
): AbortSignal {
	const scope = scopeLifetime();
	onNavigate(pendingScoreHandoff);

	onMount(() => {
		if (scope.aborted) return onAccountChange();
		scope.addEventListener('abort', onAccountChange, { once: true });
		const unregister = registerPracticePage(pending);
		/** Include reloads and external links, even during an in-app transition. */
		function warn(event: BeforeUnloadEvent): void {
			if (scope.aborted || !pending()) return;
			event.preventDefault();
			event.returnValue = true;
		}
		window.addEventListener('beforeunload', warn);
		return () => {
			scope.removeEventListener('abort', onAccountChange);
			unregister();
			window.removeEventListener('beforeunload', warn);
		};
	});
	return scope;
}
