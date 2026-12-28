<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import {
		INSTRUMENTS,
		TRANSPOSING_INSTRUMENT_IDS,
		CONCERT_INSTRUMENT_IDS,
		concertInstrumentLabel
	} from '$lib/types/instruments';
	import { settings, saveSettings } from '$lib/state/settings.svelte';
	import { requestMicPermission } from '$lib/audio/capture';
	import type { SupabaseClient, Session, User } from '@supabase/supabase-js';
	import type { Database } from '$lib/supabase/types';
	import { loadProgressFromCloud } from '$lib/persistence/sync';

	/** Optional auth props — when all three are provided, cloud data detection is enabled. */
	let { supabase = undefined, session = undefined, user = undefined }: {
		supabase?: SupabaseClient<Database>;
		session?: Session | null;
		user?: User | null;
	} = $props();

	let step = $state<'restore' | 'instrument' | 'concert-instrument' | 'mic' | 'ready'>('instrument');
	let micStatus = $state<'idle' | 'requesting' | 'granted' | 'denied'>('idle');
	let hasCloudData = $state(false);
	let checkingCloud = $state(false);
	let cloudRestored = $state(false);

	// Follow-ups share their parent step’s progress dot.
	const dotStep = $derived(step === 'concert-instrument' ? 'instrument' : step === 'ready' ? 'mic' : step);

	/**
	 * Reactively detect cloud data when an authenticated user arrives.
	 * Only fires when supabase, session, and user are all truthy and data
	 * has not already been restored.
	 */
	$effect(() => {
		if (!supabase || !session || !user || cloudRestored) {
			checkingCloud = false;
			return;
		}
		const check = new AbortController();
		void checkCloudData(check.signal);
		return () => check.abort();
	});

	// A grant can arrive while a refreshed session is looking for progress.
	// A restore offer cancels the grant before the check releases this gate.
	$effect(() => {
		if (micStatus === 'granted' && !checkingCloud && step === 'mic') untrack(finish);
	});

	/**
	 * Check Supabase for existing progress data from another device.
	 * On success with >0 sessions, set `hasCloudData` and jump to the
	 * 'restore' step. Errors are silently swallowed to preserve the
	 * normal onboarding flow.
	 */
	async function checkCloudData(signal: AbortSignal): Promise<void> {
		if (!supabase) return;
		checkingCloud = true;
		try {
			// Tri-state: only offer restore when the cloud read AFFIRMATIVELY has
			// data. On an error (auth/network) we must not fall through and push
			// fresh default settings over a real cloud row (that clobber was the
			// onboarding data-loss bug).
			const result = await loadProgressFromCloud(supabase);
			if (!signal.aborted && result.status === 'ok' && result.data.sessions.length > 0) {
				cancelMicRequest();
				hasCloudData = true;
				step = 'restore';
			}
		} catch {
			// Silently fail — proceed with normal onboarding
		} finally {
			if (!signal.aborted) checkingCloud = false;
		}
	}

	/**
	 * Restore cloud progress and settings into local state.
	 * Uses dynamic imports to avoid circular dependencies with
	 * the state modules. Marks onboarding complete after restore.
	 */
	async function restoreData() {
		try {
			const { initFromCloud } = await import('$lib/state/progress.svelte');
			const { loadSettingsFromCloud: loadCloudSettings } = await import('$lib/state/settings.svelte');
			if (supabase) {
				await initFromCloud(supabase);
				await loadCloudSettings(supabase);
			}
			cloudRestored = true;
			settings.onboardingComplete = true;
			saveSettings(supabase);
		} catch (err) {
			console.warn('Failed to restore cloud data:', err);
			// Graceful fallback — proceed with normal onboarding
			cloudRestored = true;
			settings.onboardingComplete = true;
			saveSettings(supabase);
		}
	}

	function selectInstrument(id: string) {
		settings.instrumentId = id;
		saveSettings(supabase);
		step = 'mic';
	}

	let micRequest = 0;
	/** Invalidate both grants and denials if Skip or a cloud restore wins. */
	function cancelMicRequest(): void {
		micRequest++;
		micStatus = 'idle';
	}
	onDestroy(cancelMicRequest);

	/** Only the current visit to the microphone step can complete setup. */
	async function requestMic(): Promise<void> {
		const request = ++micRequest;
		micStatus = 'requesting';
		try {
			await requestMicPermission();
		} catch {
			if (request !== micRequest) return;
			micStatus = 'denied';
			step = 'ready';
			return;
		}
		if (request === micRequest) micStatus = 'granted';
	}

	/** Leave the permission prompt to the browser while setup continues. */
	function skipMic(): void {
		cancelMicRequest();
		step = 'ready';
	}

	function finish() {
		settings.onboardingComplete = true;
		saveSettings(supabase);
	}
</script>

<div
	data-testid="onboarding-overlay"
	class="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-[var(--color-bg)] p-4"
