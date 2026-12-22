<script lang="ts">
	import TempoDial from '$lib/components/console/TempoDial.svelte';
	import RockerSwitch from '$lib/components/console/RockerSwitch.svelte';
	import { onDestroy, onMount, untrack } from 'svelte';
	import type { Tune } from '$lib/types/tune';
	import type { BackingStyle } from '$lib/types/instruments';
	import EditorIcon from '$lib/components/step-entry/EditorIcon.svelte';
	import { TunePlayer } from '$lib/state/tune-player.svelte';
	import { tuneBackingStyle } from '$lib/tunes/backing-style';
	import { BACKING_STYLE_NAMES } from '$lib/audio/backing-styles';
	const localPlayer = new TunePlayer(undefined, () => tune.style);
	localPlayer.melody = true; // Audition newly entered notes in the editor preview.
	let { tune, player = localPlayer, style, compact = false, onsettings }: {
		tune: Tune; player?: TunePlayer; style?: BackingStyle; compact?: boolean; onsettings?: () => void;
	} = $props();
	const effectiveStyle = $derived(style ?? tuneBackingStyle(tune));
	/** Stop both queued and active playback from the parent’s keyboard/navigation handlers. */
	export function stop(): void { player.stop(); }
	/** Use the same production engine for buttons and the space shortcut. */
	export async function togglePlay(): Promise<void> { await player.toggle(tune, effectiveStyle, compact ? undefined : player.soloChoruses); }
	// Both callers derive a new tune on edits/transposition; track that reference.
	$effect(() => { tune; effectiveStyle; untrack(() => player.stop()); });
	onMount(() => { if (!compact) { player.restoreSoloChoruses(); player.restorePlaybackPreferences(); } });
	onDestroy(() => { player.stop(); localPlayer.dispose(); });
</script>

<div class="td-transport" class:td-desk-transport={!compact} aria-label="Tune playback">
	<button class="le-button le-play" class:td-playing={player.playing} onclick={togglePlay} aria-label={player.starting ? 'Cancel loading playback' : player.playing ? 'Stop' : 'Play tune'}><EditorIcon name={player.busy ? 'stop' : 'play'} size={16} />{player.starting ? 'Loading…' : player.playing ? 'Stop' : 'Play tune'}<kbd>space</kbd></button>
	{#if compact}
		<div class="le-tempo"><TempoDial editable value={player.tempo} onchange={bpm => player.setTempo(bpm)} /></div>
		<label>Loop <RockerSwitch compact label="Loop" checked={player.loop} onChange={on => player.loop = on} /></label>
	{:else}
		<div class="td-play-summary"><strong>{player.backing ? `${BACKING_STYLE_NAMES[effectiveStyle]} backing` : 'Backing off'}</strong><span>{player.tempo} BPM · Melody {player.melody ? 'on' : 'off'}</span></div>
		{#if onsettings}<button class="td-open-settings le-button le-quiet" onclick={onsettings}>Settings</button>{/if}
	{/if}
</div>
{#if compact}
	<div class="te-band" role="group" aria-label={`${BACKING_STYLE_NAMES[effectiveStyle]} accompaniment`}>
		<span class="studio-label">{BACKING_STYLE_NAMES[effectiveStyle]}</span>
		<label>Melody <RockerSwitch compact label="Melody" checked={player.melody} onChange={on => { player.stop(); player.melody = on; }} /></label>
		<label>Swing <RockerSwitch compact label="Swing" checked={player.swingFor(effectiveStyle) > 0.5} disabled={player.busy || player.backing} onChange={() => player.toggleFeel(effectiveStyle)} /></label>
		<label>Metronome <RockerSwitch compact label="Metronome" checked={player.metronome} onChange={on => { player.stop(); player.metronome = on; }} /></label>
		<label>Backing track <RockerSwitch compact label="Backing track" checked={player.backing} onChange={on => { player.stop(); player.backing = on; }} /></label>
	</div>
{/if}
{#if player.error}<p class="td-playback-error" role="status">{player.error}</p>{/if}
