<script lang="ts">
	import type { Snippet } from 'svelte';
	import StudioPeriod from './StudioPeriod.svelte';

	interface Props {
		title: string;
		/** Identifies the current selection or a constraint on the page. */
		context?: string;
		actions?: Snippet;
		children: Snippet;
	}

	let { title, context, actions, children }: Props = $props();
</script>

<div class="studio-desk">
	<header class="studio-page-heading">
		<div>
			<h1>{title}<StudioPeriod /></h1>
			{#if context}<p class="studio-description">{context}</p>{/if}
		</div>
		{#if actions}
			<div class="studio-header-actions">{@render actions()}</div>
		{/if}
	</header>
	{@render children()}
</div>

<style>
	.studio-page-heading {
		margin-bottom: 24px;
	}
	h1 {
		margin: 0;
	}
	.studio-description {
		margin-top: 8px;
	}
</style>
