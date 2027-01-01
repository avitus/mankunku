<script lang="ts">
	import type { Snippet } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { LEVEL_SIGNAL_MS, levelFireworks } from '$lib/ui/level-fireworks';
	import SpeakerLed from './SpeakerLed.svelte';
	import MicMeter from './MicMeter.svelte';
	import MicLimitCaption from './MicLimitCaption.svelte';
	import StudioPanel from '$lib/components/console/StudioPanel.svelte';
	import TuningNotice from '$lib/components/practice/TuningNotice.svelte';
	import LiveTuning from './LiveTuning.svelte';
	import type { TuningAlert } from '$lib/scoring/tuning';
	import { GRADE_LABELS } from '$lib/scoring/grades';
	import { accuracyTier } from '$lib/ui/score-colors';
	import { formatDuration } from '$lib/util/format-duration';
	import type { Score } from '$lib/types/scoring';

	/** Presentation only. The route owns audio, score publication and persistence. */
	interface Props {
		writtenKey: string;
		scaleName: string;
		elapsedMs: number;
		practising: boolean;
		phase: 'ready' | 'loading' | 'listen' | 'play' | 'next' | 'paused' | 'error';
		disabled: boolean;
		onToggle: (pause: boolean) => void;
		score: Score | null;
		quote: string;
		message?: string;
		levelSignal?: { dir: 'up' | 'down'; scaleName: string; level: number } | null;
		/** Smoothed response pitch, held through rests. Null while the indicator is clear. */
		liveCents?: number | null;
		/** The multi-take reminder persists through Listen, Play and pause. */
		tuningAlert?: TuningAlert | null;
		help?: Snippet;
		tuning?: Snippet;
	}
	let { writtenKey, scaleName, elapsedMs, practising, phase, disabled,
		onToggle, score, quote, message = '', levelSignal = null, liveCents = null, tuningAlert = null, help, tuning }: Props = $props();
	const pct = (n: number): number => Math.round(n * 100);
	const attributionAt = $derived(quote.lastIndexOf(' — '));
	const quoteText = $derived(quote.slice(0, attributionAt));
	const quoteAuthor = $derived(attributionAt < 0 ? '' : quote.slice(attributionAt + 3));
	const phaseLabel = $derived({ready: 'Ready', loading: 'Loading', listen: 'Listen', play: 'Play', next: 'Next', paused: 'Paused', error: 'Unavailable'}[phase]);
</script>

