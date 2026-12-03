<script lang="ts">
	import { CATEGORY_LABELS, type Phrase } from '$lib/types/music';
	import { getProgressionTags, getLickDisplayTempo } from '$lib/persistence/lick-practice-store';
	import { progressionColor } from '$lib/music/progression-display';
	import { PROGRESSION_TEMPLATES } from '$lib/data/progressions';
	import type { LickPracticeProgress } from '$lib/types/lick-practice';

	interface Props {
		/** Dense library presentation; other callers retain the card. */
		compact?: boolean;
		lick: Phrase;
		onclick?: () => void;
		onplay?: () => void;
		isPlaying?: boolean;
		onadd?: () => void;
		onremove?: () => void;
		onreturn?: () => void;
		/** When set, renders a "by <name>" attribution — used for stolen community licks. */
		authorName?: string | null;
		/** Per-lick practice progress — drives the current-BPM readout. */
		progress?: LickPracticeProgress | null;
	}

	let {
		compact = false,
		lick,
		onclick,
		onplay,
		isPlaying = false,
		onadd,
		onremove,
		onreturn,
		authorName = null,
		progress = null
	}: Props = $props();

	const progTags = $derived(getProgressionTags(lick.id));
	/** The lick's primary progression — drives the category-pill tint. */
	const primaryProg = $derived(progTags[0] ?? null);
	/** Additional progressions beyond the primary — rendered as colour dots. */
	const extraProgs = $derived(progTags.slice(1));
	/** Current practice tempo shown on the card. */
	const tempo = $derived(getLickDisplayTempo(progress ?? {}, lick.id));
	/** Free-text curated tags (excludes the practice/user-entered markers). */
	const freeTags = $derived(
		lick.tags.filter((t) => t !== 'practice' && t !== 'user-entered').slice(0, 4)
	);

	let disclosure = $state<HTMLDetailsElement>();
	function runAction(action?: () => void): void {
		if (disclosure) disclosure.open = false;
		action?.();
	}
</script>

