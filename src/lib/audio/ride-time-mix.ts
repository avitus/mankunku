import type { DrumEvent } from './backing-generation';
import type { BackingStyle } from '$lib/types/instruments';

/** Apply the mix at playback so archived takes and newly generated bars use the same policy. */
export function rideTimeFor(events: readonly DrumEvent[], style: BackingStyle | undefined, quartersPerBar: number): (event: DrumEvent) => boolean {
 if (style !== 'swing' && style !== 'straight') return () => false;
 const rideBars = new Set<number>();
 const barOf = (beat: number) => Math.floor(beat / quartersPerBar);
 const keepsTime = (event: DrumEvent) => !event.role || event.role === 'timekeeping';
 for (const event of events) {
  if (event.drum === 'ride' && Number.isFinite(event.absBeat) && keepsTime(event)) rideBars.add(barOf(event.absBeat));
 }
 return event => {
  if (!rideBars.has(barOf(event.absBeat)) || !keepsTime(event)) return false;
  const beat = event.absBeat % quartersPerBar;
  return event.drum === 'ride' || (event.drum === 'hihat-pedal' && (beat === 1 || beat === 3));
 };
}
