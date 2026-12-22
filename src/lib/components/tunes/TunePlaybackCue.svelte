<script lang="ts">
	import type { Tune } from '$lib/types/tune';
	import { firstBarNumber, isInPickupLeadIn, printedBarCount } from '$lib/music/pickup';

	let { sheet, writtenKey, phase, chartBar, loading = false, countingIn = false, soloLabel, recording = false }: {
		sheet: Tune;
		writtenKey: string;
		phase: 'head' | 'outro' | 'solo';
		chartBar: number | null;
		loading?: boolean;
		countingIn?: boolean;
		soloLabel?: string;
		recording?: boolean;
	} = $props();

	// Use the sounding position, never the anticipatory scroll position.
	const counting = $derived(countingIn || (chartBar !== null && (chartBar < 0 || isInPickupLeadIn(sheet, chartBar))));
	const bar = $derived(Math.floor(chartBar ?? 0) + firstBarNumber(sheet));
	const stage = $derived(phase === 'solo' ? (soloLabel ?? 'Solo') : phase === 'outro' ? 'Outro' : 'Head');
</script>

<div class="td-status" data-domain="lick-practice">
	<strong class:listen={!loading && !counting && phase !== 'solo'}>
		{#if loading}Loading…{:else if counting}Count-in{:else}{stage} · {bar === 0 ? 'Pickup' : `Bar ${bar}`}{/if}
	</strong>
	{#if recording}<span class="recording">Recording take</span>{/if}
	<span class="key">Written in {writtenKey.replace('b', '♭').replace('#', '♯')}</span>
	<span>{sheet.timeSignature.join('/')}<span class="length"> · {printedBarCount(sheet)} bars</span></span>
</div>

<style>
	:global(.tune-detail.sd-page) .td-status {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 14px;
		font-size: 12px;
		color: var(--studio-muted);
		padding: 4px 0;
		margin: 0 0 8px;
		font-variant-numeric: tabular-nums;
	}
	:global(.tune-detail) .td-status strong {
		font: 600 14px/22px system-ui, sans-serif;
		color: var(--color-brass-soft);
	}
	.td-status strong.listen { color: var(--studio-accent-text); }
	:global(.light) .td-status strong:not(.listen) { color: #785015; }
	.key { margin-left: auto; }
	@media (max-width: 540px) {
		:global(.tune-detail.sd-page) .td-status { font-size: 11px; gap: 4px 8px; }
		.length, .recording ~ .key { display: none; }
	}
</style>
