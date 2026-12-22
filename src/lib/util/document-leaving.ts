/**
 * "This document has started to leave."
 *
 * A document that navigates away cancels the requests it has in flight, and
 * the cancelled `fetch` rejects with the same TypeError a lost connection
 * gives. When that happens differs by engine, measured in the sandbox on
 * 2026-12-21 with a route-data read held open and a slow next document:
 *
 * - Firefox cancels when the navigation STARTS. The old page is still on
 *   screen, waiting for the next document's response.
 * - WebKit does the same, and also fails every fetch issued while the
 *   navigation is pending.
 * - Chromium cancels as the document is torn down, at `pagehide`.
 *
 * To SvelteKit a cancelled route-data read is a failed load. It renders the
 * error page, fails to load that too, and falls back to a full-page load of
 * the CURRENT url, which replaces the navigation the user asked for. In
 * WebKit one start was enough: a Sign Out (a native form POST) clicked while
 * the session refresh was reading route data reloaded the page it was
 * leaving. In Firefox the single retry in route-data-fetch.ts hid one start
 * and a second click on a slow Sign Out did the same. Each was filed as a
 * network failure 4–5 ms after the click (MANKUNKU-10, 26 events from
 * 2026-11-21; MANKUNKU-2D has Chromium's shape).
 *
 * Two signals, both of which came before the rejection in every engine:
 * the Navigation API's `navigate` event for a navigation to another document,
 * and `pagehide`. Neither affects the back-forward cache, which a
 * `beforeunload` listener does in Firefox. A browser without the Navigation
 * API (Safari before 26.2, Firefox before 147) gets `pagehide` alone, so
 * there a read cancelled at the start is still taken for a failure.
 *
 * A start is not a departure: the next document can be a download, answer
 * 204, or be stopped by the user. So nothing here is permanent. A start
 * counts for `LEAVE_GRACE_MS`, after which the document is taken to have
 * stayed.
 */

/** How long after a start the document is still taken to be leaving, in ms. */
export const LEAVE_GRACE_MS = 10_000;

/** Tracks whether this document has started to leave. */
export interface LeaveWatch {
	/** Record that a navigation away from this document has started. */
	mark(): void;
	/**
	 * Wait until this document is not leaving. Resolves at once, with false,
	 * when no start is within the grace period. Otherwise resolves with true
	 * once the grace period has passed since the LAST start, which on a
	 * document that does leave is never.
	 */
	stayed(): Promise<boolean>;
}

/** The slice of a `NavigateEvent` read here. */
export interface NavigateEventLike {
	readonly destination: { readonly sameDocument: boolean };
	readonly downloadRequest?: string | null;
}

/** The slice of `window.navigation` listened to. Absent in older browsers. */
export interface NavigationSource {
	addEventListener(type: 'navigate', listener: (event: NavigateEventLike) => void): void;
}

/** The slice of `window` listened to. */
export interface PageHideSource {
	addEventListener(type: 'pagehide', listener: () => void): void;
}

/**
 * A watch with nothing marked.
 *
 * @param now - the clock, in ms
 * @param sleep - resolves after the given number of ms
 */
export function createLeaveWatch(
	now: () => number = () => Date.now(),
	sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): LeaveWatch {
	let startedAt: number | null = null;
	return {
		/** Record a start at the current time. A later start replaces an earlier one. */
		mark(): void {
			startedAt = now();
		},
		/**
		 * Sleep until the grace period has passed since the last start, checking
		 * again after each sleep because a new start may have come meanwhile, then
		 * forget the start. Returns whether it slept at all.
		 */
		async stayed(): Promise<boolean> {
			let waited = false;
			while (startedAt !== null) {
				const remaining = startedAt + LEAVE_GRACE_MS - now();
				if (remaining <= 0) {
					startedAt = null;
					break;
				}
				waited = true;
				await sleep(remaining);
			}
			return waited;
		}
	};
}

/**
 * Mark `watch` whenever this document starts to leave: a navigation to
 * another document that is not a download, or `pagehide`.
 *
 * @param watch - the watch to mark
 * @param page - the window, for `pagehide`
 * @param navigation - `window.navigation`, where the browser has one
 */
export function watchForLeaving(
	watch: LeaveWatch,
	page: PageHideSource,
	navigation: NavigationSource | undefined
): void {
	navigation?.addEventListener('navigate', (event) => {
		if (!event.destination.sameDocument && event.downloadRequest == null) watch.mark();
	});
	page.addEventListener('pagehide', () => watch.mark());
}
