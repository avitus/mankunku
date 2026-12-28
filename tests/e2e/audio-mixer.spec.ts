import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/test';
import { audioReferenceBundle } from './fixtures/audio-reference-bundle';

/** Real PCM proves the routing and gain law, including paths that bypassed Master. */
test('shared mixer separates recording from listening and keeps mute, replay and protection consistent', async ({ page }) => {
 const source=await audioReferenceBundle();
 const results=await page.evaluate(async source => {
  const lib=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
  const render=async (master:number, replay:boolean, loud=false) => {
   const ctx=new OfflineAudioContext(3,4800,48000);
   const listen=ctx.createGain(), recording=ctx.createGain(), merger=ctx.createChannelMerger(3);
   listen.connect(merger,0,0); recording.connect(merger,0,1); merger.connect(ctx.destination);
   const mixer=lib.createMixer(ctx,listen,{master,melody:.5,click:.25,backing:.6});
   mixer.program.connect(recording);
   for (const [target, amplitude] of [[mixer.melody,.2],[mixer.click,.4],[mixer.program,loud?2:.1],...(replay?[[mixer.output,.05]]:[])] as const) {
    const signal=ctx.createConstantSource(); signal.offset.value=amplitude; signal.connect(target); signal.start();
   }
   const audio=await ctx.startRendering();return {listen:audio.getChannelData(0)[4000],recording:audio.getChannelData(1)[4000]};
  };
  return {reference:await render(.8,false),half:await render(.4,false),muted:await render(0,false),replay:await render(.8,true),over:await render(1,false,true)};
 },source);
 expect(results.reference.listen).toBeCloseTo(.24,5);
 expect(results.half.listen).toBeCloseTo(.12,5);
 expect(results.muted.listen).toBe(0);
 for (const row of [results.reference,results.half,results.muted,results.replay]) expect(row.recording).toBeCloseTo(.3,5);
 expect(results.replay.listen).toBeCloseTo(.28,5);
 expect(results.over.listen).toBeCloseTo(10**(-1/20),5);
});

test('drum faders halve waveform amplitude without changing velocity layers or count-off', async ({page}) => {
 const source=await audioReferenceBundle();
 const result=await page.evaluate(async source=>{
  const lib=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
  const render=async (level:number) => {
   const ctx=new OfflineAudioContext(2,24000,48000);
   const band=ctx.createGain(),click=ctx.createGain(),merger=ctx.createChannelMerger(2);
   band.connect(merger,0,0);click.connect(merger,0,1);merger.connect(ctx.destination);
   const buffer=ctx.createBuffer(1,12000,48000);const pcm=buffer.getChannelData(0);
   for(let i=0;i<pcm.length;i++) pcm[i]=.05*Math.sin(i*2*Math.PI*440/48000);
   const drums=await lib.createDrumMixer(ctx,lib.sampler.Sampler,{snare_ghost:buffer,snare_med:buffer,snare_acc:buffer,crossstick:buffer},
    {kick:band,snare:band,ride:band,cymbals:band},()=>new lib.sampler.Scheduler(ctx,{lookaheadMs:1000}),click);
   drums.setMix({...lib.DEFAULT_BACKING_MIX,snare:level,crossstick:0},true);
   drums.trigger('snare', .8, 0);
   drums.countoff.start({note:'crossstick',velocity:76,time:0});
   const audio=await ctx.startRendering();
   return Array.from({length:2},(_,c)=>Array.from(audio.getChannelData(c)));
  };
  const a=await render(1),b=await render(.5),mute=await render(0);
  let error=0,clickError=0,clickPeak=0,peak=0,mutePeak=0;
  for(let i=0;i<a[0].length;i++) {error=Math.max(error,Math.abs(a[0][i]*.5-b[0][i]));clickPeak=Math.max(clickPeak,Math.abs(a[1][i]));clickError=Math.max(clickError,Math.abs(a[1][i]-b[1][i]),Math.abs(a[1][i]-mute[1][i]));peak=Math.max(peak,Math.abs(a[0][i]));mutePeak=Math.max(mutePeak,Math.abs(mute[0][i]));}
  return {error,clickError,clickPeak,peak,mutePeak};
 },source);
 expect(result.clickPeak).toBeGreaterThan(.001);expect(result.peak).toBeGreaterThan(.001);expect(result.error).toBeLessThan(1e-6);expect(result.clickError).toBeLessThan(1e-6);expect(result.mutePeak).toBeLessThan(1e-6);
});

