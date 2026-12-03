<script lang="ts">
 import type { GeneratedBacking } from '$lib/audio/backing-generation';
 import type { BackingStyle } from '$lib/types/instruments';
 import type { MusicianDecisionCard } from '$lib/musicality/musician-decisions';

 type Part = MusicianDecisionCard['instrument'];
 let { part, title, style, decision, generated, barIndex, ppq, location }: {
   part: Part; title: string; style: BackingStyle; decision?: MusicianDecisionCard;
   generated: GeneratedBacking | null; barIndex: number | null; ppq: number; location: string;
 } = $props();

 const live = $derived(!!decision && generated !== null && barIndex !== null);
 const plan = $derived(generated?.ensemblePlan?.bars.find(b => b.barIndex === barIndex));
 const bassFeel = $derived(generated?.ensembleDevelopment?.bassFeel?.find(b => b.barIndex === barIndex));
 const drumPhrase = $derived(generated?.ensembleDevelopment?.drumPhrases.find(b => b.barIndex === barIndex));
 const walkingStyle = $derived(style === 'swing' || style === 'straight');
 const styleName = $derived(style === 'bossa-nova' ? 'Bossa nova' : style.charAt(0).toUpperCase() + style.slice(1));
 const heading = $derived.by(() => {
   if (part === 'bass') {
     if (style === 'ballad') return 'Ballad two-feel';
     if (style === 'bossa-nova') return 'Bossa bass pulse';
     if (live && bassFeel) return bassFeel.feel === 'four' ? 'Walking in four' : 'Playing in two';
     return walkingStyle ? 'Two-feel & walking' : 'Bass pulse';
   }
   if (part === 'piano') {
     if (live && plan?.piano.texture) return plan.piano.texture === 'sparse' ? 'Sparse comping' : 'Steady comping';
     return 'Chordal accompaniment';
   }
   return styleName + ' timekeeping';
 });
 const orientation = $derived.by(() => {
   if (part === 'bass') {
     if (style === 'ballad') return 'Listen for two broad pulses on beats one and three.';
     if (style === 'bossa-nova') return 'Listen for the root and fifth; a pickup can lead into the next chord.';
     return 'Listen for two broad pulses under the head, then one note per beat as the solo walks.';
   }
   if (part === 'piano') return 'Listen for when the chord lands, how long it rings, and the space before the next one.';
   return 'Follow the recurring groove, then listen for a snare or kick answer over it.';
 });
 const overview = $derived.by(() => {
   if (part === 'bass') return style === 'ballad'
     ? 'The two-feel gives the bar its shape. A hold, a pickup, or a short trip through the chord can change the notes inside it.'
     : style === 'bossa-nova' ? 'The repeating bass rhythm anchors the bossa groove. Pitch and pickups can change as the harmony moves.'
     : 'In two, the main accents fall on one and three. In four, quarter notes carry the line toward the next chord. A transition into the solo can start the walk early.';
   if (part === 'piano') return 'The phrase plan sets a role and limits how often the piano can enter. Each chord attack has its own timing, voicing, and duration.';
   return 'Timekeeping carries the beat. Short comments and fills can answer another player or set up an arrival while that beat continues.';
 });
 const phraseAim = $derived(plan ? ({
   support: 'Support the melody', leave_space: 'Leave room in the phrase', build: 'Build the phrase',
   release: 'Ease back', answer: 'Make room for an answer', mark_form: 'Mark the change of section'
 })[plan.phraseIntent] : '');
 const basis = $derived.by(() => {
   if (!live) return '';
   if (part === 'bass' && walkingStyle && bassFeel) return ({
     head_support:'Two broad pulses leave room for the head.',
     solo_walk:'Quarter notes carry the solo forward.',
     transition_walk:'The walk begins before the solo arrives.',
     ending_release:'The line eases back into two for the ending.'
   })[bassFeel.reason];
   if (part === 'piano' && plan) return 'Assigned role: ' + (decision?.role ?? 'Accompaniment') + '.';
   if (part === 'drums' && drumPhrase?.ride.voice) return 'Planned timekeeping voice: ' + ({'ride':'ride cymbal','ride-bell':'ride bell',hihat:'hi-hat'})[drumPhrase.ride.voice] + '.';
   return '';
 });

 const pitches = ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'];
 const pitch = (n: number) => pitches[(n % 12 + 12) % 12] + (Math.floor(n / 12) - 1);
 function beat(abs: number) {
   const offset = ((abs % 4) + 4) % 4;
   const number = Math.floor(offset) + 1;
   const fraction = offset - Math.floor(offset);
   if (Math.abs(fraction - 0.5) < .01) return number + ' &';
   return String(Number((offset + 1).toFixed(2)));
 }
 const attacks = $derived.by(() => {
   if (!generated || barIndex === null) return [];
   const from = barIndex * 4 * ppq;
   const onBar = (e: { time: string }) => { const t = parseInt(e.time, 10); return t >= from && t < from + 4 * ppq; };
   if (part === 'bass') return generated.bassEvents.filter(onBar).map(e => ({beat:beat(e.absBeat),sound:pitch(e.midi)}));
   if (part === 'piano') return generated.compEvents.filter(onBar).map(e => ({beat:beat(e.absBeat),sound:e.notes.map(pitch).join(' · ')}));
   return generated.drumEvents.filter(onBar).map(e => ({beat:beat(e.absBeat),sound:e.drum.replaceAll('-',' ') + (e.role === 'commentary' ? ' · comment' : '')}));
 });
</script>

<article data-testid={'musician-' + part}>
 <header><span class={'dot '+part}></span><h2>{title}</h2><span class="feel">{heading}</span></header>
 {#if live && decision}
   <h3>{decision.action}</h3>
   <p>{decision.detail}</p>
 {:else}<p>{orientation}</p>{/if}
 <details>
   <summary>{live ? location + ' · scheduled events' : 'How the part works'}</summary>
   {#if live}
     {#if basis}<p>{basis}</p>{/if}
     {#if phraseAim}<p>Phrase aim · {phraseAim}</p>{/if}
     {#if attacks.length}<ul>{#each attacks as e}<li><span>Beat {e.beat}</span><b>{e.sound}</b></li>{/each}</ul>
     {:else}<p>No new attack in this bar.</p>{/if}
   {:else}<p>{overview}</p>{/if}
 </details>
</article>

<style>
 article{border-bottom:1px solid #334152;padding:12px 0 11px}article:last-child{border-bottom:0}
 header{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap}.dot{width:7px;height:7px;align-self:center;border-radius:50%;background:#83a8bb}.dot.piano{background:#d7b277}.dot.drums{background:#93ae99}
 h2{margin:0;font:600 14px/1.35 system-ui,sans-serif;color:#f4f0e7}.feel{margin-left:auto;font:500 11px/1.4 system-ui,sans-serif;color:#d7c7a7}
 h3,p{margin:5px 0 0;font:400 13px/1.45 system-ui,sans-serif;color:#becbd6}h3{font-weight:600;color:#eae5d9}
 details{margin-top:5px}summary{width:fit-content;cursor:pointer;font:500 11px/1.5 system-ui,sans-serif;color:#aabccc}summary:focus-visible{outline:2px solid #d9b67e;outline-offset:2px}
 details p{font-size:12px}ul{margin:6px 0 0;padding:0;list-style:none}li{display:grid;grid-template-columns:49px 1fr;gap:6px;padding:2px 0;font:400 11px/1.45 system-ui,sans-serif;color:#a4b1c1;font-variant-numeric:tabular-nums}li b{font-weight:500;color:#e0ded6}
</style>
