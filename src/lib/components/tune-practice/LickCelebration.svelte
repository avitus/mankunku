<script lang="ts">
	interface Props {
		/** The recognized lick, or null when no match is showing. */
		celebration: { name: string; score: number } | null;
		onDismiss: () => void;
	}

	let { celebration, onDismiss }: Props = $props();

	$effect(() => {
		if (!celebration) return;
		const timer = setTimeout(onDismiss, 3500);
		return () => clearTimeout(timer);
	});
</script>

<div class="flex h-8 min-w-0 items-center" role="status" aria-atomic="true">
	{#if celebration}
		<div class="flex min-w-0 items-baseline gap-1 text-sm" data-testid="lick-celebration">
			<span class="truncate">{celebration.name}</span>
			<span class="shrink-0">· {Math.round(celebration.score * 100)}% match</span>
		</div>
	{/if}
</div>