{#snippet cardBody()}
	<h3 class="font-display text-lg font-semibold tracking-tight truncate">
		{lick.name}
	</h3>
	{#if authorName}
		<p class="mt-0.5 text-xs italic text-[var(--color-text-secondary)] truncate">
			by {authorName}
		</p>
	{/if}
	<div class="mt-1 flex min-h-[1.375rem] items-center gap-x-2 text-xs">
		{#if primaryProg}
			{@const hue = progressionColor(primaryProg)}
			<span
				class="smallcaps rounded border px-1.5 py-0.5"
				style="background: color-mix(in srgb, {hue} 15%, transparent); color: {hue}; border-color: color-mix(in srgb, {hue} 34%, transparent);"
				title="{CATEGORY_LABELS[lick.category] ??
					lick.category} · practice over {PROGRESSION_TEMPLATES[primaryProg]?.shortName ??
					primaryProg}"
			>
				{CATEGORY_LABELS[lick.category] ?? lick.category}
			</span>
		{:else}
			<span
				class="smallcaps rounded border border-[var(--color-brass)]/40 px-1.5 py-0.5 text-[var(--color-brass)]"
			>
				{CATEGORY_LABELS[lick.category] ?? lick.category}
			</span>
		{/if}
		{#each extraProgs as pt}
			<span
				class="h-2 w-2 shrink-0 rounded-full"
				style="background: {progressionColor(pt)}"
				title="also: {PROGRESSION_TEMPLATES[pt]?.shortName ?? pt}"
			></span>
		{/each}
	</div>
	{#if freeTags.length > 0}
		<div class="mt-1 flex items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-xs">
			{#each freeTags as tag}
				<span class="italic text-[var(--color-text-secondary)]">{tag}</span>
			{/each}
		</div>
	{/if}
{/snippet}

<div
	class="library-entry"
	class:compact
	class:cards={!compact}
	class:has-add={!!onadd}
	class:has-more={!!(onremove || onreturn)}
>
	{#if onclick}
		<button type="button" {onclick} class="info text-left">
			{@render cardBody()}
		</button>
	{:else}
		<div class="info">{@render cardBody()}</div>
	{/if}
	{#if onadd}
		<button type="button" class="add" onclick={onadd}>+ Practice</button>
	{/if}
	<span class="tempo">{tempo} <span>BPM</span></span>
	{#if onplay}
		<button
			onclick={onplay}
			type="button"
			class="play flex h-8 w-8 items-center justify-center rounded-full transition-colors
				   {isPlaying
				? 'bg-[var(--color-onair)] hover:bg-[var(--color-onair-hover)]'
				: 'bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)]'}"
			aria-label={isPlaying ? 'Stop' : 'Play'}
		>
			{#if isPlaying}
				<svg class="h-3.5 w-3.5 text-white" viewBox="0 0 24 24" fill="currentColor">
					<rect x="6" y="5" width="4" height="14" rx="1" />
					<rect x="14" y="5" width="4" height="14" rx="1" />
				</svg>
			{:else}
				<svg class="h-3.5 w-3.5 ml-0.5 text-white" viewBox="0 0 24 24" fill="currentColor">
					<path d="M8 5v14l11-7z" />
				</svg>
			{/if}
		</button>
	{/if}
	{#if onremove || onreturn}
		<details class="more" name="lick-library-actions" bind:this={disclosure}>
			<summary aria-label={`More actions for ${lick.name}`} title="More actions">
				<svg aria-hidden="true" viewBox="0 0 20 20" width="17" height="17" fill="currentColor">
					<circle cx="4" cy="10" r="1.65" />
					<circle cx="10" cy="10" r="1.65" />
					<circle cx="16" cy="10" r="1.65" />
				</svg>
			</summary>
			<div class="more-panel">
				{#if onremove}
					<button type="button" onclick={() => runAction(onremove)}>Remove from practice set</button>
				{/if}
				{#if onreturn}
					<button type="button" onclick={() => runAction(onreturn)}>Return lick</button>
				{/if}
			</div>
		</details>
	{/if}
</div>

<style>
	.library-entry {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto 5.25rem 2rem 2rem;
		grid-template-areas: 'info add tempo play more';
		align-items: center;
		column-gap: 4px;
		min-width: 0;
		padding: 8px 10px;
		border: 1px solid var(--studio-border);
		border-radius: 4px;
		background: var(--studio-well);
	}
	.info {
		grid-area: info;
		min-width: 0;
		padding: 5px 6px;
		border-radius: 8px;
	}
	.compact h3 { font-size: 17px; }
	.play { grid-area: play; }
	.tempo {
		grid-area: tempo;
		justify-self: end;
		padding-inline-end: 10px;
		color: var(--studio-text);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		line-height: 1.25;
		white-space: nowrap;
	}
	.tempo span {
		color: var(--studio-muted);
		font-size: 10px;
		letter-spacing: 0.04em;
	}
	.add {
		grid-area: add;
		justify-self: end;
		min-height: 36px;
		padding-inline: 6px;
		color: var(--studio-muted);
		font-size: 11px;
		white-space: nowrap;
	}
	.more { grid-area: more; position: relative; }
	summary {
		display: grid;
		width: 32px;
		height: 32px;
		place-items: center;
		border-radius: 4px;
		color: var(--studio-muted);
		list-style: none;
		cursor: pointer;
	}
	summary::-webkit-details-marker { display: none; }
	button.info:hover, .add:hover, summary:hover, details[open] summary, .more-panel button:hover {
		color: var(--studio-text);
		background: var(--studio-panel-highlight);
	}
	button:focus-visible, summary:focus-visible {
		outline: 2px solid var(--color-brass);
		outline-offset: 2px;
	}
	.more-panel {
		position: absolute;
		z-index: 5;
		inset-inline-end: 0;
		top: calc(100% + 4px);
		width: max-content;
		padding: 4px;
		border: 1px solid var(--studio-border);
		border-radius: 5px;
		background: var(--studio-well);
		box-shadow: 0 5px 16px #0004;
	}
	.more-panel button {
		display: block;
		width: 100%;
		min-height: 36px;
		padding-inline: 10px;
		border-radius: 3px;
		color: var(--studio-text);
		font-size: 12px;
		text-align: start;
	}
	.cards {
		grid-template-columns: minmax(0, 1fr) 2rem 2rem;
		grid-template-areas: 'info play more' 'info tempo tempo';
		row-gap: 4px;
		align-content: start;
		padding: 12px;
	}
	.cards .info { align-self: start; }
	.cards .tempo { justify-self: center; padding: 0; }
	.cards.has-add:not(.has-more) {
		grid-template-columns: minmax(0, 1fr) 2rem auto;
		grid-template-areas: 'info play add' 'info tempo tempo';
	}
	.cards.has-add.has-more {
		grid-template-areas: 'info play more' 'info tempo tempo' 'add add add';
	}
	@media (max-width: 540px) {
		.compact {
			grid-template-columns: minmax(0, 1fr) auto 2rem 2rem;
			grid-template-areas: 'info tempo play more';
			padding-inline: 4px;
			column-gap: 2px;
		}
		.compact.has-add {
			grid-template-areas: 'info tempo play more' 'info add add add';
		}
		.compact .tempo { padding-inline-end: 4px; }
	}
</style>
