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
				{#if item.take}<span class="take">{item.take}</span>{/if}
				<b>{item.pitch}</b>
				{#if item.seconds !== undefined}<span>{item.seconds.toFixed(2)}s</span>{/if}
				<span class:counted={item.counted}>{item.counted ? 'Counted' : 'Ignored'}</span>
			</li>
		{/each}
	</ul>
{/snippet}

{#if extras.length}
	<section aria-label="Extra detections">
		<div class="heading">
			<strong>Extra detections</strong>
			<span>{counted.length} counted · {ignored.length} ignored</span>
		</div>
		{#if counted.length}
			<p>Each counted extra adds a zero to both pitch and rhythm.</p>
			{@render rows(counted)}
		{:else}
			<p>These detections had no effect on the score.</p>
		{/if}
		{#if ignored.length}
			<details>
				<summary>Ignored detections ({ignored.length})</summary>
				{@render rows(ignored)}
			</details>
		{/if}
	</section>
{/if}

<style>
	section { padding: 12px; border: 1px solid var(--studio-border); border-radius: 6px; font-size: 12px; line-height: 1.5; }
	.heading, li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; font-variant-numeric: tabular-nums; }
	.heading { justify-content: space-between; }
	p, summary, .heading span, li span { color: var(--color-text-secondary); }
	p { margin-top: 4px; }
	li { margin-top: 6px; }
	.take { flex: 1 1 12rem; overflow-wrap: anywhere; }
	li span:last-child { margin-left: auto; }
	.counted { color: var(--color-brass-soft); font-weight: 600; }
	summary { cursor: pointer; padding: 8px 0 2px; }
</style>
