<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import DocsSidebar from '$lib/components/docs/DocsSidebar.svelte';
	import ChatInterface from '$lib/components/docs/ChatInterface.svelte';
	import '$lib/components/docs/docs-desk.css';

	let { children }: { children: Snippet } = $props();
	let mobileSidebarOpen = $state(false);
	let assistantDialog: HTMLDialogElement;
	let assistantTrigger: HTMLButtonElement;
	const currentSlug = $derived(page.url.pathname.replace(/^\/docs\/?/, ''));
	afterNavigate(() => { mobileSidebarOpen = false; });
</script>

<div class="studio-desk docs-studio">
	<div class="docs-masthead">
		<div>
			<button type="button" class="docs-mobile-toggle" aria-expanded={mobileSidebarOpen} aria-controls="docs-sidebar" onclick={() => mobileSidebarOpen = !mobileSidebarOpen}>{mobileSidebarOpen ? 'Close guides' : 'Browse guides'}</button>
			<button bind:this={assistantTrigger} type="button" class="docs-ask" onclick={() => assistantDialog.showModal()}>Ask AI <span aria-hidden="true">↗</span></button>
		</div>
	</div>
	<div class="docs-layout-grid">
		<aside id="docs-sidebar" class="docs-index" class:open={mobileSidebarOpen}>
			<DocsSidebar {currentSlug} onnavigate={() => mobileSidebarOpen = false} />
		</aside>
		<div class="docs-main">{@render children()}</div>
	</div>
	<dialog bind:this={assistantDialog} class="docs-assistant-dialog" aria-labelledby="docs-assistant-title" onclose={() => assistantTrigger.focus()} onclick={(event) => { if (event.target === assistantDialog) assistantDialog.close(); }} onkeydown={(event) => { if (event.key === 'Escape') assistantDialog.close(); }}>
		<div class="docs-assistant-shell">
			<div class="docs-assistant-top"><h2 id="docs-assistant-title" class="font-display text-xl">Ask AI</h2><button type="button" aria-label="Close assistant" onclick={() => assistantDialog.close()}>Close <span aria-hidden="true">×</span></button></div>
			<!-- Keep the conversation mounted across opening, closing and doc navigation. -->
			<ChatInterface pageSlug={currentSlug} />
		</div>
	</dialog>
</div>
