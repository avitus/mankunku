<script lang="ts">
	interface Props {
		total: number | null;
		noun: string;
		view: 'compact' | 'cards';
		pageSize: number;
		showPageSize?: boolean;
		onview: (view: 'compact' | 'cards') => void;
		onsize: (size: number) => void;
	}
	let { total, noun, view, pageSize, showPageSize = true, onview, onsize }: Props = $props();
</script>

<div class="library-view-controls">
	{#if total !== null}
		<span aria-live="polite">{total} matching {noun.toLowerCase()}{total === 1 ? '' : 's'}</span>
	{/if}
	<div role="group" aria-label="Library view" class="library-view-switch">
		<button aria-pressed={view === 'compact'} onclick={() => onview('compact')}>Compact</button>
		<button aria-pressed={view === 'cards'} onclick={() => onview('cards')}>Cards</button>
	</div>
	{#if showPageSize}
		<label
			>Show <select
				aria-label="{noun}s per page"
				value={pageSize}
				onchange={(event) => onsize(Number(event.currentTarget.value))}
			>
				<option value={20}>20</option><option value={40}>40</option><option
					value={Number.MAX_SAFE_INTEGER}>All</option
				>
			</select></label
		>
	{/if}
</div>