test('WAV export retains fader amplitude, exact mute and compressor behavior', async ({page}) => {
 const { stubCdnInstrumentSamples } = await import('./fixtures/audio');
 await stubCdnInstrumentSamples(page);
 await page.goto('/');
 const source = await audioReferenceBundle();
 const result = await page.evaluate(async source => {
  const lib = await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
  const decode = new OfflineAudioContext(1,1,44100);
  const buffer = decode.createBuffer(1,44100,44100);
  const data = buffer.getChannelData(0);
  for (let i=0;i<data.length;i++) data[i]=.1*Math.sin(i*2*Math.PI*220/44100)*Math.exp(-i/10000);
  const generated = { bassEvents:[],compEvents:[],drumEvents:[{time:'0i',absBeat:0,drum:'kick',velocity:.4}],totalBeats:2 };
  const rows=[];
  for (const [volume,kick,waltz] of [[.6,1,false],[.3,1,false],[0,1,false],[.6,.5,false],[.6,1,true]] as const) {
   const blob = await lib.renderEventsToWav(generated,{kick:buffer},{instrument:'piano',style:'swing',tempo:120,volume,waltz,quartersPerBar:waltz?3:4,mix:{...lib.DEFAULT_BACKING_MIX,room:0,kick},durationSeconds:2});
   rows.push((await decode.decodeAudioData(await blob.arrayBuffer())).getChannelData(0));
  }
  let peak=0,error=0,initialMixError=0,muted=0;
  for (let i=0;i<rows[0].length;i++) {peak=Math.max(peak,Math.abs(rows[0][i]));error=Math.max(error,Math.abs(rows[0][i]/2-rows[1][i]));initialMixError=Math.max(initialMixError,Math.abs(rows[0][i]/2-rows[3][i]));muted=Math.max(muted,Math.abs(rows[2][i]));}
  // Same waveform and velocity. A meter trim is independent of the fader.
  let waltzError=0;
  for (let i=0;i<rows[0].length;i++) {
   waltzError=Math.max(waltzError,Math.abs(rows[0][i]*10**(-6/20)-rows[4][i]));
  }
  return {peak,error,initialMixError,muted,waltzError};
 },source);
 expect(result.peak).toBeGreaterThan(.01);
 expect(result.peak).toBeLessThan(.8);
 expect(result.error).toBeLessThan(2/32768);
 expect(result.initialMixError).toBeLessThan(2/32768);
 expect(result.waltzError).toBeLessThan(2/32768);
 expect(result.muted).toBe(0);
});

