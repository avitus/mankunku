<script lang="ts">
	import { deleteTake, listTakes, takeWav, type TakeMix, type FreestyleTake } from '$lib/persistence/freestyle-takes';
	let { tuneId, revision }: { tuneId: string; revision: number } = $props();
	let takes = $state<FreestyleTake[]>([]);
	let chosen = $state('');
	let mix = $state<TakeMix>('Together');
	let url = $state('');
	let bar = $state(0);
	let audio = $state<HTMLAudioElement>();
	let error = $state('');
	let change = $state(0);
	let loopBars = $state(false);
	let selected = $derived(takes.find(t => t.id === chosen));
	let bars = $derived(selected?.bars.slice(0, Math.ceil(selected.frames / selected.sampleRate / selected.barSeconds)) ?? []);
	$effect(() => {
		const id = tuneId;
		void revision; void change;
		let live = true;
		listTakes(id).then(rows => { if (live) { takes = rows; bar = 0; chosen = rows[0]?.id ?? ''; } })
			.catch(() => { if (live) error = 'Saved recordings could not be opened.'; });
		return () => { live = false; };
	});
	let opened = $state(false);
	let manifestUrl = $state('');
	$effect(() => {
		const take = selected;
		if (!opened || !take) return;
		const link = URL.createObjectURL(new Blob([JSON.stringify(take, null, 2)], { type: 'application/json' }));
		manifestUrl = link;
		return () => URL.revokeObjectURL(link);
	});
	$effect(() => {
		const take = selected;
		const mode = mix;
		url = '';
		if (!opened || !take) return;
		let live = true;
		let owned = '';
		const controller = new AbortController();
		error = '';
		takeWav(take, mode, undefined, controller.signal).then(wav => {
			if (live) { owned = URL.createObjectURL(wav); url = owned; }
		}).catch(() => { if (live) error = 'This recording could not be read.'; });
		return () => {
			live = false;
			controller.abort();
			if (owned) {
				// WebKit may still be reading WAV ranges when the stem changes.
				if (audio?.getAttribute('src') === owned) {
					audio.pause();
					audio.removeAttribute('src');
					audio.load();
				}
				// The media process cancels its outstanding range reads asynchronously.
				setTimeout(() => URL.revokeObjectURL(owned), 1000);
			}
		};
	});
	function seek(): void {
		if (!audio || !selected || audio.readyState === 0) return;
		const target = bar * selected.barSeconds;
		if (audio.currentTime !== target) audio.currentTime = target;
	}
	async function remove() {
		if (!selected) return;
		try { await deleteTake(selected.id); change++; }
		catch { error = 'This recording could not be deleted.'; }
	}
</script>

{#if takes.length}
	<details class="rounded-lg bg-[var(--color-bg-secondary)] p-4" bind:open={opened}>
		<summary class="cursor-pointer font-medium">Saved Freestyle takes ({takes.length})</summary>
		<div class="mt-3 flex flex-wrap items-center gap-3 text-sm">
			<label>Take <select bind:value={chosen} onchange={() => { bar = 0; }}>
				{#each takes as take (take.id)}
					<option value={take.id}>{new Date(take.created).toLocaleString()} · {take.tempo} BPM · {take.status === 'partial' ? 'Interrupted' : take.status === 'ended' ? 'Ended early' : 'Complete'}</option>
				{/each}
			</select></label>
			<label>Listen to <select bind:value={mix}><option>Together</option><option>Sax</option><option>Band</option></select></label>
			<label>Start at <select bind:value={bar} onchange={() => queueMicrotask(seek)}>
				{#each bars as label, i}<option value={i}>{label}</option>{/each}
			</select></label>
			<label><input type="checkbox" bind:checked={loopBars} /> Loop two bars</label>
			{#if url && selected}
				<audio bind:this={audio} src={url} preload="none" controls onloadedmetadata={seek} ontimeupdate={() => {
					if (audio && loopBars && selected && audio.currentTime >= (bar + 2) * selected.barSeconds) seek();
				}} onended={() => { if (loopBars && audio) { seek(); void audio.play().catch(() => {}); } }}></audio>
				<a href={url} download={selected.title + '-' + selected.created + '-' + mix + '.wav'}>Download WAV</a>
				<a href={manifestUrl} download={selected.title + '-' + selected.created + '.json'}>Download take details</a>
			{:else if opened && selected && !error}
				<span role="status">Preparing playback…</span>
			{/if}
			<button type="button" onclick={remove}>Delete take</button>
		</div>
	</details>
{/if}
{#if error}<p role="status">{error}</p>{/if}
