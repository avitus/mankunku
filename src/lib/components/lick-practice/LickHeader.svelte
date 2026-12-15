<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { ChordProgressionType } from '$lib/types/lick-practice';
	import { PROGRESSION_TEMPLATES } from '$lib/data/progressions';
	import { progressionColor } from '$lib/music/progression-display';

	interface Props {
		daily?: boolean;
		phraseNumber: number;
		phraseName: string;
		progressionType: ChordProgressionType;
		keyIndex: number;
		totalKeys: number;
		/** Optional label shown when the current lick is playing via substitution (e.g. "Minor over V"). */
		substitutionLabel?: string | null;
		/**
		 * Replaces the "Key n/N" slot while a deep-practice focus ramp is live
		 * ("Focus · D · 87 → 100 BPM", "Rebuilding · 4 of 12 keys") — "Key 1/1"
		 * on a one-dot ring reads as a bug, not a drill.
		 */
		statusLabel?: string | null;
		/** Right of the title, level with it: the microphone meter. Never changes the header's height. */
		aside?: Snippet;
	}

	let {
		daily = false,
		phraseNumber,
		phraseName,
		progressionType,
		keyIndex,
		totalKeys,
		substitutionLabel = null,
		statusLabel = null,
		aside
	}: Props = $props();

	const progressionName = $derived(PROGRESSION_TEMPLATES[progressionType].shortName);
	const progressionHue = $derived(progressionColor(progressionType));
</script>

<div class:daily class="flex items-center justify-between gap-4">
	<div class="min-w-0">
		<div class="title-line flex items-center gap-2">
			<span class="text-sm font-medium text-[var(--color-text-secondary)]">
				#{phraseNumber}
			</span>
			<h2 class="lick-title">{phraseName}</h2>
		</div>
		<div class="metadata mt-0.5 flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-secondary)]">
			<span
				class="rounded px-2 py-0.5 text-xs font-medium"
				style="background: color-mix(in srgb, {progressionHue} 18%, transparent); color: {progressionHue};"
			>
				{progressionName}
			</span>
			{#if substitutionLabel}
				<span
					class="rounded bg-[var(--color-brass)]/20 px-2 py-0.5 text-xs font-semibold text-[var(--color-brass)]"
					title="This lick is playing as a harmonic substitution"
				>
					{substitutionLabel}
				</span>
			{/if}
			{#if statusLabel}
				<span data-testid="focus-ramp">{statusLabel}</span>
			{:else}
				<span>Key {keyIndex + 1}{daily ? ' of ' : '/'}{totalKeys}</span>
			{/if}
		</div>
	</div>
	{#if aside}<div class="aside">{@render aside()}</div>{/if}
</div>

<style>
	.lick-title { font: 500 clamp(22px, 2.5vw, 30px)/1.25 var(--font-display); overflow-wrap: anywhere; }
	.daily .title-line { align-items: baseline; gap: 12px; }
	.daily .title-line > span { font: 11px ui-monospace, monospace; }
	.daily .metadata { margin-top: 8px; gap: 12px; font-size: 12px; font-variant-numeric: tabular-nums; }
	.daily .metadata > span:last-child { border-left: 1px solid var(--studio-border); padding-left: 12px; }
	.aside { display: grid; justify-items: end; align-self: flex-start; flex: 0 0 auto; gap: 6px; max-width: 46%; padding-top: 8px; }
</style>
