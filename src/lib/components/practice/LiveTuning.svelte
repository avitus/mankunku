<script lang="ts">
	import { IN_TUNE_CENTS } from '$lib/scoring/tuning-summary';
	import { tuningTier } from '$lib/ui/tuning-tone';

	let { cents }: { cents: number | null } = $props();

	// One pixel per cent, with the same centre tolerance and travel as the paused faders.
	const offset = $derived(cents === null || Math.abs(cents) <= IN_TUNE_CENTS
		? 0 : Math.max(-35, Math.min(35, cents)));
	const label = $derived(cents === null || offset === 0 ? 'In tune'
		: `${Math.abs(cents)} cents ${cents > 0 ? 'sharp' : 'flat'}`);
</script>

<svg class="live-tuning" role="img" aria-hidden={cents === null} aria-label="Live tuning: {label}" width="18" height="112" viewBox="0 0 18 112">
	<g fill="none" stroke="currentColor" stroke-linecap="round">
		<!-- Sharp and flat stay legible without relying on a music font. -->
		<path d="M7 3v11 M11 2v11 M5 7l8-2 M5 11l8-2 M7 98v12c9-5 5-10 0-6" stroke-width="1.4" opacity=".85" />
		<path d="M9 20v72 M6 36h6 M6 76h6" opacity=".36" />
		<path d="M1 56h16" opacity=".75" />
	</g>
	<rect x="3" y="54" width="12" height="4" rx="2" fill={tuningTier(cents ?? 0).color}
		style:transform="translateY({-offset}px)" />
</svg>

<style>
	.live-tuning {
		position: absolute;
		right: -32px;
		top: calc(50% - 16px);
		transform: translateY(-50%);
		color: var(--studio-muted);
		pointer-events: none;
	}
	.live-tuning[aria-hidden="true"] { opacity: 0; }
	@media (min-width: 1024px) {
		.live-tuning { right: -40px; }
	}
	@media (max-width: 600px) {
		/* The score stacks below the transport. Use the space beside Pause. */
		.live-tuning { right: 4px; top: 44px; }
	}
	@media (prefers-reduced-motion: no-preference) {
		.live-tuning { transition: opacity 180ms ease-out; }
		.live-tuning[aria-hidden="true"] { transition-duration: 450ms; }
		rect { transition: transform 100ms linear, fill 100ms linear; }
	}
</style>
