<script lang="ts">
	import { micInput } from '$lib/audio/mic-input-state.svelte';

	// The one line beside the meter while the microphone is at its limit. Its
	// box is always there, so appearing and clearing never moves the page.
	let { align = 'end' }: { align?: 'start' | 'center' | 'end' } = $props();
</script>

<p class="caption" style:justify-content={align === 'center' ? 'center' : `flex-${align}`} style:text-align={align} role="status" aria-atomic="true" data-testid="mic-limit-caption">
	{#if micInput.atLimit}
		<strong>Mic at its limit</strong>
		<span>Lower the input level or step back</span>
	{/if}
</p>

<style>
	.caption {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 8px;
		min-height: 16px;
		margin: 0;
		color: var(--studio-muted, var(--color-text-secondary));
		font-size: 11px;
		line-height: 16px;
	}
	strong {
		color: color-mix(in srgb, var(--color-onair) 55%, var(--studio-text, var(--color-text)));
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.12em;
		text-transform: uppercase;
	}
	@media (max-width: 640px) {
		span { display: none; }
	}
</style>
