import type { Sampler, Scheduler } from 'smplr';
import { drumBufferForVelocity, DRUM_ARTICULATIONS, DRUM_FAMILY_BY_VOICE, type DrumBufferName } from './sample-maps';
import type { DrumVoice } from './backing-styles';
import { BACKING_BASE_TRIMS, voiceVelocity, type BackingMixLevels, type DrumFamily } from './backing-mix';
import { SAMPLE_OPTIONS, SAMPLE_CHANNEL_REFERENCE, BACKING_INPUT_REFERENCE, BACKING_OUTPUT_REFERENCE, MIXER_DEFAULTS } from './mixer-policy';

export const DRUM_VOICES = Object.keys(DRUM_ARTICULATIONS) as DrumVoice[];
/** Fixed sample calibration; user voice levels are linear amplitude multipliers. */
export function drumCalibration(voice: DrumVoice): number {
 return SAMPLE_CHANNEL_REFERENCE * BACKING_BASE_TRIMS[voice] ** 2;
}
interface DrumMixer {
 samplers: Record<DrumVoice, Sampler>;
 countoff: Sampler | undefined;
 dispose(): void;
 stop(): void;
 trigger(voice: DrumVoice, velocity: number, time: number, stopId?: string, rideTime?: boolean, waltz?: boolean): (() => void) | undefined;
 setMix(mix: BackingMixLevels, immediate?: boolean): void;
}
/** Shared live/offline voice channels retain layers while permitting actual gain faders. */
export async function createDrumMixer(context: BaseAudioContext, Instrument: typeof Sampler,
 buffers: Partial<Record<DrumBufferName, AudioBuffer>>, destinations: Record<DrumFamily, AudioNode>,
 scheduler: () => Scheduler, countDestination?: AudioNode): Promise<DrumMixer> {
 const samplers = {} as Record<DrumVoice, Sampler>;
 const trimmedPlayers: Partial<Record<DrumVoice, Sampler>> = {};
 const trims: GainNode[] = [];
 const gains = {} as Record<DrumVoice, GainNode>;
 let countoff: Sampler | undefined;
 let countGain: GainNode | undefined;
 /** Release all voice channels, including the independent count-off. */
 const dispose = () => {
  for (const player of Object.values(samplers)) player.disconnect();
  for (const player of Object.values(trimmedPlayers)) player.disconnect();
  for (const gain of trims) gain.disconnect();
  countoff?.disconnect();
  for (const gain of Object.values(gains)) gain.disconnect();
  countGain?.disconnect();
 };
 const options = { ...SAMPLE_OPTIONS, detune: 0, decayTime: .3, lpfCutoffHz: 20000 };
 try {
  for (const voice of DRUM_VOICES) {
   const gain=context.createGain(); gains[voice]=gain;
   gain.gain.value=drumCalibration(voice); gain.connect(destinations[DRUM_FAMILY_BY_VOICE[voice]]);
   const voiceBuffers=Object.fromEntries(DRUM_ARTICULATIONS[voice].flatMap(({buffer}) => buffers[buffer] ? [[buffer,buffers[buffer]!]] : []));
   const voiceOptions = { ...options, buffers: voiceBuffers };
   samplers[voice] = new Instrument(context, { ...voiceOptions, destination: gain, scheduler: scheduler() });
   // Separate channels preserve sample layers and ringing tails across meter or timekeeper changes.
   if (voice === 'kick' || voice === 'ride' || voice === 'hihat-pedal') {
    const trim = context.createGain();
    trims.push(trim);
    trim.gain.value = 10 ** ((voice === 'kick' ? -6 : voice === 'ride' ? 3 : -2) / 20);
    trim.connect(gain);
    trimmedPlayers[voice] = new Instrument(context, { ...voiceOptions, destination: trim, scheduler: scheduler() });
   }
  }
  if (countDestination) {
   countGain=context.createGain();
   // The reference cross-stick heard at tune defaults, now owned by Click.
   countGain.gain.value=drumCalibration('crossstick') * BACKING_BASE_TRIMS.drums * BACKING_INPUT_REFERENCE * BACKING_OUTPUT_REFERENCE / MIXER_DEFAULTS.click;
   countGain.connect(countDestination);
   countoff=new Instrument(context,{ ...options, buffers:buffers.crossstick ? { crossstick:buffers.crossstick } : {}, destination:countGain, scheduler:scheduler() });
  }
  await Promise.all([...Object.values(samplers), ...Object.values(trimmedPlayers), ...(countoff ? [countoff] : [])].map(s=>s.load));
  return { samplers, countoff, dispose,
  /** Select the articulation before gain faders, retaining cancellation for rolling hits. */
  trigger(voice: DrumVoice, velocity: number, time: number, stopId?: string, rideTime = false, waltz = false): (() => void) | undefined {
   const note = drumBufferForVelocity(voice, velocity);
   if (!buffers[note]) return;
   const player = (voice === 'kick' ? waltz : rideTime) ? trimmedPlayers[voice] ?? samplers[voice] : samplers[voice];
   return player.start({ note, velocity: Math.round(voiceVelocity(velocity, 1) * 127), time, ...(stopId === undefined ? {} : { stopId }) });
  },
  /** Stop all notes on every drum player: the voice players, the trimmed kick, ride and hi-hat pedal players, and the count-off. */
  stop() {
   for (const player of Object.values(samplers)) player.stop();
   for (const player of Object.values(trimmedPlayers)) player.stop();
   countoff?.stop();
  },
  /** Apply amplitude faders; offline setup is immediate, live edits are smoothed. */
  setMix(mix: BackingMixLevels, immediate = false) {
   for (const voice of DRUM_VOICES) {
    const param = gains[voice].gain;
    const previous = param.value;
    param.cancelScheduledValues(0);
    param.value = previous;
    const value = drumCalibration(voice) * mix[voice];
    if (immediate || value === 0) param.value = value;
    else param.setTargetAtTime(value,context.currentTime,.005);
   }
  } };
 } catch(error) { dispose(); throw error; }
}
