<script lang="ts">
 import { tick, untrack } from 'svelte';
 import { afterNavigate } from '$app/navigation';
 import SeoHead from '$lib/components/seo/SeoHead.svelte';
 import MusicalityLedger from '$lib/components/musicality/MusicalityLedger.svelte';
 import ListeningStudio from '$lib/components/musicality/ListeningStudio.svelte';
 import MotifExchange from '$lib/components/musicality/MotifExchange.svelte';
 import SoloistExample from '$lib/components/musicality/SoloistExample.svelte';
 import { listeningGuides, type ListeningExample } from '$lib/musicality/listening-cues';
 import type { PageData } from './$types';
 let { data }: { data: PageData } = $props();
 let view = $state<'listen' | 'specification' | 'studio' | 'soloist-comparison' | 'exchange'>(untrack(() => data.detailedStudio) ? 'studio' : 'listen');

 let initialGuide = $state<ListeningExample>();
 async function reveal(hash: string) {
  const guide = hash === '#soloist-example' ? 'synthetic-sax' : hash.startsWith('#guide-') ? hash.slice(7) : '';
  initialGuide = Object.hasOwn(listeningGuides, guide) ? guide as ListeningExample : undefined;
  const requirement = data.requirements.some(entry => '#' + entry.id === hash.toUpperCase());
  const next = hash === '#specification' || hash === '#original-spec' || requirement
   ? 'specification' : hash === '#four-note-exchange' ? 'exchange' : hash === '#soloist-comparison' ? 'soloist-comparison' : (hash === '#studio' || (!hash && data.detailedStudio)) ? 'studio' : 'listen';
  if (next === view) return;
  view = next;
  if (hash === '#specification' || hash === '#listen' || hash === '#studio') {
   await tick();
   document.getElementById(next)?.focus();
  }
 }
 afterNavigate(({ to }) => { if (to) void reveal(to.url.hash); });
</script>
<svelte:window onhashchange={(event) => reveal(new URL(event.newURL).hash)} />
<SeoHead title="Musicality — Mankunku" description="Listen to complete tunes and follow the bass, piano and drums. Explore the rhythm section’s living specification." />
<div class="musicality" class:compact={view === 'listen'}>
 {#if view === 'specification'}
  <h1 id="specification" tabindex="-1">Musicality</h1>
  <MusicalityLedger {data} />
 {:else if view === 'exchange'}
  {#key data.user?.id}<MotifExchange />{/key}
 {:else if view === 'soloist-comparison'}
  {#key data.user?.id}<SoloistExample />{/key}
 {:else}
  <a class="exchange-link" href="#four-note-exchange">Mankunku Blues · Play the four-note exchange →</a>
  <div id={view} tabindex="-1">
   {#key initialGuide}<ListeningStudio buildVersion={data.buildVersion} detailed={view === 'studio'} {initialGuide} />{/key}
  </div>
 {/if}
 <nav class="view-links" aria-label="Musicality views">
  {#if view === 'studio'}<a href="#soloist-comparison">Compare recorded solo mixes</a>{/if}
  {#if view !== 'listen'}<a href="#listen">Back to listening</a>{/if}
  {#if view !== 'specification'}<a href="#specification">Specification</a>{/if}
  {#if view === 'specification'}<a href="?view=studio#studio">Detailed listening tools</a>{/if}
  {#if view === 'studio'}<a href="/diagnostics/backing-mixer">Advanced listening lab ↗</a>{/if}
 </nav>
</div>

<style>
 .musicality {
  --color-bg: #111b2b; --color-bg-secondary: #1d293a; --color-bg-tertiary: #46566b;
  --color-text: #f3eee5; --color-text-secondary: #9aaabc; --color-brass: #d5ad6c;
  max-width: 1500px; margin: 0 auto; padding: 1.5rem 2.5rem 3rem;
  color: var(--color-text); background: var(--color-bg); min-height: calc(100vh - 4rem);
 }
 .compact { padding: 16px clamp(16px, 2.8vw, 40px) 20px; }
 h1 { font: 400 2rem var(--font-display); margin: 1rem 0; }
 .exchange-link { display: inline-block; color: #e2c18a; padding: .55rem 0; text-decoration: underline; }
 .view-links { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 1rem; margin-top: 1rem; }
 .view-links a { display: inline-flex; align-items: center; min-height: 32px; color: #afbdcb; font-size: .75rem; text-decoration: underline; text-underline-offset: .2em; }
 .view-links a:hover { color: #e2c18a; }
 .view-links a:focus-visible { outline: 2px solid #d5ad6c; outline-offset: 3px; }
 @media(max-width:760px) { .musicality { padding: 1.25rem 1rem 2rem; } .compact { padding: 10px 12px 18px; } }
</style>
