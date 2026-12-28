<script lang="ts">
	import SelectorPad from '$lib/components/console/SelectorPad.svelte';
	import { getVariantsForTrick, variantRequirement } from '$lib/tricks/mastery';

	let { value, unlockedValues, showRequirements = false, onchange }: {
		value: string;
		unlockedValues: string[];
		showRequirements?: boolean;
		onchange: (value: string) => void;
	} = $props();

	const options = $derived(getVariantsForTrick('triad-pairs').map(variant => {
		const pair = variant.params.pair;
		const disabled = !unlockedValues.includes(pair);
		const requirement = disabled ? variantRequirement(variant) : '';
		return {
			value: pair,
			label: variant.label,
			disabled,
			sublabel: disabled && showRequirements ? 'Locked' : undefined,
			title: disabled ? `Locked. ${requirement}` : undefined,
			requirement
		};
	}));
	const locked = $derived(options.filter(option => option.disabled));
</script>

<div class="pair-selector">
	<SelectorPad ariaLabel="Pair" size="sm" columns={4} {value} {options} onChange={onchange} />
	{#if showRequirements && locked.length}
		<details class="mt-3 text-sm">
			<summary class="cursor-pointer">Locked pairs</summary>
			<dl>
				{#each locked as pair (pair.value)}
					<dt class="mt-3">{pair.label}</dt>
					<dd class="text-[var(--color-text-secondary)]">{pair.requirement}</dd>
				{/each}
			</dl>
		</details>
	{/if}
</div>

<style>
	.pair-selector { min-width: 0; width: 100%; }
	.pair-selector :global(.pad-btn) { min-height: 70px; text-align: left; }
	@media (max-width: 650px) { .pair-selector { --selector-columns: 2; } }
</style>
