import { FOUR_NOTE_EXCHANGE } from './blues-call';
import { FLY_SNARE_VARIATION } from './scenarios/fly-snare-variation';
import { RHYTHM_REPLY } from './scenarios/rhythm-reply';
import { BLUES_DRUM_SPACE } from './scenarios/blues-drum-space';
import { BLUES_LISTENING_BAND, BLUES_SOLO_ARC } from './scenarios/blues-solo-arc';
import { RHYTHM_LISTENING_BAND, RHYTHM_SOLO_SETUPS } from './scenarios/rhythm-solo-setups';
import { FLY_KEYS_ANSWER, FLY_LISTENING_BAND } from './scenarios/fly-keys-answer';
import { SYNTHETIC_SAX_TUNE } from './scenarios/synthetic-sax';
import { FLY_ME_TO_THE_MOON } from './scenarios/fly-me-to-the-moon';
import { ALL_THE_THINGS_YOU_ARE } from './scenarios/all-the-things-you-are';

/** Fixed test charts for the listening desk. Account-owned tune books have their own identities. */
export const LISTENING_SCENARIOS = [
 { tune: FLY_LISTENING_BAND, maxSolos: 2, description: 'Fly Me to the Moon with a two-chorus sax solo between the heads. The piano answers the sax when a phrase ends.' },
 { tune: FLY_KEYS_ANSWER, maxSolos: 1, description: 'The two solo choruses of the piano-answer guide on their own. The sax recording is rendered from this chart.' },
 { tune: RHYTHM_LISTENING_BAND, maxSolos: 2, description: 'Rhythm Changes with a two-chorus sax solo between the heads. The drummer sets up each new section as hard as the sax is playing.' },
 { tune: RHYTHM_SOLO_SETUPS, maxSolos: 1, description: 'The two solo choruses of the set-up guide on their own. The sax recording is rendered from this chart.' },
 { tune: BLUES_LISTENING_BAND, maxSolos: 3, description: 'Mankunku Blues with a three-chorus sax solo between the heads. The band follows the sax.' },
 { tune: BLUES_SOLO_ARC, maxSolos: 1, description: 'The three solo choruses of the soloist-following guide on their own: a firm statement, a whisper and a climb. The sax recording is rendered from this chart.' },
 { tune: FOUR_NOTE_EXCHANGE, maxSolos: 1, description: 'Four-note sax calls over seven bars of Mankunku Blues.' },
 { tune: FLY_SNARE_VARIATION, maxSolos: 1, description: 'Four sax phrases over the opening eight bars of Fly Me to the Moon.' },
 { tune: RHYTHM_REPLY, maxSolos: 1, description: 'Six bars from the opening A of Rhythm Changes.' },
 { tune: BLUES_DRUM_SPACE, maxSolos: 1, description: 'One solo chorus over Mankunku Blues.' },
 { tune: SYNTHETIC_SAX_TUNE, maxSolos: 1, description: 'The synthetic sax plays the written solo between two band-only passes.' },
 { tune: FLY_ME_TO_THE_MOON, maxSolos: 2, description: 'The production chart has two 16-bar sections in concert C.' },
 { tune: ALL_THE_THINGS_YOU_ARE, maxSolos: 1, description: 'Start at the first Fm7 after the unaccompanied intro. The 36-bar chorus fits one solo between the two heads.' }
];
