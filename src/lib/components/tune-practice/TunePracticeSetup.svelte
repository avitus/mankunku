<script lang="ts">
	import KeyCenterLegend from '$lib/components/tunes/KeyCenterLegend.svelte';
	import { observeChartWidth } from '$lib/notation/observe-chart-width';
	import { tuneKeyCenters } from '$lib/tunes/key-centers';
	import NotationDisplay, { type RangeMarker } from '$lib/components/notation/NotationDisplay.svelte';
	import { tunePractice, setTunePracticeOptions, type SessionPreview } from '$lib/state/tune-practice.svelte';
	import { getInstrument } from '$lib/state/settings.svelte';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { keyLabel } from '$lib/music/notation';
	import { practiceTargetColor, practiceTargetName, type PracticeTargetType } from '$lib/tunes/practice-target';
	import type { TunePracticeMode, TunePracticeStrictness } from '$lib/state/tune-practice-plan';
	import type { Tune } from '$lib/types/tune';
	import './tune-practice-setup.css';

	let { previewSheet, preview, markers, showKeyCenters, disabled }: {
		previewSheet: Tune | null; preview: SessionPreview | null; markers: RangeMarker[];
		showKeyCenters: boolean; disabled: boolean;
	} = $props();
	let chartWidth = $state(800);
	const keyCenters = $derived(previewSheet ? tuneKeyCenters(previewSheet, getInstrument(), { solo: true }) : null);
	const progressionCounts = $derived(Object.entries(preview?.byType ?? {}).map(([type, count]) => ({
		type: type as PracticeTargetType,
		count
	})));
	let selectedLick = $state<string | null>(null);
	const fittingLicks = $derived(preview?.fittingLicks ?? []);
	const tempoLimited = $derived(fittingLicks.some(lick =>
		lick.placements.some(p => p.keyReady && !p.tempoReady)
	));
	const highlighted = $derived(fittingLicks.find(lick => lick.id === selectedLick));
	const chartMarkers = $derived<RangeMarker[]>(highlighted ? highlighted.placements
		.filter(p => p.closingPass === !!preview?.closingChart)
		.map((p, i) => ({ id: `vocabulary-${i}`, startBar: p.startBar, endBarExclusive: p.endBarExclusive,
			timeRange: p.timeRange, status: 'upcoming', label: `${highlighted.name} · ${keyLabel(concertKeyToWritten(p.key, getInstrument()), p.mode)}`,
			color: practiceTargetColor(p.progressionType) })) : markers);

	const visibleMarkers = $derived([
		...(showKeyCenters ? keyCenters?.markers ?? [] : []),
		...(tunePractice.config.mode === 'freestyle' || tunePractice.config.strictness === 'solo' ? [] : chartMarkers)
	]);
</script>

