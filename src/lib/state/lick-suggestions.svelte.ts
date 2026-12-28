/** Optional attribution suggestions shared by the recorder and editor. Never assigns a name. */
import type { Phrase } from '$lib/types/music';
import { encodePhrase } from '$lib/matching/encode';

export interface SuggestionMatch {
	kind: 'wjazzd' | 'quote';
	sourceId: string;
	label: string;
	suggestedName?: string | null;
	attribution: string;
	license: 'CC-BY-NC-SA' | 'curated';
	confidence: 'quote' | 'reminiscent';
	score: number;
}

interface SuggestionsState {
	matches: SuggestionMatch[];
	status: 'idle' | 'loading' | 'complete' | 'unavailable';
	/** Name the user picked from a suggestion; cleared on reset. */
	pickedFromSuggestion: string | null;
}

export const suggestions = $state<SuggestionsState>({
	matches: [],
	status: 'idle',
	pickedFromSuggestion: null
});

const DEBOUNCE_MS = 600;
const MIN_PITCHED_NOTES = 6;

let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let inflight: AbortController | null = null;

/** Debounce a song lookup, cancelling stale work without choosing a name. */
export function requestMatches(phrase: Phrase): void {
	// Cancel any pending debounce or in-flight fetch from a prior phrase so
	// stale results can't resolve after a newer request has started.
	if (debounceTimer) {
		clearTimeout(debounceTimer);
		debounceTimer = undefined;
	}
	if (inflight) {
		inflight.abort();
		inflight = null;
	}
	// Clear any stale matches from the previous phrase so they can't be applied
	// to the edited phrase during the debounce/network gap.
	suggestions.matches = [];
	const feature = encodePhrase(phrase);
	if (feature.noteCount < MIN_PITCHED_NOTES) {
		suggestions.status = 'idle';
		return;
	}

	suggestions.status = 'loading';
	debounceTimer = setTimeout(() => {
		debounceTimer = undefined;
		void fetchMatches(feature.intervals, feature.iois);
	}, DEBOUNCE_MS);
}

/** Publish only the current request, exposing failures for the custom-name prompt. */
async function fetchMatches(intervals: number[], iois: number[]): Promise<void> {
	if (inflight) inflight.abort();
	const controller = new AbortController();
	inflight = controller;

	try {
		const response = await fetch('/api/lick-match', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ intervals, iois }),
			signal: controller.signal
		});
		if (controller.signal.aborted) return;
		if (!response.ok) throw new Error('Song lookup failed');
		const data = (await response.json()) as { matches: SuggestionMatch[] };
		if (controller.signal.aborted) return;
		if (!Array.isArray(data?.matches)) throw new Error('Missing song matches');
		suggestions.matches = data.matches.filter((match) => match.kind === 'wjazzd' && match.suggestedName?.trim());
		suggestions.status = 'complete';
	} catch {
		if (controller.signal.aborted) return;
		suggestions.status = 'unavailable';
		suggestions.matches = [];
	} finally {
		if (inflight === controller) inflight = null;
	}
}

/** Cancel outstanding work and clear page-local naming suggestions. */
export function clearSuggestions(): void {
	if (debounceTimer) clearTimeout(debounceTimer);
	debounceTimer = undefined;
	if (inflight) inflight.abort();
	inflight = null;
	suggestions.matches = [];
	suggestions.status = 'idle';
	suggestions.pickedFromSuggestion = null;
}

export function markPickedFromSuggestion(label: string): void {
	suggestions.pickedFromSuggestion = label;
}

export function clearPickedFromSuggestion(): void {
	suggestions.pickedFromSuggestion = null;
}
