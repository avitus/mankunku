<script lang="ts">
 import {onMount,onDestroy,untrack} from 'svelte';
 import StudioPage from '$lib/components/console/StudioPage.svelte';
 import NotationDisplay from '$lib/components/notation/NotationDisplay.svelte';
 import {abcjsLoader} from '$lib/notation/abcjs-loader';
 import {settings,getInstrument,getEffectiveHighestNote} from '$lib/state/settings.svelte';
 import {createLickAudition} from '$lib/state/lick-audition.svelte';
 import {leadSheetTuneFor,leadSheetAbcOptions} from '$lib/music/lead-sheet';
 import {BROWSER_PROGRESSIONS,searchProgression} from '$lib/lickbrowser/progressions';
 import type {ChordProgressionType} from '$lib/types/lick-practice';
 import {excerptPhrases} from '$lib/lickbrowser/phrase';
 import type {Phrase} from '$lib/types/music';
 import {page} from '$app/state';
 import {getUserLicksLocal,initUserLicksFromCloud} from '$lib/persistence/user-licks';
 import {whenHydrated} from '$lib/state/hydration';
 import {excerptReference,stealExcerpt} from '$lib/lickbrowser/steal';
 import type {Solo,Excerpt} from '$lib/lickbrowser/types';
 let corpus: Solo[]=$state.raw([]),results: Excerpt[]=$state.raw([]);
 let progression: ChordProgressionType=$state('ii-V-I-major-long');
 let waitingForNotation = $state(false);
 let artist=$state(''),error=$state(''),loading=$state(true),limit=$state(10),speed=$state(1);
 const audition=createLickAudition();
 const artists=$derived([...new Set(corpus.map(s=>s.performer))].sort());
 const displayed=$derived(results.slice(0,limit).map(r=>({r,...excerptPhrases(r,getInstrument(),getEffectiveHighestNote())})));
 $effect(()=>{void settings.instrumentId;void getEffectiveHighestNote();void speed;untrack(()=>audition.stop());});
 let personalLicks: Phrase[]=$state([]);
 /** Adding a lick checks the local book for an earlier copy, so it waits until that
  * book has been checked against the account's cloud licks (CodeRabbit on #306). */
 let licksReady=$state(false);
 /** The cloud read failed: Adding stays paused, since a copy saved on another
  * device may be missing here, until a retry succeeds. */
 let licksSyncFailed=$state(false);
 let live=true;
 /** After the layout's hydration settles, reconcile the book with the cloud
  * once more (as /licks does) and learn whether the read succeeded: the
  * layout swallows a failed read, which would leave the duplicate check blind to a
  * cloud-only copy. Anonymous players have no cloud and are ready at once. */
 async function checkPersonalLicks(): Promise<void> {
  licksReady=false;licksSyncFailed=false;
  await whenHydrated();
  const supabase=page.data?.supabase,session=page.data?.session;
  const ok=supabase&&session?await initUserLicksFromCloud(supabase):true;
  if(!live)return;
  personalLicks=getUserLicksLocal();
  licksReady=ok;licksSyncFailed=!ok;
 }
 let added = $state('');
 function addToLibrary(score: Phrase, excerpt: Excerpt) {
  if (!licksReady) return;
  error = '';
  added = '';
  try {
   stealExcerpt(score, excerpt);
   personalLicks = getUserLicksLocal();
   added = 'Added to My Licks.';
  } catch (e) {
   error = e instanceof Error ? e.message : 'The lick could not be saved. Please try again.';
  }
 }
 /** Searches the corpus for the chosen progression and artist, resetting the page size. */
 function run(){audition.stop();added='';error='';limit=10;try{results=searchProgression(corpus,progression,{artist,transpose:true});}catch(e){results=[];error=e instanceof Error?e.message:'Search failed.';}}
 onMount(() => {
  personalLicks = getUserLicksLocal();
  void checkPersonalLicks();
  const controller = new AbortController();
  const collection = fetch('/data/weimar-licks.json', { signal: controller.signal }).then(response => {
   if (!response.ok) throw Error('The Weimar collection could not load. Reload to try again.');
   return response.json() as Promise<Solo[]>;
  });
  // A ready engraver gives each card its actual height on first paint. If the
  // import fails, NotationDisplay owns the retry and the collection remains usable.
  const notation = abcjsLoader.load().catch(() => {});
  let gate: ReturnType<typeof setTimeout> | undefined;
  collection.then(async solos => {
   if (controller.signal.aborted) return;
   waitingForNotation = true;
   await Promise.race([notation, new Promise<void>(resolve => { gate = setTimeout(resolve, 2500); })]);
   clearTimeout(gate);
   waitingForNotation = false;
   if (controller.signal.aborted) return;
   corpus = solos;
   run();
  }).catch(e => {
   if (!controller.signal.aborted) error = e.message;
  }).finally(() => {
   if (!controller.signal.aborted) loading = false;
  });
  return () => { live = false; clearTimeout(gate); controller.abort(); };
 });
 onDestroy(()=>audition.dispose());
