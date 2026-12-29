<script lang="ts">
	import { LIVE_WINDOW_MS, MAX_HZ } from '$lib/audio/spectrum';

	interface Trace {
		id: string;
		db: number[];
		binHz: number;
	}

	let { traces, practice = false }: { traces: Trace[]; practice?: boolean } = $props();
	let focus = $state('');
	const selected = $derived(traces.some(t => t.id === focus) ? focus : '');

	/** Keep the frequency scale independent of the device sample rate and FFT size. */
	function path(trace: Trace): string {
		return trace.db.map((db, i) =>
			(i ? 'L' : 'M') + (i * trace.binHz * 1000 / MAX_HZ).toFixed(2) + ',' + (-db).toFixed(2)
		).join('');
	}
</script>

<div class="display">
	<div class="display-head">
		<h2>Frequency spectrum</h2>
		{#if practice}
			<span class="average">{LIVE_WINDOW_MS / 1000} s average</span>
		{:else}
			<div class="keys">
				{#each traces as trace (trace.id)}
					<button style:--ink="var(--trace-{trace.id})" aria-pressed={selected === trace.id}
						aria-label="Highlight {trace.id}" onclick={() => focus = selected === trace.id ? '' : trace.id}>
						<span></span>{trace.id}
					</button>
				{/each}
			</div>
		{/if}
	</div>
	<div class="graph" role="img" aria-label="Relative magnitude from 0 to minus 60 decibels, up to 10 kilohertz. {traces.length} spectra.">
		{#each [0, 15, 30, 45, 60] as tick}
			<div class="horizontal" style:top="{tick / 60 * 100}%"><span>{tick ? '−' + tick : '0 dB'}</span></div>
		{/each}
		{#each [0, 2, 4, 6, 8, 10] as tick}
			<div class="vertical" style:left="{tick * 10}%"><span>{tick}{tick ? 'k' : ''}{tick === 10 ? ' Hz' : ''}</span></div>
		{/each}
		<div class="upper"><span>2.5 kHz +</span></div>
		{#if traces.length}
			<svg viewBox="0 0 1000 60" preserveAspectRatio="none" aria-hidden="true">
				{#each traces as trace (trace.id)}
					<path d={path(trace)} stroke="var(--trace-{trace.id})" opacity={selected && selected !== trace.id ? 0.15 : 1}
						fill="none" stroke-width="1.7" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
				{/each}
			</svg>
		{:else}
			<div class="empty">{practice ? 'Waiting for a long tone' : 'Record or import a long tone'}</div>
		{/if}
	</div>
</div>

<style>
	.display {
		display: flex;
		flex-direction: column;
		min-height: 285px;
		border-radius: 5px;
		background: radial-gradient(ellipse at 40% 90%, #142b3a, var(--color-meter-well) 80%);
		color: #f5f1e8;
		box-shadow: inset 0 2px 8px #0006, 0 1px 0 #ffffff30;
		padding: 15px 20px 18px;
	}
	.display-head, .keys, button { display: flex; align-items: center; }
	.average { color: #b8c8d7; font-size: 13px; white-space: nowrap; }
	.display-head { justify-content: space-between; min-height: 38px; gap: 6px; }
	h2 { font: 500 22px/1.15 var(--font-display); letter-spacing: -0.025em; }
	button {
		color: var(--ink);
		padding: 8px;
		gap: 6px;
		font-weight: 650;
		border-radius: 4px;
		cursor: pointer;
	}
	button:hover, button[aria-pressed=true] { background: #ffffff15; }
	button span { width: 16px; height: 2px; background: currentColor; }
	.graph {
		flex: 1;
		margin: 20px 12px 30px 36px;
		position: relative;
		font: 11px/1.2 ui-monospace, monospace;
		color: #b8c8d7;
		background: repeating-linear-gradient(to right, #9bbada0e 0 1px, transparent 1px 5%);
	}
	.horizontal, .vertical, .upper, svg, .empty { position: absolute; inset: 0; }
	.horizontal { height: 1px; background: #9bbada2b; }
	.vertical { width: 1px; background: #9bbada24; }
	.horizontal span, .vertical span { position: absolute; white-space: nowrap; }
	.horizontal span { right: calc(100% + 8px); transform: translateY(-50%); }
	.vertical span { top: calc(100% + 10px); transform: translateX(-50%); }
	.upper { left: 25%; border-left: 1px dashed #e2b87560; background: #e2b87507; }
	.upper span { display: inline-block; margin: 8px; color: #e2b875; }
	svg { width: 100%; height: 100%; overflow: visible; }
	.empty {
		display: grid;
		place-items: center;
		text-align: center;
		font: italic 400 clamp(16px, 2vw, 22px)/1.3 var(--font-display);
		text-shadow: 0 0 6px #101b2a, 0 0 10px #101b2a;
	}
	@media (max-width: 560px) {
		.display { padding: 10px 16px; min-height: 240px; }
		h2 { font-size: 18px; }
		.graph { margin-left: 29px; font-size: 10px; }
		button span { display: none; }
	}
</style>
