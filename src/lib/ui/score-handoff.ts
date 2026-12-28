import { onNavigate } from '$app/navigation';
import { onMount } from 'svelte';
import { watchPracticeReset } from '$lib/persistence/practice-reset';
import { scopeLifetime } from '$lib/persistence/user-scope';
import { pendingScoreHandoff, registerPracticePage } from './practice-reload';

/** Let an ended take reach local progress and the background save queue.
 * Only the bounded microphone check blocks an in-app transition. A browser
 * unload cannot await a promise, so request confirmation while it is pending. */
export function protectScoreHandoff(
	pending: () => Promise<void> | null | undefined,
	retire: (message: string) => void
): { readonly aborted: boolean } {
	const scope = scopeLifetime();
	const reset = watchPracticeReset(true);
	// Read the marker again at each write. A queued storage event can
	// arrive after a worker callback or after the page has unmounted.
	const lifetime = { get aborted(): boolean { return scope.aborted || reset(); } };
	onNavigate(pendingScoreHandoff);

	onMount(() => {
		const onAccountChange = (): void => retire('Your account changed.');
		const onStorage = (event?: StorageEvent): void => {
			if (reset(event)) retire('Your practice history was reset.');
		};
		if (scope.aborted) return onAccountChange();
		if (reset()) return onStorage();
		window.addEventListener('storage', onStorage);
		scope.addEventListener('abort', onAccountChange, { once: true });
		const unregister = registerPracticePage(pending);
		/** Include reloads and external links, even during an in-app transition. */
		function warn(event: BeforeUnloadEvent): void {
			if (lifetime.aborted || !pending()) return;
			event.preventDefault();
			event.returnValue = true;
		}
		window.addEventListener('beforeunload', warn);
		return () => {
			scope.removeEventListener('abort', onAccountChange);
			window.removeEventListener('storage', onStorage);
			unregister();
			window.removeEventListener('beforeunload', warn);
		};
	});
	return lifetime;
}