test('recording media obeys saved Master from first playback and never enters the recording tap', async ({page}) => {
 const { requireRealtimeAudio } = await import('./fixtures/realtime-audio');
 requireRealtimeAudio(page);
 await page.goto('/');
 const source=await audioReferenceBundle();
 await page.evaluate(async source => {
  const lib=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
  lib.setMixerLevels({master:0});
  const decoder=new OfflineAudioContext(1,1,44100);
  const tone=decoder.createBuffer(1,44100,44100);
  const pcm=tone.getChannelData(0);
  for (let i=0;i<pcm.length;i++) pcm[i]=.1*Math.sin(2*Math.PI*441*i/44100);
  const url=URL.createObjectURL(lib.audioBufferToWav16(tone));
  const audio=new Audio(url);audio.loop=true;
  const events: unknown[] = [];
  for (const name of ['play','pause','playing','volumechange']) audio.addEventListener(name, () => events.push({name, paused:audio.paused, muted:audio.muted,time:audio.currentTime}));
  const action=lib.mixAudio(audio);
  const button=document.createElement('button');button.textContent='Play reference recording';
  button.onclick=()=>void audio.play().catch(error=>{if(error.name!=='AbortError')throw error;});
  document.body.append(button);
  Object.assign(window,{referenceReplay:{lib,audio,events,action,url}});
 },source);
 await page.getByRole('button',{name:'Play reference recording',exact:true}).click();
 const result=await page.evaluate(async () => {
  const {lib,audio,events,action,url}=(window as unknown as {referenceReplay:{lib:typeof import('../../src/lib/audio/audio-context') & typeof import('../../src/lib/audio/mixer') & typeof import('../../src/lib/audio/media-playback'),audio:HTMLAudioElement,events:unknown[],action:{destroy():void},url:string}}).referenceReplay;
  // Wait for actual media progress: WebKit can decode after the initial play event.
  for (let attempt=0; attempt<100 && (audio.paused || audio.volume === 0 || audio.currentTime < .1); attempt++) {
   await new Promise(resolve=>setTimeout(resolve,20));
  }
  if (audio.paused || audio.volume === 0 || audio.currentTime < .1) throw new Error(`Replay did not begin: ${JSON.stringify({events,initialized:lib.isAudioInitialized(),paused:audio.paused,muted:audio.muted})}`);
  const ctx=await lib.getAudioContext();
  const listen=ctx.createAnalyser(),program=ctx.createAnalyser(),replay=ctx.createAnalyser();
  lib.getMasterGain().connect(listen);lib.getProgramGain().connect(program);lib.getReplayGain().connect(replay);
  const peak=(analyser:AnalyserNode)=>{const data=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(data);return Math.max(...data.map(Math.abs));};
  // Native decoding may lag the transport clock. Prove PCM arrived while Master is muted.
  for (let attempt=0;attempt<100 && peak(replay)<.05;attempt++) await new Promise(resolve=>setTimeout(resolve,30));
  if(peak(replay)<.05)throw new Error(`Replay PCM did not arrive: ${JSON.stringify(events)}`);
  // Wait on the audio clock for the 5 ms ramp and analyser window to settle.
  const settle=async()=>{
   const target=ctx.currentTime+.15;
   for(let attempt=0;attempt<100 && ctx.currentTime<target;attempt++)await new Promise(resolve=>setTimeout(resolve,20));
   if(ctx.currentTime<target)throw new Error('Audio clock stopped');
  };
  await settle();const muted=peak(listen);
  lib.setMixerLevels({master:.8});await settle();const full=peak(listen);
  const playbackState={context:ctx.state,contextTime:ctx.currentTime,mediaTime:audio.currentTime,paused:audio.paused,muted:audio.muted,master:lib.getMasterGain().gain.value};
  lib.setMixerLevels({master:.4});await settle();const half=peak(listen),recording=peak(program);
  lib.setMixerLevels({master:0});await settle();const remuted=peak(listen);
  action.destroy();
  const remounted=lib.mixAudio(audio);
  lib.setMixerLevels({master:.8});
  await audio.play().catch(error=>{if(error.name!=='AbortError')throw error;});
  for(let attempt=0;attempt<100 && (audio.paused || peak(listen)<.05);attempt++)await new Promise(resolve=>setTimeout(resolve,30));
  await settle();const reused=peak(listen);
  remounted.destroy();URL.revokeObjectURL(url);
  return {muted,full,half,recording,remuted,reused,playbackState,events};
 });
 expect(result.muted).toBe(0);
 expect(result.full,JSON.stringify(result)).toBeGreaterThan(.05);
 expect(result.half/result.full).toBeCloseTo(.5,2);
 expect(result.recording).toBe(0);
 expect(result.remuted).toBe(0);
 expect(result.reused/result.full).toBeCloseTo(1,2);
});

