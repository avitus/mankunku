<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createListeningPlayer, type ListeningSnapshot } from '$lib/musicality/listening-player';
	import { bluesCall, EXCHANGE_SWING, EXCHANGE_TEMPO, type CallVersion } from '$lib/musicality/blues-call';
	import { DEFAULT_BACKING_MIX } from '$lib/audio/backing-mix';

	let snapshot = $state.raw<ListeningSnapshot>();
	let url = $state('');
	let recordingType = $state('');
	let recordingError = $state('');
	let version = $state<CallVersion>('opening');
	let microphone = $state(false);
	let request = 0;
	let busy = $derived(snapshot?.status === 'loading' || snapshot?.status === 'playing');
	let replay = $state<HTMLAudioElement>();
	const player = createListeningPlayer({ onChange: next => {
		snapshot = next;
		if (next.status === 'completed') void receive(request);
	} });
	async function receive(id: number) {
		const blob = await player.recording();
		if (id !== request) return;
		if (!blob?.size) { recordingError = 'The browser returned an empty recording. Listen again to capture a take.'; return; }
		recordingType = blob.type;
		url = URL.createObjectURL(blob);
	}
	function clear() {
		request++;
		replay?.pause();
		if (url) URL.revokeObjectURL(url);
		url = '';
		recordingError = '';
	}
	async function play(choice: CallVersion, mic = false) {
		clear();
		version = choice;
		microphone = mic;
		await player.start({ phrase: bluesCall(choice, mic ? [] : undefined), style: 'swing', tempo: EXCHANGE_TEMPO,
			swing: EXCHANGE_SWING, performanceEnergySeed: 83, instrument: 'piano', volume: 0.65,
			mix: { ...DEFAULT_BACKING_MIX, drums: 0.72 }, motifInput: mic ? 'microphone' : 'tenor', ...(mic ? {} : { syntheticSax: 'tenor-sax' }) });
	}
	const names = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
	function beatLabel(offset: number) {
		const beat = Math.floor(offset) + 1;
		return Number.isInteger(offset) ? String(beat) : beat + ' and';
	}
	function note(n: number) { return names[n % 12] + (Math.floor(n / 12) - 1); }
	onDestroy(() => { clear(); player.dispose(); });
</script>

<section aria-labelledby="exchange-title">
	<header><span>MUSICALITY · MANKUNKU BLUES</span><h1 id="exchange-title">The four-note exchange</h1></header>
	<p class="cue">Follow the fourth sax note into the piano’s answer, then listen for the bass to catch it when the sax repeats.</p>
	<div class="controls">
		<button class="listen" disabled={busy} onclick={() => play('opening')}>Listen</button>
		<button disabled={busy} onclick={() => play('ending')}>Change the ending</button>
		<button disabled={busy} onclick={() => play('rhythm')}>Change the rhythm</button>
		{#if busy}<button onclick={() => player.stop()}>Stop</button>{/if}
	</div>
	<p role="status" data-start-audio-time={snapshot?.startAudioTime}>{snapshot?.status === 'loading' ? 'Preparing instruments…' : snapshot?.status === 'playing' ?
		(microphone ? 'Recording your horn' : version === 'ending' ? 'Changed ending' : version === 'rhythm' ? 'Changed rhythm' : 'Opening exchange') +
		' · Bar ' + ((snapshot.barIndex ?? 0) + 1) + ' of 7' : snapshot?.error ?? (snapshot?.status === 'completed' ? 'Take complete' : '')}</p>
	{#if url}
		<h2>Replay your take</h2><audio bind:this={replay} controls src={url}></audio>
		<a href={url} download={'mankunku-blues.' + (recordingType.includes('mp4') ? 'mp4' : recordingType.includes('ogg') ? 'ogg' : 'webm')}>Download recording</a>
	{/if}
	{#if recordingError}<p role="alert">{recordingError}</p>{/if}
	{#if snapshot?.status === 'completed'}
		<details><summary>Reveal what the band heard</summary>
			{#if snapshot?.provenance?.engine === 'causal-rolling'}
				{#each snapshot.provenance.motifAnswers ?? [] as a}
					<p>Bar {a.motif.sourceBar + 1} · {a.motif.pitches.map(note).join(' – ')}<br/>
					Bar {a.responseBar + 1} · {a.player === 'piano' ? 'Piano' : 'Bass'} · {a.pitches.map(note).join(' – ')}<br/>
					Attacks on {a.motif.offsets.map(beatLabel).join(', ')}</p>
				{:else}<p>No four-note answer sounded.</p>{/each}
				{#each snapshot.provenance.passedOpenings ?? [] as pass}
					<p>Bar {pass.bar + 1} · Kept time. {pass.reason}.<br/>Detected {pass.pitches.map(note).join(' – ')}.</p>
				{/each}
			{/if}
		</details>
	{/if}
	<details class="horn"><summary>Try it with your horn</summary>
		<p>Use headphones. Let the band play one bar, then play a four-note call and leave a breath. Repeat it when you like. Your microphone and the band are recorded together for replay here.</p>
		<button disabled={busy} onclick={() => play('opening', true)}>Record with microphone</button>
	</details>
</section>

<style>
	section { max-width: 52rem; margin: clamp(1rem,6vh,4rem) auto; padding: clamp(1.2rem,4vw,3rem); background: var(--color-bg-secondary); border: 1px solid #526074; border-radius: 7px; }
	header span { font-size: .7rem; font-weight: 700; letter-spacing: .14em; color: #e0ba7c; }
	h1,h2 { font-family: var(--font-display); font-weight: 450; }
	h1 { line-height: 1.05; font-size: clamp(2.3rem,5vw,3.8rem); margin: .6rem 0 1.2rem; }
	h2 { font-size: 1.25rem; }
	.cue { max-width: 40rem; line-height: 1.6; }
	.controls { display: flex; flex-wrap: wrap; gap: .55rem; margin: 1.5rem 0 .6rem; }
	button { border: 1px solid #627083; border-radius: 4px; background: #354357; padding: .6rem 1rem; min-height: 44px; color: #fff; }
	button.listen { background: #944840; }
	button:disabled { opacity: .55; }
	[role=status] { min-height: 1.5rem; color: #bdc9d7; }
	details { border-top: 1px solid #48566a; margin-top: 1rem; padding-top: .8rem; }
	summary { cursor: pointer; padding: .35rem 0; }
	audio { width: 100%; }
	a { text-decoration: underline; font-size: .85rem; }
	.horn p { max-width: 38rem; margin: .6rem 0; }
</style>
