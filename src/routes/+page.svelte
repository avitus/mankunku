<script lang="ts">
	import { measureSignIn } from '$lib/ads/sign-in';
	import { onMount } from 'svelte';
	import { dailySummaries, localDateStr } from '$lib/state/history.svelte';
	import { countRecentPracticeDays } from '$lib/util/practice-days';
	import { progress, getTonalMastery, getUnlockContext } from '$lib/state/progress.svelte';
	import { lickPractice, hydrateLickPracticeProgress } from '$lib/state/lick-practice.svelte';
	import { getEffectivePracticeLickIds, getLickLastPracticed } from '$lib/persistence/lick-practice-store';
	import { getAllLicks } from '$lib/phrases/library-loader';
	import { getInstrument } from '$lib/state/settings.svelte';
	import { concertKeyToWritten } from '$lib/music/transposition';
	import { getTodaysTonality, formatTonality } from '$lib/tonality/tonality';
	import { page } from '$app/state';
	import { browser } from '$app/env';
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import StudioPanel from '$lib/components/console/StudioPanel.svelte';
	import StudioMeter from '$lib/components/console/StudioMeter.svelte';
	import HomeLanding from '$lib/components/home/HomeLanding.svelte';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import TooltipHint from '$lib/components/ui/TooltipHint.svelte';
	import { tooltips } from '$lib/content/tooltips';

	// Make sure lick-practice progress is loaded — the /lick-practice page
	// also calls this on its own mount, but the home page needs the data
	// for its stat lines. Cloud-backed mode requires both the client and a
	// session; the gate lives inside hydrateLickPracticeProgress.
	if (browser) {
		hydrateLickPracticeProgress(page.data?.supabase ?? null, page.data?.session ?? null);
	}

	const session = $derived(page.data?.session ?? null);
	const user = $derived(page.data?.user ?? null);
	const isAuthenticated = $derived(!!session);

	// The session log also contains Lick Practice. Legacy entries without a source are ear training.
	const mastery = $derived(getTonalMastery());
	const lastEarSession = $derived(progress.sessions.find((entry) => entry.source !== 'lick-practice'));

	const todaysTonality = $derived.by(() => {
		try {
			return getTodaysTonality(getUnlockContext());
		} catch {
			return null;
		}
	});
	const todaysTonalityLabel = $derived(
		todaysTonality ? formatTonality(todaysTonality, getInstrument()) : ''
	);

	let today = $state(localDateStr(new Date()));
	const practiceDays = $derived(countRecentPracticeDays(dailySummaries, today));
	// The server knows who signed in, but has no browser practice state.
	// Never present its placeholder values as an empty account.
	let mounted = $state(false);
	// A home tab left open overnight must drop the expired day, including after sleep.
	onMount(() => {
		mounted = true;
		if (session && user) void measureSignIn();
		const refreshDate = () => { today = localDateStr(new Date()); };
		refreshDate();
		const timer = window.setInterval(refreshDate, 60_000);
		document.addEventListener('visibilitychange', refreshDate);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener('visibilitychange', refreshDate);
		};
	});

	// ── Lick Practice panel data ─────────────────────────────────────
	const taggedLickIds = $derived.by(() => {
		// Re-derive when lickPractice.progress changes (which happens after
		// hydration) — accessing the runes state inside the derivation
		// makes Svelte track the dependency.
		void lickPractice.progress;
		return getEffectivePracticeLickIds(getAllLicks());
	});
	const taggedLickCount = $derived(taggedLickIds.size);

	const bestLickTempo = $derived.by(() => {
		let best = 0;
		for (const id of taggedLickIds) {
			const keyProgress = lickPractice.progress[id];
			if (!keyProgress) continue;
			for (const kp of Object.values(keyProgress)) {
				if (kp.currentTempo > best) best = kp.currentTempo;
			}
		}
		return best;
	});

	const daysSinceLickPractice = $derived.by(() => {
		let mostRecent = 0;
		for (const id of taggedLickIds) {
			mostRecent = Math.max(mostRecent, getLickLastPracticed(lickPractice.progress, id));
		}
		if (mostRecent === 0) return null;
		return Math.floor((Date.now() - mostRecent) / 86400000);
	});

	// Changing the set shouldn't bring back the first-session instructions.
	const firstLickSession = $derived(
		!Object.keys(lickPractice.progress).some((id) => getLickLastPracticed(lickPractice.progress, id) > 0)
	);

	function daysAgoLabel(days: number): string {
		if (days === 0) return 'Today';
		if (days === 1) return 'Yesterday';
		return `${days} days ago`;
	}

	const pct = (n: number) => Math.round(n * 100);
