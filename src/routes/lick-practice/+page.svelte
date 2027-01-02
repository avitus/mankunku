<script lang="ts">
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import { goto } from '$app/navigation';
	import { getContext, onMount } from 'svelte';
	import { PracticeMicWarmup } from '$lib/audio/practice-mic-warmup';
	import {
		loadEnclosureSetup,
		saveEnclosureSetup,
		wasEnclosureSetupActive
	} from '$lib/persistence/enclosure-setup';
	import {
		loadPracticeDuration,
		savePracticeDuration
	} from '$lib/persistence/lick-practice-duration';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import { page } from '$app/state';
	import PracticeSetup from '$lib/components/lick-practice/PracticeSetup.svelte';
	import {
		lickPractice,
		hydrateLickPracticeProgress,
		getPracticeLicks,
		getDailyPracticeLicks,
		getStrandedPracticeLicks,
		startSession,
		startDailyPracticeSession,
		startSingleLickSession,
		startTrickSession,
		previewSessionSeconds
	} from '$lib/state/lick-practice.svelte';
	import type { LickPracticeConfig } from '$lib/types/lick-practice';
	import TourTrigger from '$lib/components/ui/TourTrigger.svelte';
	import { lickPracticeTour } from '$lib/tour/tours/lick-practice';
	import HelpLink from '$lib/components/ui/HelpLink.svelte';

	const warmup = getContext<PracticeMicWarmup>(PracticeMicWarmup);
	onMount(() => {
		warmup.start();
		const config = lickPractice.config;
		// The config lives in module memory, so a reload starts at its
		// default; the dialled time budget comes back from storage.
		const savedMinutes = loadPracticeDuration();
		if (savedMinutes !== null) config.durationMinutes = savedMinutes;
		const saved = loadEnclosureSetup();
		if (config.sessionType === 'trick' && config.trickId === 'enclosures') {
			// In-memory parameters may be an explicit detail-page handoff. Keep
			// that selection; only the shared rhythm/mode preferences are restored.
			if (saved)
				Object.assign(config, {
					backingStyle: saved.backingStyle,
					practiceMode: saved.practiceMode
				});
		} else if (config.sessionType === 'daily' && !config.trickId && wasEnclosureSetupActive()) {
			// A reload starts with the default config, so restore the full setup.
			if (saved)
				Object.assign(config, saved, {
					sessionType: 'trick',
					trickId: 'enclosures'
				});
		}
		saveEnclosureSetup(config);
		// Cloud-backed mode requires both the client and a session; the gate
		// lives inside hydrateLickPracticeProgress.
		hydrateLickPracticeProgress(page.data?.supabase ?? null, page.data?.session ?? null);
	});

	// Trigger reactivity on config/progress changes to update the lick count.
	// getPracticeLicks() reads from localStorage (non-reactive), so we must
	// track progress as a dependency to re-derive after cloud hydration.
	const availableLickCount = $derived.by(() => {
		lickPractice.config.progressionType;
		void lickPractice.progress;
		return getPracticeLicks().length;
	});

	// Total practice-tagged licks across all progressions — drives empty-state
	// guidance and start availability.
	const dailyLickCount = $derived.by(() => {
		void lickPractice.progress;
		return getDailyPracticeLicks().length;
	});

	// Show the planned count beneath Duration, rather than the full eligible
	// collection. Re-derive on config/progress changes because the underlying
	// tags, unlock counts and tempos come from non-reactive localStorage.
	const sessionPreview = $derived.by(() => {
		lickPractice.config.sessionType;
		lickPractice.config.progressionType;
		lickPractice.config.practiceMode;
		lickPractice.config.durationMinutes;
		lickPractice.config.enableSubstitutions;
		void lickPractice.progress;
		return previewSessionSeconds();
	});

	// Practice-tagged licks with no progression mapping at all. They never
	// appear in any session — surface them above the configurator so the user
	// can finish configuring them (or untag) in the library.
	const strandedLicks = $derived.by(() => {
		void lickPractice.progress;
		return getStrandedPracticeLicks();
	});

	function handleUpdate(update: Partial<LickPracticeConfig>) {
		Object.assign(lickPractice.config, update);
		saveEnclosureSetup(lickPractice.config);
		if (update.durationMinutes !== undefined) savePracticeDuration(update.durationMinutes);
	}

	function handleStart() {
		const { sessionType, singleLickId, tempoBumpPercent } = lickPractice.config;
		if (sessionType !== 'trick' && lickPractice.progressLoading) return;
		if (sessionType === 'trick') {
			if (startTrickSession()) goto('/lick-practice/session');
			return;
		}
		if (sessionType === 'deep') {
			if (!singleLickId) return;
			// Undefined falls through to the function's own default, so the
			// 1% figure lives in exactly one place.
			const ok = startSingleLickSession(singleLickId, { tempoBumpPercent });
			if (ok) goto('/lick-practice/session');
			return;
		}
		if (sessionType === 'daily') {
			startDailyPracticeSession();
			if (lickPractice.plan.length > 0) goto('/lick-practice/session');
			return;
		}
		startSession();
		if (lickPractice.plan.length > 0) goto('/lick-practice/session');
	}
</script>

<SeoHead
	title="Lick Practice — Mankunku"
	description="Drill jazz licks through all twelve keys over a generated rhythm section — walking bass, comping, and drums — with tempo that adapts as you master each key."
/>

<StudioPage title="Lick Practice">
	{#snippet actions()}<TourTrigger tourId="lick-practice" label="Practice tour" steps={lickPracticeTour} /><HelpLink
			href="/docs/user-guide#side-b-lick-practice"
			label="Lick practice docs"
		/>{/snippet}

	{#if strandedLicks.length > 0}
		<details
			class="rounded-lg border border-[var(--color-brass)]/30 bg-[var(--color-bg-secondary)] text-sm"
		>
			<summary class="cursor-pointer list-none px-3 py-2 text-[var(--color-text-secondary)]">
				<span class="text-[var(--color-brass)]">⚠</span>
				{strandedLicks.length}
				lick{strandedLicks.length !== 1 ? 's' : ''} tagged for practice but missing a progression — won't
				appear in any session.
			</summary>
			<ul class="space-y-1 px-3 pb-3 pt-1 text-xs">
				{#each strandedLicks as lick (lick.id)}
					<li>
						<a href={`/licks/${lick.id}`} class="text-[var(--color-accent)] underline">
							{lick.name}
						</a>
					</li>
				{/each}
			</ul>
		</details>
	{/if}

	<PracticeSetup
		config={lickPractice.config}
		{availableLickCount}
		{dailyLickCount}
		plannedLickCount={sessionPreview.lickCount}
		onstart={handleStart}
		onupdate={handleUpdate}
	/>
</StudioPage>
