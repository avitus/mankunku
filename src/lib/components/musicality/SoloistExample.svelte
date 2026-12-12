<script lang="ts">
	import { mixAudio } from '$lib/audio/media-playback';
	import { onDestroy } from 'svelte';
	import { midiToNoteName } from '$lib/music/intervals';
	import example from '$lib/musicality/soloist-example.json';

	const versions = {
		neutral: 'Solo cues withheld',
		responsive: 'Isolated sax cues',
		'with-schedule': 'Sax cues with backing filter'
	} as const;
	type Version = keyof typeof versions;
	const versionIds = Object.keys(versions) as Version[];
	const chords = ['Dm7', 'G7', 'Cmaj7', 'A7♭9'];
	const barSeconds = example.beatsPerBar * 60 / example.tempo;
	const barCount = example.isolated.length;
	let version = $state<Version>('responsive');
	let audio = $state<HTMLAudioElement>();
	let seconds = $state(0);
	let pendingSeek = $state<number | null>(0);
	let barIndex = $derived(Math.min(barCount - 1, Math.floor(seconds / barSeconds)));
	let events = $derived(example.events[version][barIndex]);
	let observation = $derived(version === 'with-schedule' ? example.withSchedule[barIndex] : example.isolated[barIndex]);
	let source = $derived(version === 'responsive' ? example.receipts.find(row => row.target === barIndex + 1) : undefined);
	let target = $derived(version === 'responsive' ? example.receipts.find(row => row.source === barIndex + 1) : undefined);
	let note = $state('');
	let marks = $state<{ version: Version; barIndex: number; elapsedBeats: number; note: string }[]>([]);
	const reasons: Record<string, string> = {
		backing_ambiguity: 'The detected sound overlaps the backing schedule.',
		missing_frames: 'There were too few reliable frames.',
		observed_activity: 'The listener detected playing.',
		observed_rest: 'The listener detected a rest.'
	};

	onDestroy(() => audio?.pause());

	function switchVersion(next: Version) {
		if (next === version) return;
		audio?.pause();
		pendingSeek = audio && audio.readyState >= 1 ? audio.currentTime : seconds;
		seconds = pendingSeek;
		version = next;
	}
	function seek(bar: number) {
		seconds = bar * barSeconds;
		if (audio && audio.readyState >= 1) audio.currentTime = seconds;
		else pendingSeek = seconds;
	}
	function mark() {
		const time = audio?.currentTime ?? seconds;
		marks = [...marks, { version, barIndex: Math.min(barCount - 1, Math.floor(time / barSeconds)),
			elapsedBeats: Math.min(barCount * example.beatsPerBar, time * example.tempo / 60), note: note.trim() }];
		note = '';
	}
	function exportMarks() {
		const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, example, marks }, null, 2)], { type: 'application/json' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = 'musicality-synthetic-sax-1.json';
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
</script>

<section id="soloist-comparison" aria-labelledby="soloist-title">
	<h1 id="soloist-title">Listening to the soloist</h1>
	<p>One 12-bar synthetic sax solo, three recorded mixes. Listen through the run in bars 2–3, then hear how much space the band gives it in bars 4–5.</p>
	<div class="settings">
		<label>Band input
			<select value={version} onchange={event => switchVersion(event.currentTarget.value as Version)}>
				{#each versionIds as id}<option value={id}>{versions[id]}</option>{/each}
			</select>
		</label>
		<label>Review bar
			<select value={barIndex} onchange={event => seek(Number(event.currentTarget.value))}>
				{#each example.isolated as _, i}<option value={i}>Bar {i + 1} · {chords[i % chords.length]}</option>{/each}
			</select>
		</label>
	</div>
	{#key version}
		<audio use:mixAudio bind:this={audio} controls preload="metadata" aria-label={versions[version]}
			src={'/musicality/soloist-v1/' + version + '.mp3'}
			onloadedmetadata={event => {
				event.currentTarget.currentTime = pendingSeek ?? 0;
				pendingSeek = null;
			}}
			ontimeupdate={event => { if (pendingSeek === null) seconds = event.currentTarget.currentTime; }}
		></audio>
	{/key}
	<h2>Bar {barIndex + 1} · {chords[barIndex % chords.length]}</h2>
	{#if version === 'neutral'}
		<p>The band played this version with solo cues withheld.</p>
	{:else}
		<p><strong>Sax observation · {observation.status}</strong> {reasons[observation.reason]} The listener counted {observation.attacks} attacks in this bar.{#if observation.register !== null} Its register centered on concert {midiToNoteName(Math.round(observation.register))}.{/if}</p>
	{/if}
	{#if source}
		<p>The band received the cue from bar {source.source} at {source.receivedSeconds.toFixed(3)} seconds for use in bar {source.target}.</p>
		<button onclick={() => source && seek(source.source - 1)}>Go to sax cue · bar {source.source}</button>
	{/if}
	{#if target}
		<button onclick={() => target && seek(target.target - 1)}>Go to band decision · bar {target.target}</button>
	{/if}
	<p><strong>Band events</strong> · {events.piano} piano attacks · {events.bass} bass attacks · {events.timekeeping} drum timekeeping strokes · {events.commentary} drum commentary strokes.</p>
	<form onsubmit={event => { event.preventDefault(); mark(); }}>
		<label>Listening note <input bind:value={note} maxlength="500" placeholder="What did you hear?" /></label>
		<button disabled={!audio || pendingSeek !== null}>Mark moment</button>
	</form>
	{#if marks.length}
		<ol>{#each marks as item}<li>Bar {item.barIndex + 1} · {versions[item.version]}{item.note ? ' — ' + item.note : ''}</li>{/each}</ol>
		<button onclick={exportMarks}>Export marks and example evidence</button>
		<p class="small">Export to keep these marks before leaving the example.</p>
	{/if}
	<p class="small"><a href="/docs/musicality/soloist-responsiveness">Soloist responsiveness specification ↗</a></p>
</section>

<style>
	section { max-width: 52rem; }
	h1, h2 { font-family: var(--font-display); font-weight: 400; }
	h1 { font-size: 2rem; } h2 { margin-top: 1.5rem; font-size: 1.45rem; }
	p, li { margin: .65rem 0; line-height: 1.55; }
	.settings, form { display: flex; flex-wrap: wrap; align-items: end; gap: .8rem; margin: 1rem 0; }
	label { display: grid; gap: .3rem; max-width: 100%; }
	select, input, button { padding: .5rem .65rem; border: 1px solid var(--color-bg-tertiary); border-radius: .25rem; background: var(--color-bg-secondary); color: var(--color-text); font: inherit; }
	button, select { cursor: pointer; } button:disabled { opacity: .55; }
	audio { display: block; width: 100%; margin: 1rem 0; }
	a, button { color: var(--color-brass); }
	.small { font-size: .85rem; }
</style>
