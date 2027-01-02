<script lang="ts">
	import { onDestroy, setContext } from 'svelte';
	import { PracticeMicWarmup } from '$lib/audio/practice-mic-warmup';

	let { children } = $props();
	// The setup → session transition shares this owner. Leaving Lick
	// Practice releases any stream the session has not claimed.
	const warmup = setContext(PracticeMicWarmup, new PracticeMicWarmup());
	onDestroy(() => warmup.cancel());
</script>

{@render children()}
