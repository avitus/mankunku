<script lang="ts">
	import {
		hasAcknowledgedCommunityPrivacy,
		acknowledgeCommunityPrivacy
	} from '$lib/persistence/community';

	let acknowledged = $state(hasAcknowledgedCommunityPrivacy());

	function handleAck() {
		acknowledgeCommunityPrivacy();
		acknowledged = true;
	}
</script>

{#if !acknowledged}
	<div
		class="rounded-lg border border-[var(--color-accent)]/30 bg-[var(--color-accent)]/10 px-3 py-2 text-xs text-[var(--color-text-secondary)]"
	>
		<p>
			Licks saved to your account appear in
			<a href="/licks/community" class="text-[var(--color-accent)] hover:underline">Community Licks</a>. Other players can find them and add them to their own libraries.
		</p>
		<button
			onclick={handleAck}
			class="mt-1 text-xs text-[var(--color-accent)] hover:underline"
		>
			Got it
		</button>
	</div>
{/if}
