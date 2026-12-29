<script lang="ts">
	import type { WarmthReading } from '$lib/audio/spectrum-live';

	let { reading, reference, message, note }: {
		reading: WarmthReading | null;
		reference: WarmthReading | null;
		message: string;
		note: string;
	} = $props();
</script>

<div class="gauge">
	<div class="line">
		<span class="studio-label">Warmth</span>
		<span>{#if reading}{note} · {Math.round(reading.levelDb)} dBFS{/if}</span>
	</div>
	<div class="score" role="meter" aria-label="Live warmth" aria-valuemin="0" aria-valuemax="100"
		aria-valuenow={reading ? Math.round(reading.warmth) : 0}
		aria-valuetext={reading ? Math.round(reading.warmth) + ' out of 100' : 'Waiting for a note'}>
		{reading ? Math.round(reading.warmth) : '—'}<small> / 100</small>
	</div>
	<div class="direction">{message || 'Play a long tone'}</div>
	<div class="scale" aria-hidden="true">
		{#if reference}<i style:left="{100 - reference.warmth}%"></i>{/if}
		{#if reading}<b style:left="{100 - reading.warmth}%"></b>{/if}
	</div>
	<div class="line"><span>100 · Warmer</span><span>Brighter · 0</span></div>
	<div class="reference">{reference ? 'Reference ' + Math.round(reference.warmth) + ' · ' + Math.round(reference.levelDb) + ' dBFS' : 'Your first steady note sets the reference.'}</div>
</div>

<style>
	.gauge { font-variant-numeric: tabular-nums; text-align: center; padding: 8px 6px; }
	.line { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 14px; }
	.score { font: 500 clamp(86px, 9vw, 124px)/1.1 var(--font-display); letter-spacing: -0.05em; }
	small { margin-left: 7px; font: 500 20px var(--font-display); letter-spacing: 0; color: var(--studio-muted); }
	.direction { min-height: 2.3em; display: grid; align-items: center; font: 500 clamp(21px, 2vw, 28px)/1.1 var(--font-display); }
	.scale { position: relative; height: 10px; margin: 16px 4px 14px; border-radius: 2px; background: linear-gradient(to right, #bd7740, #f6d997, #84c6ed); }
	i, b { position: absolute; top: 50%; transform: translate(-50%, -50%); background: var(--studio-text); }
	i { height: 24px; width: 2px; }
	b { width: 17px; height: 17px; border-radius: 50%; border: 3px solid var(--studio-well); box-shadow: 0 1px 6px #0006; }
	.reference { margin-top: 14px; color: var(--studio-muted); font-size: 13px; }
</style>
