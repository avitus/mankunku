<script module lang="ts">
	// Approved Studio Desk: chord rows remain 128px; notation gets 60%
	// more height, with a separate cue lane and breathing room for ledger notes.
	const ROW_HEIGHT = 128;
	const LEAD_ROW_HEIGHT = ROW_HEIGHT * 1.6;
	const LEAD_STAFF_BOX = 140.8;
	const VISIBLE_ROWS = 3;
	/** The stack's viewport floor: one lead-sheet row plus the other visible rows.
	 *  A route standing something in for the stack (the mic-error banner) holds it too. */
	export const KEY_STACK_MIN_HEIGHT = LEAD_ROW_HEIGHT + (VISIBLE_ROWS - 1) * ROW_HEIGHT;
</script>

<script lang="ts">
	import ChordChart from './ChordChart.svelte';
	import NotationDisplay, {
		type RangeMarker
	} from '$lib/components/notation/NotationDisplay.svelte';
	import { fade } from 'svelte/transition';
	import { SvelteMap } from 'svelte/reactivity';
	import { untrack } from 'svelte';
	import { accuracyTierInfo } from '$lib/ui/score-colors';
	import { keyStackLayout } from '$lib/ui/key-stack-layout';
	import { leadSheetTuneFor, leadSheetAbcOptions } from '$lib/music/lead-sheet';
	import { phaseTabView, PHASE_LEAD_BEATS, type PhaseCue } from '$lib/state/lick-practice-phase';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { keyLabel } from '$lib/music/notation';
	import { lickMode } from '$lib/music/mode';
	import type { InstrumentConfig } from '$lib/types/instruments';
	import type { PitchClass } from '$lib/types/music';
	import type { PlannedKey } from '$lib/state/lick-practice.svelte';

	interface Props {
		/** Daily presents sheets ahead in taller rows and uses current-action cues only. */
		daily?: boolean;
		/** Both Deep entry paths use Daily's chart layout and result-preparation cues. */
		deep?: boolean;
		/** All keys for the current lick, in playback order. */
		plannedKeys: PlannedKey[];
		/** Promised first key of the next cycle, visible during a handoff repeat. */
		nextCycleKey?: PlannedKey | null;
		/**
		 * Focus-ramp takes still to come, drawn under the current take with
		 * their tempos. Display only, like `nextCycleKey`: never scheduled.
		 */
		projectedRows?: PlannedKey[];
		/** Outgoing row for a Deep cycle's scroll animation. Never scheduled. */
		precedingKey?: PlannedKey | null;
		/**
		 * Scroll position in ROW units: the integer part is the row being
		 * played — or read: a lead-sheet row is current from the start of its
		 * reading pause — and the fraction the progress through its passes (for
		 * a multi-pass row, `floor(fraction × passes) + 1` is the pass; exactly
		 * the integer through the pause). The session derives it from the cycle's
		 * window plan (`cyclePositionAt`), so a three-pass row holds through all
		 * its passes and its pause. Updated from the transport clock.
		 */
		scrollFraction: number;
		/** Active beat in the currently-playing key (drives chord-box highlight). */
		currentBeat: number;
		/** True while the session is running. */
		isPlaying: boolean;
		/** True while the current key's recording window is open. */
		isRecording: boolean;
		/**
		 * Listen/play cue for the phase tab pinned to the active row: LISTEN
		 * (in the on-air red — red reads as "stop", i.e. don't play yet) while
		 * the app plays, PLAY (in brass, with a countdown and the entry key)
		 * while the user does, "Straight in" through a turnaround that opens
		 * with no demo. Omit to render no tab.
		 */
		cue?: PhaseCue | null;
		/**
		 * True through the lead-in bar before the user's recording window
		 * opens. Pre-lights the active row's ring so the eye is already on the
		 * right chart when the switch lands, rather than hunting for it after.
		 */
		isArming?: boolean;
		/**
		 * Just-scored key result to flash as a tier-colored chip on that
		 * key's row (single-lick continuous flow — feedback rides the scroll
		 * instead of pausing it). Matched to the latest current/completed row
		 * for this key, never an upcoming occurrence of the same key — and,
		 * when two rows of the key are on screen (a focus ramp), the row of
		 * the take's own `cycle`. `at` keys the fade animation so back-to-back
		 * flashes restart it.
		 */
		scoreFlash?: { key: PitchClass; score: number; at: number; cycle?: number } | null;
		instrument: InstrumentConfig;
	}

	let {
		daily = false,
		deep = false,
		plannedKeys,
		nextCycleKey = null,
		projectedRows = [],
		precedingKey = null,
		scrollFraction,
		currentBeat,
		isPlaying,
		isRecording,
		cue = null,
		isArming = false,
		scoreFlash = null,
		instrument
	}: Props = $props();
	const compact = $derived(daily || deep);

	// Capture is armed during audio lookahead. Its ring must wait for the
	// audible play phase, so it cannot contradict the final preparation beat.
	const recordingNow = $derived(isRecording && (!cue || cue.phase === 'play'));

	const LEAD_STAFF_WIDTH = 640;
	const NO_MARKERS: RangeMarker[] = [];

	// Deep clears completed rows, keeping the active row at the top.
	// Daily/Focused: row 0 parks at the TOP of the viewport; from row 1 on, the current key
	// HOLDS one slot below the top for its whole duration — the previous row
	// (and its score flash) fully visible above it — and the stack steps one
	// row at each key change after the first (row 0 is already where row 1's
	// previous row belongs, so the first boundary moves only the highlight),
	// eased by the CSS transition on `.stack`. It does not drift: a staff
	// crawling upward a pixel per frame strobes. `keyStackLayout` owns the
	// math for mixed heights. Row 0 used to hold the same slot with nothing
	// above it — a chart-row-tall empty band at the top for the first key of
	// every lick and cycle ("wasted space above the top of the first
	// progression"). With the first row flush with the top, the recording
	// ring's 2 px spread and the arming outline on its chart end 2 px inside
	// the viewport's `overflow: hidden` edge (row padding-top 4 px): clear,
	// with nothing to spare for a wider ring or a thinner row.
	//
	// Daily and both Deep entry paths show eligible sheets from the outset,
	// including the promised handoff row. Focused retains its later reveal.
	// A focus ramp draws the takes still to come under the current one, each
	// with its tempo; like the handoff row, they are never played this cycle.
	const historyRows = $derived(precedingKey ? 1 : 0);
	const displayKeys = $derived([
		...(precedingKey ? [precedingKey] : []), ...plannedKeys,
		...(nextCycleKey ? [nextCycleKey] : []), ...projectedRows
	]);
	// Rows after the cycle's own are never played in it: hold on its last row.
	const displayFraction = $derived(historyRows + (nextCycleKey || projectedRows.length > 0
		? Math.min(scrollFraction, Math.max(0, plannedKeys.length - 0.0001)) : scrollFraction));
	const firstProjectedRow = $derived(displayKeys.length - projectedRows.length);
	const rowHeights = $derived(displayKeys.map((pk) => (pk.reveal ? LEAD_ROW_HEIGHT : ROW_HEIGHT)));
	// Reserve the same viewport between cycles, whether or not a recovered
	// key still needs notation. Mixed-height scroll positions stay pure.
	const layout = $derived(
		keyStackLayout(rowHeights, displayFraction, ROW_HEIGHT, VISIBLE_ROWS, LEAD_ROW_HEIGHT, !deep)
	);
	const viewportHeight = $derived(Math.max(KEY_STACK_MIN_HEIGHT, layout.viewportHeight));
	const visibleChordRows = $derived(Math.ceil(viewportHeight / ROW_HEIGHT));
	const translateYpx = $derived(layout.translateY);
	const visualCurrentRow = $derived(layout.currentRow);
	// The take's own row when it is still on screen (a focus take scrolling
	// out above the next take of its key); otherwise the latest row of the key
	// — a same-key retry that stays still shows the score where it was played.
	const scoredRow = $derived.by(() => {
		const flash = scoreFlash;
		if (!flash) return -1;
		/** The latest row of the flashed key at or above the current row, optionally of its own round. */
		const rowOf = (sameCycle: boolean): number => displayKeys.findLastIndex((pk, index) =>
			index <= visualCurrentRow && pk.key === flash.key &&
			(!sameCycle || flash.cycle === undefined || pk.cycle === undefined || pk.cycle === flash.cycle));
		const own = rowOf(true);
		return own >= 0 ? own : rowOf(false);
	});

	/** Build the stable tune and options that the engraver uses for this phrase. */
	function prepareSheet(phrase: PlannedKey['phrase']) {
		const sheet = leadSheetTuneFor(phrase);
		return { ...sheet, options: leadSheetAbcOptions(phrase, sheet.bars) };
	}
	const sheetsByPhrase = new WeakMap<PlannedKey['phrase'], ReturnType<typeof prepareSheet>>();
	const leadSheets = $derived(displayKeys.map(pk => {
		if (!pk.reveal) return null;
		let sheet = sheetsByPhrase.get(pk.phrase);
		if (!sheet) {
			sheet = prepareSheet(pk.phrase);
			sheetsByPhrase.set(pk.phrase, sheet);
		}
		return sheet;
	}));

	let stack: HTMLDivElement;
	// Restart just the scroll at a cycle boundary. Replacing the stack would
	// discard and re-engrave the outgoing score during the new countdown.
	$effect(() => {
		void plannedKeys;
		untrack(() => {
			for (const animation of stack.getAnimations()) animation.cancel();
			if (!deep || !precedingKey || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
			stack.animate([
				{ transform: `translateY(${translateYpx + rowHeights[0]}px)` },
				{ transform: `translateY(${translateYpx}px)` }
			], { id: 'cycle-scroll', duration: 420, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
		});
	});
	// The notation wash follows each sheet's actual engraved bars. Chord-only
	// rows size their cells by beats independently of the engraving density.
	const sheetEdges = new SvelteMap<PlannedKey, number[]>();
	$effect(() => {
		const visible = new Set(displayKeys);
		untrack(() => {
			for (const key of sheetEdges.keys()) if (!visible.has(key)) sheetEdges.delete(key);
		});
	});
	/** Publish geometry only when it changes, avoiding reactive resize churn. */
	function rememberEdges(key: PlannedKey, edges: number[]): void {
		if (JSON.stringify(sheetEdges.get(key)) !== JSON.stringify(edges)) {
			sheetEdges.set(key, edges);
		}
	}

	// The tab names the key of the row it sits on — that row is always the one
	// about to be played (the turnaround has already swapped the stack).
	const activeKeyLabel = $derived.by(() => {
		const key = displayKeys[visualCurrentRow]?.key;
		if (!key) return '';
		const written = concertKeyToWritten(key, instrument);
		return keyLabel(written, lickMode(displayKeys[visualCurrentRow].phrase));
	});
	// Which pass of a multi-pass (revealed) row is playing: the row spans its
	// passes as equal slots, so the fraction within the row says which one.
	const activePass = $derived.by(() => {
		const pk = displayKeys[visualCurrentRow];
		if (!pk || pk.passes <= 1) return null;
		const frac = Math.max(0, displayFraction) - visualCurrentRow;
		return { index: Math.min(pk.passes, Math.floor(frac * pk.passes) + 1), total: pk.passes };
	});
	const tab = $derived.by(() => {
		if (!cue) return null;
		const cycleEntry = displayKeys[visualCurrentRow]?.cycleEntry;
		const next = displayKeys[visualCurrentRow + 1];
		const nextKeyLabel = next
			? keyLabel(concertKeyToWritten(next.key, instrument), lickMode(next.phrase)) : undefined;
		return phaseTabView(cue, activeKeyLabel, {
			daily,
			deep,
			...cycleEntry,
			handoff: !!nextCycleKey,
			pass: activePass,
			nextKeyLabel,
			nextPrepares: !!next && (next.reveal || (next.cycleEntry?.prepareBars ?? 0) > 0),
			hasNotation: displayKeys[visualCurrentRow]?.reveal,
			prepareNext: !!cycleEntry && !next
		});
	});

	// Current bar of the active row's lead sheet (0-based within the
	// engraved window), or -1 when the active row has no sheet or nothing is
	// playing. An INTEGER derived, so the marker array below only changes
	// identity when the bar changes — NotationDisplay redraws its playhead
	// rects on identity, and a per-frame array would churn the DOM at 60 fps.
	const activeBar = $derived.by(() => {
		const pk = displayKeys[visualCurrentRow];
		const sheet = leadSheets[visualCurrentRow];
		if (!pk || !sheet || !isPlaying || currentBeat < 0) return -1;
		return Math.floor(currentBeat / pk.phrase.timeSignature[0]) - sheet.startBar;
	});
	// The playback marker, drawn ON the staff from abcjs's own bar geometry
	// (NotationDisplay's playhead range marker) — so it sits exactly under the
	// bar being played, whatever spacing the engraver chose.
	const activeMarkers = $derived<RangeMarker[]>(
		activeBar < 0
			? NO_MARKERS
			: [{ id: 'playhead', startBar: activeBar, endBarExclusive: activeBar + 1, status: 'playhead' }]
	);
	const tabArm = $derived(
		tab && tab.count > 0 ? (PHASE_LEAD_BEATS + 1 - tab.count) / (PHASE_LEAD_BEATS + 1) : 0
	);
</script>

<!-- Persistent live region: the visible tab is destroyed and recreated when
     the stack swaps rows, and screen readers don't announce content that
     arrives by insertion — so the announcement lives on one stable element. -->
<span class="sr-only" role="status" aria-live="polite">
	{tab && tab.kind !== 'hidden' ? tab.text : ''}
</span>

<div class="viewport" class:daily class:compact style="height: {viewportHeight}px; --lead-staff-box: {LEAD_STAFF_BOX}px;">
	<!-- A rebuilt Deep cycle starts with its outgoing row, then scrolls it
	     out just like an ordinary key boundary. Same-key retries stay still. -->
	<div class="stack" bind:this={stack} style="transform: translateY({translateYpx}px);">
		{#each displayKeys as pk, i (pk)}
			{@const isCurrent = i === visualCurrentRow}
			{@const edges = sheetEdges.get(pk)}
			<!-- A projected focus take below the viewport is never seen before the
			     next cycle starts: don't engrave it on the downbeat. -->
			{@const sheet = i >= firstProjectedRow && i >= visualCurrentRow + VISIBLE_ROWS ? null : leadSheets[i]}
			{@const isRevealed = !!sheet && (compact || i <= visualCurrentRow)}
			<div
				class="row"
				data-key={pk.key}
				class:current={isCurrent}
				class:has-sheet={!!sheet}
				style="height: {rowHeights[i]}px;"
			>
				<!-- Recording ring wraps the chord chart. Dashed while arming,
				     solid once the mic is live — a shape change, so the state
				     reads without relying on colour. (A lick-name label used to
				     hang above row 0, in the slot the stack no longer leaves;
				     the header's title names the lick.) -->
				<div
					class="chart-wrap"
					class:recording={isCurrent && recordingNow}
					class:arming={isCurrent && isArming && !recordingNow}
					class:listening={isCurrent && (tab?.kind === 'listen' || tab?.kind === 'listen-in' || tab?.kind === 'read')}
					style="--practice-phase: {isCurrent && (tab?.kind === 'listen' || tab?.kind === 'listen-in' || tab?.kind === 'read') ? 'var(--color-phase-listen)' : 'var(--color-phase-play)'};"
				>
						{#if sheet && isCurrent && activeBar >= 0 && edges?.[activeBar + 1] !== undefined}
							<div class="notation-wash" aria-hidden="true"
								style="left: {edges[activeBar] * 100}%; width: {(edges[activeBar + 1] - edges[activeBar]) * 100}%;"></div>
						{/if}
						{#if sheet}
							<!-- Lead-sheet row: the key being learned is under the floor, so
							     the line is engraved against its changes — chords above the
							     staff, one full-width system. The playhead under the staff
							     marks the bar, placed by the engraver's own geometry; it is
							     the only playback indication (a lit-note cursor was tried and
							     dropped as redundant). No caption by decision: the engraving
							     is the message. Daily/Deep show it from the outset; Focused
							     reveals it when its key arrives, replacing a chord chart. -->
							<div
								class="lead-sheet"
								class:revealed={isRevealed}
								data-testid="lead-sheet-row"
							>
								<NotationDisplay
									tune={sheet.tune}
									tuneOptions={sheet.options}
									{instrument}
									frameless
									staffWidth={LEAD_STAFF_WIDTH}
									onBarLayout={(edges) => rememberEdges(pk, edges)}
									compactStaff
									compactChordAccidentals={daily}
									rangeMarkers={isCurrent ? activeMarkers : NO_MARKERS}
								/>
							</div>
							{#if !isRevealed}
								<div
									class="sheet-placeholder"
									data-testid="lead-sheet-placeholder"
									out:fade={{ duration: 400 }}
								>
									<ChordChart
										showLabel={false}
										harmony={pk.harmony}
										currentBeat={0}
										timeSignature={pk.phrase.timeSignature}
										isPlaying={false}
										key={pk.key}
										mode={lickMode(pk.phrase)}
										{instrument}
									/>
								</div>
							{/if}
					{:else if i < firstProjectedRow || i < visualCurrentRow + visibleChordRows}
						<!-- Keep the tempo and row height for the whole ramp. Only mount chord charts that can enter the viewport this cycle. -->
						<ChordChart
							{daily}
							showLabel={false}
							harmony={pk.harmony}
							currentBeat={isCurrent ? currentBeat : 0}
							timeSignature={pk.phrase.timeSignature}
							isPlaying={isCurrent && isPlaying}
							key={pk.key}
							mode={lickMode(pk.phrase)}
							{instrument}
						/>
					{/if}
					{#if (scoreFlash && i === scoredRow) || pk.tempo !== undefined}
						<div class="lane-end">
							{#if scoreFlash && i === scoredRow}
								{@const tier = accuracyTierInfo(scoreFlash.score)}
								{#key scoreFlash.at}
									<div
										class="score-flash"
										style="--flash-color: {tier.color};"
										aria-live="polite"
									>
										{Math.round(scoreFlash.score * 100)}%
									</div>
								{/key}
							{/if}
							<!-- The focus ramp's tempo for this take: the rows below the
							     current one climb to the target as long as each clears. -->
							{#if pk.tempo !== undefined}
								<span class="row-tempo" data-testid="row-tempo">{pk.tempo} BPM</span>
							{/if}
						</div>
					{/if}
					<!-- Phase tab: the booth sign for the row the user is reading.
					     It rides the scroll for free (the row is its positioning
					     context) and covers the chart's "Changes" label, which is
					     the line the eye crosses on the way into the chords. -->
					{#if isCurrent && tab && tab.kind !== 'hidden'}
							<div
								class="phase-tab"
								data-kind={tab.kind}
								data-pass={tab.kind === 'play' && activePass ? activePass.index : undefined}
								style="--arm: {tabArm};"
							>
							<span class="tab-lamp" class:lit={tab.kind === 'play'} aria-hidden="true"></span>
							{#if tab.kind === 'play' || tab.kind === 'play-in'}
								<svg class="tab-glyph" viewBox="0 0 16 16" aria-hidden="true">
									<rect x="6" y="1.5" width="4" height="7.5" rx="2" fill="currentColor" />
									<path
										d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"
										fill="none"
										stroke="currentColor"
										stroke-width="1.3"
										stroke-linecap="round"
									/>
								</svg>
							{:else if tab.kind === 'read'}
								<!-- A staff with a note on it: the sheet is up, read it, don't play yet. -->
								<svg class="tab-glyph" viewBox="0 0 16 16" aria-hidden="true">
									<path
										d="M2 4.5h12M2 8h12M2 11.5h12"
										fill="none"
										stroke="currentColor"
										stroke-width="1.1"
									/>
									<ellipse cx="10.2" cy="9.8" rx="2" ry="1.5" fill="currentColor" />
									<path d="M12.1 9.6V3.2" fill="none" stroke="currentColor" stroke-width="1.2" />
								</svg>
							{:else if tab.kind === 'listen' || tab.kind === 'listen-in'}
								<svg class="tab-glyph" viewBox="0 0 16 16" aria-hidden="true">
									<path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="currentColor" />
									<path
										d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6 6 0 0 1 0 9"
										fill="none"
										stroke="currentColor"
										stroke-width="1.3"
										stroke-linecap="round"
									/>
								</svg>
							{/if}
							<span class="smallcaps" aria-hidden="true">{tab.text}</span>
							{#if tab.count > 0}
								<span class="tab-count" aria-hidden="true">{tab.count}</span>
							{/if}
						</div>
					{/if}
				</div>
			</div>
		{/each}
	</div>
</div>

<style>
	.viewport {
		position: relative;
		container-type: inline-size;
		overflow: hidden;
		border-radius: 0.5rem;
	}
	.stack {
		display: flex;
		flex-direction: column;
		will-change: transform;
		/* One eased step per key change; the rest of the time the stack is
		   perfectly still so the staff can be read. */
		transition: transform 420ms cubic-bezier(0.2, 0.7, 0.2, 1);
	}
	.row {
		--practice-content-opacity: 0.35;
		position: relative;
		padding: 0.25rem 0.5rem 0.5rem;
	}
	.row.current {
		--practice-content-opacity: 1;
	}
	/* Separate progressions without changing the measured row heights. */
	.row::after {
		content: '';
		position: absolute;
		inset: auto 0.5rem 0;
		height: 1px;
		background: var(--color-practice-divider);
		pointer-events: none;
	}
	.chart-wrap {
		position: relative;
		border-radius: 0.5rem;
	}
	/* The frame begins BELOW the cue. Its exact bounds also contain the
	   chord-cell highlight, so Listen and Play share one stable geometry. */
	.chart-wrap { padding-top: 28px; }
	.chart-wrap::after {
		content: ''; position: absolute; inset: 28px 0 auto; height: 88px;
		border: 1px solid transparent; border-radius: 2px; pointer-events: none;
	}
	.has-sheet .chart-wrap::after { height: var(--lead-staff-box); }
	.chart-wrap.recording::after, .chart-wrap.listening::after { border-color: var(--practice-phase); }
	.chart-wrap.arming::after { border: 1px dashed var(--color-phase-play); }
	.notation-wash { position: absolute; top: 28px; height: var(--lead-staff-box); background: color-mix(in srgb, var(--practice-phase) 9%, transparent); pointer-events: none; }
	.lead-sheet {
		box-sizing: border-box; height: var(--lead-staff-box); padding: 10px 0;
		overflow: hidden; visibility: hidden; opacity: 0; transition: opacity 400ms ease;
		display: flex; align-items: center;
	}
	.lead-sheet :global(.notation-container) {
		width: 100%;
		opacity: var(--practice-content-opacity);
		transition: opacity 250ms ease;
	}
	.lead-sheet.revealed {
		visibility: visible;
		opacity: 1;
	}
	/* The key's chord chart standing in for the sheet until its key arrives —
	   so an upcoming lead-sheet row looks like every other upcoming row. Sits
	   over the (hidden) staff box, top-aligned like a chord row's chart. */
	.sheet-placeholder {
		position: absolute;
		inset: 28px 0 auto 0;
		pointer-events: none;
	}
	.lead-sheet :global(.abcjs-container) {
		display: block !important;
		padding-bottom: 0 !important;
		overflow: visible !important;
	}
	.lead-sheet :global(svg) {
		position: static !important;
		display: block;
		width: 100% !important;
		height: auto !important;
		max-height: calc(var(--lead-staff-box) - 20px);
	}

	.lead-sheet :global(svg .abcjs-staff path), .lead-sheet :global(svg .abcjs-staff line) { stroke: color-mix(in srgb, var(--color-text) 55%, transparent) !important; }
	.lead-sheet :global(svg .playhead-under-bar) { fill: var(--practice-phase) !important; }

	/* Daily and Deep (including report recommendations) share one frame:
	   border, bar wash and progression end at the row bottom with zero gap.
	   The stack owns row heights; the cue remains in its separate lane. */
	.daily .row:not(.current) { --practice-content-opacity: 0.67; }
	.compact .row.current, .compact .row.has-sheet { padding-bottom: 0; }
	.compact :is(.row.current, .row.has-sheet) .chart-wrap { height: 100%; }
	.compact .row.current .chart-wrap { --practice-cell-height: 100%; }
	.compact .row.current .chart-wrap::after,
	.compact .row.current .notation-wash { bottom: 0; height: auto; }
	.compact :is(.row.current, .row.has-sheet) .lead-sheet { height: 100%; }
	.compact .row:has(.recording, .listening, .arming)::after { display: none; }
	.daily .phase-tab {
		min-height: 24px; border-radius: 3px; font-weight: 600;
	}
	.daily .phase-tab .smallcaps { font-size: 10px; }
	.daily .phase-tab:is([data-kind="listen"], [data-kind="listen-in"], [data-kind="read"]) { color: var(--studio-accent-text); }
	.daily .tab-lamp { width: 5px; height: 5px; box-shadow: none; }
	.daily .lane-end { top: 0; right: 2px; }
	.daily .score-flash { padding: 3px 9px; font-size: 13px; }

	/* The cue lane's right end: the score chip, then a focus take's tempo. */
	.lane-end {
		position: absolute;
		top: 0.4rem;
		right: 0.6rem;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		pointer-events: none;
	}
	.row-tempo {
		font-size: 0.75rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: var(--color-text-secondary);
		opacity: 0.7;
	}
	.row.current .row-tempo {
		color: var(--color-text);
		opacity: 1;
	}

	/* Transient per-key score chip: fades in over the just-scored row, holds,
	   fades out — sized and placed to never obscure the chord boxes' text. */
	.score-flash {
		padding: 0.15rem 0.5rem;
		border-radius: 0.375rem;
		font-size: 0.85rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		color: var(--flash-color);
		background: color-mix(in srgb, var(--flash-color) 18%, var(--color-bg));
		animation: score-flash-fade 2.2s ease forwards;
		pointer-events: none;
	}
	@keyframes score-flash-fade {
		0% {
			opacity: 0;
			transform: translateY(-3px);
		}
		10% {
			opacity: 1;
			transform: translateY(0);
		}
		75% {
			opacity: 1;
		}
		100% {
			opacity: 0;
		}
	}

	/* Phase tab — the listen/play booth sign pinned to the active row. The
	   phase tokens decide the colours (app.css): LISTEN in on-air red — red
	   reads as "stop", so it marks the phase in which the user must not play —
	   and PLAY in brass, the user's turn. The solid background is deliberate
	   so the tab owns its corner of the chart. */
	.phase-tab {
		position: absolute;
		top: 0;
		left: 0;
		z-index: 2;
		display: flex;
		align-items: center;
		gap: 0.4rem;
		max-width: 100%;
		padding: 0.18rem 0.55rem;
		border-radius: 2px;
		border: 1px solid transparent;
		background: var(--color-bg);
		color: var(--color-text-secondary);
		transition:
			color 200ms ease,
			background-color 200ms ease,
			border-color 200ms ease;
	}
	/* Lead-in wash: opacity tracks the countdown via --arm, same idiom the
	   score components use — felt a bar early, read on the downbeat. */
	.phase-tab::before {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		pointer-events: none;
		opacity: 0;
		transition: opacity 200ms linear;
	}
	.phase-tab > * {
		position: relative;
	}
	/* READ shares the listen colour: red means don't play yet. */
	.phase-tab[data-kind='listen'],
	.phase-tab[data-kind='listen-in'],
	.phase-tab[data-kind='read'] {
		color: color-mix(in srgb, var(--color-phase-listen) 70%, var(--color-text));
		background: color-mix(in srgb, var(--color-phase-listen) 16%, var(--color-bg));
		border-color: color-mix(in srgb, var(--color-phase-listen) 40%, transparent);
	}
	.phase-tab[data-kind='play-in'] {
		color: color-mix(in srgb, var(--color-phase-play) 70%, var(--color-text));
		background: color-mix(in srgb, var(--color-phase-play) 10%, var(--color-bg));
		border-color: color-mix(in srgb, var(--color-phase-play) 40%, transparent);
	}
	.phase-tab[data-kind='play-in']::before {
		background: color-mix(in srgb, var(--color-phase-play) 22%, transparent);
		opacity: var(--arm);
	}
	.phase-tab[data-kind='play'] {
		color: color-mix(in srgb, var(--color-phase-play) 70%, var(--color-text));
		background: color-mix(in srgb, var(--color-phase-play) 18%, var(--color-bg));
		border-color: color-mix(in srgb, var(--color-phase-play) 50%, transparent);
	}
	.tab-lamp {
		flex: none;
		width: 7px;
		height: 7px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-phase-play) 18%, var(--color-bg));
		box-shadow: inset 0 0 1px rgba(0, 0, 0, 0.6);
		transition:
			background-color 150ms ease,
			box-shadow 150ms ease;
	}
	.tab-lamp.lit {
		background: var(--color-phase-play);
		box-shadow:
			0 0 6px color-mix(in srgb, var(--color-phase-play) 80%, transparent),
			inset 0 0 1px rgba(255, 255, 255, 0.4);
	}
	.tab-glyph {
		flex: none;
		width: 0.85rem;
		height: 0.85rem;
	}
	.tab-count {
		display: inline-block;
		min-width: 0.9rem;
		text-align: center;
		font-size: 1.05rem;
		font-weight: 800;
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}

	@media (prefers-reduced-motion: reduce) {
		.stack,
		.phase-tab,
		.phase-tab::before,
		.tab-lamp {
			transition: none;
		}
	}
</style>