<!-- MagicPath level-up design 482686086259294209. No demo controls or scores. -->
<div class="studio-desk ear-console" class:practising>
	<header class="studio-page-heading">
		<h1>Ear training<span aria-hidden="true">.</span></h1>
		<div class="ear-help" class:concealed={practising}>
			{#if help}{@render help()}{/if}
		</div>
	</header>
	<div class="ear-workspace" data-domain="ear-training">
		<div class="tonality studio-well">
			<div class="today-key"><span class="studio-label">Today's key</span><strong>{writtenKey}</strong></div>
			<div class="scale"><span class="studio-label">Scale</span><h2>{scaleName}</h2></div>
			<div class="session-time" class:concealed={elapsedMs <= 0}>
				<span class="studio-label">Session time</span>
				{#if elapsedMs > 0}<span role="timer" aria-label="Time practised this session">{formatDuration(elapsedMs / 1000)}</span>{/if}
			</div>
		</div>
		<StudioPanel id="ear-response" title="Call & response" domain="ear-training">
			<div class="status-strip">
				<div class="phase" data-phase={phase} data-tour="status-text" role="status" aria-atomic="true"><i aria-hidden="true"></i>{phaseLabel}</div>
				<span class="slot mic"><MicMeter /></span>
				<span class="slot cancellation"><SpeakerLed /></span>
			</div>
			<!-- Under the status strip, clear of the transport: one line while the
			     microphone is at its limit, its box reserved either way. -->
			<div class="mic-caption"><MicLimitCaption /></div>
			<div class="transport-row">
				<div class="transport">
					<!-- A second click before the label repaints still requests the displayed action. -->
					<button type="button" data-tour="play-button" class="play-button" class:active={practising}
						{disabled} value={practising ? 'pause' : 'start'}
						onclick={(event) => onToggle(event.currentTarget.value === 'pause')} aria-label={practising ? 'Pause practice' : 'Start practice'}>
						<svg viewBox="0 0 32 32" aria-hidden="true">
							{#if practising}<rect x="8" y="7" width="5" height="18" rx="1"/><rect x="19" y="7" width="5" height="18" rx="1"/>
							{:else}<path d="M11 7v18l15-9z"/>{/if}
						</svg>
					</button>
					<span class="studio-label" aria-hidden="true">{phase === 'loading' ? '' : practising ? 'Pause' : 'Start practice'}</span>
				</div>
				<section class="score studio-well" data-tour="score-display" aria-label={score ? 'Last take score' : 'Your score'}>
					{#if score}
						<span class="sr-only">{GRADE_LABELS[score.grade]}</span>
						<!-- Each published take has its own score object, even when all three values repeat. -->
						{#key score}
							<span class="score-pulse" aria-hidden="true"></span>
						{/key}
					{/if}
					<dl class="score-values">
						<div class="overall" style:color={score ? accuracyTier(score.overall) : 'var(--studio-text)'}>
							<dt>Overall</dt><dd>{score ? pct(score.overall) : '—'}{#if score}<small>%</small>{/if}</dd>
						</div>
						<div style:color={score ? accuracyTier(score.pitchAccuracy) : 'var(--studio-text)'}>
							<dt>Pitch</dt><dd>{score ? pct(score.pitchAccuracy) : '—'}{#if score}<small>%</small>{/if}</dd>
						</div>
						<div style:color={score ? accuracyTier(score.rhythmAccuracy) : 'var(--studio-text)'}>
							<dt>Rhythm</dt><dd>{score ? pct(score.rhythmAccuracy) : '—'}{#if score}<small>%</small>{/if}</dd>
						</div>
					</dl>
				</section>
				{#if practising && (phase === 'play' || phase === 'listen' || phase === 'next')}
					<LiveTuning cents={liveCents} />
				{/if}
			</div>
			<div class="feedback" role="status" aria-atomic="true">
				{#if message}<p>{message}</p>{/if}
				{#if levelSignal?.dir === 'up'}
					{#key levelSignal}
						<div class="level-up" style:--duration="{LEVEL_SIGNAL_MS}ms">
							{#if !prefersReducedMotion.current}
								<canvas width="736" height="160" aria-hidden="true" {@attach levelFireworks}></canvas>
							{/if}
							<div class="promotion">
								<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
									<path d="M10 17V4M4 10l6-6 6 6" />
								</svg>
								<span class="sr-only">Level up. </span>
								<span>{levelSignal.scaleName} <span class="separator">·</span> <strong>Level {levelSignal.level}</strong></span>
							</div>
						</div>
					{/key}
				{:else if levelSignal}
					<span class="level-signal">↓ {levelSignal.scaleName} · Lv {levelSignal.level}</span>
				{/if}
			</div>
			<!-- The one-line sharp/flat reminder stays up while playing (2026-10-15: a
			     run centred 14 ¢ sharp earned it on 18 of 52 takes and the player saw
			     none, because it sat in the paused-only region below). Its line is
			     reserved when clear, so Listen and Play keep one layout. -->
			<TuningNotice alert={tuningAlert} />
		</StudioPanel>
		<!-- Fixed region: even the longest existing caption cannot move the controls.
		     Quotes and the fader bank are only rendered while paused, never changed
		     under a playing user. -->
		<div class="quote-slot" data-testid="practice-quote">
			{#if !practising && quoteAuthor}
				<figure><blockquote>{quoteText}</blockquote><figcaption>— {quoteAuthor}</figcaption></figure>
			{/if}
		</div>
		{#if !practising && tuning}{@render tuning()}{/if}
	</div>
</div>

<style>
	.ear-console { max-width: 1000px; margin: auto; }
	.studio-page-heading { margin-bottom: 24px; }
	.studio-page-heading h1 { margin: 0; }
	.studio-page-heading h1 span { color: var(--color-accent); }
	.ear-help { display: flex; align-items: center; gap: 18px; }
	.ear-workspace {
		--row-width: 800px;
		--panel-padding: 32px;
		--rail-space: 20px;
		/* Follow the right edge of the centred score as the panel narrows. */
		--status-inset: max(var(--panel-padding) + var(--rail-space), (100% - var(--row-width)) / 2);
		max-width: 1000px; margin: auto; display: grid; gap: 24px;
	}
	.concealed { visibility: hidden; }
	/* Shared rows keep the labels and the first line of each value aligned, even
	   when a long scale wraps. Preserve label/value order for screen readers. */
	.tonality {
		--value-size: 32px;
		display: grid;
		grid-template-columns: minmax(104px, max-content) minmax(0, 1fr) minmax(100px, max-content);
		align-items: baseline;
		gap: 8px 36px;
		position: relative;
		padding: 22px 32px;
	}
	.tonality::after {
		content: '';
		grid-column: 1 / 2;
		grid-row: 1 / 3;
		position: absolute;
		inset: 0 0 0 auto;
		border-right: 1px solid var(--studio-border);
	}
	.studio-label { color: var(--studio-muted); font-size: 10px; }
	.today-key, .scale, .session-time { display: contents; }
	.tonality .studio-label { grid-row: 1; white-space: nowrap; }
	.today-key > * { grid-column: 1; }
	.scale > * { grid-column: 2; }
	.session-time > * { grid-column: 3; text-align: right; }
	.today-key strong, .scale h2, .session-time [role='timer'] {
		grid-row: 2;
		margin: 0;
		font: 500 var(--value-size)/1.15 var(--font-display);
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.today-key strong { color: var(--studio-accent-text); }
	.ear-workspace :global(.studio-panel) { padding: var(--panel-padding); }
	.ear-workspace :global(.studio-panel-heading) { margin-bottom: 0; padding-right: calc(260px + var(--rail-space)); }
	.status-strip { position: absolute; right: var(--status-inset); top: 30px; display: flex; align-items: center; gap: 8px; padding: 7px 10px; background: var(--studio-well); border: 1px solid color-mix(in srgb, var(--studio-text) 10%, transparent); border-radius: 4px; box-shadow: inset 0 2px 5px #0002; }
	.slot { display: inline-flex; align-items: center; height: 14px; padding-inline-start: 8px; border-inline-start: 1px solid var(--studio-border); }
	.mic-caption { position: absolute; right: var(--status-inset); top: 66px; max-width: min(320px, 60%); }
	.phase { display: flex; align-items: center; gap: 8px; min-width: 72px; color: var(--studio-muted); font-size: 10px; font-weight: 600; letter-spacing: .1em; text-transform: uppercase; }
	.phase i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
	.phase[data-phase='listen'] { color: color-mix(in srgb, var(--color-phase-listen) 55%, var(--studio-text)); }
	.phase[data-phase='play'] { color: color-mix(in srgb, var(--color-phase-play) 55%, var(--studio-text)); }
	.transport-row { position: relative; display: grid; grid-template-columns: 200px 1fr; align-items: center; gap: 40px; max-width: var(--row-width); margin: 48px auto 0; }
	/* Align the score with the centre of the button, independent of its label. */
	@media (min-width: 601px) {
		.transport-row { width: calc(100% - 2 * var(--rail-space)); }
		.score { margin-bottom: 32px; }
	}
	.transport { display: flex; align-items: center; flex-direction: column; gap: 17px; }
	.transport .studio-label { min-height: 15px; }
	.play-button { height: 104px; width: 104px; padding: 27px; border: 1px solid var(--color-brass-soft); border-radius: 50%; background: radial-gradient(ellipse at 35% 20%, #438d9a, #236776 80%); box-shadow: 0 0 0 5px var(--studio-well), 0 0 0 6px var(--color-brass), 0 7px 14px #0005, inset 0 1px 1px #ffffff40; color: white; cursor: pointer; }
	.play-button svg { width: 100%; height: 100%; fill: currentColor; }
	.play-button:hover:not(:disabled) { filter: brightness(1.12); }
	.play-button.active { background: linear-gradient(#ffffff15, transparent), var(--color-onair); }
	.play-button:disabled { opacity: .5; cursor: not-allowed; }
	.score { position: relative; min-width: 0; padding: 24px 28px; border-color: color-mix(in srgb, var(--studio-text) 9%, transparent); box-shadow: none; }
	.score-pulse {
		position: absolute;
		inset: 0;
		pointer-events: none;
		border-radius: inherit;
		opacity: 0;
		box-shadow:
			inset 0 0 0 1px color-mix(in srgb, var(--studio-accent-text) 65%, transparent),
			inset 0 0 15px color-mix(in srgb, var(--studio-accent-text) 8%, transparent);
		animation: score-pulse 460ms ease-out;
	}
	@keyframes score-pulse {
		0%, 100% { opacity: 0; }
		20% { opacity: 1; }
	}
	@media (prefers-reduced-motion: reduce) {
		.score-pulse {
			box-shadow: inset 0 0 0 1px var(--studio-accent-text);
			animation: score-hold 620ms step-end;
		}
	}
	@keyframes score-hold {
		from { opacity: 1; }
		to { opacity: 0; }
	}
	.score-values { margin: 0; display: grid; grid-template-columns: 1.1fr 1fr 1fr; gap: clamp(8px, 2vw, 24px); }
	.score-values dt { margin: 0 0 6px; font-size: 12px; font-weight: 500; line-height: 1.4; color: var(--studio-muted); }
	.score-values dd { margin: 0; font: 500 clamp(26px, 3vw, 36px)/1 var(--font-display); font-variant-numeric: tabular-nums; }
	.score-values small { font-size: .52em; margin-left: 2px; }
	.overall { border-inline-end: 1px solid color-mix(in srgb, var(--studio-text) 9%, transparent); }
	.overall dd { font-size: clamp(30px, 3.5vw, 42px); }
	.feedback { margin-top: 12px; min-height: 64px; display: grid; place-items: center; color: var(--studio-muted); text-align: center; font-size: 12px; }
	.level-signal { display: block; font-size: 11px; }
	.level-up {
		width: min(100%, 368px);
		position: relative;
		container-type: inline-size;
		display: grid;
		place-items: center;
		color: #ffda92;
		pointer-events: none;
	}
	.level-up canvas { position: absolute; width: 100%; height: auto; }
	:global(.light) .level-up { color: #73501c; }
	:global(.light) .level-up canvas { filter: brightness(.55) saturate(1.6); }
	.promotion {
		display: flex;
		align-items: center;
		gap: 1.25cqw;
		max-width: 54cqw;
		font: 500 max(12px, 3.8cqw)/1.3 system-ui, sans-serif;
		text-wrap: balance;
	}
	.promotion svg { width: 4.7cqw; flex: none; }
	.promotion strong { white-space: nowrap; }
	@container (max-width: 320px) {
		.promotion .separator { display: none; }
		.promotion strong { display: block; }
	}
	@media (prefers-reduced-motion: no-preference) {
		.promotion { animation: level-up var(--duration) linear both; }
	}
	@keyframes level-up {
		0% { opacity: 0; transform: translateY(6px); }
		6%, 86% { opacity: 1; transform: translateY(0); }
		100% { opacity: 0; }
	}
	.quote-slot { height: 136px; display: grid; place-items: center; overflow: auto; }
	.quote-slot figure { max-width: 620px; margin: auto; padding: 12px 18px; text-align: center; }
	.quote-slot blockquote { font: italic 17px/1.5 var(--font-display); color: var(--studio-muted); }
	.quote-slot figcaption { color: var(--studio-muted); font-size: 12px; margin-top: 8px; }
	@media (max-width: 900px) {
		.tonality { --value-size: 26px; column-gap: 24px; }
		.ear-workspace { --panel-padding: 24px; }
		.ear-workspace :global(.studio-panel), .tonality { padding: 26px var(--panel-padding); }
		.transport-row { grid-template-columns: 145px 1fr; gap: 24px; margin-top: 44px; }
		.status-strip { top: 24px; }
		.mic-caption { top: 60px; }
	}
	@media (max-width: 600px) {
		.studio-page-heading { flex-flow: row wrap; align-items: center; gap: 12px; }
		.ear-workspace { gap: 20px; }
		.ear-workspace :global(.studio-panel) { padding: 24px 18px; }
		.ear-workspace :global(.studio-panel-heading) { padding-right: 0; }
		.tonality {
			--value-size: 22px;
			grid-template-columns: minmax(96px, max-content) minmax(0, 1fr);
			column-gap: 16px;
			padding: 18px;
		}
		.session-time {
			grid-column: 1 / -1;
			grid-row: 3;
			display: flex;
			align-items: baseline;
			gap: 10px;
			border-top: 1px solid var(--studio-border);
			margin-top: 6px;
			padding-top: 10px;
		}
		.session-time [role='timer'] { font: 14px system-ui, sans-serif; }
		.status-strip { position: static; width: fit-content; margin: 18px 0 4px; }
		.mic-caption { position: static; max-width: none; margin: 0 0 12px; }
		.mic-caption :global(.caption) { justify-content: flex-start !important; text-align: start !important; }
		.slot.mic :global(.label) { display: none; }
		.session-time.concealed { display: none; }
		.transport-row { grid-template-columns: 1fr; gap: 24px; margin: 16px auto 0; }
		.play-button { width: 88px; height: 88px; padding: 23px; }
		.score { width: 100%; padding: 18px 16px; }
		.quote-slot { height: 192px; }
		.quote-slot figure { padding: 12px 8px; }
		.quote-slot blockquote { font-size: 16px; }
	}
</style>
