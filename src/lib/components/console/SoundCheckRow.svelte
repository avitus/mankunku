<script lang="ts">
	import type { Snippet } from 'svelte';
	import InfoIcon from '$lib/components/ui/InfoIcon.svelte';
	import Tooltip from '$lib/components/ui/Tooltip.svelte';

	interface Props {
		kind: 'speaker' | 'mic';
		title: string;
		hint: string;
		message: string;
		active: boolean;
		disabled?: boolean;
		limit?: boolean;
		onAction: () => void;
		children: Snippet;
	}

	let {
		kind, title, hint, message, active, disabled = false, limit = false, onAction, children
	}: Props = $props();

	const speaker = $derived(kind === 'speaker');
	const action = $derived(speaker ? 'Calibrate speakers' : 'Check level of microphone');
	const stop = $derived(speaker ? 'Stop speaker calibration' : 'Stop microphone check');
</script>

<div class="check-row" data-testid={speaker ? 'speaker-check' : 'mic-level-check'}>
	<div class="check-copy">
		<div class="check-title">
			<h3>{title}</h3>
			<Tooltip content={hint}>
				<button
					type="button"
					class="hint"
					aria-label="About {title}"
					onclick={(event) => event.currentTarget.focus()}
				>
					<InfoIcon />
				</button>
			</Tooltip>
		</div>
		<p id="{kind}-check-description" data-testid="{kind}-check-status" role="status" class:limit>
			{message}
		</p>
	</div>
	<div class="device">{@render children()}</div>
	<button
		type="button"
		class="studio-action check-action"
		{disabled}
		aria-label={active ? stop : action}
		aria-pressed={active}
		aria-describedby="{kind}-check-description"
		onclick={onAction}
	>
		<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
			stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
			{#if active}
				<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" />
			{:else if speaker}
				<path d="M3 9h4l5-4v14l-5-4H3zM16 8.5a5 5 0 0 1 0 7M19 5.5a9 9 0 0 1 0 13" />
			{:else}
				<rect x="8.5" y="2" width="7" height="13" rx="3.5" />
				<path d="M5 10v1.5a7 7 0 0 0 14 0V10M12 18.5V22M9 22h6" />
			{/if}
		</svg>
		{active ? 'Stop' : speaker ? 'Calibrate' : 'Check level'}
	</button>
</div>

<style>
	.check-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 164px 138px;
		align-items: center;
		gap: 20px;
		padding-block: 18px;
	}
	.check-row:not(:first-child) {
		border-top: 1px solid color-mix(in srgb, var(--studio-border) 68%, transparent);
	}
	.check-title {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	h3 {
		color: var(--color-text);
		font: 500 20px/1.2 var(--font-display);
		margin: 0;
	}
	.hint {
		display: grid;
		place-items: center;
		padding: 5px;
		margin: -5px;
		cursor: help;
	}
	.check-title :global(.tooltip) {
		max-width: min(20rem, 100vw - 16px);
	}
	p {
		margin: 5px 0 0;
		color: var(--studio-muted);
		font-size: 13px;
		line-height: 1.5;
	}
	.limit {
		color: var(--color-meter-limit-text);
	}
	.device {
		display: grid;
		place-items: center;
		min-width: 0;
	}
	.check-action {
		min-height: 42px;
		gap: 9px;
		padding: 8px 10px;
		cursor: pointer;
		white-space: nowrap;
		font-size: 13px;
		transition: filter .12s, opacity .15s;
	}
	.check-action svg {
		width: 17px;
		height: 17px;
	}
	.check-action:disabled {
		opacity: .48;
		cursor: default;
		filter: none;
	}
	.check-action[aria-pressed="true"] {
		background: linear-gradient(#ffffff12, transparent), var(--color-onair);
	}
	@container sound-checks (max-width: 610px) {
		.check-row {
			grid-template-columns: minmax(0, 1fr) 132px;
			gap: 13px 8px;
			padding-block: 16px;
		}
		.check-copy { grid-column: 1 / -1; }
		h3 { font-size: 18px; }
		p { font-size: 12px; margin-top: 3px; }
		.device { justify-self: start; }
		.check-action { min-height: 44px; font-size: 12px; }
	}
	@container sound-checks (max-width: 305px) {
		.check-row { grid-template-columns: minmax(0, 1fr) 119px; }
		.check-action { gap: 6px; padding-inline: 6px; }
	}
	@container sound-checks (max-width: 265px) {
		.check-row { grid-template-columns: minmax(0, 1fr) 108px; }
		.check-action { gap: 4px; }
		.check-title { gap: 4px; }
		h3 { font-size: 16px; }
	}
</style>
