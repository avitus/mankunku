# How the App Listens

The microphone is the most important piece of gear in this app. Everything Mankunku does — the scoring, the per-note timing, the level adjustments — flows from a single question, asked sixty times a second: *what note are you playing right now?* This page is about how the app answers that question, why it sometimes gets confused, and what you can do to give it the cleanest signal.

## What the microphone hears

Your computer's audio system hands the app a stream of sound: the air pressure your mic detected, sampled tens of thousands of times a second. The app pulls a small sliding window from that stream — about 90 milliseconds of recent audio — and asks: *is there a periodic waveform in this window, and if so, at what frequency?*

If you're playing a steady note on a horn, the answer is usually clear: the air column in your instrument vibrates at a fundamental frequency, your mic captures that vibration, and the algorithm picks it up. The frequency converts to a MIDI note (440 Hz is concert A4; an octave up is 880 Hz; one semitone up from 440 is about 466). The app rounds to the nearest note and also reports how many cents flat or sharp you are.

The algorithm Mankunku uses is called the **McLeod Pitch Method**. It's an autocorrelation technique — it asks how well each segment of audio matches a delayed copy of itself, and the delay that matches best corresponds to the period of the note. It's particularly good at single-instrument signals like a sax or a trumpet, which is why it's the right tool here.

Each frame, the app gets a frequency *and* a **clarity score** between 0 and 1. Clarity tells the app how confident it is — a clean, sustained note has clarity above 0.92; a noise burst, an attack transient, or two notes overlapping might score 0.5. Mankunku ignores any frame with clarity below 0.80, so room noise and embouchure adjustments don't trigger phantom notes. Frames between 0.50 and 0.80 are set aside rather than thrown away: they're how the app hears a ghosted note (see below).

## Audio routing and reference levels

The shared mixer gives generated melody, clicks and backing one consistent listening path across Ear Training, Lick Practice, tune playback, Tune Practice and the laboratory. Source calibration establishes the reference balance; musical velocity still controls expression and sample layers. User volume controls change amplitude independently of that velocity.

```text
Melody → Calibration → Melody fader ──────────────┐
Clicks → Fixed trim → Click fader ────────────────┤
Count-off → Calibration → Click fader ────────────┤
Band → Instrument/voice faders + Room             │
     → Fixed drive → Compressor → Backing fader ─┤
                                                 Program
                                                    ├→ Recording mix
                                                    └→ Listening sum
Recorded media → Native media volume ────────────────→ Listening sum
Listening sum → Sample ceiling → Master → Speakers
Microphone → Fixed 0.4 trim ──────────────────────────→ Recording mix
Microphone → Separate untrimmed capture/detector ─────→ Scoring
```

**Program** is the sum of newly generated audio, before output protection and listening Master. Replay joins only at the listening sum, so it is not digitally fed back into a new recording. The microphone has no connection to speakers. The listening ceiling clamps samples at −1 dBFS before Master; it is a last-resort hard clamp, not automatic loudness matching or a true-peak limiter. Excessive advanced boosts can still distort.

| Control or stage | Reference and scope |
| --- | --- |
| Master | Default amplitude 0.8 (−1.9 dB); listening only, including replay. |
| Melody | Default 1 (0.0 dB); device-local example/head balance. |
| Click | Default 0.5 (−6.0 dB); synthesized clicks have a fixed 0.6 source trim. The separately calibrated drummer’s count-off also uses Click. |
| Backing | Default 0.6 (−4.4 dB); the band’s compressor input stays at 0.6 and its output gain is `4 × Backing / 0.6` on every page. |
| Advanced mix | Instrument, drum-voice and Room gains default to 1; range 0–3. The old extra band Master is removed. The Backing output meter is read-only and sits before the listening ceiling. |
| Recorded microphone | Fixed 0.4 (about −8 dB) in the listening recording; separate scoring capture bypasses this trim. |
| Backing WAV export | The shared band graph and −1 dBFS sample ceiling, before listening Master, with no peak normalization. |

