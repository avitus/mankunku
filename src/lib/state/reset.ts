/**
 * Shared "reset everything" flow used by BOTH the Settings page and the Progress
 * page, so they can't drift. Clears the SOURCE logs (ear-training sessions, the
 * lick session log, history) BEFORE any recompute, so nothing re-derives and
 * re-pushes into the just-emptied cloud, then deletes cloud audio.
 *
 * The previous Settings-page reset omitted `clearLickPracticeSessions`, so the
 * surviving lick log re-derived daily summaries on the next hydration and
 * re-populated the cloud; it also left cloud recordings orphaned.
 *
 * It rejects when the local recordings could not be erased (the database
 * would not open: storage refused, a newer build's schema, another tab in the
 * way), after everything else has run. Until release PR #327 that failure was
 * only logged and both buttons reported a finished reset.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase/types';
import { markPracticeReset } from '$lib/persistence/practice-reset';
import { resetProgress } from '$lib/state/progress.svelte';
import { settings, saveSettings } from '$lib/state/settings.svelte';
import { clearLickPracticeSessions } from '$lib/persistence/lick-practice-sessions';
import { queueLickReportReset } from '$lib/persistence/lick-report-sync';
import { clearAllRecordings } from '$lib/persistence/audio-store';
import { deleteAllRecordingsFromCloud } from '$lib/persistence/sync';

/** Erase practice history, local takes and cloud audio; rejects if the local takes remain. */
export async function resetAllPracticeData(supabase?: SupabaseClient<Database>): Promise<void> {
	// Persist the cloud reset intent before clearing the local source logs.
	if (supabase) queueLickReportReset();
	let localFailure: { error: unknown } | undefined;
	try {
		markPracticeReset();
	} catch (error) {
		localFailure = { error };
	}
	// 1. Ear-training progress + history + cloud detail rows + daily summaries.
	resetProgress(supabase);
	// 2. The lick session log — the piece the Settings reset used to miss. Clear
	//    it BEFORE anything can recompute summaries from it.
	clearLickPracticeSessions();
	// 3. Tonality override lives in settings, not progress.
	settings.tonalityOverride = null;
	saveSettings(supabase, ['tonalityOverride']);
	// 4. Local recordings (IndexedDB) + cloud audio (was orphaned before).
	try {
		await clearAllRecordings();
	} catch (err) {
		console.warn('Failed to clear local recordings during reset:', err);
		localFailure = { error: err };
	}
	if (supabase) {
		try {
			await deleteAllRecordingsFromCloud(supabase);
		} catch (err) {
			console.warn('Failed to delete cloud recordings during reset:', err);
		}
	}
	// A local operation failed. Reject after the cloud deletion
	// has had its turn, so the caller tells the player the reset did not finish.
	if (localFailure) throw localFailure.error;
}
