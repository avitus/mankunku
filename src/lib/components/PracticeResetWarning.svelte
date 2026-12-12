<script lang="ts">
	let { signedIn }: { signedIn: boolean } = $props();
</script>

This will erase practice progress, scores and session history in this browser.
It also deletes local practice recordings except saved Freestyle takes.
To remove those, use Delete take in Freestyle.
{#if signedIn}
	It will try to delete cloud recordings and daily scores. If you are offline, repeat the reset when connected.
	A delayed reset can also erase daily scores synced before it reaches the server.
	When this device syncs, it clears all workout reports then stored for this account.
	Other devices keep their local history and can sync old workouts back into daily scores.
{/if}
This cannot be undone.
