<script lang="ts">
 import { METER_LIMIT_DB } from '$lib/ui/mic-meter';
 import { gainToFader, faderToGain, gainLabel } from '$lib/audio/mixer-policy';
 import type { BackingMixLevels } from '$lib/audio/backing-mix';
 import type { BackingSignalSnapshot } from '$lib/audio/backing-signal-monitor';
 let { mix, onchange, sax, disabled = false, dark = false, compact = false, minimal = false, signal, playing = false, keyboardLabel = 'Piano' }: {
  sax?: { gain:number; change:(gain:number)=>void };
  mix: BackingMixLevels; onchange: (mix: BackingMixLevels) => void; disabled?: boolean; dark?: boolean; compact?: boolean; minimal?: boolean;
  signal?: BackingSignalSnapshot | null; playing?: boolean; keyboardLabel?: 'Piano' | 'Organ';
 } = $props();
 const instruments = $derived([{ key: 'bass', label: 'Bass' }, { key: 'comp', label: keyboardLabel }, { key: 'drums', label: 'Drums' }, { key: 'room', label: 'Room' }, ...(sax ? [{key:'sax', label:'Sax'} as const] : [])] as const);
 let remembered = $state({ bass: 1, comp: 1, drums: 1, room: 1, sax: 1 });
 const levels = $derived({...mix, sax:sax?.gain ?? 1});
 type Channel = keyof typeof remembered;
 /** Set one channel's linear gain: the sax through its own callback, any other channel by emitting the mix with that level replaced. */
 function setLevel(key:Channel, gain:number): void {
  if (key === 'sax') sax?.change(gain);
  else onchange({...mix,[key]:gain});
 }
 const outputDb = $derived(playing && signal?.master?.peak ? Math.max(-60,20*Math.log10(signal.master.peak)) : -60);
 /** Toggle silence while remembering the previous instrument balance. */
 function mute(key: Channel): void {
  if (levels[key] > 0) { remembered[key] = levels[key]; setLevel(key,0); }
  else setLevel(key,remembered[key]);
 }