test('exported stereo keeps the ride closer to center and the pedal on the right at the ride-led levels', async ({page, browserName}) => {
 const { stubCdnInstrumentSamples } = await import('./fixtures/audio');
 await stubCdnInstrumentSamples(page);
 await page.goto('/');
 const source = await audioReferenceBundle();
 const rows = await page.evaluate(async source => {
  const lib = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  const decoder = new OfflineAudioContext(2, 1, 44100);
  const sample = decoder.createBuffer(1, 4410, 44100);
  const data = sample.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = .06 * Math.sin(2*Math.PI*330*i/44100);
  const hit = (drum: string, beat: number) => ({ drum, absBeat: beat, time: beat * 192 + 'i', velocity: .5, role: 'timekeeping' });
  const generated = { bassEvents: [], compEvents: [], drumEvents: [hit('ride',0), hit('hihat-pedal',1)] };
  const buffers = Object.fromEntries(generated.drumEvents.map(e => [lib.drumBufferForVelocity(e.drum,.5), sample]));
  const levels = [];
  for (const style of ['ballad','straight','swing']) {
   const blob = await lib.renderEventsToWav(generated, buffers, { style, tempo:120, instrument:'piano', volume:.6,
    mix:{...lib.DEFAULT_BACKING_MIX,room:0}, durationSeconds:1 });
   const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
   if (audio.numberOfChannels !== 2) throw new Error('Expected stereo WAV');
   const energy = (channel: number, start: number) => {
    const frames = audio.getChannelData(channel).subarray(start, start + 7000);
    return frames.reduce((sum,x) => sum+x*x, 0);
   };
   levels.push([0, 22050].map(start => [energy(0,start),energy(1,start)]));
  }
  return levels;
 }, source);
 const db = (ratio: number) => 10 * Math.log10(ratio);
 const total = ([l,r]: number[]) => l+r;
 for (const [ride,hat] of rows.slice(1)) {
  expect(db(total(ride)/total(rows[0][0]))).toBeCloseTo(3, 1);
  // Firefox's offline stereo render measures -1.87 dB after panning.
  const hatDelta = db(total(hat)/total(rows[0][1]));
  expect(Math.abs(hatDelta + 2)).toBeLessThan(browserName === 'firefox' ? 0.15 : 0.05);
  expect(ride[1]).toBeGreaterThan(ride[0]);
  expect(db(hat[1]/hat[0])).toBeGreaterThan(db(ride[1]/ride[0]));
 }
});

