<script lang="ts">
	import { lickPresentation } from '$lib/lickbrowser/presentation';
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import StudioPanel from '$lib/components/console/StudioPanel.svelte';
	import LibraryPagination from '$lib/components/console/LibraryPagination.svelte';
	import LibraryViewControls from '$lib/components/console/LibraryViewControls.svelte';

	import { onDestroy } from 'svelte';
	import SeoHead from '$lib/components/seo/SeoHead.svelte';
	import LickCard from '$lib/components/licks/LickCard.svelte';
	import { licks } from '$lib/state/licks.svelte';
	import { createLickAudition } from '$lib/state/lick-audition.svelte';
	import { fitLickToRange } from '$lib/phrases/library-loader';
	import { getEffectiveHighestNote, getInstrument } from '$lib/state/settings.svelte';
	import type { Phrase } from '$lib/types/music';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { getUserLicks, getUserLicksLocal } from '$lib/persistence/user-licks';
	import {
		isInPracticeSet,
		resolvePracticeFallbackTags,
		setPracticeTag,
		getLickLastPracticed,
		getProgressionTags
	} from '$lib/persistence/lick-practice-store';
	import { PROGRESSION_TEMPLATES } from '$lib/data/progressions';
	import type { ChordProgressionType } from '$lib/types/lick-practice';
	import {
		lickPractice,
		hydrateLickPracticeProgress,
		getStrandedPracticeLicks
	} from '$lib/state/lick-practice.svelte';
	import {
		getStolenLicksLocal,
		getStolenAuthorsLocal,
		returnLick
	} from '$lib/persistence/community';
	import TourTrigger from '$lib/components/ui/TourTrigger.svelte';
	import { licksTour } from '$lib/tour/tours/licks';
	import HelpLink from '$lib/components/ui/HelpLink.svelte';

	/** Supabase browser client from layout data (null when not available) */
	const supabase = $derived(page.data?.supabase ?? null);
	/** Auth session from layout data (null when anonymous/unauthenticated) */
	const session = $derived(page.data?.session ?? null);

	const audition = createLickAudition();
	const playingId = $derived(audition.state.playingId);

	/**
	 * User-recorded + step-entered licks. Seeded synchronously from localStorage
	 * so a returning user's own licks paint on first render (mirrors the
	 * `stolenLicks` seed below); the async effect then overlays the cloud merge.
	 * On the server `getUserLicksLocal()` returns `[]` (no localStorage).
	 */
	let userLicks: Phrase[] = $state(getUserLicksLocal());
	let effectRunId = 0;

	/**
	 * False until the async load has resolved at least once. Gates the empty
	 * state so the "your library is empty" copy never flashes while the
	 * network-backed cloud merge is still in flight (a user whose only licks
	 * live in the cloud would otherwise see "empty" for the whole load window).
	 */
	let loaded = $state(false);

	/**
	 * Bumped whenever a practice tag is toggled inline so the grouping deriveds
	 * (which call the non-reactive `isInPracticeSet` / stranded helpers) recompute.
	 */
	let practiceVersion = $state(0);

	/**
	 * Reactively load the user's own licks when auth state changes.
	 * Authenticated users get merged local + cloud licks for cross-device access.
	 * Anonymous users get localStorage-only licks. A run ID discards stale responses.
	 */
	$effect(() => {
		const sb = supabase;
		const sess = session;
		const runId = ++effectRunId;

		// Re-seed from current localStorage and clear `loaded` on every rerun
		// (this effect re-fires on `supabase:auth` invalidations). An account
		// switch doesn't normally get here: reconcileActiveUser re-homes the
		// storage namespace and reloads the page (the root layout load parks
		// until the reload lands). A rerun is a benign token refresh — the local
		// set is unchanged and there's no flash (the skeleton only shows when
		// there are zero licks).
		userLicks = getUserLicksLocal();
		loaded = false;

		const assign = (licks: Phrase[]) => {
			if (runId === effectRunId) {
				userLicks = licks;
				loaded = true;
			}
		};

		if (sess && sb) {
			getUserLicks(sb, sess.user?.id)
				.then(assign)
				.catch(() => {
					getUserLicks()
						.then(assign)
						.catch(() => assign([]));
				});
		} else {
			getUserLicks()
				.then(assign)
				.catch(() => assign([]));
		}
	});

	/**
	 * Hydrate per-key practice progress (and cloud metadata when signed in) so the
	 * cards can show keys/tempo/last-practiced. Re-runs if the client changes;
	 * `hydrateLickPracticeProgress` is idempotent and best-effort.
	 */
	$effect(() => {
		// Cloud-backed mode requires both the client and a session; the gate
		// lives inside hydrateLickPracticeProgress.
		hydrateLickPracticeProgress(supabase, session);
	});

	/** Live view of adopted community licks (localStorage-cached). */
	let stolenLicks: Phrase[] = $state(getStolenLicksLocal());
	let stolenAuthors: Record<string, { authorName: string | null }> =
		$state(getStolenAuthorsLocal());
	const stolenIds = $derived(new Set(stolenLicks.map((l) => l.id)));

	function refreshStolen() {
		stolenLicks = getStolenLicksLocal();
		stolenAuthors = getStolenAuthorsLocal();
	}

	/**
	 * `initCommunityFromCloud` in +layout.ts races a 2s timeout and finishes in
	 * the background, so a cold load can render before the stolen cache hydrates.
	 * Re-read once the session is available, and again shortly after.
	 */
	$effect(() => {
		if (!session) return;
		refreshStolen();
		const delayed = setTimeout(refreshStolen, 2500);
		return () => clearTimeout(delayed);
	});

	/** The user's personal collection: own licks + adopted community licks. */
	const myLicks = $derived([...userLicks, ...stolenLicks]);

	/** Small books are easy to scan; keep an active query available to clear. */
	const showSearch = $derived(myLicks.length > 5 || licks.searchQuery.length > 0);

	/** Apply the search box (name + tags) to the collection. */
	const searched = $derived.by(() => {
		const q = licks.searchQuery.trim().toLowerCase();
		if (!q) return myLicks;
		return myLicks.filter((lick) => {
			const { title, tags, reference } = lickPresentation(lick);
			return title.toLowerCase().includes(q) || (reference && ('wjd ' + reference).includes(q))
				|| tags.some((tag) => tag.toLowerCase().includes(q));
		});
	});

	/** Progression options for the filter, in the canonical template order. */
	const progressionOptions = Object.entries(PROGRESSION_TEMPLATES).map(([value, t]) => ({
		value: value as ChordProgressionType,
		label: t.name
	}));

	/**
	 * Narrow to one progression, matching on the lick's explicit `prog:*` tags —
	 * the same source the practice engine reads, so this shows exactly what a
	 * session for that progression would draw from. Reads through
	 * `practiceVersion` so toggling a tag re-filters.
	 */
	const visible = $derived.by(() => {
		practiceVersion;
		const prog = licks.progressionFilter;
		if (!prog) return searched;
		return searched.filter((l) => getProgressionTags(l.id).includes(prog));
	});

	function inPractice(lick: Phrase): boolean {
		return isInPracticeSet(lick.id, resolvePracticeFallbackTags(lick.id, lick.tags));
	}

	/** Practice-tagged licks missing any `prog:*` tag — can't appear in a session. */
	const strandedIds = $derived.by(() => {
		practiceVersion;
		return new Set(getStrandedPracticeLicks().map((l) => l.id));
	});

	/** Practice-tagged but unconfigured — surfaced as "needs setup". */
	const needsSetup = $derived.by(() => {
		practiceVersion;
		return visible.filter((l) => inPractice(l) && strandedIds.has(l.id));
	});

	/** Fully-configured practice set, most-recently-practiced first. */
	const practiceSet = $derived.by(() => {
		practiceVersion;
		const progress = lickPractice.progress;
		return visible
			.filter((l) => inPractice(l) && !strandedIds.has(l.id))
			.sort((a, b) => getLickLastPracticed(progress, b.id) - getLickLastPracticed(progress, a.id));
	});

	/** Everything else the user has added but hasn't tagged for practice. */
	const otherLicks = $derived.by(() => {
		practiceVersion;
		return visible.filter((l) => !inPractice(l));
	});

	function openActions(): HTMLDetailsElement | null {
		return document.querySelector('details[name="lick-library-actions"][open]');
	}

	function dismissOutside(event: Event): void {
		const menu = openActions();
		if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
	}

	function dismissOnEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		const menu = openActions();
		if (menu) {
			menu.open = false;
			menu.querySelector('summary')?.focus();
		}
	}

	function togglePractice(lick: Phrase) {
		setPracticeTag(lick.id, !inPractice(lick));
		practiceVersion++;
	}

	async function handleReturn(lickId: string) {
		if (!supabase) return;
		try {
			await returnLick(supabase, lickId);
		} catch (err) {
			console.warn('Failed to return lick:', err);
		} finally {
			refreshStolen();
		}
	}

	function handleLickClick(id: string) {
		goto(`/licks/${id}`);
	}

	/**
	 * Toggle the selected book lick through this page's cancellable audition,
	 * in the player's register: a stolen lick is stored in its AUTHOR's, and the
	 * detail page already fits it the same way (2026-10-15).
	 */
	async function handlePlay(lick: Phrase) {
		await audition.play(fitLickToRange(lick, getInstrument(), getEffectiveHighestNote()));
	}

	onDestroy(() => {
		audition.dispose();
	});

	let collectionScope = $state('all');
	const filtering = $derived(!!licks.searchQuery.trim() || !!licks.progressionFilter);

	function clearFilters(): void {
		licks.searchQuery = '';
		licks.progressionFilter = null;
		collectionScope = 'all';
	}
	let libraryView = $state<'compact' | 'cards'>('compact');
	let pageSize = $state(20);
	let pageNumber = $state(1);
	const ordered = $derived([
		...(collectionScope === 'all' || collectionScope === 'setup' ? needsSetup : []),
		...(collectionScope === 'all' || collectionScope === 'practice' ? practiceSet : []),
		...(collectionScope === 'all' || collectionScope === 'other' ? otherLicks : [])
	]);
	const currentPage = $derived(
		Math.min(pageNumber, Math.max(1, Math.ceil(ordered.length / pageSize)))
	);
	const shownIds = $derived(
		new Set(
			ordered.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((lick) => lick.id)
		)
	);
	const counts = $derived.by(() => {
		void practiceVersion;
		const setup = myLicks.filter((lick) => inPractice(lick) && strandedIds.has(lick.id)).length;
		const practice = myLicks.filter((lick) => inPractice(lick) && !strandedIds.has(lick.id)).length;
		return {
			all: myLicks.length,
			setup,
			practice,
			other: myLicks.length - setup - practice
		};
	});
	$effect(() => {
		licks.searchQuery;
		licks.progressionFilter;
		collectionScope;
		pageSize;
		pageNumber = 1;
	});
