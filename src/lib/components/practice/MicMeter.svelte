<script lang="ts">
	import { micInput, micLevelDb, micBlocks } from '$lib/audio/mic-input-state.svelte';
	import { MIC_SEGMENT_FLOORS, MIC_WARM_FROM, litSegments, micMeterText } from '$lib/ui/mic-meter';

	// The input meter: twelve small lamps in a recessed slot, the size of the
	// status pill it sits beside (MagicPath: "Mic Level · Studio Meter",
	// 2026-12-14). It keeps its width in every state, so nothing beside it
	// moves. The level is read on the meter's own animation frame; only the
	// lamp count and the peak hold are state, so a steady level redraws nothing.
	let { label = true, size = 'sm' }: { label?: boolean; size?: 'sm' | 'lg' } = $props();

	/** How long the highest lamp of a phrase stays dimly lit. */
	const HOLD_MS = 1200;
	/** With no new audio for this long the stream has stopped: show quiet. */
	const STALE_MS = 250;

	let lit = $state(0);
	let hold = $state(0);
	let text = $state(micMeterText(-Infinity, false));

	$effect(() => {
		let frame = 0;
		let shown = 0;
		let held = 0;
		let holdUntil = 0;
		let lastBlocks = -1;
		let lastAudio = 0;
		/**
		 * One animation frame: read the level, quiet once no new block has arrived
		 * for `STALE_MS`, and touch state only when the lamp count or the peak hold
		 * changes.
		 */
		const tick = (now: number) => {
			const blocks = micBlocks();
			if (blocks !== lastBlocks) {
				lastBlocks = blocks;
				lastAudio = now;
			}
			const level = now - lastAudio > STALE_MS ? -Infinity : micLevelDb();
			const next = litSegments(level);
			if (next !== shown) {
				shown = next;
				lit = next;
				text = micMeterText(level, false);
			}
			if (next >= held) {
				holdUntil = now + HOLD_MS;
				if (next !== held) hold = held = next;
			} else if (now > holdUntil) {
				hold = held = next;
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	});

	const spoken = $derived(micInput.atLimit ? micMeterText(0, true) : text);
</script>

<span class="meter" class:large={size === 'lg'} class:limit={micInput.atLimit} title={spoken} data-testid="mic-meter" data-lit={lit} data-limit={micInput.atLimit}>
	{#if label}<span class="label" aria-hidden="true">Mic</span>{/if}
	<span
		class="well"
		role="meter"
		aria-label="Microphone level"
		aria-valuemin={0}
		aria-valuemax={MIC_SEGMENT_FLOORS.length}
		aria-valuenow={lit}
		aria-valuetext={spoken}
	>
		{#each MIC_SEGMENT_FLOORS as floor, i (floor)}
			<i
				class:warm={i >= MIC_WARM_FROM && i < MIC_SEGMENT_FLOORS.length - 1}
				class:top={i === MIC_SEGMENT_FLOORS.length - 1}
				class:on={i < lit}
				class:hold={i >= lit && i === hold - 1}
			></i>
		{/each}
	</span>
	<span class="lamp" aria-hidden="true"></span>
</span>

<style>
	.meter {
		--meter-accent: var(--studio-accent-text, var(--color-text-secondary));
		--meter-warm: var(--color-brass);
		--meter-hot: var(--color-onair);
		--meter-dark: color-mix(in srgb, var(--studio-text, var(--color-text)) 13%, var(--studio-well, var(--color-bg)));
		display: inline-flex;
		align-items: center;
		gap: 8px;
		white-space: nowrap;
		vertical-align: middle;
	}
	.label {
		color: var(--studio-muted, var(--color-text-secondary));
		font-size: 9px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: 0.16em;
		text-transform: uppercase;
	}
	.well {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		padding: 3px 4px;
		border: 1px solid color-mix(in srgb, var(--studio-text, var(--color-text)) 9%, transparent);
		border-radius: 3px;
		background: var(--studio-well, var(--color-bg));
		box-shadow: inset 0 2px 4px #0005;
		transition: border-color 0.25s;
	}
	i {
		display: block;
		width: 3px;
		height: 8px;
		border-radius: 1px;
		background: var(--meter-dark);
	}
	i.on {
		background: var(--meter-accent);
		box-shadow: 0 0 5px color-mix(in srgb, var(--meter-accent) 55%, transparent);
	}
	i.warm.on {
		background: var(--meter-warm);
		box-shadow: 0 0 5px color-mix(in srgb, var(--meter-warm) 55%, transparent);
	}
	i.top.on {
		background: var(--meter-hot);
		box-shadow: 0 0 6px color-mix(in srgb, var(--meter-hot) 70%, transparent);
	}
	i.hold {
		background: color-mix(in srgb, var(--meter-accent) 42%, var(--meter-dark));
	}
	i.warm.hold {
		background: color-mix(in srgb, var(--meter-warm) 42%, var(--meter-dark));
	}
	i.top.hold {
		background: color-mix(in srgb, var(--meter-hot) 50%, var(--meter-dark));
	}
	.lamp {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--meter-dark);
		box-shadow: inset 0 1px 2px #0006;
		transition: background 0.25s, box-shadow 0.25s;
	}
	.limit .lamp {
		background: var(--meter-hot);
		box-shadow: 0 0 8px color-mix(in srgb, var(--meter-hot) 80%, transparent);
	}
	.limit .well {
		border-color: color-mix(in srgb, var(--meter-hot) 55%, transparent);
	}
	.limit .label {
		color: color-mix(in srgb, var(--meter-hot) 55%, var(--studio-text, var(--color-text)));
	}
	.large { gap: 12px; }
	.large .label { font-size: 11px; }
	.large .well { gap: 4px; padding: 7px 9px; border-radius: 5px; }
	.large i { width: 7px; height: 22px; border-radius: 2px; }
	.large .lamp { width: 10px; height: 10px; }
	@container sound-checks (max-width: 305px) {
		.large { gap: 7px; }
		.large .well { gap: 3px; padding: 7px; }
		.large i { width: 6px; }
	}
	@container sound-checks (max-width: 265px) {
		.large .well { gap: 2px; padding: 6px; }
		.large i { width: 4px; height: 19px; }
	}
	@media (prefers-reduced-motion: reduce) {
		.well, .lamp { transition: none; }
	}
	@media (forced-colors: active) {
		i { border: 1px solid CanvasText; background: Canvas; forced-color-adjust: none; }
		i.on, .limit .lamp { background: Highlight; }
	}
</style>
