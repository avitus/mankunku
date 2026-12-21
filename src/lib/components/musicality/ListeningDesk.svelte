<script lang="ts">
 import { CURRENT_MUSICALITY_RELEASE } from '$lib/musicality/release';
 import ListeningScore from './ListeningScore.svelte';
 import ListeningArc from './ListeningArc.svelte';
 import ListeningMixer from './ListeningMixer.svelte';
 import PlayerPart from './PlayerPart.svelte';
 import { LISTENING_TUNES, type ListeningTuneSession } from '$lib/musicality/listening-tunes';
 import { LISTENING_SCENARIOS } from '$lib/musicality/listening-scenarios';
 import type { ListeningCue } from '$lib/musicality/listening-cues';
 import type { ListeningSnapshot } from '$lib/musicality/listening-player';
 import type { MusicianDecisionCard } from '$lib/musicality/musician-decisions';
 import type { BackingMixLevels } from '$lib/audio/backing-mix';
 import type { BackingStyle } from '$lib/types/instruments';

 interface Props {
   basicPanel?: import('svelte').Snippet;
   guidePanel?: import('svelte').Snippet;
   trialPanel?: import('svelte').Snippet;
   shownSession: ListeningTuneSession | null;
   tuneId: string;
   preview?: {id: string; title: string};
   shownBookEntries: {id: string; title: string}[];
   changeTune: (id: string) => void;
   guideLoaded: boolean;
   loadGuide: () => void;
   play: () => void;
   stop: () => void;
   busy: boolean;
   unavailable: string | null;
   snapshot: ListeningSnapshot;
   displayBarIndex: number | null;
   cues: readonly ListeningCue[];
   energySeed: number;
   decisions: MusicianDecisionCard[];
   style: BackingStyle;
   location: string;
   keyboardLabel: 'Piano' | 'Organ';
   sax?: {gain:number; change:(gain:number)=>void};
   monitorMix: BackingMixLevels;
   changeMix: (mix: BackingMixLevels) => void;
 }
 let { basicPanel, guidePanel, trialPanel, shownSession, tuneId, preview, shownBookEntries, changeTune, guideLoaded, loadGuide, play, stop,
   busy, unavailable, snapshot, displayBarIndex, cues, energySeed, decisions, style, location,
   keyboardLabel, sax, monitorMix, changeMix }: Props = $props();
 const instruments = ['bass','piano','drums'] as const;
</script>