test('4/4 export sounds the bass and complete piano chord between contiguous MIDI layers', async ({page})=>{
 const {stubCdnInstrumentSamples,audibleSample}=await import('./fixtures/audio');
 await stubCdnInstrumentSamples(page,audibleSample());
 await page.route('https://smpldsnds.github.io/**/*.sfz', route=>route.fulfill({
  headers:{'access-control-allow-origin':'*'}, contentType:'text/plain',
  body:'<region> sample=low.wav key=40 lovel=1 hivel=74\n<region> sample=high.wav key=40 lovel=75 hivel=127\n'
 }));
 await page.goto('/');
 const result=await page.evaluate(async source=>{
  const lib=await import(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
  const decoder=new OfflineAudioContext(1,1,44100);
  /** Render two seconds holding one bass note (MIDI 40) and one five-note piano chord at the given velocities, and return channel 0 of the decoded WAV. */
  const render=async (bass:number,piano:number):Promise<Float32Array<ArrayBuffer>>=>{
   const events={
    bassEvents:[{time:'0i',absBeat:0,midi:40,velocity:bass,duration:.4}],
    compEvents:[{time:'384i',absBeat:2,notes:[53,60,63,68,73],velocity:piano,duration:.4}],
    drumEvents:[],totalBeats:4
   };
   const wav=await lib.renderEventsToWav(events,{},{
    instrument:'piano',style:'swing',tempo:120,quartersPerBar:4,volume:.6,
    mix:{...lib.DEFAULT_BACKING_MIX,room:0},durationSeconds:2
   });
   return (await decoder.decodeAudioData(await wav.arrayBuffer())).getChannelData(0);
  };
  const reference=await render(75,68);
  const generated=await render(74.7,67.97646651599361);
  const peaks=[0,0];
  let error=0;
  for(let i=0;i<reference.length;i++){
   const half=Number(i>=44100);
   peaks[half]=Math.max(peaks[half],Math.abs(reference[i]));
   error=Math.max(error,Math.abs(reference[i]-generated[i]));
  }
  return {peaks,error};
 },await audioReferenceBundle());
 expect(Math.min(...result.peaks)).toBeGreaterThan(.0001);
 expect(result.error).toBeLessThan(2/32768);
});

test('Room returns a subtle, measurable snare tail at playback and export rates', async ({ page }: { page: Page }): Promise<void> => {
 await page.goto('/');
 const source = await audioReferenceBundle();
 const rows = await page.evaluate(async source => {
  const lib = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  const fetchAudio = async (url: string): Promise<ArrayBuffer> => (await fetch(url)).arrayBuffer();
  const [snare, impulse] = await Promise.all([fetchAudio(lib.DRUM_BUFFERS.snare_med), fetchAudio(lib.ROOM_IR_URL)]);
  const rows = [];
  for (const rate of [44100, 48000]) {
   const decode = new OfflineAudioContext(2, 1, rate);
   const sample = await decode.decodeAudioData(snare.slice(0));
   const ir = await decode.decodeAudioData(impulse.slice(0));
   type RoomEnergy = { dry: number; wet: number; tail: number; peak: number };
   const render = async (room: number, attachRoom: boolean = true): Promise<RoomEnergy> => {
    const ctx = new OfflineAudioContext(2, rate, rate);
    // Observe the same mono sums as the two desk analysers, before compression.
    const taps = ctx.createChannelMerger(2);
    taps.connect(ctx.destination);
    const bus = lib.createBackingBus(ctx, ctx.createGain(), .6);
    if (attachRoom) bus.attachRoom(ir);
    bus.setMix({ ...lib.DEFAULT_BACKING_MIX, room }, .6, 'piano');
    bus.drums.connect(taps, 0, 0);
    bus.room.connect(taps, 0, 1);
    const hit = ctx.createBufferSource();
    hit.buffer = sample;
    const gain = ctx.createGain();
    gain.gain.value = .1;
    hit.connect(gain).connect(bus.pans.snare);
    hit.start(0, 0, .1);
    const pcm = await ctx.startRendering();
    bus.dispose();
    const energy = (data: Float32Array): number => data.reduce((sum, v) => sum + v * v, 0);
    const wet = pcm.getChannelData(1);
    return { dry: energy(pcm.getChannelData(0)), wet: energy(wet), tail: energy(wet.subarray(rate * .11)),
     peak: wet.reduce((max, v) => Math.max(max, Math.abs(v)), 0) };
   };
   const full = await render(lib.DEFAULT_BACKING_MIX.room);
   rows.push({ rate, full, half: await render(.5), muted: await render(0), missing: await render(1, false) });
  }
  return rows;
 }, source);
 for (const { rate, full, half, muted, missing } of rows) {
  // Allow for decoder and resampler differences around the measured −25 dB.
  const relativeDb = 10 * Math.log10(full.wet / full.dry);
  expect(Math.abs(relativeDb + 25), `${rate} Hz Room level: ${relativeDb} dB`).toBeLessThan(3);
  expect(full.peak).toBeGreaterThan(.001);
  expect(full.tail).toBeGreaterThan(0);
  expect(half.wet / full.wet).toBeCloseTo(.25, 4);
  expect(muted.wet).toBe(0);
  expect(muted.dry).toBeCloseTo(full.dry, 5);
  expect(missing.wet).toBe(0);
  expect(missing.dry).toBeCloseTo(full.dry, 5);
 }
});
