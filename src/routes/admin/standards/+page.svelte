<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import StudioPage from '$lib/components/console/StudioPage.svelte';
	import '$lib/components/admin/AdminDesk.css';
	import { load, save } from '$lib/persistence/storage';
	import { createStandardPlayer } from '$lib/admin/standard-player.svelte';
	import {
		beats, completion, entryId, exportStandards, relate, scaleLabel, selectEntries, sortNames, sourceName,
		type Clip, type ListeningNotes, type Selection, type SortKey
	} from '$lib/admin/standard-prep';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const player = createStandardPlayer();
	const storageKey = 'admin-standard-stars';
	const listeningKey = 'admin-standard-listening';
	const defaults = {
		query: '', view: 'all', scale: '', range: '', cut: '', source: '', form: '', feel: '', blind: false,
		sort: 'rank' as SortKey, descending: false
	};
	let filters: Selection & { listening: ListeningNotes } = $state({ ...defaults, stars: [], listening: {} });
	let choices = $state<Record<string, string>>({});
	let options = $state({ tempo: 120, straight: false, ride: false });
	let table: HTMLTableElement;
	let controlsHeight = $state(0);
	let following = $state(false);
	const progressions = $derived(data.standards.flatMap(t => t.progression ? [{ ...t, clips: t.progression }] : []));
	const staged = $derived(filters.view === 'progressions');
	const clips = $derived(data.standards.flatMap(t => [...t.clips, ...(t.progression ?? [])]));
	const pending = $derived(data.standards.filter(t => t.clips.some(c => c.unverifiedFeel && !filters.listening[c.id])).length);
	const scales = $derived([...new Set(clips.map(scaleLabel))].sort());
	const levels = $derived([...new Set(clips.filter(c => !c.overLimit).map(c => c.level))].sort((a, b) => a - b));
	const hasPending = $derived(data.standards.some(t => t.pending?.length));
	const cuts = $derived([...new Set(['Complete', ...data.standards.flatMap(t => t.pending?.map(p => p.cut) ?? [])])].sort());
	const feels = $derived([...new Set(clips.map(c => c.style))].sort());
	const entries = $derived(selectEntries(data.standards, filters, choices));
	const playlist = $derived(entries.flatMap(r => r.clip ? [r.clip] : []));
	const rows = $derived(entries.map((entry, i) => {
		const versions = staged ? entry.tune.progression ?? [] : entry.tune.clips;
		const active = versions.find(c => c.id === player.state.id);
		const clip = active ?? entry.clip;
		return {
			tune: entry.tune, versions, clip,
			destination: !staged && clip ? completion(entry.tune, clip) : undefined,
			id: entryId({ tune: entry.tune, clip }),
			title: filters.blind ? 'Phrase ' + (i + 1) : entry.tune.title,
			starred: filters.stars.includes(entryId({ tune: entry.tune, clip })),
			playing: !!active
		};
	}));
	const current = $derived(rows.find(row => row.playing));
	const headings: SortKey[] = ['audio', 'rank', 'title', 'level', 'scale', 'feel', 'length', 'cut', 'star'];
	const labels: Partial<Record<SortKey, string>> = { audio: 'Play', length: 'Lick', star: 'Save' };

	onMount(() => {
		const saved = load<string[]>(storageKey);
		const ids = new Set(data.standards.flatMap(t => t.clips.length ? t.clips.map(c => c.id) : [t.id]));
		if (Array.isArray(saved)) {
			// A title starred while awaiting its first score now has a clip ID.
			const replacements = new Map(data.standards.map(t => [t.id, t.clips[0]?.id ?? t.id]));
			filters.stars = [...new Set(saved.map(id => replacements.get(id) ?? id).filter(id => ids.has(id)))];
		}
		for (const [id, value] of Object.entries(load<ListeningNotes>(listeningKey) ?? {})) {
			if (ids.has(id) && (value === 'keep' || value === 'revisit')) filters.listening[id] = value;
		}
	});
	onDestroy(player.stop);

	$effect(() => {
		if (following && player.state.id) {
			table.querySelector('tr.playing')?.scrollIntoView({ block: 'nearest' });
		}
	});

	function playList(): void {
		if (player.state.id) return player.stop();
		following = true;
		void player.play(playlist, { ...options });
	}

	function audition(versions: Clip[]): void {
		following = false;
		void player.play(versions, { ...options });
	}

	function markFeel(id: string, value: string): void {
		if (value === 'keep' || value === 'revisit') filters.listening[id] = value;
		else delete filters.listening[id];
		save(listeningKey, filters.listening);
		if (filters.view === 'listen' || filters.view === 'revisit') player.stop();
	}

	function star(id: string): void {
		filters.stars = filters.stars.includes(id)
			? filters.stars.filter(s => s !== id)
			: [...filters.stars, id];
		save(storageKey, filters.stars);
		if (filters.view === 'star') player.stop();
	}

	function sort(key: SortKey): void {
		player.stop();
		filters.descending = filters.sort === key ? !filters.descending : ['star', 'audio'].includes(key);
		filters.sort = key;
	}

	function reset(): void {
		player.stop();
		Object.assign(filters, defaults);
		choices = {};
	}

	function selectVersion(id: string, clip: Clip): void {
		player.stop();
		choices[id] = clip.id;
		// An explicit comparison may cross the current level, scale or boundary.
		const tune = data.standards.find(t => t.id === id);
		if (tune && selectEntries([tune], filters, choices)[0]?.clip?.id !== clip.id) {
			Object.assign(filters, { range: '', cut: '', scale: '', source: '', form: '', feel: '', view: staged ? 'progressions' : 'versions' });
		}
	}

	/** How another version stands to the one on show. */
	function kinship(shown: Clip, other: Clip): string {
		const { kind, rhythm } = relate(shown, other);
		if (kind === 'alternative') return 'other excerpt';
		const name = kind === 'longer' ? 'longer' : kind === 'shorter' ? 'shorter' : 'same notes';
		return rhythm ? name : name + ', other rhythm';
	}

	function download(starred: boolean): void {
		const stages = staged && !starred;
		const csv = exportStandards(stages ? progressions : data.standards, starred ? filters.stars : undefined, filters.listening);
		const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = starred ? 'standard-stars.csv' : stages ? 'standard-progressions.csv' : 'jazz-standards.csv';
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 2000);
	}

	function toggle(clip: Clip): void {
		following = false;
		if (player.state.id === clip.id) player.stop();
		else void player.play([clip], { ...options });
	}
