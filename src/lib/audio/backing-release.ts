/** The musical policy shared by the listening desk and normal accompaniment. */
import type { RollingBackingOptions } from './backing-rolling';
import type { BackingInstrument } from '$lib/types/instruments';

export function releasedBackingOptions(instrument: BackingInstrument, seed?: number): RollingBackingOptions {
 return { extendedSectionFill: true, formRideColors: true, threeOverFour: true, keyboardDrumEcho: true, balladOutline: true, rimBackbeat: true, bossaLongShort: true, commonBassPedal: true, quarterPedal: true, dottedQuarterComp: true, eighthAnticipation: true, quarterAnticipation: true, rideTriplet: true, nativeMelodicHandoff: true, keyboardMelodicHandoff: true, melodicHandoff: true, displacedRhythm: true, rhythmMemory: true, balladThird: true, brokenTwo: true, dominantRiff: true, balladReturn: true, bossaPickup: true, performanceTouch: true, pianoContinuity: 'refit', keyboardSustain: 'connected-entry', longerSentences: true, returningMelodySpace: true, performanceEnergySeed: seed, pianoPresence: 'accompaniment',
  keyboardVariety: 'developed', chorusBoundaryPriority: true, keyboardTexture: true, keyboardPhrasing: instrument,
  bassDelayedRoot: true, keyboardContraryMotion: true, drumPhraseCushioning: true, keyboardSuspensions: 'developed',
  phraseExpression: true, trioConversation: true, phraseColors: true, ensembleColors: true, phraseDialogue: true, innerMotion: true, sectionMarks: true };
}