The main controls store amplitudes from 0 to 1. Every volume dial uses a piecewise dB scale with −12 dB at halfway, −60 dB at the first step and exact mute at the bottom; 0 dB always means unity gain. Advanced instrument changes can alter how hard the band hits its compressor; the post-compressor Backing control cannot. Drum-voice faders leave musical velocity and layer selection intact. Count-off is independent of Backing, kit and cross-stick balance.

Existing main volume settings retain their amplitudes. Advanced mixes migrate from `backing-mix-levels-v2` to `backing-mix-levels-v3`: old drum-voice values are squared, the retired band Master is folded into bass/comp/drums, values are capped at 3, and mutes remain zero. Historical clipping and compression cannot be reproduced exactly. The new reference intentionally brings previously quieter practice and lab paths up to the former tune level.

For the calibration measurements and migration limits, see the [shared mixer reference](https://github.com/avitus/mankunku/blob/dev/docs/maintenance/audio-mixer/README.md). The [Audio API](https://github.com/avitus/mankunku/blob/dev/documentation/api-reference/audio.md#mixer-policyts-and-mixerts) documents ownership and entry points; the [Settings guide](../user-guide.md#setting-a-comfortable-listening-balance) explains the controls.

## Scoring audio and playback recordings

Saved playback includes your instrument, metronome and backing track. Scoring uses microphone audio separately: ear training reprocesses a microphone-only recording for its final score; lick practice scores its live microphone readings. App output is never digitally added to either scoring input. Speakers can still bleed into the microphone, so the existing bleed checks remain useful.

Rhythm comes from the timing of your note attacks against the phrase's tempo and swing. The microphone capture shares the app's audio clock, so it does not need recorded clicks to know where the beats fall. Ear training still removes the reaction-time lead-in; lick practice still starts each window on its scheduled bar line.

New recordings keep a microphone WAV locally alongside the listening mix, under the same recording limit. Diagnostics replay and scoring-error exports use that WAV. Cloud playback keeps the mixed recording; the microphone WAV and diagnostic metadata remain local. Older recordings retain their original mixed-audio diagnostic replay. If microphone capture fails, ear training keeps its live microphone score and does not rescore the listening mix. Ear-training recording metadata marks whether its score came from live detection or a completed replay; the replay marker is committed with the authoritative notes and score. Leaving ear training releases its microphone stream, including a permission request that completes after navigation. Pending worklet preparation cannot publish a detector or start playback after teardown. End Session in lick practice likewise cancels the entire pending setup, even while the report remains on the same route. Tune practice also invalidates pending setup on teardown or a change of tune, releasing late microphone results before they can start playback.

## When the app starts listening

In ear training the microphone opens the moment your turn starts — before you play a note. That matters more than it sounds: a recording that waits for a confident pitch reading before it starts can't contain the attack of the note that triggered it, because a confident reading needs most of one analysis window of the note first. So the app arms the mic early and then trims the take back to a fixed third of a second before your first *played* note. Your reaction time is discarded, not scored, and you can take a breath before coming in.

"Played" is the operative word. The pitch detector's confidence has nothing to do with loudness, so the faint ring the metronome leaves in a quiet room reads as a perfectly confident note — and once anchored the trim there, three phantom notes out of a click's tail were scored against the line. Now any stretch of readings that never gets within 30 dB of the loudest thing in the take is thrown away before the trim looks for your entrance, wherever it sits — before you come in, in a rest, after the last note. A run that reaches playing level keeps everything, decay tail included.

Lick Practice and Tune Practice solve the same problem differently — the detector runs for the whole session and each playing window is sliced out of it on the bar line — and Record a lick schedules your entrance (the downbeat of bar 3, after a two-bar woodblock count-in), so it needs no reaction-time trim: a note that comes in a hair early is kept and pulled onto the beat.

## Detecting where each note begins

Knowing the pitch of every frame isn't enough — the app also needs to know when one note ends and the next one begins. A scale played fast on a horn might have notes lasting 100 ms each, with crisp attacks; a ballad has long notes connected by gradual transitions. Both need to be sliced into discrete events.

The app does this with an **onset detector** that runs alongside the pitch detector, on a separate audio thread for low latency. It listens for sudden energy spikes in the high-frequency content of the signal — note attacks have more high-frequency content than the sustain of a held note, so a ratio jump in that energy is a reliable cue that a new note has just started. The detector enforces a small dead time (about 60 ms) after each onset so that fast trills don't trigger one onset per cycle.

If the onset detector is unavailable (older browsers, some mobile devices), the app falls back to inferring onsets from gaps in the pitch stream — a stretch of silence followed by a clarity spike means a new note. It's slightly less accurate but works.

Once the app has both the pitch readings and the onset times, segmenting them into notes is straightforward: each onset starts a new note; each note's pitch comes from a clarity-weighted vote over the pitch readings that fell inside its window — the pitch class first, then the octave, with a tie broken toward the previous note — so a single octave glitch in one frame can't change the answer (the cents figure is the median of the winning readings); each note's duration runs to the next onset or until the player stops playing. An onset only counts if the pitch detector actually heard a note in it — and heard it *there*: a reading whose analysis window already reaches the next onset is that attack's evidence, not this one's. That matters because the capture opens before you play, so the click you come in on is inside it; without the rule, your first note's own attack used to vouch for the click's onset and split the note in two.

After segmentation, the app runs cleanup passes that handle real-world failure modes the raw detector can't avoid:

- **Rounding-boundary fluctuations.** A sustained note close to halfway between two semitones can flip note names as its pitch moves by only a few cents. Adjacent fragments are joined when their pitch estimates cluster within 15 cents of the same rounding boundary, the readings stay continuous, and there is no attack evidence. The full span is checked, so a real semitone change or a drift away from that boundary stays separate. The combined note keeps its measured intonation and is chosen without consulting the exercise's expected notes. The soprano Third–Fifth Rise recording from November 16, 2026 (November 17 UTC) pins this: one flat held note was split five ways and charged as two extra notes, despite both expected notes being credited.
- **Same-pitch consolidation.** If two adjacent segments share the same MIDI pitch *and* the boundary between them has no AudioWorklet onset within ±75 ms — meaning there was no actual attack — they're merged back into one note. This catches octave glitches and clarity dropouts that briefly split a single sustained note into two.
- **Octave-boundary collapse.** When the McLeod method temporarily locks to the wrong octave for a few frames, the app spots the artifact (three or more raw frames inside the segment match the lower fundamental) and merges the stray segment back into its neighbour.
- **Octave respell of a re-attack.** A saxophone re-attack often speaks on its second harmonic for the first 50–100 ms before the fundamental fills in. When that transient gets cut into a note of its own — very short, exactly an octave above the note before it, with the lower fundamental still showing in the raw frequencies around it and the next note not continuing the upper octave — it keeps its attack and takes the neighbour's octave, rather than scoring as a wrong pitch.
- **Cracked attacks.** A saxophone attack sometimes speaks in the wrong octave for its first tenth of a second before the octave vent takes over — no new attack, just a jump. The detector hears that as a short note an octave away, but the wrong octave never lasts long enough to be confirmed: once the detector's settling window after an attack ends, it wants three steady frames of an octave before it believes it. So the crack folds into the note it settles on, which starts where you tongued it. A real slur up or down an octave holds its first note long enough to be confirmed, so an octave leap you actually play stays two notes.
- **Repeated octave-low attacks.** On the 2026-11-25 *Climb to Five* take, both concert C4s begin with a 132 Hz pitch estimate. The partials supporting C3 fade as each attack settles at 264 Hz. Live capture and WAV replay use those two decays to recover the register before segmentation. The amplitude dip between the notes supplies one tongue onset at 1.38 s.
- **Second-harmonic locks.** A low tenor note can put almost all its energy into its second harmonic, an octave up, and the detector then reports the whole note an octave high. Under the reported pitch the real note's own series is still there — its fundamental, and usually its third and fifth partials — where a note genuinely at the reported pitch has nothing. When most of a note's frames show that series, the note drops an octave. The third and fifth partials can fade for long stretches while the fundamental holds: the 2026-10-24 Slow Climb to the Third take's E3 carried them on a sixth of its frames and was scored as E4. The fundamental counts as evidence too, as long as it stands well above the bins between the partials, so room noise and attack transients, which fill those bins as well, can't fake it. The lock can also hold only a note's edges: the 2026-11-02 Root–Flat Third take's Ab3 spoke on its second harmonic for its first fifth of a second and its whole decay, with the fundamental clear between, so the detector heard Ab4 · Ab3 · Ab4 and the sandwich rule — which takes two matching outer notes as the real pitch — kept Ab4. Each flagged stretch now folds down before the pieces rejoin, and the rule reaches up to 500 Hz, the second harmonic of the tenor's lower-register top; it used to stop at 370 Hz on the belief that notes from G3 up never mislock. Only the odd-partial test goes that high: an upper-register note leaks a trace of its fingering's first mode an octave down, which the fundamental-series test would mistake for a lock. Since 2026-12-16 the odd-partial test reaches 1020 Hz. The 500 Hz limit was the tenor's; a soprano's lower register runs to concert B4, so every note from its low D up could lock unseen, and in the Reach for the High Cry takes an Ab4 (written Bb4) whose second harmonic reached the microphone 20 dB over its fundamental was saved as Ab5. Above 500 Hz the test asks less of the odd partials (0.08 of the even ones, against 0.12 below), because genuine notes up there leave those bins nearly empty: under 0.07 on every frame of the corpus and of the soprano demo samples.
- **Third-harmonic locks.** A low note's third harmonic — an octave and a fifth up — can carry ten times the energy of its fundamental while the note swells, and the detector reports that partial instead. The 2026-10-17 Third Walks Back to Root take's held D3 read as A4 for a third of a second, which cut the note in three and charged two extras. The spectrum settles it: under the reported pitch sits the fundamental's own harmonic series, with the bins between its partials empty — a real note at that pitch never shows the series, and a broadband attack cannot fake it because it lifts every bin alike. A stretch flagged on a strong majority of its frames folds a twelfth down and merges back into the note around it, keeping the note's own attack and release. The same fold runs wherever MIDI runs are read before the segmenter: the live onset extractor, and since 2026-10-24 the re-articulation scan — the Up to the Seventh take's tongued D3 pair read A4 on most frames, the lock chopped the note into fragments and the tongue's dip fell between them, so the tiers never saw it and the segmenter's fold then reunited the pieces into one note. Folded first, the tiers see one D3 run and the envelope tier takes the dip. Since 2026-11-04 a lock too short to vote folds on the stream as well, when it is flagged and the fundamental reads on both sides: the Through the Blue to the Root take's tongue fell 12 dB, but locks of one and two frames at the bottom of the dip ended the run there, so it never recovered inside a run.
- **Breathy short notes.** Right after each attack the detector spends its first five steady readings deciding which octave the note is in, and a stretch made only of those readings is usually attack noise, so it is dropped — unless all five agree, which means the detector did settle there. A breathy note can dip below the clarity the detector trusts in the middle of those five readings, and the gap then cuts them into pieces that look too short to count on their own. The 2026-10-28 Little Cry take's second F did exactly that: its five readings split four and one, both pieces were dropped, and the Ebs on either side merged into one long note across it. The five are now counted together within the note's window, wherever the gap falls. A new attack in the middle still starts a new note, so the readings before it are judged on their own.

These passes are deliberately conservative: they only fire when the absence-of-attack evidence is unambiguous, so genuine re-articulations of the same pitch still register as separate notes.

### Ghost notes

A ghosted note — half-fingered, breathed rather than blown, the swallowed off-beat in a bebop line — is exactly what the 0.80 clarity cutoff was built to ignore: breathy, quiet, and pitched somewhere between two keys. Left to the confident frames alone, a ghost leaves nothing but a short gap, and the notes on either side close over it. So the app looks inside those gaps at the frames it set aside. When a short gap (under about 0.4 s) holds a steady run of them — at least three frames agreeing on one pitch, at least three-quarters of a semitone from the notes on both sides, and no more than 20 dB quieter than they are — that's a ghost note, and it goes into the line where you played it.

Once found, a ghost is scored like any other note: by the nearest semitone to the pitch it actually sounded. Being quiet doesn't earn it any leeway — a ghosted C that sounds more than half a semitone sharp is heard as a C♯ and counts as a wrong note. Finding the ghost still matters even then: the rest of the line stays lined up with what you played, instead of the app treating the note as missing.

- **Opening notes (2026-10-30):** a stable weak-pitch plateau can corroborate an incomplete opening startup burst (three or four confident frames on the same pitch class). It must meet the existing ghost-note level and continuity limits and lead into a different, stabilized note within 0.4 seconds. This recovers Pent Turn / Syncopated’s first C without accepting uncorroborated startup noise. All other 46 recordings remain unchanged.

### Telling a glitch from a real re-articulation

This is the hard part, and it's where most of the app's listening intelligence lives. When you play two notes of the same pitch back to back, *something* changes between them — but what changes depends entirely on how you tongue, and a hard tongue and a legato "doodle" tongue leave almost nothing in common.

So the segmenter looks for the re-attack in several different ways, from the most obvious evidence to the least, and takes the first one that fires:

1. **The onset detector saw it.** A hard tongue puts a broadband spike in the signal and the worklet catches it. Done.
2. **The signal dropped out.** The air column destabilised enough to break the pitch track for a frame or two, and the energy clearly steps back up afterwards — or, for a tongue that restarts the note a shade softer, the instrument-band floor collapses across the hole (something a click can never do, since a click only adds energy) and the note then holds its level rather than fading.
3. **The envelope dipped and recovered.** No dropout, but a real dip in the note's loudness — measured on a short sliding window, because the ~93 ms analysis window smooths a 20 ms tongue stop completely out of view. A dip that recovers is also what a breath pulse on a held note looks like, so the dip needs a second sign that the reed was interrupted: a burst of tongue noise, a wobble in the pitch, a break in the waveform's shape, or the upper partials falling away and coming back as they do when the tongue rests on the reed (see 7). A breath pulse darkens the tone only slightly, along with its level.
4. **The brightness spiked.** No envelope dip at all, but a burst of high-frequency energy — the signature of a light tongue that reshapes the tone without interrupting it.
5. **The waveform shape broke.** Nothing above fires. This is the legato tongue: the airflow never stops, the note gets *louder* across the re-attack rather than quieter, brightness climbs smoothly instead of spiking. What the ear hears is the reed being damped and restarting — the cycle-to-cycle waveform shape breaks for a few milliseconds and then settles into a new, brighter shape. The app measures that similarity directly and can split the note on it alone.
6. **The tone changed.** The lightest legato tongue can restart the reed over a few cycles instead of one, so every cycle still looks like the one before it and the shape never "breaks". What's left is the sound itself: the re-tongued note comes back brighter — its upper partials several dB stronger — and the switch happens inside a tiny dip in level as the tongue touches the reed. The app tracks the balance of the note's partials, and counts a re-attack when the tone turns brighter within about 40 ms across such a dip, *stays* brighter, and didn't simply get louder (a swell brightens too, because it is louder). A held note's tone wanders, so all three have to hold together.
7. **The reed was damped.** A tongue can rest on the reed without stopping the note at all. The fundamental carries on at full level, so the loudness, the pitch track and the waveform's shape all read like a held note. What goes is the buzz in the tone: the upper partials fall away for as long as the tongue is there and come back when it leaves. The app measures the level of the band above 1.5 kHz on its own, and counts a re-attack where that level falls well below where the note had been sitting and then returns, while the note as a whole never got quieter. A note that fades and swells darkens and brightens too, which is why the overall level has to hold. When the level does dip and come back, the same fall and return of the upper partials is the envelope check's evidence instead (3).

When waveform shape is the only evidence, the waveform tier requires a **shallow** break. A metronome click, a key click or a thump can also drive similarity toward zero, so a deep break alone is insufficient. A deeper reset can count when the instrument-band energy also dips and recovers. A quiet partial reset across a tracking gap needs a clean tone beforehand, a band-energy dip, no broadband noise burst, and sustained energy afterwards.

The envelope scan keeps looking for a tongue inside a gradual decrescendo. An existing onset near a metronome click is also preserved when the instrument-band floor stops and recovers on the same pitch class, even if octave tracking briefly glitches. For short notes, an unconfirmed octave held by the pitch stabilizer yields to a more strongly supported raw fundamental; a confirmed octave keeps its vote. The October 10 UTC Blue Note Step-Up, Climb Through the Blue and Flat Five Chromatic Down recordings cover these cases in the audio regression suite, and the October 17 Blue Note Step-Up recording — a repeated D tongued so lightly that only the tone changed — covers the sixth. The December 12 Up to the Seventh recording — a repeated D whose level never moved while its upper partials dropped away for a quarter of a second — covers the seventh.

- **A stop can precede the tracking gap (2026-11-10 Blue Note Drop).** The horn's instrument-band floor fell to 21% of its earlier level before tracking disappeared for 100 ms. By the time tracking returned, the floor was already rising, so comparing only the two sides of the gap missed the tongue. The short-gap stop-and-hold rule now also accepts the existing pre-gap stop evidence, while still requiring a true tracking silence and sustained energy afterwards. Only this recording changes across the 50-take corpus's replay variants and saved exports.
- **A repeat can be softer and shorter than the note before it (2026-11-15, five takes).** A swung eighth, tongued again and then left for the next pitch, came back at 79–90% of the first note's level and was over within 0.2 s. The envelope check asked the level to return to 90%, or to hold for a few tenths of a second, and a soft eighth does neither. It now also accepts a dip that was undone: the short-window floor climbs back at least half of the way it fell. Three smaller rules kept the other takes merged. A reed reset is judged against the tone just before the dip when the note is too short for its own average to be clean. A re-attack that speaks for a frame or two on a stray pitch no longer cuts the note in two for this scan, which is how the pitch-change rule already read it. And a repeat that was found is no longer discarded when the line moves on before the 80 ms after its onset are over: those frames used to be dropped as leftover pitch from the previous note, which for a repeat is the note itself. All five recordings now read five notes in every replay variant; the other 49 ear-training takes and the 14 recorder takes are unchanged.

The net result: legato held notes stay one note, repeated notes stay separate, and you don't have to tongue hard to make the app hear what you're doing.

## Why the room matters

The pitch detector works best when it's clearly hearing one note at a time. Three things commonly degrade that:

- **Background noise.** A loud HVAC hum, a fan, traffic outside — these add broadband energy that drops the clarity score and confuses the autocorrelation. The app raises the clarity threshold to 0.80 specifically to filter out signals that aren't periodic enough to trust, which means in a noisy room the detector will simply *miss* notes rather than report wrong ones.
- **Speaker bleed.** If your speakers play the original phrase loudly enough that the mic re-hears it, the detector treats those notes as if you played them. The bleed filter (see below) helps, but headphones eliminate the problem entirely. Earbuds work fine for this purpose. Worth knowing: the rhythm section is deliberately mixed to sound like a band in a small room — the snare and piano carry an ambience send, and the instruments are spread across the stereo field. That's the right choice for your ears and the wrong one for your microphone, so if you're on speakers, keep the backing level modest.
- **Multiple sources.** Two horns playing at once will trip up the pitch detector — it's designed for monophonic signals. So is most other pitch detection software; this is a fundamental limit of the autocorrelation technique, not a Mankunku-specific issue.

## The bleed filter

For people who can't or don't want to use headphones, the app runs a **bleed filter** between detection and scoring. When you're on Side B with a backing track playing through speakers, the filter knows what notes the backing track is currently playing and which onsets the app is generating. For each note your microphone detected, it asks:

- Is the backing track playing this same pitch class right now?
- Is the clarity below the threshold for "definitely you playing"?
- Did a backing-track event start within 50 ms of when this note was detected?

If yes to all three, the filter drops the note as bleed. If your clarity is high (≥ 0.92), the filter keeps the note even if the pitch matches — that's you playing the same note as the backing, which is musically correct.

The filter is conservative on purpose. False positives (dropping notes you actually played) are worse than false negatives (keeping a few bleed notes), so the threshold is biased toward keeping ambiguous notes.

### Notes below the horn

One check needs no backing schedule at all. A saxophone has no fingering below its written B♭3, so on a saxophone any detected note under that pitch is dropped before scoring (`src/lib/audio/playable-range.ts`, 2026-12-14). The pitch tracker listens from 80 Hz for every instrument, and a soprano starts at 208 Hz, so more than an octave of the bass register was being heard on a horn that cannot play it. When you let go of the last note a little early and the band plays on, the tracker can read something of the band down there as a confident note, and that note used to count as an extra you played. The rule covers only the three saxophones: a trumpet and a trombone have pedal tones, a flute may have a B foot, a guitar a dropped string, and a voice has no fixed floor. There is no check at the top, where altissimo is yours to find.

### The microphone meter

Beside the status lamp on the ear-training and lick-practice screens there is a small row of twelve lamps marked MIC. It shows the level coming in while the app is listening. The lamps light in the page's colour, the last two before the top turn brass, and the top one lights only within a decibel of the most the microphone can deliver.

If you spend more than a moment up there, the top lamp and a small lamp beside the meter turn red and a line appears: *Mic at its limit · Lower the input level or step back*. This matters more than it sounds. A microphone at its limit flattens everything you do above that level, and light tonguing is the first thing to go: two tongued notes can reach the app as one long one. Many built-in and webcam microphones turn themselves down when a horn is loud, so the signal is not distorted, just squashed. Step back, point the bell away from the microphone, or lower the input level in your computer's sound settings until the red lamp goes out. It clears on its own after about half a minute of playing with room above.

The best time to set the level is before a session. **Settings → Rhythm & band → Microphone level** has the same meter, larger, with nothing else going on: press *Check microphone level*, play a few of your loudest notes, and stop. It tells you in a sentence whether the microphone has room above your playing or reached its limit. Adjust and check again until the top lamp stays dark.

### Notes read on a release

A second check works on any instrument. When you let go of a note, its tail fades through the level of whatever the speakers are putting into the microphone. If the fading note happens to be a harmonic of something in the backing (a D over a bass line whose overtones include a G, say), the two can read for a tenth of a second as one clear note: the low one. So a detected note is dropped when three things are all true (`src/lib/audio/release-tail.ts`, 2026-12-14): it begins within half a second of the last moment of the note before it, its loudest moment is more than 20 dB under that note's, and it never gets louder than it began. A tail only fades; a soft note you played has an attack of its own. Across the recorded takes the test suite keeps, the steepest step down anyone actually played is 13 dB, and this artefact is 26 dB down or more.

When a backing-track schedule is available, practice scores the filtered notes. Ear Training applies this to both the live score and the saved microphone replay. Exact-phrase scoring retains both scores for the diagnostics comparison. Tune Practice also filters backing notes before recognizing licks in Freestyle.

### Metronome and backing-track bleed

The metronome click is its own kind of bleed, and it's a nastier problem than speaker bleed because of *where* it lands: on the beat, which is exactly where notes start.

Even on headphones, the playback engine schedules the click on the same internal timeline the app records from. So rather than logging what it played, the app *computes* when each audible event must have fired, and treats those moments as suspect:

- **With the band playing**, the band is the time source. The click only sounds for the count-in bar and then stops, so what the microphone can hear from that point on is the rhythm section — and the app knows the exact instant every bass note, comp chord and drum stroke was triggered, including swung ride eighths and off-beat piano pushes. (A plain quarter-note click grid would be worse than useless here: it claims a click on beats where none sounded, and never covers the off-beat content that actually bleeds.)
- **With the metronome alone**, the clicks land on exact multiples of the beat, which is trivial to compute from the tempo.

Any onset landing inside a tight 50–200 ms speaker-to-microphone window after one of those moments is treated as bleed and won't split a note. Demo and melody playback don't feed the filter. Recordings keep their backing onsets alongside the audio, so replaying one on the diagnostics page segments it with exactly the evidence the live take had.

That handles a click *inventing* a note. The subtler failure is a click sitting **on top of the evidence** for a note you really did play, and it goes in both directions:

- A click can **mask** a real articulation. The downbeat kick is the worst offender — a synth membrane sweeping ~2 kHz down to 33 Hz, roughly twice a ride cymbal's level, blanking pitch tracking for 100–150 ms once per bar. Tongue a note under one of those and the evidence for your attack is buried.
- A click can **fake** one. The kick wipes clarity mid-note; the segmenter's clarity tier reads the wipe as a tongue stop, pairs it with a vibrato trough a moment later, and splits a held note in two — which slides the whole alignment by one and reports the *next* note as a wrong pitch.

The fix is to measure in a band the metronome cannot reach. The ride is high-passed at 8 kHz, the hi-hat at 6 kHz, and the kick's body sits below 250 Hz — so a 250–5000 Hz "instrument band" hears your horn at full strength and a bare cymbal about 25 dB down. Since a click can only ever *add* energy, a dip in that band's floor is evidence no click can manufacture. The segmenter uses it to keep trusting real articulations that happen to land on the beat, and to stop believing dips that are just the kick.

The result: your sustained notes stay sustained, your on-the-beat tonguing still registers, and the scorer doesn't penalise rhythm for phantom subdivisions you didn't play.

One honest caveat. (An earlier version of this page warned that ear training's click timing ran about a third of a second off the real clicks. That turned out to be a mistake in how the recordings were measured, not in the app: the computed clicks land a tenth of a second or so ahead of the audible ones, which is what the 50–200 ms window above was built around.) The instrument-band reasoning above is calibrated against the *metronome's* voices. The backing track's piano, bass and snare do carry energy in that 250–5000 Hz band, so through loud speakers they can fill or fake the dips this tier reads. Suppressing onsets near known backing events covers the common cases, but if you practise on speakers with the band up and see notes splitting where you didn't tongue, that's the reason. Headphones sidestep all of it.

## Latency and reaction time

There's a small delay between you blowing a note and the app registering it: the microphone's sampling, the buffer that pitch detection works on, the screen refresh, and the speed of sound across the room all add up to typically 50–150 ms. This is **constant** — it's the same on every note — so the scorer subtracts the median delay across your matched notes and only judges your relative timing. You don't get docked for reaction time. (The math is in [How Scoring Works](./scoring-algorithm.md).)

What you *do* get docked for is timing variation between notes: rushing one note and dragging another. That's because the latency correction subtracts the median; what's left is your actual jitter relative to your own internal clock.

## Tuning

There's no live tuner in the practice rooms — deliberately; the score is the feedback. But tuning is still measured: every note the detector hears carries a **cents** offset — how flat or sharp you were relative to the nearest note (±5 cents is "in tune"; ±20 starts to sound off; ±50 is the edge between two notes) — and the scorer pays a small bonus for landing near zero. Each note's reading is the median over the note, so vibrato and a bend that resolves are read as the note they resolve to. The note-by-note comparison under an ear-training session on the Progress page, and the diagnostics page, show what was heard.

## What this means for getting clean scores

A few practical things:

- **Use headphones for Side A** if you can. It removes the speaker-bleed problem entirely.
- **Sit close to the mic** but not so close that you saturate the input. A laptop's built-in mic works from a few feet away; a USB condenser is better.
- **Quiet the room** as much as is reasonable. Turn off the fan, close the window. The app handles a moderate room tone, but it's listening for the clean periodic signal of your horn — anything else is competition.
- **If clean takes score low, check the detector.** The diagnostics page (`/diagnostics`) replays your saved recordings and lists the notes it heard with their clarity. Sustained notes that come back chopped up or low-clarity mean the detector is struggling: move closer to the mic, or check whether something else is making sound in the room.
- **Don't overdrive.** Most laptop mics will distort if you blow too loud into them. The pitch detector handles distorted signals badly because the harmonics get mangled. If the replay shows notes breaking up on loud passages, back off.
