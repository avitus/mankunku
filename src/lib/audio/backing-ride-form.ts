import { DOMINANT_QUALITIES, MAJOR_TONIC_QUALITIES, MINOR_TONIC_QUALITIES } from '$lib/data/progression-shapes';
import { fractionToFloat } from '$lib/music/intervals';
import { pitchClassInterval } from '$lib/music/transposition';
import type { HarmonicSegment } from '$lib/types/music';

/** A V–I establishes a reference. Give a new tonic weight only when the
 * written harmony settles there for two full bars. The inputs are in 4/4. */
export function rideKeyChanges(harmony: readonly HarmonicSegment[]): Set<number> {
 const changes = new Set<number>();
 let center: string | undefined;
 for (let i = 1; i < harmony.length; i++) {
  const dominant = harmony[i - 1].chord;
  const tonic = harmony[i].chord;
  if (!DOMINANT_QUALITIES.includes(dominant.quality) || pitchClassInterval(tonic.root, dominant.root) !== 7) continue;
  const minor = MINOR_TONIC_QUALITIES.includes(tonic.quality);
  if (!minor && (!MAJOR_TONIC_QUALITIES.includes(tonic.quality) || tonic.quality === '7')) continue;
  const incoming = tonic.root + (minor ? '-minor' : '-major');
  if (center === undefined) { center = incoming; continue; }
  if (center === incoming) continue;
  let duration = fractionToFloat(harmony[i].duration);
  for (let j = i + 1; j < harmony.length && harmony[j].chord.root === tonic.root && harmony[j].chord.quality === tonic.quality; j++) {
   duration += fractionToFloat(harmony[j].duration);
  }
  if (duration < 2) continue;
  const offset = fractionToFloat(harmony[i].startOffset);
  if (Number.isInteger(offset)) changes.add(offset);
  center = incoming;
 }
 return changes;
}