<header class="session-heading">
  <div class="tune-title">
    <span class="eyebrow" data-testid="musicality-release">Musicality {CURRENT_MUSICALITY_RELEASE.version}</span>
    <div class="tune-picker">
      <h1>{shownSession?.tune.title ?? 'Choose a tune'}</h1>
      <span class="choose-tune">Choose tune</span>
      <svg aria-hidden="true" width="12" height="8" viewBox="0 0 12 8"><path d="m1 1 5 5 5-5" stroke="currentColor" fill="none" stroke-width="1.5"/></svg>
      <select aria-label="Choose a tune" data-testid="listening-tune" value={tuneId} onchange={(event) => changeTune(event.currentTarget.value)} disabled={busy}>
        {#if preview}<optgroup label="Local preview"><option value={preview.id}>{preview.title}</option></optgroup>{/if}
        <optgroup label="Built-in">{#each LISTENING_TUNES as tune}<option value={tune.id}>{tune.title}</option>{/each}</optgroup>
        <optgroup label="Test scenarios">{#each LISTENING_SCENARIOS as entry}<option value={entry.tune.id}>{entry.tune.title}</option>{/each}</optgroup>
        {#if shownBookEntries.length}<optgroup label="Your tune book">{#each shownBookEntries as tune}<option value={tune.id}>{tune.title}</option>{/each}</optgroup>{/if}
      </select>
    </div>
  </div>
  <div class="actions">
    <button class="guide" data-testid="listening-latest-guide" onclick={loadGuide} disabled={busy || guideLoaded}>
      {guideLoaded ? '✓ Guide loaded' : 'Load latest guide'}
    </button>
    {#if !trialPanel}
      {#if busy}
        <button class="play" data-testid="listening-stop" onclick={stop}>■ Stop</button>
      {:else}
        <button class="play" data-testid="listening-play" onclick={play} disabled={!!unavailable}>{snapshot.generated ? '↻ Replay' : '▶ Listen'}</button>
      {/if}
    {/if}
  </div>
</header>
{#if snapshot.error}<p class="alert" role="alert">{snapshot.error}</p>{/if}
{#if unavailable}<p class="alert" role="status">{unavailable}</p>{/if}
{#if guidePanel}{@render guidePanel()}{/if}
{#if trialPanel}{@render trialPanel()}{/if}
<div class="workspace" data-start-audio-time={snapshot.startAudioTime} data-playback-status={snapshot.status}>
  <div class="score">
    {#if shownSession}<ListeningScore session={shownSession} barIndex={displayBarIndex} {cues} compactHeading />{/if}
  </div>
  <aside aria-label="Band">
    {#if basicPanel}
      {@render basicPanel()}
    {:else}
    {#if shownSession}<ListeningArc seed={snapshot.params?.performanceEnergySeed ?? energySeed} form={shownSession.phrase.performanceForm} orchestration="coordinated" barIndex={displayBarIndex} />{/if}
    <section class="players" aria-label="Rhythm section">
      {#each instruments as name}
        {@const decision = decisions.find(d => d.instrument === name)}
        <PlayerPart part={name} title={name === 'piano' ? keyboardLabel : name === 'bass' ? 'Bass' : 'Drums'}
          {style} {decision} generated={trialPanel ? null : snapshot.generated} barIndex={displayBarIndex}
          ppq={snapshot.ppq} {location} />
      {/each}
    </section>
    {/if}
    <ListeningMixer {keyboardLabel} {sax} mix={monitorMix} onchange={changeMix} disabled={snapshot.status === 'loading'} signal={snapshot.outputSignal} playing={snapshot.status === 'playing'} dark compact minimal />
  </aside>
</div>

<style>
 .session-heading{display:flex;align-items:center;justify-content:space-between;gap:18px;padding-bottom:15px}
 .tune-title,.score,aside{min-width:0}
 .eyebrow{font:600 10px/1.3 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.12em;color:#cfad78}
 .tune-picker{display:flex;align-items:center;gap:10px;position:relative;width:fit-content;max-width:100%;color:#a3b2c0}
 h1{font:400 clamp(23px,2.6vw,34px)/1.17 var(--font-display);letter-spacing:-.035em;color:#f3eee5;margin:2px 0 0}
 .choose-tune{white-space:nowrap;font:500 12px system-ui,sans-serif;color:#d9b67e}
 .tune-picker svg{flex-shrink:0;color:#d9b67e;margin-left:-5px}
 .tune-picker select{position:absolute;inset:0;width:100%;opacity:0;cursor:pointer;color-scheme:dark}
 .tune-picker:focus-within,button:focus-visible{outline:2px solid #d8b574;outline-offset:3px}
 .actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
 button{min-height:40px;padding:7px 15px;border:1px solid transparent;border-radius:5px;font:600 13px/1.2 system-ui,sans-serif;cursor:pointer}
 button:disabled{opacity:.62;cursor:default}
 .guide{border-color:#495a6b;color:#e8e5dc;background:#192637}
 .guide:hover:enabled{background:#26364a}
 .play{background:#d9b67e;color:#142130;min-width:94px}
 .play:hover:enabled{background:#e4c597}
 .workspace{display:grid;grid-template-columns:minmax(0,1fr) clamp(260px,27%,365px);align-items:start;gap:clamp(16px,2.5vw,36px)}
 .score :global(.listening-score){padding:0 6px 5px;border-radius:6px;border-color:#39495b}
 aside :global(.listening-arc){margin:0;padding:4px 0 12px;border-top:0}
 aside :global(.listening-arc figcaption span:first-child),aside :global(.mixer h3){font:600 14px/1.4 system-ui,sans-serif;letter-spacing:0;color:#efece5;text-transform:none}
 aside :global(.curve){height:64px}aside :global(.planned){stroke:#d9b67e}
 aside :global(.passes){font-size:10px}
 .players{padding:3px 0 9px}
 aside :global(.mixer){margin:5px 0 0;padding:13px 0 0;border-bottom:0}
 .alert{font-size:13px;color:#e5ae95;margin:0 0 12px}
 @media(max-width:760px){.workspace{grid-template-columns:minmax(0,1fr);gap:20px}.score{max-height:66vh;overflow-y:auto}.session-heading{flex-wrap:wrap;gap:9px;padding-bottom:12px}.actions{gap:6px}button{min-height:38px}.players{padding-bottom:12px}}
</style>