</script>
<section class="mixer" class:dark aria-label="Listening mix" data-testid="listening-mixer">
 <div class="heading"><h3>{minimal ? 'Mixer' : 'Listening mix'}</h3>{#if !minimal}<span>0 dB = reference balance</span>{/if}</div>
 <div class="band-signal" data-limit={outputDb >= METER_LIMIT_DB} data-signal={outputDb > -60} role="meter" aria-label="Backing audio signal" aria-valuemin={-60} aria-valuemax={Math.max(0,outputDb)} aria-valuenow={outputDb}
  aria-valuetext={playing && !signal?.master ? 'Signal unavailable' : `${Math.round(outputDb)} dBFS`} title="Combined band after Backing volume, before listening Master">
  <span>Backing output</span><span>{playing && !signal?.master ? 'Unavailable' : `${Math.round(outputDb)} dBFS`}</span>
 </div>
 <div class="channels" class:with-sax={!!sax}>{#each instruments as instrument (instrument.key)}
  {@const level=signal?.[instrument.key]}
  {@const db=playing && levels[instrument.key]>0 && level?.peak ? Math.max(-60,Math.min(0,20*Math.log10(level.peak))) : -60}
  <div class="channel" class:muted={levels[instrument.key] === 0}>
   <label for={`mix-${instrument.key}`}>{instrument.label}</label>
   <div class="fader-pair"><div class="fader"><span class="unity" aria-hidden="true" style:bottom={`calc(8px + (100% - 16px) * ${gainToFader(1, 3)})`}></span><input id={`mix-${instrument.key}`} aria-label={`${instrument.label} volume`} aria-orientation="vertical" type="range" min="0" max="1" step="0.01" value={gainToFader(levels[instrument.key],3)} aria-valuetext={gainLabel(levels[instrument.key])} {disabled}
    oninput={event => setLevel(instrument.key, faderToGain(Number(event.currentTarget.value),3))} />
   </div>
   <div class="signal-meter" data-limit={db >= METER_LIMIT_DB} role="meter" aria-label={`${instrument.label} audio signal`} aria-valuemin={-60} aria-valuemax={0} aria-valuenow={db} aria-valuetext={playing && !level ? 'Signal unavailable' : `${Math.round(db)} dBFS`} title={instrument.key === 'sax' ? 'Virtual sax after Melody volume' : instrument.key === 'room' ? 'Reverb return before backing volume' : 'Instrument audio before backing volume'}>
    <span class="meter-cover" style:height={`${-db/60*100}%`}></span><span class="meter-segments"></span>
   </div></div>
   <output for={`mix-${instrument.key}`}>{gainLabel(levels[instrument.key])}</output>
   <button type="button" aria-label={`Mute ${instrument.label}`} aria-pressed={levels[instrument.key] === 0} {disabled} onclick={() => mute(instrument.key)}>{levels[instrument.key] === 0 ? 'Muted' : 'Mute'}</button>
  </div>
 {/each}</div>
 {#if !compact}<p>Hear each part clearly. The band keeps playing; only your listening balance changes.</p>{/if}
</section>
<style>
 .mixer{--ink:var(--color-text);--subtle:var(--color-text-secondary);--line:var(--color-bg-tertiary);--accent:var(--color-brass);padding:1rem 0;border-block:1px solid var(--line);color:var(--ink);margin-bottom:1.25rem}
 .dark{--ink:#dbe0e5;--subtle:#9aaabc;--line:#425267;--accent:#d5ad6c}
 .heading{display:flex;align-items:center;justify-content:space-between;gap:.5rem;margin-bottom:.65rem}.heading h3{margin:0;font-size:.7rem;font-weight:500}.heading span{font-size:.55rem;color:var(--subtle)}
 .band-signal{display:flex;justify-content:space-between;gap:.5rem;font-size:.65rem;color:var(--subtle);font-variant-numeric:tabular-nums;margin-bottom:.4rem}
 .channels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.5rem;padding:.4rem 0}
 .channels.with-sax{grid-template-columns:repeat(5,minmax(0,1fr));gap:2px}
 .with-sax .fader{width:30px}.with-sax .unity{width:29px}
 .with-sax button{min-width:0;width:100%;max-width:54px;padding-inline:1px}
 .channel{display:flex;flex-direction:column;align-items:center;gap:.55rem;font-size:.68rem;border-right:1px solid color-mix(in srgb,var(--line) 45%,transparent)}.channel:last-child{border-right:0}
 .channel label{font-weight:500;letter-spacing:.025em}.fader{position:relative;height:118px;width:44px;display:flex;justify-content:center}
 .fader-pair{display:flex;align-items:center;gap:5px}.signal-meter{position:relative;width:8px;height:118px;overflow:hidden;border-radius:2px;background:var(--color-meter-signal);box-shadow:0 0 0 1px var(--line)}
 .meter-cover{position:absolute;inset:0 0 auto;background:var(--color-meter-well)}.meter-segments{position:absolute;inset:0;background:repeating-linear-gradient(to top,transparent 0 4px,#101b2a88 4px 6px);pointer-events:none}
 /* The red cap is a full segment, even when the peak just reaches the threshold. */
 .signal-meter[data-limit="true"]::after {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: 4px;
  background: var(--color-meter-limit);
 }
 .band-signal[data-signal="true"] span:last-child { color: var(--color-meter-signal); }
 .band-signal[data-limit="true"] span:last-child { color: var(--color-meter-limit); font-weight: 700; }
 .unity{position:absolute;width:40px;height:1px;background:var(--subtle);opacity:.45;pointer-events:none}
 input{writing-mode:vertical-lr;direction:rtl;width:28px;height:118px;margin:0;accent-color:var(--accent);cursor:pointer;position:relative;z-index:1}output{font-size:.65rem;font-variant-numeric:tabular-nums;color:var(--subtle);min-width:3rem;text-align:center}
 button{border:1px solid var(--line);padding:.45rem .4rem;min-width:3.4rem;border-radius:3px;color:var(--subtle);font-size:.6rem;cursor:pointer}button[aria-pressed=true]{background:var(--accent);color:#172435;border-color:var(--accent)}
 input:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}button:disabled,input:disabled{opacity:.5;cursor:default}.muted label{color:var(--subtle)}
 p{font-size:.6rem;line-height:1.6;margin:.65rem 0 0;color:var(--subtle)}
</style>
