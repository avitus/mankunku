<script lang="ts">
	import type { Snippet } from 'svelte';

	/** Opt-in Studio Desk page shell; existing routes retain their presentation. */
	interface Props {
		eyebrow?: string;
		title: string;
		description?: string;
		/** Page-specific links or controls in the header. */
		actions?: Snippet;
		children: Snippet;
	}

	let { eyebrow, title, description, actions, children }: Props = $props();
	const titleOnly = $derived(!eyebrow && !description && !actions);
</script>

<div class="studio-desk">
	<header class={['studio-page-heading', { 'title-only': titleOnly }]}>
		<div>
			{#if eyebrow}<p class="studio-label">{eyebrow}</p>{/if}
			<h1>{title}<span aria-hidden="true">.</span></h1>
			{#if description}<p class="studio-description">{description}</p>{/if}
		</div>
		{#if actions}
			<div class="studio-header-actions">{@render actions()}</div>
		{:else if !titleOnly}
			<div class="studio-heading-plate" aria-hidden="true">
				<span>MANKUNKU</span><strong>STUDIO DESK</strong><small>LISTEN CLOSELY. PLAY FREELY.</small>
			</div>
		{/if}
	</header>
	{@render children()}
</div>

<style>
	.title-only {
		margin-bottom: 24px;
	}
	.title-only h1 {
		margin: 0;
	}
</style>
