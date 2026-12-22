export const GUIDE_MIXES = { mix: 'Full mix', band: 'Band only', sax: 'Sax only' } as const;
export type GuideMix = keyof typeof GUIDE_MIXES;

/** The listener's band and sax gain paths, as `createGuideMonitor` returns them, with the switch between guide mixes. */
export interface GuideMonitor {
 band: GainNode;
 sax: GainNode;
 /** Switch what the listener hears: the full mix, the band only or the sax only. */
 select(mix: GuideMix, soloStart: number, soloEnd: number): void;
}

/** S47. Only the listener's two audio paths change. The solo reader uses the dry recording. */
export function createGuideMonitor(context: BaseAudioContext): GuideMonitor {
 const band = context.createGain();
 const sax = context.createGain();
 const fade = .004;
 return {
  band, sax,
  /**
   * Switch what the listener hears. Earlier scheduled gain changes are
   * cancelled and each gain glides with a 4 ms time constant. 'band' silences
   * the sax path. 'sax' silences the band path from `soloStart` until just
   * before `soloEnd` (audio-clock seconds), so the heads stay audible. 'mix',
   * and 'sax' chosen after the solo has ended, leave both paths at full gain.
   */
  select(mix: GuideMix, soloStart: number, soloEnd: number): void {
   const now = context.currentTime;
   for (const node of [sax, band]) node.gain.cancelScheduledValues(now);
   sax.gain.setTargetAtTime(mix === 'band' ? 0 : 1, now, fade);
   // The trio plays the two heads alone. Leave both audible even when the
   // listener selects the soloist before the solo starts.
   if (mix === 'sax' && now < soloEnd) {
    band.gain.setTargetAtTime(0, Math.max(now, soloStart), fade);
    band.gain.setTargetAtTime(1, Math.max(now, soloEnd - 5 * fade), fade);
   } else {
    band.gain.setTargetAtTime(1, now, fade);
   }
  }
 };
}