</script>

<svelte:head>
	<title>Jazz standards — Admin — Mankunku</title>
	<meta name="robots" content="noindex,nofollow" />
</svelte:head>
<svelte:window onkeydown={e => { if (e.key === 'Escape') player.stop(); }} />

<StudioPage title="Jazz standards" eyebrow="Admin · Preparation" context="Review candidates here. Nothing on this page is added to Ear Training.">
	{#snippet actions()}<a class="review-link" href="/admin">← Admin</a>{/snippet}
	<div class="admin-desk preparation">
		<div class="overview">
			{#each [
				['all', 'Standards', data.standards.length],
				['audio', 'With audio', data.standards.filter(t => t.clips.length).length],
				['progressions', 'Progressions', progressions.length],
				['versions', 'Multiple versions', data.standards.filter(t => t.clips.length > 1).length],
				['listen', 'Check feel', pending],
				['missing', 'Needs music', data.standards.filter(t => !t.clips.length).length]
			] as item}
				<button aria-pressed={filters.view === item[0]} onclick={() => { reset(); filters.view = String(item[0]); }}>
					{item[1]}<strong>{item[2]}</strong>
				</button>
			{/each}
		</div>
		{#if staged}
			<p class="context">Start with the whole phrase. Play progression follows each shorter call through to the full line. Each draft keeps the original pickup and rhythm. Stars and feel decisions apply to the source phrase.</p>
		{:else if filters.view === 'listen'}
			<p class="context">The recording or arrangement still needs a listening check. Compare the head with the preview, then keep the feel or mark it for another listen.</p>
		{:else if filters.view === 'documented'}
			<p class="context">These settings come from written sources. The percentages are playback choices. They were not measured from audio.</p>
		{/if}
		<details class="guide">
			<summary>How to review a phrase</summary>
			<p>Each standard opens with its longest complete version. Select a version below the notes to compare a short call with a longer line. The level is the first one that meets Mankunku’s difficulty and note count limits, with the phrase rated on a C tonic as the lick catalog rates it.</p>
			<p>Notes show concert pitch and length in quarter beats. Complete means a musical call or reply. Imported boundaries still need a listening check. Chromatic means no supported scale fits on this tonic. Its level estimates difficulty only.</p>
			<p>Open Truncation to check both ends of the phrase and see why a shorter stage can stand alone. Extended means a whole phrase containing a shorter version. Over limit means the whole line has more notes than any current level accepts.</p>
			<p>Needs music includes titles awaiting a score and those with only interrupted or uncertain phrases. Check the Truncation column for the reason. They stay out of playback.</p>
			<p>Under Source, choose Learn Jazz Standards additions to review the new titles. Local Openbook includes all readings from the supplied scores. Open Feel to see its basis and record your listening decision. Check feel lists uncertain settings. Revisit feel collects the ones you set aside.</p>
			<p>Auto swing follows the assigned feel. Ride marks the metre on swung clips. Stars and listening decisions stay in this browser for this account. CSV exports include separate rows for each version or stage.</p>
			<p>Rank follows <a href="https://www.jazzstandards.com/compositions/index.htm" target="_blank" rel="noreferrer">JazzStandards.com</a>. Written references include recording analyses, repertoire guides and score markings. Only your own listening decisions mark a feel as kept.</p>
		</details>
		<div class="admin-filters" onchange={player.stop}>
			<label class="admin-search">Standard or composer<input type="search" bind:value={filters.query} oninput={player.stop} /></label>
			<label>Collection<select bind:value={filters.view}>
				<option value="all">All standards</option><option value="ranked">Top 100</option>
				<option value="progressions">Progressions</option>
				<option value="completion">Call and longer phrase</option>
				<option value="listen">Check feel</option><option value="revisit">Revisit feel</option>
				<option value="documented">Written feel references</option>
				<option value="audio">With audio</option><option value="missing">Needs music</option>
				{#if hasPending}<option value="pending">Needs complete phrase</option>{/if}
				<option value="restored">Restored phrases</option>
				<option value="versions">Multiple versions</option><option value="star">Starred</option>
				<option value="first">First listen</option><option value="added">New heads</option>
				<option value="new">No catalog match</option><option value="local">Project charts</option>
				<option value="early">Early editions</option><option value="revised">Revised feel</option>
				<option value="fuller">Longer version available</option><option value="review">Needs review</option>
			</select></label>
			<label>Source<select bind:value={filters.source}>
				<option value="">All sources</option><option value="ljs">Learn Jazz Standards additions</option>
				<option value="openbook">Local Openbook</option><option value="original">Original collection</option>
				<option value="claude">Claude’s collection</option><option value="both">Same phrase in both</option>
				<option value="shared">Standard on both lists</option>
			</select></label>
			<label>Scale<select bind:value={filters.scale}>
				<option value="">All scales</option>{#each scales as scale}<option>{scale}</option>{/each}
			</select></label>
			<label>Level<select bind:value={filters.range}>
				<option value="">All levels</option><option value="1-30">Levels 1–30</option>
				<option value="31-100">Levels 31–100</option><option value="over">Over limit</option>
				{#each [1, 11, 21] as lo}<option value={lo + '-' + (lo + 9)}>Levels {lo}–{lo + 9}</option>{/each}
				{#each levels as level}<option value={level + '-' + level}>Level {level}</option>{/each}
			</select></label>
			<label>Feel<select bind:value={filters.feel}>
				<option value="">All feels</option>{#each feels as feel}<option>{feel}</option>{/each}
			</select></label>
			<label>Phrase form<select bind:value={filters.form}>
				<option value="">All forms</option>
				<option value="Complete">Complete</option><option value="Extended">Extended</option>
			</select></label>
			{#if hasPending}
				<label>Truncation<select bind:value={filters.cut}>
					<option value="">All phrases</option><option value="Flagged">All flagged</option>
					{#each cuts as cut}<option>{cut}</option>{/each}
				</select></label>
			{/if}
			<label>Sort by<select value={filters.sort} onchange={e => sort(e.currentTarget.value as SortKey)}>
				{#each Object.entries(sortNames) as [key, label]}<option value={key}>{label}</option>{/each}
			</select></label>
			<button aria-label="Reverse sort order" onclick={() => sort(filters.sort)}>{filters.descending ? '↓ Desc' : '↑ Asc'}</button>
			<button onclick={reset}>Reset</button>
		</div>

		<div class="controls" bind:offsetHeight={controlsHeight} onchange={player.stop}>
			<button class="primary" disabled={!playlist.length && !player.state.id} onclick={playList}>
				{player.state.id ? '■ Stop' : '▶ Play list'}
			</button>
			<select aria-label="Tempo" bind:value={options.tempo}>
				{#each [72, 96, 120, 144, 168, 192] as bpm}<option value={bpm}>{bpm} bpm</option>{/each}
			</select>
			<select aria-label="Playback feel" bind:value={options.straight}>
				<option value={false}>Auto swing</option><option value={true}>Straight</option>
			</select>
			<label><input type="checkbox" bind:checked={options.ride} disabled={options.straight || !playlist.some(c => c.ratio > 0.5)} /> Ride</label>
			<button aria-pressed={filters.blind} onclick={() => { player.stop(); filters.blind = !filters.blind; }}>
				{filters.blind ? 'Show titles' : 'Hide titles'}
			</button>
			<span class="status" role="status">{current ? current.title + (current.clip?.stage ? ' · ' + current.clip.stage : '') : entries.length + (entries.length === 1 ? ' standard' : ' standards')}</span>
			<button disabled={!filters.stars.length} onclick={() => download(true)}>Export stars ({filters.stars.length})</button>
			<button onclick={() => download(false)}>{staged ? 'Export progressions' : 'Export all'}</button>
		</div>
		{#if player.state.error}<p role="alert">{player.state.error}</p>{/if}

		<table bind:this={table} style:--controls-height={controlsHeight + 'px'} aria-label="Standards in preparation">
			<thead><tr>
				{#each headings as key}
					<th scope="col" aria-sort={filters.sort === key ? (filters.descending ? 'descending' : 'ascending') : undefined}>
						<button aria-label={'Sort by ' + sortNames[key]} onclick={() => sort(key)}>
							{labels[key] ?? sortNames[key]} <span aria-hidden="true">{filters.sort === key ? filters.descending ? '↓' : '↑' : '↕'}</span>
						</button>
					</th>
				{/each}
			</tr></thead>
			<tbody>
				{#each rows as { tune, versions, clip: c, id, title, starred, playing, destination } (tune.id)}
					<tr class={playing ? 'playing' : c ? '' : 'missing'}>
						<td class="listen">
							{#if c}<button aria-label={(playing ? 'Stop ' : 'Play ') + title} onclick={() => toggle(c)}>{playing ? '■' : '▶'}</button>{/if}
						</td>
						<td class="rank">{!filters.blind && tune.rank ? '#' + tune.rank : ''}</td>
						<td class="title">
							<strong>{title}</strong>
							{#if !filters.blind}
								{#if tune.info}<a href={tune.info} target="_blank" rel="noreferrer">{tune.year ? tune.year + ' · ' : ''}{tune.composer} ↗</a>
								{:else if tune.composer}<span>{tune.composer}</span>{/if}
								{#if c}
									{#if c.score.startsWith('https://')}
										<a href={c.score} target="_blank" rel="noreferrer">{c.source} ↗</a>
									{:else}<span>{c.source}</span>{/if}
									{#if c.also}
										{#if c.also.score.startsWith('https://')}
											<a href={c.also.score} target="_blank" rel="noreferrer">Also {c.also.source} ↗</a>
										{:else}<span>Also {c.also.source}</span>{/if}
									{/if}
									{#if c.catalog}<span>Catalog match · {c.catalog}</span>{/if}
									<span class="from">{sourceName(c.collection)}</span>
								{:else}<span>{tune.pending ? 'Needs complete phrase' : 'Needs score'}</span>{#if tune.collection}<span class="from">{sourceName(tune.collection)}</span>{/if}{/if}
							{/if}
						</td>
						<td class="level">{#if c?.overLimit}Over limit{:else if c}<span class="mobile">L</span>{c.level}{/if}</td>
						<td class="scale">{#if c}{c.root} {scaleLabel(c)}{#if c.outside}<small>Outside {c.type} · {c.outside}</small>{/if}{/if}</td>
						<td class="feel">
							{#if c}
								<details>
									<summary>{options.straight && c.ratio > 0.5 ? 'Straight' : c.style + (c.ratio > 0.5 ? ' ' + Math.round(c.ratio * 100) + '%' : '')}
										<small>{c.meter ?? '4/4'}{filters.listening[id] === 'keep' ? ' · Kept' : filters.listening[id] === 'revisit' ? ' · Revisit' : c.unverifiedFeel ? ' · Check feel' : ''}</small>
									</summary>
									{#if !filters.blind}
										<p>{c.styleNote}</p>
										{#if c.styleSource.startsWith('https://')}
											<a href={c.styleSource} target="_blank" rel="noreferrer">{c.feelEvidence === 'written' ? 'Written reference' : 'Reference'} ↗</a>
										{/if}
									{/if}
									{#if !staged}
										<select aria-label={'Review feel for ' + title} value={filters.listening[id] ?? ''} onchange={e => markFeel(id, e.currentTarget.value)}>
											<option value="">Unchecked</option><option value="keep">Keep feel</option><option value="revisit">Revisit</option>
										</select>
									{/if}
								</details>
							{:else if tune.ref}<a href={tune.ref} target="_blank" rel="noreferrer">{tune.guide} ↗</a>{/if}
						</td>
						<td class="lick">
							{#if c}
								<div class="notes">
									{#each c.notes as note, i}
										<span class={playing && player.state.note === i ? 'sounding' : ''}>{note[2]}<small>{beats(note[1])}</small></span>
									{/each}
								</div>
								{#if staged}
									<div class="stages">
										{#each versions as version, index}
											<button aria-pressed={version.id === c.id} onclick={() => selectVersion(tune.id, version)}>
												{index + 1}. {version.stage}<small>{version.overLimit ? 'Over limit' : 'L' + version.level} · {version.notes.filter(n => n[0] !== null).length} notes</small>
											</button>
										{/each}
									</div>
									<button class="compare" onclick={() => playing ? player.stop() : audition(versions)}>{playing ? '■ Stop' : '▶ Play progression'}</button>
								{:else if tune.clips.length > 1}
									<div class="versions">
										{#each tune.clips as version}
											<button aria-pressed={version.id === c.id} onclick={() => selectVersion(tune.id, version)}>
												{version.label} · {version.overLimit ? 'Over limit' : 'L' + version.level}
												<small>{version.form}{version.id === c.id ? '' : ' · ' + kinship(c, version)}{version.collection === 'claude' ? ' · Claude' : ''}</small>
											</button>
										{/each}
									</div>
									{#if destination}
										<button class="compare" onclick={() => playing ? player.stop() : audition([c, destination])}>
											{playing ? '■ Stop' : '▶ Compare with full phrase · ' + (destination.overLimit ? 'Over limit' : 'L' + destination.level)}
										</button>
									{/if}
								{/if}
							{/if}
						</td>
						<td class="cut">
							{#if c}<details>
								<summary class={c.cut === 'Complete' ? 'complete' : ''}><span class="mobile">Truncation · </span>{c.form === 'Extended' ? 'Extended' : c.cut}{c.review ? ' · Review' : ''}</summary>
								<p>{c.boundary}</p>
								{#if c.collection === 'claude'}<p>Imported phrase. Confirm the pickup and ending by ear.</p>{/if}
								{#if c.also}<p>{c.also.note}</p>{/if}
								{#if !staged && c.fuller.length}<p>Longer versions · {versions.filter(v => c.fuller.includes(v.id)).map(v => v.label + ' (' + (v.overLimit ? 'Over limit' : 'L' + v.level) + ', ' + v.cut + ')').join(', ')}.</p>{/if}
								{#if c.review}<p class="review">{staged ? 'Source review' : 'Review'} · {c.review}</p>{/if}
							</details>
							{:else if tune.scoreNote}
								<p>{tune.scoreNote}</p>
							{:else if tune.pending}
								<details>
									<summary>Source notes</summary>
									{#each tune.pending as item}
										<p><strong>{item.cut}</strong> · {item.boundary}
											{#if item.score.startsWith('https://')}
												<a href={item.score} target="_blank" rel="noreferrer">{item.source} ↗</a>
											{:else}{item.source}{/if}
										</p>
									{/each}
								</details>
							{/if}
						</td>
						<td class="star"><button aria-pressed={starred} aria-label={'Star ' + title} onclick={() => star(id)}>{starred ? '★' : '☆'}</button></td>
					</tr>
				{/each}
			</tbody>
		</table>
		{#if !entries.length}<p class="empty">No standards match this selection. <button onclick={reset}>Reset filters</button></p>{/if}
	</div>
</StudioPage>

<style>
	.preparation { font-size: 14px; --line: color-mix(in srgb, var(--studio-border) 60%, transparent); }
	button, select { color: var(--studio-text); background: var(--studio-well); border: 1px solid var(--studio-border); border-radius: 4px; font-size: 13px; min-height: 40px; padding: 7px 12px; cursor: pointer; }
	select { color-scheme: dark; }
	:global(:root.light) select { color-scheme: light; }
	button:hover:enabled, select:hover { border-color: var(--color-brass); background: var(--studio-panel-highlight); }
	button[aria-pressed=true], th[aria-sort] button { color: var(--color-brass-soft); border-color: var(--color-brass); }
	button:disabled { opacity: .5; cursor: default; }
	a, .feel summary, summary.complete { color: var(--studio-accent-text); }
	a:hover, summary:hover { text-decoration: underline; text-underline-offset: 3px; }
	.overview { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); border-block: 1px solid var(--studio-border); }
	.context { font-size: 14px; line-height: 1.5; margin: 14px 0 0; max-width: 88ch; color: var(--studio-muted); }
	.overview button { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; padding: 12px 18px; background: transparent; border: 0; border-radius: 0; text-align: left; }
	.overview button + button { border-left: 1px solid var(--line); }
	.overview button[aria-pressed=true] { box-shadow: inset 0 -2px var(--color-brass); background: var(--studio-panel); }
	.overview strong { font: 500 30px/1.2 var(--font-display); }
	.guide { padding-top: 12px; max-width: 80ch; font-size: 13px; }
	.guide summary, .cut summary, .rank { color: var(--color-brass-soft); }
	details p { margin: 6px 0; color: var(--studio-muted); line-height: 1.55; }
	.controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px; background: var(--studio-panel); border: 1px solid var(--studio-border); border-radius: var(--studio-radius) var(--studio-radius) 0 0; }
	.controls label { display: flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 6px; }
	.controls input { width: 16px; height: 16px; accent-color: var(--color-brass); }
	.status { color: var(--studio-muted); font-size: 13px; overflow-wrap: anywhere; flex: 1 1 100px; text-align: right; padding-right: 5px; }
	.controls .primary { background: var(--studio-button); color: white; min-width: 104px; font-weight: 600; }
	.controls .primary:hover:enabled { background: var(--color-brass); color: var(--studio-well); }
	table { width: 100%; border-spacing: 0; font-size: 13px; font-variant-numeric: tabular-nums; text-align: left; }
	th { background: var(--studio-panel-highlight); position: sticky; top: 0; z-index: 1; }
	@media (min-height: 640px) {
		.controls { position: sticky; top: 0; z-index: 2; }
		th { top: var(--controls-height); }
		tbody tr { scroll-margin-top: calc(var(--controls-height) + 44px); }
	}
	th button { padding: 7px; border: 0; background: transparent; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: var(--studio-muted); white-space: nowrap; }
	th button span { font-size: 14px; }
	td { padding: 14px 7px; border-bottom: 1px solid var(--line); vertical-align: middle; overflow-wrap: anywhere; }
	tr:nth-child(even) { background: color-mix(in srgb, var(--studio-panel) 54%, transparent); }
	tr.playing, tr:hover { background: var(--studio-panel); }
	.listen, .star { width: 56px; text-align: center; }
	.listen button, .star button { min-width: 40px; padding: 4px; border-radius: 50%; }
	.playing .listen button { background: var(--color-brass); color: var(--studio-well); }
	.star button { font-size: 22px; border: 0; background: transparent; }
	.rank { text-align: center; }
	.title { width: 22%; font-size: 12px; color: var(--studio-muted); }
	.title strong { display: block; font: 500 18px/1.22 var(--font-display); color: var(--studio-text); }
	.title a, .title span { display: block; margin-top: 5px; }
	.level { text-align: center; font-size: 16px; font-weight: 600; }
	.scale, .feel { width: 11%; }
	.feel select { display: block; width: 100%; max-width: 130px; padding-inline: 4px; margin-top: 6px; }
	.feel small { display: block; color: var(--studio-muted); margin-top: 3px; }
	.cut { width: 13%; }
	.cut .complete { color: var(--studio-accent-text); }
	summary { cursor: pointer; padding: 6px 0; }
	.notes, .versions { display: flex; flex-wrap: wrap; gap: 4px; }
	.notes span { display: grid; padding: 5px 4px; min-width: 36px; text-align: center; background: var(--studio-well); border-radius: 4px; font-weight: 600; }
	.notes small { color: var(--studio-muted); font-size: 12px; font-weight: 400; }
	.notes .sounding { background: var(--color-brass); color: var(--studio-well); }
	.sounding small { color: inherit; }
	.versions { margin-top: 8px; }
	.stages { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); margin-top: 10px; gap: 4px; }
	.stages button { font-size: 12px; text-align: left; padding: 6px; }
	.stages small { display: block; font-size: 11px; margin-top: 4px; color: var(--studio-muted); }
	.stages button[aria-pressed=true] { background: var(--studio-panel-highlight); }
	.compare { margin-top: 8px; color: var(--studio-accent-text); }
	.versions button { font-size: 12px; min-height: 34px; padding: 5px 7px; text-align: left; }
	.versions small, .scale small { display: block; color: var(--studio-muted); font-size: 11px; }
	.title .from { color: var(--color-brass-soft); letter-spacing: .04em; }
	details .review { color: var(--color-brass-soft); }
	.mobile { display: none; }
	.empty { padding: 24px 0; text-align: center; }
	@media (max-width: 1190px) {
		.overview { grid-template-columns: repeat(3, minmax(0, 1fr)); }
	}
	@media (max-width: 940px) {
		.overview { grid-template-columns: 1fr 1fr; }
		.overview button { padding: 10px; }
		.overview button:nth-child(odd) { border-left: 0; }
		.overview strong { font-size: 23px; }
		.admin-filters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
		.admin-filters label, .admin-filters .admin-search, .admin-filters select, .admin-filters input { min-width: 0; width: 100%; }
		.controls { border-radius: var(--studio-radius); margin-bottom: 12px; }
		.controls button, .controls select { flex: 1 1 auto; padding-inline: 7px; }
		.status { text-align: left; flex-basis: 100%; }
		table, tbody { display: block; }
		thead { display: none; }
		tr { display: grid; grid-template-columns: 42px 1fr 1fr 42px; align-items: center; gap: 6px 10px; margin: 10px 0; border: 1px solid var(--line); border-radius: var(--studio-radius); padding: 12px; }
		tr td:nth-child(n) { padding: 0; width: auto; border: 0; }
		.mobile { display: inline; }
		.listen { grid-area: 1 / 1; }
		.rank { grid-area: 2 / 1; }
		.title { grid-area: 1 / 2 / 3 / 4; }
		.star { grid-area: 1 / 4; }
		.level { grid-area: 3 / 1; }
		.scale { grid-area: 3 / 2; }
		.feel { grid-area: 3 / 3 / 4 / 5; }
		.lick { grid-area: 4 / 1 / 5 / -1; }
		.cut { grid-area: 5 / 1 / 6 / -1; }
		.missing td:empty { display: none; }
		.missing .rank { grid-area: 1 / 1; }
		.missing .title { grid-area: 1 / 2 / 2 / 4; }
		.missing .feel { grid-area: 2 / 2 / 3 / -1; }
	}
	@media (max-width: 440px), (min-width: 941px) and (max-width: 1320px) {
		.stages { grid-auto-flow: row; grid-template-columns: 1fr; }
		.stages button { display: flex; align-items: center; justify-content: space-between; gap: 4px; }
		.stages small { margin: 0; }
	}
</style>
