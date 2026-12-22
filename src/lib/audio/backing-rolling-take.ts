/** Export only the renderer's committed prefix, never a regenerated future score. */
import type { GeneratedBacking } from './backing-generation';
import { isOwnedRollingBackingSnapshot, type RollingBackingSnapshot, type RollingWindow } from './backing-rolling-renderer';
import { MAX_ADAPTIVE_BARS } from './backing-performance-limits';

/** Cache the returned value when a new bar commits, not on every UI clock poll. */
export function aggregateRollingBacking(snapshot: RollingBackingSnapshot<RollingWindow>): GeneratedBacking {
	const invalid = () => { throw new Error('Invalid rolling committed prefix'); };
	const { windows, generated, nextBar } = snapshot;
	if (!Number.isSafeInteger(nextBar) || nextBar < 0 || nextBar > MAX_ADAPTIVE_BARS || windows.length !== nextBar) invalid();
	const waltz = snapshot.meter === '3/4';
	const quarters = waltz ? 3 : 4;
	const barTicks = windows[0]?.committedThroughTick ?? 0;
	if (waltz && (!Number.isSafeInteger(snapshot.ppq) || !snapshot.ppq || (nextBar && barTicks !== snapshot.ppq * quarters))) invalid();
	if (nextBar > 0 && (!Number.isSafeInteger(barTicks) || barTicks <= 0)) invalid();
	for (const [index, bar] of windows.entries()) {
		if ('meter' in bar.checkpoint ? !waltz || bar.checkpoint.meter !== snapshot.meter ||
			bar.checkpoint.committedThroughTick !== bar.committedThroughTick : waltz) invalid();
		if (bar.sessionId !== snapshot.sessionId || bar.fromBar !== index || bar.toBarExclusive !== index + 1 ||
			bar.startTick !== index * barTicks || bar.committedThroughTick !== (index + 1) * barTicks ||
			bar.previousCheckpointId !== (windows[index - 1]?.checkpoint.checkpointId ?? null)) invalid();
	}
	const last = windows.at(-1);
	if (snapshot.committedThroughTick !== (last?.committedThroughTick ?? 0) ||
		snapshot.checkpointId !== (last?.checkpoint.checkpointId ?? null)) invalid();
	for (const event of [...generated.bassEvents, ...generated.compEvents, ...generated.drumEvents]) {
		const tick = Number.parseInt(event.time, 10);
		if (!/^\d+i$/.test(event.time) || !Number.isSafeInteger(tick) || tick < 0 || tick >= snapshot.committedThroughTick ||
			!Number.isFinite(event.absBeat) || event.absBeat < 0 || event.absBeat >= nextBar * quarters) invalid();
	}
	const result: GeneratedBacking = { bassEvents: [...generated.bassEvents], compEvents: [...generated.compEvents],
		drumEvents: [...generated.drumEvents] };
	if (last && windows.every(bar => 'ensemblePlan' in bar)) {
		result.ensemblePlan = { version: 1, bars: windows.flatMap((bar) => bar.ensemblePlan.bars),
			trace: windows.flatMap((bar) => bar.ensemblePlan.trace) };
		result.ensembleMemory = windows[windows.length - 1].checkpoint.ensemble;
		// Phrase timing is latched, then repeated in each owned bar. Export each
		// committed phrase once without constructing any future timing choices.
		const timing = new Map<number, NonNullable<GeneratedBacking['ensembleTiming']>[number]>();
		for (const bar of windows) for (const trace of bar.ensembleTiming) {
			if (!timing.has(trace.phraseStartBar)) timing.set(trace.phraseStartBar, trace);
		}
		result.ensembleTiming = [...timing.values()];
		const musicalSentences = windows.flatMap(bar => bar.ensembleDevelopment.musicalSentences ?? []);
  const bassDelayedRoots = windows.flatMap((bar) => bar.ensembleDevelopment.bassDelayedRoots ?? []);
		const bassContinuations = windows.flatMap((bar) => bar.ensembleDevelopment.bassContinuations ?? []);
		const bassFeel = windows.flatMap((bar) => bar.ensembleDevelopment.bassFeel ?? []);
		const pianoVoicings = windows.flatMap((bar) => bar.ensembleDevelopment.pianoVoicings ?? []);
		const pianoAnswers = windows.flatMap((bar) => bar.ensembleDevelopment.pianoAnswers ?? []);
		const nativeBalladReplies = windows.flatMap((bar) => bar.ensembleDevelopment.nativeBalladReplies ?? []);
		const pianoRecoveries = windows.flatMap((bar) => bar.ensembleDevelopment.pianoRecoveries ?? []);
		const pianoFeedback = windows.flatMap((bar) => bar.ensembleDevelopment.pianoFeedback ?? []);
		const terminalArrangements = windows.flatMap((bar) => bar.ensembleDevelopment.terminalArrangements ?? []);
		result.ensembleDevelopment = { version: 1,
   ...(musicalSentences.length ? { musicalSentences } : {}),
			pianoMotifs: windows.flatMap((bar) => bar.ensembleDevelopment.pianoMotifs),
			bassTurnarounds: windows.flatMap((bar) => bar.ensembleDevelopment.bassTurnarounds),
			...(bassDelayedRoots.length ? { bassDelayedRoots } : {}),
			...(bassContinuations.length ? { bassContinuations } : {}),
			...(bassFeel.length ? { bassFeel } : {}), ...(pianoVoicings.length ? { pianoVoicings } : {}),
			...(pianoFeedback.length ? { pianoFeedback } : {}), ...(pianoAnswers.length ? { pianoAnswers } : {}),
			...(pianoRecoveries.length ? { pianoRecoveries } : {}),
			...(nativeBalladReplies.length ? { nativeBalladReplies } : {}),
			...(terminalArrangements.length ? { terminalArrangements } : {}),
			drumPhrases: windows.flatMap((bar) => bar.ensembleDevelopment.drumPhrases)
		};
	}
	// Renderer-owned evidence is already detached and deeply immutable. Freeze
	// only the fresh projection containers, retaining those immutable descendants
	// instead of cloning the full history after every bar. Restored/external
	// snapshots still need a detached copy, even when their outer object is frozen.
	return isOwnedRollingBackingSnapshot(snapshot)
		? freeze(result, true)
		: freeze(structuredClone(result));
}

function freeze<T>(value: T, shareOwnedFrozen = false): T {
	if (value && typeof value === 'object') {
		if (shareOwnedFrozen && Object.isFrozen(value)) return value;
		for (const child of Object.values(value)) freeze(child, shareOwnedFrozen);
		Object.freeze(value);
	}
	return value;
}
