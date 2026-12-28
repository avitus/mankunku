<script lang="ts">
	import type { ExtraDetection } from '$lib/ui/extra-detections';

	let { extras }: { extras: ExtraDetection[] } = $props();
	const counted = $derived(extras.filter(extra => extra.counted));
	const ignored = $derived(extras.filter(extra => !extra.counted));
</script>

{#snippet rows(items: ExtraDetection[])}
	<ul>
		{#each items as item}
			<li>
				<b>{item.pitch}</b>
				{#if item.seconds !== undefined}<span>{item.seconds.toFixed(2)}s</span>{/if}
			</li>
		{/each}
	</ul>
{/snippet}

{#if extras.length}
	<section aria-label="Extra detections">
		<strong>Extra detections</strong>
		{#if counted.length}
			<p>Each counted extra adds a zero to both pitch and rhythm.</p>
			<div class="counted">Counted ({counted.length})</div>
			{@render rows(counted)}
		{:else}
			<p>These detections had no effect on the score.</p>
		{/if}
		{#if ignored.length}
			<details>
				<summary>Ignored ({ignored.length})</summary>
				{@render rows(ignored)}
			</details>
		{/if}
	</section>
{/if}

<style>
	section { padding: 12px; border: 1px solid var(--studio-border); border-radius: 6px; font-size: 12px; line-height: 1.5; }
	li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; font-variant-numeric: tabular-nums; }
	p, summary, li span { color: var(--color-text-secondary); }
	p { margin-top: 4px; }
	li { margin-top: 6px; }
	li span:last-child { margin-left: auto; }
	.counted { margin-top: 8px; color: var(--color-brass-soft); font-weight: 600; }
	summary { cursor: pointer; padding: 8px 0 2px; }
</style>