<fieldset class="unified-practice" {disabled} aria-label="Lick Practice options">
	<label>Mode<select aria-label="Practice mode" value={tunePractice.config.mode} onchange={e => setTunePracticeOptions({ mode: e.currentTarget.value as TunePracticeMode })}>
		<option value="suggest">Automatic licks</option><option value="points">Play for points</option><option value="freestyle">Freestyle</option>
	</select></label>
	{#if tunePractice.config.mode !== 'freestyle'}
		<label>Chart cues<select value={tunePractice.config.strictness} onchange={e => setTunePracticeOptions({ strictness: e.currentTarget.value as TunePracticeStrictness })}>
			<option value="guided">Lick names</option><option value="standard">Progressions</option><option value="solo">No cues</option>
		</select></label>
	{/if}
	{#if tunePractice.config.mode === 'points'}
		<label>Target lick<select value={tunePractice.config.targetLick ?? ''} onchange={e => tunePractice.config.targetLick = e.currentTarget.value}>
			<option value="">First fitting lick</option>
			{#each preview?.targetLicks ?? [] as lick}<option value={lick.id}>{lick.name}</option>{/each}
		</select></label>
	{/if}
	{#if preview}
		<p class="tp-entry">{preview.playHead ? 'Your solo starts after the melody.' : 'Start soloing after the count-in.'}</p>
	{/if}
</fieldset>
{#if previewSheet}
	<div class="td-score-well" use:observeChartWidth={(width) => { chartWidth = width; }}>
		<NotationDisplay
			tune={previewSheet} instrument={getInstrument()} frameless keyCenterRails
			keyCenterLaneCount={keyCenters?.laneCount ?? 0}
			staffWidth={chartWidth < 550 ? Math.max(260, chartWidth - 24) : undefined}
			rangeMarkers={visibleMarkers}
			tuneOptions={{ omitMasthead: true, barsPerLine: chartWidth < 550 ? 2 : 4 }}
		/>
	</div>
{/if}
{#if showKeyCenters && keyCenters}<KeyCenterLegend display={keyCenters} />{/if}
<div class="tp-insertion-status" role="status">
	<span class="tp-status-dot" aria-hidden="true"></span>
	<div>
		{#if tunePractice.config.mode === 'freestyle'}
			<p>In Freestyle, Mankunku recognizes licks from your book without scoring your solo.</p>
		{:else if preview && preview.total > 0}
			<p><span>{preview.total} insertion point{preview.total === 1 ? '' : 's'}:</span> {progressionCounts.map(({ type, count }) => `${count}× ${practiceTargetName(type)}`).join(', ')}</p>
			{#if preview.matchedCount > 0}
				<p>{preview.matchedCount} with a matching lick from your book.</p>
				{#if tunePractice.config.mode === 'suggest' && tunePractice.config.strictness === 'guided' && tunePractice.config.choruses > 1 && !highlighted}
					<p>The chart shows the first lick at each spot. Later choruses rotate through other licks you can play there.</p>
				{/if}
			{:else if fittingLicks.length > 0}
				<p>{tempoLimited ? 'Try a slower tempo.' : 'Practice the matching licks in these keys.'}</p>
			{:else if !preview.uncategorizedCount}
				<p>No licks in your book match these progressions yet.</p>
			{/if}
			{#if preview.uncategorizedCount && (preview.matchedCount || !fittingLicks.length)}
				<p>{preview.uncategorizedCount} {preview.uncategorizedCount === 1 ? 'lick needs' : 'licks need'} a progression. <a href="/licks">Open My Licks</a></p>
			{/if}
		{:else}<p>No known progressions detected in this tune yet — you can still play along.</p>{/if}
	</div>
</div>
{#if tunePractice.config.mode !== 'freestyle' && fittingLicks.length > 0}
	<div class="tp-vocabulary">
		<section class="td-rail-section tp-guide">
			<h2>Licks that fit this tune</h2>
			<p>{fittingLicks.filter(lick => lick.ready).length} ready now · {fittingLicks.filter(lick => !lick.ready).length} need practice. Open a lick to see where it fits.</p>
			<ul class="tp-fitting-licks" aria-label="Licks that fit this tune">
				{#each fittingLicks as lick (lick.id)}
					<li><details open={selectedLick === lick.id} ontoggle={event => {
						if (event.currentTarget.open) selectedLick = lick.id;
						else if (selectedLick === lick.id) selectedLick = null;
					}}>
						<summary><span>{lick.name}</span><small>{lick.ready ? 'Ready now' : 'Needs practice'}</small></summary>
						<ul aria-label={`Placements for ${lick.name}`}>
							{#each lick.placements as p}
								{@const firstBar = preview!.firstBar[p.closingPass ? 'closing' : 'returning']}
								<li><strong>{keyLabel(concertKeyToWritten(p.key, getInstrument()), p.mode)} · {p.context}</strong>
									<span>Bars {p.startBar + firstBar}–{p.endBarExclusive - 1 + firstBar}{p.closingPass ? ' · Closing chart' : ''}</span>
									<span>{p.keyReady && p.tempoReady ? 'Ready now' : [!p.keyReady ? 'Practise this key' : '', !p.tempoReady ? `Practised to ${p.practicedTempo} BPM` : ''].filter(Boolean).join(' · ')}</span>
								</li>
							{/each}
						</ul>
					</details></li>
				{/each}
			</ul>
			{#if highlighted}<button class="tp-show-plan" onclick={() => selectedLick = null}>Show planned licks on chart</button>{/if}
			{#if tunePractice.config.mode === 'points'}
				<p>Readiness is shown for reference. Points mode offers fitting licks from your book without requiring a practised key or tempo.</p>
			{/if}
		</section>
	</div>
{/if}
