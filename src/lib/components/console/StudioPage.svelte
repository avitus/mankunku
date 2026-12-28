<script lang="ts">
	import type { Snippet } from 'svelte';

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
			<h1>{title}<span aria-hidden="true" class="studio-period">
				<svg width="0.21em" height="0.37em" viewBox="0 0 21 37" fill="currentColor">
					<ellipse cx="10" cy="29" rx="9" ry="6.8" transform="rotate(-18 10 29)" />
					<path d="M16.5 1H19V28H16.5Z" />
				</svg>
			</span></h1>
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
	.studio-period svg {
		display: inline-block;
		vertical-align: baseline;
		margin-left: 0.04em;
	}
	.studio-description {
		margin-top: 8px;
	}
</style>