</script>

<SeoHead
	title="Mankunku — Jazz Ear Training in the Browser"
	description="Develop your ear and build your vocabulary. Practice licks and melodic devices across keys, get pitch and rhythm feedback, and put your ideas to work over real tunes."
/>

<!-- Signed-out visitors (and crawlers) get the descriptive landing page; the
     dashboard below assumes a session. Branching on `isAuthenticated` is
     hydration-safe: it derives from server-validated layout data, identical
     during SSR and on the client. -->
{#if !isAuthenticated}
	<HomeLanding />
{:else if !mounted}
	<p data-practice-startup role="status" class="py-12 text-center">Loading your practice data…</p>
{:else}
	<StudioPage title="Practice">
		<div class="home-workspace">
			<div class="home-channels">
				<div data-tour="side-a" class="home-channel" data-domain="ear-training">
					<StudioPanel
						id="home-ear"
						number="A"
						title="Ear Training"
						domain="ear-training"
					>
						<div class="studio-well home-readout" data-tour="todays-key">
							<p class="studio-label">
								Today's key / Written pitch <TooltipHint
									text={tooltips.home.todaysKey.text}
									learnMore={tooltips.home.todaysKey.learnMore}
									position="bottom"
								/>
							</p>
							<strong>{todaysTonalityLabel || 'Key unavailable'}</strong>
						</div>
						<div class="home-channel-stats">
							{#if lastEarSession}
								<p>Last: {concertKeyToWritten(lastEarSession.key, getInstrument())} · {pct(lastEarSession.overall)}%</p>
							{:else}
								<p>Listen to a phrase, then play it back by ear.</p>
							{/if}
						</div>
						<a class="studio-action home-start" href="/ear-training">Open Ear Training</a>
					</StudioPanel>
				</div>
				<div data-tour="side-b" class="home-channel" data-domain="lick-practice">
					<StudioPanel
						id="home-vocabulary"
						number="B"
						title="Lick Practice"
						domain="lick-practice"
					>
						<div class="studio-well home-readout">
							<p class="studio-label">
								Your practice set <TooltipHint text={tooltips.home.tagged.text} position="bottom" />
							</p>
							<strong>
								{taggedLickCount > 0
									? `${taggedLickCount} lick${taggedLickCount === 1 ? '' : 's'} ready`
									: 'Your practice set is empty.'}
							</strong>
						</div>
						{#if taggedLickCount > 0}
							<div class="home-channel-stats">
								{#if daysSinceLickPractice !== null}
									{#if bestLickTempo > 0}
										<p>Best <strong>{bestLickTempo} BPM</strong></p>
									{/if}
									<p>Last: {daysAgoLabel(daysSinceLickPractice)}</p>
								{:else if firstLickSession}
									<p>Practice licks from your set in the keys you’ve unlocked.</p>
								{/if}
							</div>
							<a class="studio-action home-start" href="/lick-practice">Set up Lick Practice</a>
						{:else}
							<a class="studio-action home-start" href="/licks">Choose a lick</a>
						{/if}
					</StudioPanel>
				</div>
			</div>
			<aside class="studio-panel home-progress" aria-label="Progress">
				<p class="studio-label">Progress</p>
				<StudioMeter
					value={practiceDays}
					max={366}
					label="Practice Sessions"
					description="Each day with ear training or lick practice in the past year counts once. Scale 0 to 366."
				/>
				<dl>
					<div>
						<dt>
							Practice Sessions. <TooltipHint text={tooltips.home.practiceDays.text} position="bottom" />
							<small class="home-practice-period">Past Year</small>
						</dt>
						<dd>{practiceDays}</dd>
					</div>
					<div data-tour="level-display">
						<dt>
							Tonal Mastery <TooltipHint
								text={tooltips.home.mastery.text}
								learnMore={tooltips.home.mastery.learnMore}
								position="bottom"
							/>
						</dt>
						<dd>{Math.round(mastery.overall)}%</dd>
					</div>
					<div data-tour="streak-counter">
						<dt>
							Day streak <TooltipHint text={tooltips.home.streak.text} position="bottom" />
						</dt>
						<dd>{progress.streakDays}</dd>
					</div>
				</dl>
				<a class="studio-text-action" href="/progress">View your progress ↗</a>
			</aside>
		</div>
		<section class="home-library" aria-labelledby="library-heading">
			<h2 id="library-heading">Library</h2>
			<div class="home-library-links">
				{#each [['Licks', '/licks'], ['Tricks', '/tricks'], ['Tunes', '/tunes'], ['Scales', '/scales']] as [title, href]}
					<a {href}>
						<div>
							<strong>{title}</strong>
							{#if href === '/tricks'}<small>Enclosures and triad pairs</small>{/if}
						</div>
						<span aria-hidden="true">↗</span>
					</a>
				{/each}
			</div>
		</section>
		<div class="home-bottom">
			<a href="/settings" class="studio-text-action">Settings</a>
			<a href="/docs" class="studio-text-action">Docs</a>
		</div>
	</StudioPage>
{/if}

<style>
	.home-workspace {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 260px;
		gap: 24px;
	}
	.home-channels {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 20px;
	}
	.home-channel {
		min-width: 0;
		display: flex;
	}
	.home-channel :global(.studio-panel) {
		display: flex;
		flex-direction: column;
		width: 100%;
	}
	.home-readout {
		min-height: 124px;
		margin-bottom: 20px;
	}
	.home-readout strong {
		font: 30px/1.18 var(--font-display);
		color: var(--studio-accent-text);
		display: block;
		margin-top: 14px;
	}
	.home-channel-stats {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 16px;
		font-size: 14px;
		color: var(--studio-muted);
		margin-bottom: 20px;
	}
	.home-channel-stats:empty {
		display: none;
	}
	.home-channel-stats strong {
		color: var(--studio-text);
	}
	.home-start {
		margin-top: auto;
		justify-content: center;
		min-height: 50px;
	}
	.home-progress {
		border-top: 3px solid var(--color-brass);
		padding: 24px 20px;
	}
	.home-progress > .studio-label {
		margin-bottom: 22px;
	}
	.home-progress dl {
		margin: 18px 0;
		font-size: 12px;
	}
	.home-progress dl > div {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		border-bottom: 1px solid var(--studio-border);
		padding: 12px 0;
	}
	.home-progress dt {
		color: var(--studio-muted);
	}
	.home-practice-period {
		display: block;
		font-size: 10px;
		line-height: 1.5;
		margin-top: 5px;
		letter-spacing: .02em;
	}
	.home-progress dl > div:first-child {
		align-items: center;
		padding: 14px 0 18px;
	}
	.home-progress dl > div:first-child dd {
		font: 32px/1 var(--font-display);
		color: var(--studio-text);
	}
	.home-progress dd {
		font-variant-numeric: tabular-nums;
	}
	.home-library {
		display: grid;
		align-items: center;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 24px;
		padding: 28px 0;
	}
	.home-library h2 {
		font: 23px/1.2 var(--font-display);
	}
	.home-library-links {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 12px;
	}
	.home-library-links a {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 16px 12px;
		border: 1px solid var(--studio-border);
		border-radius: 4px;
		background: var(--studio-panel);
	}
	.home-library-links strong {
		font: 19px var(--font-display);
	}
	.home-library-links small {
		display: block;
		color: var(--studio-muted);
		font-size: 12px;
		margin-top: 4px;
	}
	.home-library-links a > span:last-child {
		margin-left: auto;
	}
	.home-bottom {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 28px;
		border-top: 1px solid var(--studio-border);
		padding: 24px 0;
	}
	@media (min-width: 651px) and (max-width: 1199px) {
		.home-readout {
			min-height: 144px;
		}
	}
	@media (max-width: 1200px) {
		.home-workspace {
			grid-template-columns: minmax(0, 1fr) 240px;
			gap: 18px;
		}
		.home-channels {
			gap: 16px;
		}
		.home-library {
			grid-template-columns: 1fr;
			gap: 16px;
		}
	}
	@media (max-width: 1000px) {
		.home-workspace {
			grid-template-columns: 1fr;
		}
		.home-progress {
			display: grid;
			grid-template-columns: 220px minmax(0, 1fr);
			column-gap: 24px;
			align-content: start;
		}
		.home-progress > .studio-label {
			grid-column: 1 / -1;
		}
		.home-progress :global(.studio-meter) {
			grid-column: 1;
			grid-row: 2 / 4;
			align-self: start;
		}
		.home-progress dl,
		.home-progress > a {
			grid-column: 2;
		}
	}
	@media (max-width: 650px) {
		.home-progress {
			display: block;
		}
		.home-progress :global(.studio-meter) {
			max-width: 260px;
			margin-bottom: 22px;
			margin-left: auto;
			margin-right: auto;
		}
		.home-channels {
			grid-template-columns: 1fr;
		}
		.home-library-links {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.home-bottom {
			flex-wrap: wrap;
			gap: 16px;
		}
	}
	@media (max-width: 380px) {
		.home-library-links {
			grid-template-columns: 1fr;
		}
		.home-progress :global(.studio-meter) {
			width: 100%;
			margin: 0;
		}
	}
</style>