>
	<div class="m-auto w-full max-w-md shrink-0 space-y-6">
		<div class="flex justify-center gap-2" aria-hidden="true">
			{#each hasCloudData ? ['restore', 'instrument', 'mic'] : ['instrument', 'mic'] as s}
				<div
					class="h-2 w-2 rounded-full transition-colors {s === dotStep
						? 'bg-[var(--color-accent)]'
						: 'bg-[var(--color-bg-tertiary)]'}"
				></div>
			{/each}
		</div>

		{#if checkingCloud}
			<div class="flex flex-col items-center gap-3 py-8">
				<svg class="h-8 w-8 animate-spin text-[var(--color-accent)]" viewBox="0 0 24 24" fill="none">
					<circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-25"></circle>
					<path d="M4 12a8 8 0 018-8" stroke="currentColor" stroke-width="3" stroke-linecap="round" class="opacity-75"></path>
				</svg>
				<p class="text-sm text-[var(--color-text-secondary)]">Checking for existing data...</p>
			</div>
		{:else if step === 'restore'}
			<div class="space-y-4 text-center">
				<h1 class="text-2xl font-bold">Restore your practice data?</h1>
				<p class="text-[var(--color-text-secondary)]">
					We found saved progress from another device.
				</p>
			</div>
			<div class="space-y-3">
				<button
					onclick={restoreData}
					class="w-full rounded-lg bg-[var(--color-ear-button)] p-4 font-medium text-white transition-opacity hover:opacity-90"
				>
					Restore My Progress
				</button>
				<button
					onclick={() => { step = 'instrument'; }}
					class="w-full rounded-lg bg-[var(--color-bg-secondary)] p-3 text-sm transition-colors hover:bg-[var(--color-bg-tertiary)]"
				>
					Start Fresh Instead
				</button>
			</div>

		{:else if step === 'instrument'}
			<div class="space-y-4 text-center">
				<h1 class="text-3xl font-bold">Choose your instrument</h1>
				<p class="text-[var(--color-text-secondary)]">
					This sets your written pitch and playing range.
				</p>
			</div>

			<div class="space-y-2">
				<button
					data-testid="onboarding-concert-pitch"
					onclick={() => { step = 'concert-instrument'; }}
					class="w-full rounded-lg bg-[var(--color-bg-secondary)] p-4 text-left transition-colors hover:bg-[var(--color-bg-tertiary)]"
				>
					<p class="text-lg font-medium">Concert Pitch</p>
					<p class="text-xs text-[var(--color-text-secondary)]">
						C instruments: piano, guitar, bass, trombone, flute, vibes, violin, voice
					</p>
				</button>
				{#each TRANSPOSING_INSTRUMENT_IDS as id (id)}
					<button
						onclick={() => selectInstrument(id)}
						class="w-full rounded-lg bg-[var(--color-bg-secondary)] p-4 text-left transition-colors hover:bg-[var(--color-bg-tertiary)]"
					>
						<p class="text-lg font-medium">{INSTRUMENTS[id].name}</p>
						<p class="text-xs text-[var(--color-text-secondary)]">
							{INSTRUMENTS[id].key} transposition
						</p>
					</button>
				{/each}
			</div>

		{:else if step === 'concert-instrument'}
			<div class="space-y-2 text-center">
				<h1 class="text-2xl font-bold">Which instrument?</h1>
				<p class="text-[var(--color-text-secondary)]">
					Sets the range your phrases are pitched in.
				</p>
			</div>

			<div class="grid grid-cols-3 gap-2" data-testid="onboarding-concert-instruments">
				{#each CONCERT_INSTRUMENT_IDS as id (id)}
					<button
						onclick={() => selectInstrument(id)}
						class="rounded-lg bg-[var(--color-bg-secondary)] px-2 py-4 text-center font-medium transition-colors hover:bg-[var(--color-bg-tertiary)]"
					>
						{concertInstrumentLabel(id)}
					</button>
				{/each}
			</div>

			<button
				onclick={() => { step = 'instrument'; }}
				class="w-full rounded-lg p-2 text-sm text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text)]"
			>
				Back
			</button>

		{:else if step === 'mic'}
			<div class="space-y-4 text-center">
				<h1 class="text-2xl font-bold">Microphone Access</h1>
				<p class="text-[var(--color-text-secondary)]">
					Mankunku needs microphone access to score your pitch and rhythm.
				</p>
			</div>

			<div class="space-y-3">
				<button
					onclick={requestMic}
					disabled={micStatus === 'requesting'}
					class="w-full rounded-lg bg-[var(--color-ear-button)] p-4 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
				>
					{micStatus === 'requesting' ? 'Requesting...' : 'Allow Microphone'}
				</button>
				<button
					onclick={skipMic}
					class="w-full rounded-lg bg-[var(--color-bg-secondary)] p-3 text-sm transition-colors hover:bg-[var(--color-bg-tertiary)]"
				>
					Skip for now
				</button>
			</div>

		{:else if step === 'ready'}
			<div class="space-y-4 text-center" role="status">
				<h1 class="text-balance text-2xl font-bold">Scoring is off until you allow microphone access.</h1>
				{#if micStatus === 'denied'}
					<p class="text-[var(--color-text-secondary)]">
						Allow microphone access for Mankunku in your browser’s site settings.
					</p>
				{/if}
			</div>

			<div class="space-y-3">
				<button
					onclick={finish}
					class="w-full rounded-lg bg-[var(--color-ear-button)] p-4 font-medium text-white transition-opacity hover:opacity-90"
				>
					Continue
				</button>
				<a
					href="/"
					onclick={finish}
					class="block w-full rounded-lg bg-[var(--color-bg-secondary)] p-3 text-center text-sm transition-colors hover:bg-[var(--color-bg-tertiary)]"
				>
					Home
				</a>
			</div>
		{/if}
	</div>
</div>