</script>
<svelte:head><title>Lick Browser — Mankunku</title></svelte:head>
<StudioPage title="Lick browser" context="Find solo excerpts by progression and artist.">
 <section class="studio-panel filters" aria-label="Search excerpts">
  <div><label for="progression">Progression</label>
   <select id="progression" value={progression} onchange={(event) => {
    progression = event.currentTarget.value as ChordProgressionType;
    run();
   }}>
    {#each BROWSER_PROGRESSIONS as item}<option value={item.type}>{item.name}</option>{/each}
   </select>
  </div>
  <div><label for="artist">Artist</label>
   <select id="artist" value={artist} onchange={(event) => {
    artist = event.currentTarget.value;
    run();
   }}>
    <option value="">All artists</option>
    {#each artists as name}<option>{name}</option>{/each}
   </select>
  </div>
  <div><label for="speed">Playback speed</label>
   <select id="speed" bind:value={speed}><option value={1}>Original</option><option value={0.75}>75%</option><option value={0.5}>50%</option></select>
  </div>
  <a href="/settings">{getInstrument().name} <span aria-hidden="true">↗</span></a>
 </section>
 {#if error || audition.state.error}<p role="alert">{error || audition.state.error}</p>{/if}
 {#if licksSyncFailed}<p role="alert">Could not check your account for duplicates. Adding licks is paused. <button type="button" onclick={()=>void checkPersonalLicks()}>Try again</button></p>{/if}
 <span class="sr-only" role="status">{added}</span>
 <p role="status" data-waiting-for-notation={waitingForNotation}>{loading?'Loading collection…':results.length===1?'1 matching excerpt':`${results.length} matching excerpts`}</p>
 {#each displayed as {r,score,performance} (r.id)}
  {@const copy = personalLicks.find(lick => lick.tags.includes(excerptReference(r)))}
  <article class="studio-panel">
   <h2>{r.performer} — {r.title}</h2>
   <p>Bar {r.bar}, beat {r.beat} · {Math.round(r.tempo)} BPM · <span class="lick-reference" title="Weimar solo ID and starting chord-change index">WJD {r.id}</span></p>
   <NotationDisplay tune={leadSheetTuneFor(score,Infinity).tune} tuneOptions={{...leadSheetAbcOptions(score,4),omitMasthead:true}} instrument={getInstrument()} variant="practice" frameless staffWidth={750}/>
   <div class="actions">
    <button class="studio-action" onclick={() => audition.play(performance, {tempo:r.tempo*speed,swing:0.5,performed:true})}>
     {audition.state.playingId === performance.id ? 'Stop' : 'Listen'}
    </button>
    <button disabled={!licksReady || !!copy} onclick={() => addToLibrary(score,r)}>{copy ? 'In My Licks' : 'Add to My Licks'}</button>
    {#if copy}<a href="/licks/{copy.id}">View lick</a>{/if}
   </div>
  </article>
 {/each}
 {#if !loading&&!error&&!results.length}<p>No matching phrases. Try another progression or all artists.</p>{/if}
 {#if results.length>limit}<button onclick={()=>limit+=10}>Show more</button>{/if}
 <footer>Transcriptions: <a href="https://jazzomat.hfm-weimar.de/">Weimar Jazz Database</a>, release 2.1. Pfleiderer et al., Inside the Jazzomat (2017). <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a> / DbCL 1.0. Written rhythms are inferred; playback retains performed timing.</footer>
</StudioPage>
<style>
 .filters, .actions { display:flex; align-items:flex-end; flex-wrap:wrap; gap:16px; }
 .filters, article { margin:20px 0; }
 .filters > div { display:grid; gap:8px; flex:1 1 170px; min-width:0; }
 label { color:var(--studio-muted); font-size:13px; }
 select, button:not(.studio-action) { padding:10px 14px; border:1px solid var(--studio-border); border-radius:5px; min-height:44px; background:var(--studio-well); color:var(--studio-text); }
 select { width:100%; min-width:0; }
 button:disabled { opacity:.65; }
 .actions { align-items:center; gap:10px; margin-top:16px; }
 p, footer { font-size:13px; color:var(--studio-muted); margin:6px 0 16px; }
 .lick-reference { white-space:nowrap; user-select:all; }
 h2 { font:500 24px/1.3 var(--font-display); overflow-wrap:anywhere; }
 footer { margin:32px 0; }
 a { text-decoration:underline; text-underline-offset:3px; color:var(--color-brass-soft); }
 .filters a { line-height:44px; }
</style>