</script>

<svelte:document onpointerdown={dismissOutside} onfocusin={dismissOutside} onkeydown={dismissOnEscape} />

<SeoHead
	title="My Licks — Mankunku"
	description="Your personal jazz lick book: record licks, write them in the step editor, or adopt them from the community, then send them to multi-key practice."
/>

{#if audition.state.error}
	<p role="alert" class="text-sm text-[var(--color-error-text)]">
		{audition.state.error}
	</p>
{/if}

{#snippet lickGrid(licks: Phrase[], opts: { toggleLabel?: 'add' | 'remove' })}
	<div class="library-records" class:library-cards={libraryView === 'cards'}>
		{#each licks.filter((lick) => shownIds.has(lick.id)) as lick (lick.id)}
			{@const isStolen = stolenIds.has(lick.id)}
			<LickCard
				compact={libraryView === 'compact'}
				{lick}
				onclick={() => handleLickClick(lick.id)}
				onplay={() => handlePlay(lick)}
				isPlaying={playingId === lick.id}
				authorName={isStolen ? (stolenAuthors[lick.id]?.authorName ?? null) : null}
				progress={lickPractice.progress}
				onadd={opts.toggleLabel === 'add' ? () => togglePractice(lick) : undefined}
				onremove={opts.toggleLabel === 'remove' ? () => togglePractice(lick) : undefined}
				onreturn={isStolen ? () => handleReturn(lick.id) : undefined}
			/>
		{/each}
	</div>
{/snippet}

<StudioPage title="My Licks" eyebrow="The Language">
	{#snippet actions()}
		<a href="/licks/community" class="studio-text-action inline-flex items-center">Browse Community ↗</a>
		{#if myLicks.length}
			<a href="/licks/add" data-tour="add-lick" class="studio-action">+ Add a lick</a>
		{/if}
	{/snippet}
	<div class="studio-library-layout">
		<div class="library-collection">
			<section id="lick-collection" class="studio-panel" aria-label="Licks">
				{#if myLicks.length === 0 && !loaded}
					<div class="rounded-lg bg-[var(--color-bg-secondary)] p-10 text-center" aria-busy="true">
						<p class="font-display text-lg text-[var(--color-text-secondary)]">
							Loading your licks…
						</p>
						<div class="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-hidden="true">
							<div class="h-20 animate-pulse rounded-lg bg-[var(--color-bg-tertiary)]"></div>
							<div class="h-20 animate-pulse rounded-lg bg-[var(--color-bg-tertiary)]"></div>
						</div>
					</div>
				{:else if myLicks.length === 0}
					<div class="rounded-lg bg-[var(--color-bg-secondary)] p-10 text-center">
						<p class="font-display text-lg">No licks yet.</p>
						<p class="mt-2 text-sm text-[var(--color-text-secondary)]">
							Record a lick, write one in the editor or save one from the community.
							Add it to your practice set to play it in all 12 keys.
						</p>
						<a
							data-tour="add-lick"
							href="/licks/add"
							class="mt-4 inline-block rounded-full bg-[var(--color-accent)] px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-[var(--color-accent-hover)]"
						>
							Add your first lick
						</a>
					</div>
				{:else}
					<!-- Search + progression filter -->
					<div class="library-filter">
						{#if showSearch}
							<label
								><span class="studio-label">Search by name or tag</span>
								<input
									type="search"
									bind:value={licks.searchQuery}
									class="w-full rounded-lg bg-[var(--color-bg-secondary)] px-4 py-2 text-sm
						   focus:outline-none
						   focus:ring-1 focus:ring-[var(--color-accent)]"
								/>
							</label>
						{/if}
						<label
							><span class="studio-label">Progression</span>
							<select
								bind:value={licks.progressionFilter}
								aria-label="Filter by progression"
								class="rounded-lg bg-[var(--color-bg-secondary)] px-3 py-2 text-sm
					   text-[var(--color-text)] focus:outline-none
					   focus:ring-1 focus:ring-[var(--color-accent)] sm:w-56"
							>
								<option value={null}>All progressions</option>
								{#each progressionOptions as opt}
									<option value={opt.value}>{opt.label}</option>
								{/each}
							</select></label
						>
					</div>
					<LibraryViewControls
						total={filtering ? ordered.length : null}
						noun="Lick"
						view={libraryView}
						showPageSize={ordered.length > 20}
						{pageSize}
						onview={(view) => (libraryView = view)}
						onsize={(size) => (pageSize = size)}
					/>
					{#if ordered.length > pageSize}
						<LibraryPagination
							total={ordered.length}
							{pageSize}
							page={currentPage}
							noun="licks"
							position="Top"
							onchange={(next) => (pageNumber = next)}
						/>
					{/if}

					{#if ordered.length === 0}
						<div class="rounded-lg bg-[var(--color-bg-secondary)] p-8 text-center">
							{#if filtering}
								<p>No licks match these filters.</p>
								<button class="studio-text-action mt-2" onclick={clearFilters}>Clear filters</button>
							{:else if collectionScope === 'practice'}
								<p>Your practice set is empty.</p>
							{:else if collectionScope === 'setup'}
								<p>No licks need setup.</p>
							{:else}
								<p>No other licks.</p>
							{/if}
						</div>
					{:else}
						{#if needsSetup.some((lick) => shownIds.has(lick.id))}
							<section class="space-y-3">
								<div
									class="rounded-lg border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 p-3"
								>
									<div class="smallcaps text-[var(--color-warning-text)]">Needs setup</div>
									<p class="mt-1 text-sm text-[var(--color-text-secondary)]">
										These are tagged for practice but aren't assigned to a progression yet, so they
										can't appear in a session. Open each one to choose where it's practiced.
									</p>
								</div>
								{@render lickGrid(needsSetup, {})}
							</section>
						{/if}

						{#if practiceSet.some((lick) => shownIds.has(lick.id))}
							<section class="space-y-3" data-tour="practice-set">
								<div class="mb-3 flex items-center gap-2">
									<h2 class="smallcaps text-[var(--color-brass)]">Practice set</h2>
									<div class="jazz-rule flex-1"></div>
									<span class="text-sm text-[var(--color-text-secondary)]">
										{practiceSet.length} lick{practiceSet.length !== 1 ? 's' : ''}
									</span>
								</div>
								{@render lickGrid(practiceSet, { toggleLabel: 'remove' })}
							</section>
						{/if}

						{#if otherLicks.some((lick) => shownIds.has(lick.id))}
							<section class="space-y-3">
								<div class="mb-3 flex items-center gap-2">
									<h2 class="smallcaps text-[var(--color-brass)]">Other licks</h2>
									<div class="jazz-rule flex-1"></div>
									<span class="text-sm text-[var(--color-text-secondary)]">
										{otherLicks.length} lick{otherLicks.length !== 1 ? 's' : ''}
									</span>
								</div>
								{@render lickGrid(otherLicks, { toggleLabel: 'add' })}
							</section>
						{/if}
					{/if}
					{#if ordered.length > pageSize}
						<LibraryPagination
							total={ordered.length}
							{pageSize}
							page={currentPage}
							noun="licks"
							position="Bottom"
							onchange={(next) => (pageNumber = next)}
						/>
					{/if}
				{/if}
			</section>
		</div>
		<aside class="library-sidebar" aria-label="Lick filters">
			<StudioPanel id="lick-book-overview" title="Filters">
				<div class="library-scope" role="group" aria-label="Collection filters">
					{#each [{ value: 'all', label: 'All licks', count: counts.all }, { value: 'practice', label: 'Practice set', count: counts.practice }, { value: 'setup', label: 'Needs setup', count: counts.setup }, { value: 'other', label: 'Other licks', count: counts.other }] as scope}
						<button
							aria-pressed={collectionScope === scope.value}
							onclick={() => (collectionScope = scope.value)}
							><span>{scope.label}</span><b>{scope.count}</b></button
						>
					{/each}
				</div>
			</StudioPanel>
			<a href="/lick-practice" data-domain="lick-practice" class="studio-action self-start">Lick Practice ↗</a>
			<div class="library-help">
				<TourTrigger tourId="licks" steps={licksTour} label="How your book works" /><HelpLink
					href="/docs/user-guide#your-licks"
					label="Licks docs"
				/>
			</div>
		</aside>
	</div>
</StudioPage>
